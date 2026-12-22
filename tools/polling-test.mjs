import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { withWorkerRelay } from "./worker-relay.mjs";

export async function verifyPolling(db, { port, runtime, until, stop, submit, request, get,
                                         read, a, b, client, takeOver, complete }) {
  await withWorkerRelay({ port, runtime, stop }, async ({ run, events, pulses, sim }) => {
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
      await until(() => pulses(one).some(e => e.status === 204), "暂停时未收到心跳");
      const initial = await read(one);
      assert.equal(initial.windowSeconds, 2);
      assert.equal(initial.status, "recent");
      await until(async () => Date.parse((await read(one)).lastHeartbeatAt) > Date.parse(initial.lastHeartbeatAt),
        "暂停期间心跳时间未前移");
      assert.ok(pulses(one).length >= 2);
      assert.equal(pulses(two).length, 0);
      assert.equal(events.length, count);
      assert.equal((await get(one)).state, "running");
      assert.equal((await get(two)).state, "waiting");
      assert.equal((await get(two)).attempt, 0);
      child.stdin.write("\n");
      await until(() => output().includes("execute " + two + " 1"), "第二项未执行");
      const first = await get(one);
      const stopped = pulses(one).length;
      await until(() => pulses(two).filter(e => e.status === 204).length >= 2, "第二项未持续上报");
      assert.equal(pulses(one).length, stopped);
      assert.equal((await read(one)).status, "inactive");
      assert.equal(first.state, "succeeded");
      assert.ok(output().includes("succeeded " + first.publicationId));
      child.stdin.write("\n");
      await until(() => events.slice(count - 1).some(e => e.status === 204)
        && output().match(/succeeded /g)?.length === 2,
        "两项完成后未恢复空闲");
      assert.equal(output().match(/execute /g)?.length, 2);
      assert.equal(child.exitCode, null);
      assert.deepEqual(events.slice(count - 1, count + 4).map(e => e.path), [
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
      sim.fault = mode;
      events.length = 0;
      const errors = await run(a, ["--poll"]);
      assert.match(errors, mode === "drop" ? /响应无法确认/ : /领取授权无效/);
      assert.equal(events.length, 1);
      assert.equal(events[0].status, 200);
      const stuck = await get(id);
      assert.equal(stuck.state, "running");
      assert.equal(stuck.worker, "A");
      assert.equal(stuck.result, null);
      if (mode === "drop") await delay(2100);
      assert.equal(pulses(id).length, 0);
      assert.equal((await read(id)).status, "unobserved");
      assert.deepEqual((await db.query("SELECT attempt FROM af_attempt WHERE run_id=$1", [id])).rows,
        [{ attempt: 1 }]);
      await request("/worker/claim", b, {}, 204);
      await complete(await takeOver(id), b, { result: { body: "已核对", sources: ["B"] } });
      assert.equal((await get(id)).attempt, 2);
      assert.equal((await get(id)).state, "succeeded");
    }
    console.log("领取 3.2 错版、403、授权响应断开与无效 JSON 值均零执行并退出，显式交接恢复");

    sim.fault = undefined;
    const paused = await submit();
    const warnings = await run(a, [paused, "--pause"], async (child, output, closed) => {
      await until(() => pulses(paused).filter(e => e.status === 204).length >= 2, "按编号心跳未到达");
      const active = await read(paused);
      assert.equal(active.status, "recent");
      sim.fault = "timeout";
      await until(() => pulses(paused).some(e => e.disconnected), "未观察到 Worker 超时断开");
      await until(async () => (await read(paused)).status === "stale", "心跳未过时");
      const stale = await read(paused);
      assert.equal(stale.lastHeartbeatAt, active.lastHeartbeatAt);
      assert.equal(stale.attempt, 1);
      await request("/worker/claim", b, {}, 204);
      sim.fault = undefined;
      await until(async () => (await read(paused)).status === "recent", "心跳通信未恢复");
      const recovered = await read(paused);
      assert.equal(recovered.attempt, 1);
      assert.ok(Date.parse(recovered.lastHeartbeatAt) > Date.parse(stale.lastHeartbeatAt));
      child.stdin.write("\n");
      assert.equal((await closed)[0], 0);
      assert.equal(output().match(/execute /g)?.length, 1);
    });
    assert.match(warnings, /TimeoutError/);
    assert.ok(!warnings.includes(a));
    assert.equal((await get(paused)).state, "succeeded");
    console.log("心跳 3.1 / 3.2 按编号上报超时，recent → stale → recent，原尝试只执行一次并成功");

    const killed = await submit();
    await run(a, ["--poll", "--pause"], async (child, output) => {
      await until(() => pulses(killed).filter(e => e.status === 204).length >= 2, "中止前心跳不足");
      assert.equal(output().match(/execute /g)?.length, 1);
      await stop(child);
    });
    const last = await read(killed);
    const n = pulses(killed).length;
    assert.equal(last.status, "recent");
    await until(async () => (await read(killed)).status === "stale", "进程退出后心跳未过时");
    assert.equal((await read(killed)).lastHeartbeatAt, last.lastHeartbeatAt);
    assert.equal(pulses(killed).length, n);
    await request("/worker/claim", b, {}, 204);
    const retained = await get(killed);
    assert.equal(retained.state, "running");
    assert.equal(retained.attempt, 1);
    assert.equal(retained.worker, "A");
    await complete(await takeOver(killed), b, { result: { body: "人工核对", sources: ["B"] } });
    console.log("心跳 3.2 终止轮询进程后时间不再变化，过时仍不可自动领取，显式交接成功");

    const replaced = await submit();
    const rejected = await run(a, [replaced, "--pause"], async (child, output, closed) => {
      await until(() => pulses(replaced).some(e => e.status === 204), "旧进程未上报");
      const successor = await takeOver(replaced);
      await until(() => pulses(replaced).some(e => e.status === 409), "交接后未拒绝旧心跳");
      const count = pulses(replaced).length;
      await delay(1300);
      assert.equal(pulses(replaced).length, count);
      assert.equal((await read(replaced)).status, "unobserved");
      child.stdin.write("\n");
      assert.equal((await closed)[0], 1);
      assert.equal(output().match(/execute /g)?.length, 1);
      assert.equal((await get(replaced)).worker, "B");
      await complete(successor, b, { result: { body: "接手完成", sources: ["B"] } });
    });
    assert.match(rejected, /heartbeat HTTP 409/);
    assert.match(rejected, /complete 请求失败 HTTP 409/);
    console.log("心跳 3.2 A 收到 409 后停止心跳，迟报也被拒绝，B 可完成");

    const done = await submit(), next = await submit();
    sim.fault = "lostReceipt";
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
    assert.equal(sim.renewals ?? 0, 0);
  });
}
