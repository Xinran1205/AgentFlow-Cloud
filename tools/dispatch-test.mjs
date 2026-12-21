import assert from "node:assert/strict";

async function attempts(db, id) {
  const { rows } = await db.query(
    "SELECT attempt, worker FROM af_attempt WHERE run_id=$1 ORDER BY attempt", [id]);
  return rows;
}

export async function verifyQueue(db, lock, { request, client, a, b, get, complete, until, submit }) {
  const pull = (token = a, status = 200) => request("/worker/claim", token, {}, status);
  async function finish(id, grant, token) {
    const worker = token === a ? "A" : "B";
    assert.equal(grant.id, id);
    assert.equal(grant.attempt, 1);
    assert.equal(grant.agent, "fixed");
    assert.equal(grant.version, "1");
    assert.equal(grant.input, "示例");
    assert.ok(grant.grantId);
    assert.deepEqual(await attempts(db, id), [{ attempt: 1, worker }]);
    const result = { body: "完成", sources: [worker] };
    await complete(grant, token, { result });
    const final = await get(id);
    assert.equal(final.state, "succeeded");
    assert.equal(final.worker, worker);
    assert.equal(final.attempt, 1);
    assert.deepEqual(final.result, result);
  }

  await pull(a, 204);
  const incompatible = (await request("/runs", client,
    { agent: "fixed", version: "2", input: "不可见" }, 202)).id;
  const before = await get(incompatible);
  await request("/worker/claim", a, { version: "2" }, 400);
  await request("/worker/claim", a, {}, 204, { "X-Version": "2" });
  const id = await submit();
  await pull(client, 403);
  assert.deepEqual(await attempts(db, id), []);
  const grant = await pull();
  await pull(b, 204);
  await finish(id, grant, a);
  await pull(b, 204);
  console.log("领取 2.1 空队列、错版队首、执行中与终态跳过，核对 200 与空体 204");

  // 表锁只用于制造同时在途的请求。释放前由第三方连接确认两次 SQL 都已到达。
  for (const manual of [false, true]) {
    const target = await submit();
    const pending = [];
    await lock.query("BEGIN");
    try {
      await lock.query("LOCK TABLE af_run IN EXCLUSIVE MODE");
      const start = promise => pending.push(promise.catch(error => error));
      start(pull(a, [200, 204]));
      start(manual ? request(`/worker/runs/${target}/claim`, b, { expectedAttempt: 0 }, [200, 409])
                   : pull(b, [200, 204]));
      await until(async () => (await db.query(`
        SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND state='active' AND $1=ANY(pg_blocking_pids(pid))`, [lock.processID])).rowCount === 2,
        "两个领取事务未同时到达数据库");
    } finally {
      await lock.query("ROLLBACK");
    }
    const responses = await Promise.all(pending);
    for (const response of responses) if (response instanceof Error) throw response;
    const statuses = responses.map(r => r.status);
    const winner = statuses.indexOf(200);
    assert.ok(winner >= 0);
    assert.equal(statuses[1 - winner], manual && winner === 0 ? 409 : 204);
    await finish(target, responses[winner].data, [a, b][winner]);
    console.log("领取 2.2 两个事务同时在途", manual ? "自动与按编号" : "自动与自动", statuses);
  }

  const first = await submit(), second = await submit();
  await lock.query("BEGIN");
  try {
    const row = await lock.query(`SELECT id FROM af_run WHERE id IN ($1,$2)
      ORDER BY accepted_at,id LIMIT 1 FOR UPDATE`, [first, second]);
    assert.equal(row.rows[0].id, first);
    await finish(second, await pull(b), b);
    await pull(a, 204);
    assert.deepEqual(await attempts(db, first), []);
  } finally {
    await lock.query("ROLLBACK");
  }
  await finish(first, await pull(), a);
  // 在临时库里令授权的第二次写入失败，验证第一次写入也会回滚。
  const rejected = await submit();
  await db.query("ALTER TABLE af_attempt ADD CONSTRAINT reject_test_insert CHECK (false) NOT VALID");
  try {
    const error = await pull(a, 500);
    assert.doesNotMatch(JSON.stringify(error), /示例|grantId|input/);
    const run = await get(rejected);
    assert.equal(run.state, "waiting");
    assert.equal(run.attempt, 0);
    assert.equal(run.worker, null);
    assert.deepEqual(await attempts(db, rejected), []);
  } finally {
    await db.query("ALTER TABLE af_attempt DROP CONSTRAINT reject_test_insert");
  }
  await finish(rejected, await pull(b), b);
  console.log("登记尝试失败，Run 更新同步回滚，移除测试约束后可正常领取");
  assert.deepEqual(await get(incompatible), before);
  assert.deepEqual(await attempts(db, incompatible), []);
  console.log("领取 2.2 先处理未锁定的第二项，解锁后首项可领，错版任务始终零尝试");
}

export async function verifyPermissions(db, { request, client, a, b, handoff, get, complete }) {
  // 该实例上只有 A 允许 fixed/1，B 允许 fixed/2。
  const create = async (agent, version) => (await request("/runs", client,
    { agent, version, input: "仅授权后可读" }, 202)).id;
  const claim = (id, token, expectedAttempt, status, body = {}, headers = {}) =>
    request(`/worker/runs/${id}/claim`, token, { expectedAttempt, ...body }, status, headers);

  for (const [agent, version] of [["fixed", "2"], ["other", "1"], ["fixed", "01"], ["Fixed", "1"]]) {
    const id = await create(agent, version);
    const before = await get(id);
    await claim(id, client, 0, 403);
    await claim(id, a, 0, 400, { agent, version });
    const denied = await claim(id, a, 0, 409, {}, { "X-Agent": agent, "X-Version": version });
    assert.doesNotMatch(JSON.stringify(denied), /仅授权后可读|grantId|input/);
    assert.deepEqual(await get(id), before);
    assert.equal(before.attempt, 0);
    assert.equal(before.state, "waiting");
    assert.equal(before.failure, null);
    assert.deepEqual(await attempts(db, id), []);
    if (agent === "fixed" && version === "2") {
      assert.equal((await claim(id, b, 0, 200)).version, "2");
    }
  }

  const id = await create("fixed", "1");
  const first = await claim(id, a, 0, 200);
  await request("/worker/claim", a, {}, 204);
  const denied = await claim(id, b, 1, 409, {}, { "X-Handoff-Key": handoff });
  assert.doesNotMatch(JSON.stringify(denied), /仅授权后可读|grantId|input/);
  assert.deepEqual(await attempts(db, id), [{ attempt: 1, worker: "A" }]);
  const outcome = { result: { body: "原执行者完成", sources: ["A"] } };
  await complete(first, a, outcome);
  assert.deepEqual((await get(id)).result, outcome.result);
  console.log("1.1 / 1.2 身份、伪造声明、名称与版本错配均未越权，拒绝交接后 A 仍能提交");
}
