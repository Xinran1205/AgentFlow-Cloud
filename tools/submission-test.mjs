import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";

const job = { agent: "fixed", version: "1", input: "生成 报告" };
const header = key => ({ "Idempotency-Key": key });
const total = async db => (await db.query("SELECT count(*)::int AS n FROM af_run")).rows[0].n;

// fetch 会合并同名头，改用原始 HTTP 头数组发送真正的重复头。
async function duplicateHeaders(port, client) {
  const body = JSON.stringify(job);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path: "/runs", method: "POST",
      headers: ["Host", "127.0.0.1", "Authorization", "Bearer " + client,
        "Content-Type", "application/json", "Content-Length", String(Buffer.byteLength(body)),
        "Idempotency-Key", "duplicate", "idempotency-key", "duplicate"],
      signal: AbortSignal.timeout(10000) }, res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end(body);
  });
}

export async function verifyRequests(db, { request, port, client, worker, get }) {
  const send = (key, body = job, status = 202) =>
    request("/runs", client, body, status, key === undefined ? {} : header(key));
  const before = await total(db);
  for (const invalid of ["", "x".repeat(129), "bad:key", "two keys", "a,b"]) {
    await send(invalid, job, 400);
  }
  assert.equal(await duplicateHeaders(port, client), 400);
  for (const token of [worker, randomUUID()]) {
    await request("/runs", token, job, 403, header("reuse"));
  }
  for (const invalid of [{ input: " " }, { version: 1 }, { agent: true }, { input: 12 },
    { input: "a\u0000b" }, { input: "\ud800" }, { version: "1\udc00" }]) {
    await send("reuse", { ...job, ...invalid }, 400);
  }
  await send("reuse", { ...job, caller_id: "other" }, 400);
  assert.equal(await total(db), before);
  const keys = ["reuse", "A", "a", "x".repeat(128), "abc.1_2-3", undefined, undefined];
  const ids = new Set();
  for (const key of keys) {
    const { id } = await send(key);
    ids.add(id);
    const stored = (await db.query(
      "SELECT caller_id, submission_key FROM af_run WHERE id=$1", [id])).rows;
    assert.deepEqual(stored, [{ caller_id: "local", submission_key: key ?? null }]);
  }
  assert.equal(ids.size, keys.length);
  assert.equal(await total(db), before + keys.length);
  console.log("提交键校验、认证、大小写、长度边界、重复头和无键兼容通过");

  // 丢弃首次响应，用独立观察连接取得断言所需的原编号。
  const count = await total(db);
  await send("lost");
  const original = (await db.query(
    "SELECT id FROM af_run WHERE submission_key='lost'")).rows[0];
  const recovered = await request("/runs", client,
    { input: job.input, version: job.version, agent: job.agent }, 202, { "idempotency-key": "lost" });
  assert.deepEqual(recovered, original);
  assert.equal((await get(recovered.id)).state, "waiting");
  for (const change of [{ agent: "other" }, { version: "2" }, { input: "生成  报告" }]) {
    await send("lost", { ...job, ...change }, 409);
    assert.deepEqual(await send("lost"), original);
  }
  assert.equal(await total(db), count + 1);
  const unicode = { ...job, input: "中文 👋 e\u0301" };
  const accepted = await send("unicode", unicode);
  assert.deepEqual(await send("unicode", unicode), accepted);
  await send("unicode", { ...job, input: "中文 👋 é" }, 409);
  assert.equal(await total(db), count + 2);
  console.log("丢弃响应后换序重发找回原编号，三类冲突均为 409，合法 Unicode 文本可重发");
}

export async function verifyLifecycle(db, { request, client, get, run, finish }) {
  const snapshots = [];
  const read = async id => {
    const { rows } = await db.query(`
      SELECT r.xmin::text AS revision, r.attempt,
        (SELECT count(*)::int FROM af_attempt WHERE run_id=r.id) AS attempts
      FROM af_run r WHERE r.id=$1`, [id]);
    assert.equal(rows[0].attempts, 1);
    return { stored: rows[0], visible: await get(id), count: await total(db) };
  };
  for (const state of ["running", "succeeded", "failed"]) {
    const retry = () => request("/runs", client, job, 202, header("state-" + state));
    const receipt = await retry();
    const grant = await run(receipt.id);
    if (state !== "running") await finish(grant, state);
    const before = await read(receipt.id);
    assert.equal(before.visible.state, state);
    assert.deepEqual(await retry(), receipt);
    assert.deepEqual(await read(receipt.id), before);
    snapshots.push({ retry, receipt, before });
  }
  const count = await total(db);
  return async () => {
    for (const { retry, receipt, before } of snapshots) {
      assert.deepEqual(await retry(), receipt);
      assert.deepEqual(await read(receipt.id), { ...before, count });
    }
    console.log("执行中、成功、失败及控制服务重启后重发，编号、行版本、尝试数和查询结果不变");
  };
}

// 只在测试会话持锁。观察到 Java 连接阻塞后才放行，不靠固定延时判断先后。
export async function verifyConcurrency(observer, lock, { until, port, client, get, peer }) {
  const before = await total(observer);
  const primary = { port, client };
  assert.notEqual(peer.port, port);
  const send = async (key, input, server = primary, signal = AbortSignal.timeout(12000)) => {
    const response = await fetch(`http://127.0.0.1:${server.port}/runs`, {
      method: "POST", body: JSON.stringify({ ...job, input }), signal,
      headers: { Authorization: "Bearer " + server.client, "Content-Type": "application/json", ...header(key) },
    });
    return { status: response.status, id: (await response.json()).id };
  };
  const stored = async key => (await observer.query(
    "SELECT id, input FROM af_run WHERE caller_id='local' AND submission_key=$1", [key])).rows;
  const blocked = count => until(async () => {
    const { rows } = await observer.query(`
      SELECT pid FROM pg_stat_activity WHERE datname=current_database()
        AND state='active' AND query LIKE '%INSERT INTO af_run%'
        AND $1 = ANY(pg_blocking_pids(pid))`, [lock.processID]);
    return rows.length === count;
  }, `未观察到 ${count} 个受阻的提交`);

  // 两个 JVM 使用同一逻辑身份但凭据不同，首个请求交给第二个 JVM。
  for (const inputs of [["甲", "甲", "甲", "甲"], ["甲", "乙"]]) {
    const key = randomUUID();
    const pending = [];
    await lock.query("BEGIN");
    try {
      await lock.query("LOCK TABLE af_run IN SHARE MODE");
      for (const [i, input] of inputs.entries()) {
        pending.push(send(key, input, i === 0 ? peer : primary).catch(e => e));
      }
      await blocked(inputs.length);
    } finally {
      await lock.query("ROLLBACK");
    }
    const replies = await Promise.all(pending);
    for (const r of replies) if (r instanceof Error) throw r;
    const rows = await stored(key);
    assert.equal(rows.length, 1);
    const [winner] = rows;
    assert.ok(inputs.includes(winner.input));
    for (const [i, input] of inputs.entries()) {
      const expected = input === winner.input ? { status: 202, id: winner.id } : { status: 409, id: undefined };
      assert.deepEqual(replies[i], expected);
      assert.deepEqual(await send(key, input, i === 0 ? primary : peer), expected);
    }
    assert.deepEqual(await stored(key), rows);
    console.log("双 JVM 并发提交：", inputs.length, "个受阻，放行后", replies.map(r => r.status), "一个编号");
  }

  // 保留一个未提交的同键写入，让应用真正等待唯一索引裁定。
  for (const commit of [true, false]) {
    const key = randomUUID(), firstId = randomUUID();
    const input = commit ? "甲" : "乙";
    let pending;
    await lock.query("BEGIN");
    try {
      await lock.query(`INSERT INTO af_run(id, caller_id, submission_key, agent, version, input)
        VALUES ($1, 'local', $2, 'fixed', '1', '甲')`, [firstId, key]);
      pending = send(key, input).catch(e => e);
      await blocked(1);
      assert.deepEqual(await stored(key), []);
      await lock.query(commit ? "COMMIT" : "ROLLBACK");
    } catch (error) {
      await lock.query("ROLLBACK");
      throw error;
    }
    const reply = await pending;
    if (reply instanceof Error) throw reply;
    assert.equal(reply.status, 202);
    assert.equal(reply.id === firstId, commit);
    assert.deepEqual(await stored(key), [{ id: reply.id, input }]);
    assert.equal((await get(reply.id)).state, "waiting");
    console.log(commit ? "前事务提交，等待方读回原编号" : "前事务回滚，等待方独立受理新编号");
  }

  // 在服务器已开始写入但尚未提交时主动断开客户端，确认真实重试路径。
  const key = randomUUID();
  const controller = new AbortController();
  await lock.query("BEGIN");
  try {
    await lock.query("LOCK TABLE af_run IN SHARE MODE");
    const pending = send(key, "断线", primary, controller.signal).catch(e => e);
    await blocked(1);
    controller.abort();
    assert.equal((await pending).name, "AbortError");
  } finally {
    controller.abort();
    await lock.query("ROLLBACK");
  }
  await until(async () => (await stored(key)).length === 1, "断线后未观察到服务提交");
  const [original] = await stored(key);
  assert.deepEqual(await send(key, "断线", peer), { status: 202, id: original.id });
  assert.deepEqual(await stored(key), [original]);
  assert.equal(await total(observer), before + 5);
  console.log("客户端在写入期间中止请求，重试可找回原任务。五组共五行");
}

// 在隔离 schema 中用旧版建表脚本预置已发布任务。另一个空 schema 走正常启动。
export async function verifyUpgrade(db, { start, stop, get, submit, pull }) {
  const old = await db.connect();
  await old.query("CREATE SCHEMA legacy");
  await old.query("SET search_path TO legacy");
  await old.query(await readFile("control/src/main/resources/schema.sql", "utf8"));
  const id = randomUUID(), publicationId = randomUUID();
  const result = { body: "旧报告", sources: ["旧来源"] };
  await old.query(`INSERT INTO af_run
      (id, agent, version, input, state, attempt, worker, publication_id, result)
      VALUES ($1, 'fixed', '1', '历史输入', 'succeeded', 1, 'A', $2, $3)`,
    [id, publicationId, result]);
  await old.query("INSERT INTO af_attempt(run_id, attempt, worker, grant_id) VALUES ($1,1,'A',$2)",
    [id, randomUUID()]);
  const historical = [randomUUID(), randomUUID()].sort();
  await old.query(`INSERT INTO af_run (id,agent,version,input)
    VALUES ($2,'fixed','1','旧二'),($1,'fixed','1','旧一')`, historical);
  const snapshot = async () => (await old.query(`
      SELECT to_jsonb(r) - 'submission_key' - 'caller_id' - 'accepted_at' AS run,
             to_jsonb(a) - 'last_heartbeat_at' - 'lease_seconds' - 'expires_at' AS attempt
      FROM af_run r JOIN af_attempt a ON r.id=a.run_id`)).rows;
  const original = await snapshot();
  assert.equal(original.length, 1);
  for (let i = 0; i < 2; i++) {
    const service = await start({ ...db, database: db.database + "?currentSchema=legacy" });
    try {
      assert.deepEqual(await snapshot(), original);
      assert.deepEqual((await old.query("SELECT last_heartbeat_at, lease_seconds, expires_at FROM af_attempt")).rows,
        [{ last_heartbeat_at: null, lease_seconds: null, expires_at: null }]);
      assert.deepEqual((await old.query("SELECT caller_id, submission_key, accepted_at FROM af_run")).rows,
        Array(3).fill({ caller_id: "local", submission_key: null, accepted_at: null }));
      assert.ok((await old.query("SELECT to_regclass('af_run_waiting_idx') AS idx")).rows[0].idx);
      if (i === 1) {
        const recent = await submit();
        assert.ok((await old.query("SELECT accepted_at FROM af_run WHERE id=$1", [recent])).rows[0].accepted_at);
        for (const expected of [...historical, recent]) assert.equal((await pull()).id, expected);
      }
      assert.deepEqual(await get(id), { id, agent: "fixed", version: "1", state: "succeeded",
        attempt: 1, worker: "A", publicationId, result, failure: null });
    } finally {
      await stop(service);
    }
  }
  console.log("升级与重复启动通过，历史 Run、Attempt、报告、来源和发布编号均保留");
}
