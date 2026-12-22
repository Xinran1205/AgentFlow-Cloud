import assert from "node:assert/strict";
import { withWorkerRelay } from "./worker-relay.mjs";

export async function verifyLeaseWorker(api) {
  const { until, stop, submit, lease, get, read, takeOver, complete, a, b, alpha, request } = api;
  let killed;
  await withWorkerRelay(api, async ({ run, events, pulses, sim }) => {
    const renewals = id => events.filter(e => e.path === `/worker/runs/${id}/renew`);
    const start = async (id, output) => {
      await until(() => output().includes("execute " + id), "未进入执行入口");
      assert.equal(renewals(id)[0].status, 200);
      await until(() => pulses(id).some(e => e.status === 204), "未开始心跳");
    };
    const pastInitial = async id => {
      const first = events.find(e => e.expiresAt);
      await until(async () => Date.parse((await lease(id)).observedAt) > Date.parse(first.expiresAt),
        "未越过原期限");
      assert.equal((await lease(id)).status, "active");
      assert.ok(renewals(id).filter(e => e.status === 200).length >= 2);
    };

    for (const fault of ["drop", "dropRenew", "rejectRenew", "wrongRenew", "staleRenew"]) {
      const id = await submit();
      sim.fault = fault;
      events.length = 0;
      const error = await run(a, ["--poll"]);
      assert.equal(events.length, fault === "drop" ? 1 : 2);
      if (fault !== "drop") {
        assert.ok(error.includes(id));
        assert.equal(renewals(id).length, 1);
      }
      assert.equal(pulses(id).length, 0);
      assert.equal((await get(id)).attempt, 1);
      assert.equal((await read(id)).status, "unobserved");
      if (fault === "drop") {
        await until(async () => (await lease(id)).status === "expired", "丢失授权未到期");
        await request("/worker/claim", b, {}, 204);
      }
    }
    console.log("租约 3.1 断开领取或首次续约、拒绝、错尝试号或旧期限均零执行、零心跳、无预取");

    for (const poll of [false, true]) {
      const id = await submit();
      events.length = 0;
      sim.fault = undefined;
      const warnings = await run(a, [poll ? "--poll" : id, "--pause"], async (child, output, closed) => {
        await start(id, output);
        if (!poll) sim.fault = "timeoutOnce";
        await pastInitial(id);
        if (!poll) {
          const attempts = renewals(id);
          assert.ok(attempts[1].disconnected);
          assert.equal(attempts[2].status, 200);
          assert.ok(attempts[2].at - attempts[1].at >= 1000);
        }
        assert.equal(events.filter(e => e.path.endsWith("/claim")).length, 1);
        child.stdin.write("\n");
        await until(() => output().includes("succeeded "), "未发布");
        if (!poll) assert.equal((await closed)[0], 0);
        assert.equal((await get(id)).state, "succeeded");
        assert.equal(output().match(/execute /g)?.length, 1);
      });
      if (!poll) assert.match(warnings, /TimeoutError/);
    }
    console.log("租约 3.1 按编号与轮询暂停跨越初始租期后均发布，单次续约超时后预算内恢复");

    for (const fault of ["renewTimeout", "handoff", "rejectRenew", "exit"]) {
      sim.fault = undefined;
      events.length = 0;
      const id = await submit();
      let successor;
      const warning = await run(a, ["--poll", "--pause"], async (child, output, closed) => {
        await start(id, output);
        if (fault === "exit") {
          await stop(child);
          killed = id;
          return;
        }
        if (fault === "handoff") {
          await pastInitial(id);
          successor = await takeOver(id);
        } else {
          sim.fault = fault;
        }
        assert.equal((await closed)[0], 1);
        assert.equal(output().match(/execute /g)?.length, 1);
        assert.doesNotMatch(output(), /succeeded /);
        assert.equal(events.filter(e => e.path.endsWith("/claim")).length, 1);
        assert.ok(!events.some(e => e.path.endsWith("/complete")));
        assert.equal((await get(id)).publicationId, null);
      });
      if (fault === "exit") continue;
      assert.ok(warning.includes(id));
      if (fault === "renewTimeout") {
        assert.match(warning, /TimeoutError/);
        assert.ok(renewals(id).some(e => e.disconnected));
        await until(async () => (await lease(id)).status === "expired", "未到期");
      } else {
        assert.match(warning, /409/);
      }
      if (successor) await complete(successor, b, alpha);
      await request("/worker/claim", b, {}, 204);
    }
    console.log("租约 3.2 持续超时、续约拒绝和显式交接使暂停中的进程自行退出，无迟报或再次领取");
  });
  return killed;
}
