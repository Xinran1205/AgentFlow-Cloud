import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

async function history(db, id) {
  return (await db.query(`
    SELECT r.xmin::text AS run_revision, a.xmin::text AS revision, r.state, r.attempt AS current,
           a.attempt, a.worker, a.last_heartbeat_at::text AS last
    FROM af_run r LEFT JOIN af_attempt a ON r.id=a.run_id
    WHERE r.id=$1 ORDER BY a.attempt`, [id])).rows;
}

export async function verifyRead(db, { submit, claim, get, complete, request, read, client, a, alpha, failed }) {
  async function check(id, status, attempt, last = null) {
    const before = await history(db, id);
    const view = await read(id);
    assert.deepEqual(Object.keys(view).sort(),
      ["attempt", "id", "lastHeartbeatAt", "observedAt", "status", "windowSeconds"]);
    assert.equal(view.id, id);
    assert.equal(view.attempt, attempt);
    assert.equal(view.status, status);
    assert.equal(view.windowSeconds, 20);
    assert.match(view.observedAt, /Z$/);
    assert.ok(Number.isFinite(Date.parse(view.observedAt)));
    if (last) assert.equal(Date.parse(view.lastHeartbeatAt), last.getTime());
    else assert.equal(view.lastHeartbeatAt, null);
    assert.deepEqual(await history(db, id), before);
  }
  const id = await submit();
  await check(id, "inactive", 0);
  const grant = await claim(id, a);
  for (const [target, key, code] of [[id, a, 403], [randomUUID(), client, 404]]) {
    const err = await request(`/runs/${target}/heartbeat`, key, undefined, code);
    assert.doesNotMatch(JSON.stringify(err), /attempt|grantId|lastHeartbeatAt|input|示例/);
  }
  await check(id, "unobserved", 1);
  const original = await get(id);
  for (const [age, status] of [[0, "recent"], [21, "stale"]]) {
    const { rows } = await db.query(`UPDATE af_attempt SET last_heartbeat_at=clock_timestamp()
      - make_interval(secs => $2) WHERE run_id=$1 RETURNING last_heartbeat_at`, [id, age]);
    await check(id, status, 1, rows[0].last_heartbeat_at);
    assert.deepEqual(await get(id), original);
  }
  const receipt = await complete(grant, a, alpha);
  await check(id, "inactive", 1);
  assert.deepEqual(await get(id), receipt);
  const other = await submit();
  const failure = await complete(await claim(other, a), a, failed);
  await check(other, "inactive", 1);
  assert.deepEqual(await get(other), failure);
  console.log("心跳 1.2 四态、403/404、无输入和凭据、读取不改变行版本与终态收据");
}

export async function verifyWrites(db, { submit, claim, get, complete, request, read, client,
                                         a, b, alpha, takeOver, race }) {
  const beat = ({ id, attempt, grantId }, key, status = 204, extra = {}) =>
    request(`/worker/runs/${id}/heartbeat`, key, { attempt, grantId, ...extra }, status);
  const id = await submit(), grant = await claim(id, a);
  const other = await submit(), own = await claim(other, a);
  const initial = await history(db, id);
  for (const error of [
    await beat(grant, client, 403), await beat(grant, b, 403),
    await beat({ ...own, id }, a, 403), await beat(grant, a, 403, { grantId: randomUUID() }),
    await beat(grant, a, 400, { lastHeartbeatAt: "2099-01-01T00:00:00Z" }),
    await beat(grant, a, 400, { attempt: 0 }),
  ]) {
    assert.doesNotMatch(JSON.stringify(error), /grantId|lastHeartbeatAt|示例|input/);
    assert.ok(!JSON.stringify(error).includes(grant.grantId));
  }
  assert.deepEqual(await history(db, id), initial);
  await complete(own, a, alpha);
  const before = await read(id);
  await beat(grant, a);
  const seen = await read(id);
  assert.equal(seen.status, "recent");
  assert.ok(Date.parse(before.observedAt) <= Date.parse(seen.lastHeartbeatAt));
  assert.ok(Date.parse(seen.lastHeartbeatAt) <= Date.parse(seen.observedAt));
  assert.equal((await history(db, id))[0].run_revision, initial[0].run_revision);
  const successor = await takeOver(id);
  const switched = await history(db, id);
  assert.ok(switched[0].last);
  assert.equal(switched[1].last, null);
  await beat(grant, a, 409);
  assert.deepEqual(await history(db, id), switched);
  const next = await read(id);
  assert.equal(next.status, "unobserved");
  assert.equal(next.attempt, 2);
  assert.equal(next.lastHeartbeatAt, null);
  await beat(successor, b);
  assert.equal((await read(id)).status, "recent");
  assert.equal((await history(db, id))[0].last, switched[0].last);
  console.log("心跳 2.1 伪造时间与错误授权被拒绝，交接隔离新旧心跳");

  for (const transfer of [true, false]) {
    for (const beatFirst of [true, false]) {
      const target = await submit(), first = await claim(target, a);
      const send = () => beat(first, a, beatFirst ? 204 : 409);
      const change = () => transfer ? takeOver(target) : complete(first, a, alpha);
      const responses = await race(target, beatFirst ? [send, change] : [change, send]);
      const response = responses[beatFirst ? 1 : 0];
      const records = await history(db, target);
      assert.equal(records.length, transfer ? 2 : 1);
      assert.equal(records[0].last !== null, beatFirst);
      await beat(first, a, 409);
      assert.deepEqual(await history(db, target), records);
      const view = await read(target);
      assert.equal(view.lastHeartbeatAt, null);
      if (transfer) {
        assert.equal(view.status, "unobserved");
        assert.equal(view.attempt, 2);
        assert.equal(records[1].last, null);
        await beat(response, b);
        await complete(response, b, alpha);
      } else {
        assert.equal(view.status, "inactive");
        assert.deepEqual(await get(target), response);
        assert.deepEqual(await complete(first, a, alpha), response);
        assert.deepEqual(await history(db, target), records);
      }
      console.log("心跳 2.2", transfer ? "交接" : "发布", beatFirst ? "之前 204" : "之后 409");
    }
  }
  const prior = await read(id);
  return async () => {
    const restored = await read(id);
    assert.equal(restored.attempt, 2);
    assert.equal(restored.lastHeartbeatAt, prior.lastHeartbeatAt);
    await complete(successor, b, alpha);
    console.log("心跳 3.2 控制服务重启后原尝试最近联系时间不变，B 仍可发布");
  };
}
