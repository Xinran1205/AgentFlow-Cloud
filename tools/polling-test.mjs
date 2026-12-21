import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

export async function verifyPolling(db, { port, runtime, until, stop, submit, request, get,
                                         a, b, client, takeOver, complete }) {
  // 只记录路径、时间和状态。故障注入发生在 Java 已经返回成功之后。
  const events = [];
  let fault, relayError;
  const relay = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const event = { path: req.url, at: performance.now() };
      events.push(event);
      const response = await fetch(`http://127.0.0.1:${port}${req.url}`, {
        method: "POST", body: Buffer.concat(chunks), signal: AbortSignal.timeout(8000),
        headers: { Authorization: req.headers.authorization, "Content-Type": "application/json" },
      });
      const body = await response.text();
      event.status = response.status;
      if (fault === "drop" && response.status === 200) return res.destroy();
      if (fault === "lostReceipt" && req.url.endsWith("/complete")) return res.destroy();
      res.writeHead(response.status, { "Content-Type": "application/json" });
      res.end(fault === "invalid" ? "null" : body);
    } catch (error) {
      relayError = error;
      res.destroy();
    }
  });

  async function run(token, args, check, endpoint = relay.address().port) {
    const child = spawn("python", ["worker/fixed_worker.py", ...args, "--port", String(endpoint)],
      { windowsHide: true, timeout: 20000, env: { ...runtime, PYTHONUTF8: "1", AF_WORKER_KEY: token } });
    let output = "", errors = "";
    child.stdout.setEncoding("utf8").on("data", text => output += text);
    child.stderr.setEncoding("utf8").on("data", text => errors += text);
    const closed = once(child, "close");
    try {
      if (check) {
        await check(child, () => output, closed);
      } else {
        assert.equal((await closed)[0], 1, errors);
        assert.doesNotMatch(output, /execute |succeeded /);
        assert.ok(!errors.includes(token));
      }
      if (relayError) throw relayError;
      return errors;
    } finally {
      await stop(child);
      await closed;
      assert.ok(child.exitCode !== null || child.signalCode !== null);
    }
  }

  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  try {
    const wrong = (await request("/runs", client, { agent: "fixed", version: "2", input: "示例" }, 202)).id;
    assert.match(await run(a, [wrong], null, port), /HTTP 409/);
    assert.equal((await get(wrong)).attempt, 0);
    await run(a, ["--poll", "--pause"], async (child, output) => {
      await until(() => events.filter(e => e.status === 204).length >= 2, "未观察到两次空闲查询");
      const interval = events[1].at - events[0].at;
      assert.ok(interval >= 450, "空闲查询过密");
      const one = await submit(), two = await submit();
      await until(() => output().includes("execute " + one + " 1"), "首项未执行");
      const count = events.length;
      await delay(650);
      assert.equal(events.length, count);
      assert.equal((await get(one)).state, "running");
      assert.equal((await get(two)).state, "waiting");
      assert.equal((await get(two)).attempt, 0);
      child.stdin.write("\n");
      await until(() => output().includes("execute " + two + " 1"), "第二项未执行");
      const first = await get(one);
      assert.equal(first.state, "succeeded");
      assert.ok(output().includes("succeeded " + first.publicationId));
      child.stdin.write("\n");
      await until(() => events.at(-1)?.status === 204 && output().match(/succeeded /g)?.length === 2,
        "两项完成后未恢复空闲");
      assert.equal(output().match(/execute /g)?.length, 2);
      assert.equal(child.exitCode, null);
      assert.deepEqual(events.slice(count - 1).map(e => e.path), [
        "/worker/claim", `/worker/runs/${one}/complete`, "/worker/claim",
        `/worker/runs/${two}/complete`, "/worker/claim"]);
      for (const id of [one, two]) {
        const final = await get(id);
        assert.equal(final.state, "succeeded");
        assert.equal(final.attempt, 1);
        assert.deepEqual(final.result, { body: "报告甲", sources: ["fixture-1"] });
      }
      console.log("领取 3.1 首两次空查间隔", Math.round(interval), "ms，暂停期间零预取，依次完成两项");
    });

    const pending = await submit();
    assert.match(await run(client, ["--poll"], null, port), /HTTP 403/);
    assert.equal((await get(pending)).attempt, 0);
    for (const mode of ["drop", "invalid"]) {
      const id = mode === "drop" ? pending : await submit();
      fault = mode;
      events.length = 0;
      const errors = await run(a, ["--poll"]);
      assert.match(errors, mode === "drop" ? /响应无法确认/ : /领取授权无效/);
      assert.equal(events.length, 1);
      assert.equal(events[0].status, 200);
      const stuck = await get(id);
      assert.equal(stuck.state, "running");
      assert.equal(stuck.worker, "A");
      assert.equal(stuck.result, null);
      assert.deepEqual((await db.query("SELECT attempt FROM af_attempt WHERE run_id=$1", [id])).rows,
        [{ attempt: 1 }]);
      await request("/worker/claim", b, {}, 204);
      await complete(await takeOver(id), b, { result: { body: "已核对", sources: ["B"] } });
      assert.equal((await get(id)).attempt, 2);
      assert.equal((await get(id)).state, "succeeded");
    }
    console.log("领取 3.2 错版、403、授权响应断开与无效 JSON 值均零执行并退出，显式交接恢复");

    const done = await submit(), next = await submit();
    fault = "lostReceipt";
    events.length = 0;
    const message = await run(a, ["--poll"], async (child, output, closed) => {
      assert.equal((await closed)[0], 1);
      assert.equal(output().match(/execute /g)?.length, 1);
      assert.doesNotMatch(output(), /succeeded /);
    });
    assert.match(message, /complete 响应无法确认/);
    assert.deepEqual(events.map(e => e.status), [200, 200]);
    assert.equal((await get(done)).state, "succeeded");
    assert.equal((await get(next)).attempt, 0);
    console.log("上报已提交但收据丢失，进程停止，下一项仍等待");
  } finally {
    const closed = once(relay, "close");
    relay.close();
    relay.closeAllConnections();
    await closed;
  }
}
