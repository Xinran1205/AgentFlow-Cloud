import assert from "node:assert/strict";
import { verifyLeaseWorker } from "./lease-worker-test.mjs";
import { randomUUID } from "node:crypto";

export async function verifyLeases(db, api) {
  const { start, stop, request, submit, claim, get, read, complete, takeOver, client, a, b,
    alpha, failed, until, race } = api;
  const lease = id => request(`/runs/${id}/lease`, client);
  const renew = ({ id, attempt, grantId }, key = a, status = 200, extra = {}) =>
    request(`/worker/runs/${id}/renew`, key, { attempt, grantId, ...extra }, status);
  const beat = ({ id, attempt, grantId }, status = 204) =>
    request(`/worker/runs/${id}/heartbeat`, a, { attempt, grantId }, status);
  const revision = async id => (await db.query(`
    SELECT r.xmin::text AS run, a.xmin::text AS attempt, a.expires_at::text AS expiry
    FROM af_run r JOIN af_attempt a ON a.run_id=r.id WHERE r.id=$1 ORDER BY a.attempt`, [id])).rows;
  const remaining = async id => Number((await db.query(`
    SELECT extract(epoch FROM expires_at - clock_timestamp()) AS seconds
    FROM af_attempt WHERE run_id=$1 AND attempt=1`, [id])).rows[0].seconds);
  async function check(id, attempt, status, expiresAt = null) {
    const view = await lease(id);
    assert.match(view.observedAt, /Z$/);
    assert.deepEqual(view, { id, attempt, status, expiresAt, observedAt: view.observedAt });
  }

  let service = await start();
  try {
    const old = await claim(await submit(), a);
    assert.deepEqual(Object.keys(old).sort(), ["agent", "attempt", "grantId", "id", "input", "version"]);
    await check(old.id, 1, "unbounded");
    await stop(service);
    service = await start(20);
    await check(old.id, 1, "unbounded");
    await renew(old, a, 409);
    await beat(old);
    await complete(old, a, alpha);
    const retained = await claim(await submit(), a);
    assert.equal(retained.leaseSeconds, 20);
    await stop(service);
    service = await start(0);
    await check(retained.id, 1, "active", retained.expiresAt);
    const extended = await renew(retained);
    assert.ok(await remaining(retained.id) > 18);
    await check(retained.id, 1, "active", extended.expiresAt);
    const unbounded = await claim(await submit(), a);
    await check(unbounded.id, 1, "unbounded");
    for (const assignment of ["lease_seconds=NULL", "lease_seconds=0", "expires_at=NULL"]) {
      await assert.rejects(db.query(`UPDATE af_attempt SET ${assignment} WHERE run_id=$1`, [retained.id]),
        { code: "23514" });
    }
    await stop(service);
    service = await start(3);
    await check(unbounded.id, 1, "unbounded");
    console.log("租约 1.1 空库、默认关闭 → 20 → 0 → 3，原期限和租期保留，非法组合被拒绝");

    const lost = await submit();
    await check(lost, 0, "inactive");
    for (const [id, key, code] of [[lost, a, 403], [randomUUID(), client, 404]]) {
      const error = await request(`/runs/${id}/lease`, key, undefined, code);
      assert.doesNotMatch(JSON.stringify(error), /attempt|expiresAt|grantId|input|示例/);
    }
    await request("/worker/claim", a, {}); // 丢弃授权，不发送任何后续请求
    const initial = await lease(lost);
    assert.match(initial.expiresAt, /Z$/);
    await check(lost, 1, "active", initial.expiresAt);

    const id = await submit(), first = await claim(id, a);
    assert.equal(first.leaseSeconds, 3);
    await check(id, 1, "active", first.expiresAt);
    const before = await revision(id);
    await renew(first, client, 403);
    await renew(first, b, 403);
    await renew({ ...unbounded, id }, a, 403);
    await renew(first, a, 400, { expiresAt: "2099-01-01T00:00:00Z" });
    await renew(first, a, 400, { leaseSeconds: 999 });
    assert.deepEqual(await revision(id), before);
    await beat(first);
    const seen = (await read(id)).lastHeartbeatAt;
    assert.ok(seen);
    await check(id, 1, "active", first.expiresAt);
    await renew(first); // 丢弃收据再续一次，不叠加租期
    const previous = await lease(id);
    const renewed = await renew(first);
    const after = await lease(id);
    assert.deepEqual(renewed, { id, attempt: 1, expiresAt: after.expiresAt });
    const decision = Date.parse(renewed.expiresAt) - 3000;
    assert.ok(Date.parse(previous.observedAt) <= decision && decision <= Date.parse(after.observedAt));
    assert.ok(Date.parse(previous.expiresAt) > Date.parse(first.expiresAt));
    assert.equal((await read(id)).lastHeartbeatAt, seen);
    const next = await takeOver(id);
    assert.equal(next.leaseSeconds, 3);
    await check(id, 2, "active", next.expiresAt);
    const switched = await revision(id);
    await renew(first, a, 409);
    assert.deepEqual(await revision(id), switched);
    await complete(next, b, alpha);
    await renew(next, b, 409);
    await check(id, 2, "inactive");
    console.log("租约 2.1 错误身份、伪造期限、跨任务、交接与终态拒绝，心跳和续约独立");

    const receipts = [];
    for (const outcome of [alpha, failed]) {
      const grant = await claim(await submit(), a);
      const [receipt] = await race(grant.id, [() => complete(grant, a, outcome), () => renew(grant, a, 409)]);
      await check(grant.id, 1, "inactive");
      receipts.push({ grant, outcome, receipt, snapshot: await revision(grant.id) });
    }
    const live = await claim(await submit(), a);
    await until(async () => await remaining(live.id) < 1.6, "未接近原期限");
    const [fresh] = await race(live.id, [() => renew(live), () => beat(live)]);
    await check(live.id, 1, "active", fresh.expiresAt);

    await until(async () => Date.parse((await lease(live.id)).observedAt) >= Date.parse(live.expiresAt),
      "未跨越原期限");
    await complete(live, a, alpha);

    const blocked = await claim(await submit(), a);
    const snapshot = await revision(blocked.id);
    await race(blocked.id, [
      () => renew(blocked, a, 409), () => beat(blocked, 409),
      () => complete(blocked, a, alpha, 409), () => complete(blocked, a, failed, 409),
    ], async () => {
      const seconds = await remaining(blocked.id);
      assert.ok(seconds > 0);
      await until(async () => await remaining(blocked.id) <= 0, "未跨越期限");
      console.log("租约 2.2 四个写事务均已阻塞，到期前剩余秒数", seconds, "到期后放行");
    });
    assert.deepEqual(await revision(blocked.id), snapshot);
    await check(blocked.id, 1, "expired", blocked.expiresAt);
    assert.equal((await get(blocked.id)).state, "running");
    assert.equal((await read(blocked.id)).status, "unobserved");
    await request("/worker/claim", b, {}, 204);
    const replacement = await takeOver(blocked.id);
    await renew(blocked, a, 409);
    await complete(blocked, a, alpha, 409);
    await complete(replacement, b, alpha);
    for (const { grant, outcome, receipt, snapshot } of receipts) {
      assert.ok(await remaining(grant.id) < 0);
      assert.deepEqual(await complete(grant, a, outcome), receipt);
      await complete(grant, a, outcome === alpha ? failed : alpha, 409);
      await complete(grant, b, outcome, 403);
      assert.deepEqual(await revision(grant.id), snapshot);
    }
    await check(lost, 1, "expired", initial.expiresAt);
    assert.equal((await read(lost)).status, "unobserved");
    assert.equal((await get(lost)).state, "running");
    console.log("租约 1.2 / 2.2 四态与权限、丢授权到期、跨期拒写、显式交接和两类原收据重放通过");
    const killed = await verifyLeaseWorker({ ...api, port: api.port(), lease });
    const beforeRestart = await revision(killed);
    await stop(service);
    service = await start(0);
    assert.deepEqual(await revision(killed), beforeRestart);
    await until(async () => (await lease(killed)).status === "expired", "进程退出后未到期");
    await request("/worker/claim", b, {}, 204);
    assert.equal((await get(killed)).attempt, 1);
    await complete(await takeOver(killed), b, alpha);
    console.log("租约 3.2 进程退出、关闭新租约并重启，原期限和心跳保留，到期后仅显式接手");
  } finally {
    await stop(service);
  }
}
