"""按编号执行一次，或显式启用顺序轮询。输入不会被当成可执行代码。"""
import argparse
from datetime import datetime
import http.client
import json
import os
import sys
import threading
import time
from uuid import UUID

IDLE_SECONDS = 0.5
HEARTBEAT_TIMEOUT = 1
EMPTY = object()  # JSON null 不能被当成 204。


def request(port, path, data, handoff=False, timeout=10):
    headers = {"Authorization": "Bearer " + os.environ["AF_WORKER_KEY"],
               "Content-Type": "application/json"}
    if handoff:
        headers["X-Handoff-Key"] = os.environ["AF_HANDOFF_KEY"]
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        connection.request("POST", path, json.dumps(data), headers)
        response = connection.getresponse()
        return response.status, response.read() if response.status == 200 else None
    finally:
        connection.close()


def post(port, path, data, handoff=False):
    try:
        status, body = request(port, path, data, handoff)
        if path == "/worker/claim" and status == 204:
            return EMPTY
        if status != 200:
            raise SystemExit(f"{path} 请求失败 HTTP {status}，请核对权限和任务状态")
        return json.loads(body)
    except (OSError, http.client.HTTPException, ValueError) as error:
        raise SystemExit(f"{path} 响应无法确认 ({type(error).__name__})，请核对任务状态") from None


def utc_expiry(data):
    value = data.get("expiresAt")
    if not isinstance(value, str) or not value.endswith("Z") or "T" not in value:
        raise ValueError("无效租约时间")
    return datetime.fromisoformat(value[:-1] + "+00:00")


class Lease:
    """每次尝试只有一个续约发送者。本机预算从发请求时算起，不依赖两台机器的时差。"""

    def __init__(self, port, grant, proof, stop):
        self.port = port
        self.run_id = grant["id"]
        self.proof = proof
        self.stop = stop
        self.seconds = grant.get("leaseSeconds")
        self.path = f"/worker/runs/{self.run_id}/renew"
        self.deadline = 0
        self.error = None
        try:
            self.expiry = utc_expiry(grant)
            if type(self.seconds) is not int or not 0 < self.seconds <= 2**31 - 1:
                raise ValueError
            self.confirm(first=True)
        except (ValueError, OSError, http.client.HTTPException) as error:
            self.fail(type(error).__name__)
        self.check()

    def fail(self, reason):
        self.error = f"{self.path} {reason}，授权无法确认，请核对任务 {self.run_id}"
        self.stop.set()

    def check(self):
        if self.error:
            raise SystemExit(self.error)
        if time.monotonic() >= self.deadline:
            self.fail("续约超时")
            raise SystemExit(self.error)

    def confirm(self, first=False):
        sent = time.monotonic()
        limit = sent + self.seconds if first else self.deadline
        if sent >= limit:
            self.fail("续约超时")
            return
        status, body = request(self.port, self.path, self.proof, timeout=min(1, limit - sent))
        if status != 200:
            self.fail(f"HTTP {status}")
            return
        data = json.loads(body)
        if not (isinstance(data, dict) and data.get("id") == self.run_id
                and type(data.get("attempt")) is int and data["attempt"] == self.proof["attempt"]):
            self.fail("续约任务或尝试号不匹配")
            return
        expiry = utc_expiry(data)
        if expiry <= self.expiry or time.monotonic() >= limit:
            self.fail("无效或迟到的续约确认")
            return
        self.expiry = expiry
        self.deadline = sent + self.seconds

    def maintain(self):
        interval = self.seconds / 3
        while not self.stop.wait(min(interval, max(0, self.deadline - time.monotonic()))):
            try:
                self.confirm()
                interval = self.seconds / 3
            except (OSError, http.client.HTTPException) as error:
                # 仅通信失败可在既有确认的剩余预算内重试，不推迟停发边界。
                print(f"{self.path} {type(error).__name__}", file=sys.stderr, flush=True)
                interval = min(0.25, self.seconds / 3)
            except ValueError:
                self.fail("无效续约响应")


def send_heartbeats(stop, args, run_id, authorization, lease):
    path = f"/worker/runs/{run_id}/heartbeat"
    while not stop.is_set() and (not lease or time.monotonic() < lease.deadline):
        try:
            status, _ = request(args.port, path, authorization, timeout=HEARTBEAT_TIMEOUT)
            if status in (403, 409):
                if lease:
                    lease.fail(f"heartbeat HTTP {status}")
                    return
                print(f"{path} HTTP {status}，停止本次心跳", file=sys.stderr, flush=True)
                return
            if status != 204:
                print(f"{path} HTTP {status}，下周期重试", file=sys.stderr, flush=True)
        except (OSError, http.client.HTTPException) as error:
            print(f"{path} {type(error).__name__}，下周期重试", file=sys.stderr, flush=True)
        if stop.wait(args.heartbeat_interval):
            return


def valid_id(value):
    try:
        return isinstance(value, str) and str(UUID(value)) == value
    except ValueError:
        return False


def run_once(args):
    if args.poll:
        grant = post(args.port, "/worker/claim", {})
        if grant is EMPTY:
            return False
    else:
        grant = post(args.port, f"/worker/runs/{args.run}/claim",
                     {"expectedAttempt": args.after}, args.after > 0)

    if not (isinstance(grant, dict) and valid_id(grant.get("id"))
            and (args.poll or grant["id"] == str(args.run))
            and valid_id(grant.get("grantId"))
            and type(grant.get("attempt")) is int and grant["attempt"] == args.after + 1
            and grant.get("agent") == "fixed" and grant.get("version") == "1"
            and isinstance(grant.get("input"), str) and grant["input"]):
        raise SystemExit("领取授权无效，请核对任务状态和 Worker 版本配置")

    authorization = {"attempt": grant["attempt"], "grantId": grant["grantId"]}
    stop = threading.Event()
    lease = None
    if "leaseSeconds" in grant or "expiresAt" in grant:
        lease = Lease(args.port, grant, authorization, stop)
    senders = [threading.Thread(target=send_heartbeats, daemon=True,
                                args=(stop, args, grant["id"], authorization, lease))]
    if lease:
        senders.append(threading.Thread(target=lease.maintain, daemon=True))
    for sender in senders:
        sender.start()
    try:
        report = {**authorization, "result": execute(grant, args.pause, lease)}
    finally:
        stop.set()
        for sender in senders:
            sender.join(timeout=HEARTBEAT_TIMEOUT + 1)
    if lease:
        lease.check()
        if any(sender.is_alive() for sender in senders):
            raise SystemExit(f"无法确认发送线程退出，请核对任务 {grant['id']}")
    receipt = post(args.port, f"/worker/runs/{grant['id']}/complete", report)
    if not (isinstance(receipt, dict) and receipt.get("id") == grant["id"]
            and receipt.get("state") == "succeeded"
            and type(receipt.get("attempt")) is int and receipt["attempt"] == grant["attempt"]
            and receipt.get("result") == report["result"] and valid_id(receipt.get("publicationId"))):
        raise SystemExit(f"上报收据无法确认，请核对任务 {grant['id']}")
    print(f"{receipt['state']} {receipt['publicationId']}", flush=True)
    return True


def wait_for_enter(lease):
    # 让主线程在失权时可退出。直接读文件描述符，避免退出时阻塞在 stdin 缓冲锁上。
    ready = threading.Event()
    eof = threading.Event()

    def read_line():
        try:
            while True:
                char = os.read(sys.stdin.fileno(), 1)
                if not char:
                    eof.set()
                    return
                if char == b"\n":
                    return
        except OSError:
            eof.set()
        finally:
            ready.set()

    threading.Thread(target=read_line, daemon=True).start()
    while not ready.wait(0.05):
        lease.check()
    lease.check()
    if eof.is_set():
        raise EOFError


def execute(grant, pause, lease):
    if lease:
        lease.check()
    print(f"execute {grant['id']} {grant['attempt']}", flush=True)
    if pause:
        if lease:
            wait_for_enter(lease)
        else:
            input()
    return {"body": "报告甲" if grant["attempt"] == 1 else "报告乙",
            "sources": [f"fixture-{grant['attempt']}"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", nargs="?", type=UUID)
    parser.add_argument("--poll", action="store_true", help="持续拉取匹配任务，空闲时等待半秒")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--heartbeat-interval", type=int, default=5, help="心跳间隔秒数，默认 5")
    parser.add_argument("--after", type=int, default=0, help="交接前的尝试号，首次领取为 0")
    parser.add_argument("--pause", action="store_true", help="执行中等待回车再上报")
    args = parser.parse_args()
    if not 0 < args.heartbeat_interval <= threading.TIMEOUT_MAX:
        parser.error("心跳间隔必须是线程支持的正整数秒")
    if args.poll == (args.run is not None) or args.after < 0 or (args.poll and args.after):
        parser.error("请指定任务编号或 --poll，交接只能配合任务编号使用")
    if not os.getenv("AF_WORKER_KEY") or (args.after and not os.getenv("AF_HANDOFF_KEY")):
        parser.error("缺少 Worker 或交接密钥")
    if not args.poll:
        run_once(args)
        return
    while True:
        if not run_once(args):
            time.sleep(IDLE_SECONDS)


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, EOFError):
        raise SystemExit("Worker 已中断，请核对未上报的任务") from None
