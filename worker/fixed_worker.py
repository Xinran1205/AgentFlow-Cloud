"""按编号执行一次，或显式启用顺序轮询。输入不会被当成可执行代码。"""
import argparse
import http.client
import json
import os
import time
from uuid import UUID

IDLE_SECONDS = 0.5
EMPTY = object()  # JSON null 不能被当成 204。


def post(port, path, data, handoff=False):
    headers = {"Authorization": "Bearer " + os.environ["AF_WORKER_KEY"],
               "Content-Type": "application/json"}
    if handoff:
        headers["X-Handoff-Key"] = os.environ["AF_HANDOFF_KEY"]
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        connection.request("POST", path, json.dumps(data), headers)
        response = connection.getresponse()
        if path == "/worker/claim" and response.status == 204:
            return EMPTY
        if response.status != 200:
            raise SystemExit(f"{path} 请求失败 HTTP {response.status}，请核对权限和任务状态")
        return json.load(response)
    except (OSError, http.client.HTTPException, ValueError) as error:
        raise SystemExit(f"{path} 响应无法确认 ({type(error).__name__})，请核对任务状态") from None
    finally:
        connection.close()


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

    report = {"attempt": grant["attempt"], "grantId": grant["grantId"],
              "result": execute(grant, args.pause)}
    receipt = post(args.port, f"/worker/runs/{grant['id']}/complete", report)
    if not (isinstance(receipt, dict) and receipt.get("id") == grant["id"]
            and receipt.get("state") == "succeeded"
            and type(receipt.get("attempt")) is int and receipt["attempt"] == grant["attempt"]
            and receipt.get("result") == report["result"] and valid_id(receipt.get("publicationId"))):
        raise SystemExit(f"上报收据无法确认，请核对任务 {grant['id']}")
    print(f"{receipt['state']} {receipt['publicationId']}", flush=True)
    return True


def execute(grant, pause):
    print(f"execute {grant['id']} {grant['attempt']}", flush=True)
    if pause:
        input()
    return {"body": "报告甲" if grant["attempt"] == 1 else "报告乙",
            "sources": [f"fixture-{grant['attempt']}"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", nargs="?", type=UUID)
    parser.add_argument("--poll", action="store_true", help="持续拉取匹配任务，空闲时等待半秒")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--after", type=int, default=0, help="交接前的尝试号，首次领取为 0")
    parser.add_argument("--pause", action="store_true", help="执行中等待回车再上报")
    args = parser.parse_args()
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
