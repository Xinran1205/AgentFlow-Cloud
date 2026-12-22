import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { withIsolatedSuite } from "./temporary-postgres.mjs";
import { verifyPermissions, verifyQueue } from "./dispatch-test.mjs";
import { verifyLeases } from "./lease-test.mjs";
import { verifyPolling } from "./polling-test.mjs";
import { verifyRead, verifyWrites } from "./heartbeat-test.mjs";
import { verifyConcurrency, verifyLifecycle, verifyRequests, verifyUpgrade } from "./submission-test.mjs";

const key = () => randomBytes(32).toString("hex");
const client = key(), a = key(), b = key(), handoff = key();
let port;
// 测试子进程只继承执行工具需要的路径，避免外部配置替换临时数据源。
const runtime = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|USERPROFILE|JAVA_HOME|HOME|LANG)$/i.test(name)));

async function until(predicate, message, timeout = 6000) {
  const deadline = performance.now() + timeout;
  while (!(await predicate())) {
    assert.ok(performance.now() < deadline, message);
    await delay(20);
  }
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill();
  await exited;
}

async function launch(db, clientKey, poolSize, workerBVersion = "1", windowSeconds, leaseSeconds) {
  const child = spawn("java", ["-jar", "control/target/control.jar", "--server.port=0",
    "--spring.config.location=classpath:/application.properties",
    "--spring.datasource.hikari.maximum-pool-size=" + poolSize], {
    windowsHide: true, timeout: 150000,
    env: { ...runtime, AF_DB_URL: `jdbc:postgresql://${db.host}:${db.port}/${db.database}`,
      AF_DB_USER: db.user, AF_DB_PASSWORD: db.password, AF_CLIENT_KEY: clientKey,
      AF_WORKER_A_KEY: a, AF_WORKER_B_KEY: b, AF_HANDOFF_KEY: handoff,
      AF_WORKER_B_VERSION: workerBVersion,
      ...(leaseSeconds === undefined ? {} : { AF_ATTEMPT_LEASE_SECONDS: String(leaseSeconds) }),
      ...(windowSeconds ? { AF_HEARTBEAT_WINDOW_SECONDS: String(windowSeconds) } : {}) },
  });
  let logs = "";
  child.stdout.on("data", data => logs += data);
  child.stderr.on("data", data => logs += data);
  try {
    await until(() => {
      if (child.exitCode !== null) throw new Error("Java 提前退出");
      return logs.includes("Started Control in");
    }, "服务启动超时", 45000);
    return { child, port: Number(logs.match(/Tomcat started on port (\d+)/)[1]) };
  } catch (error) {
    await stop(child);
    console.error(logs);
    throw error;
  }
}

async function start(db, workerBVersion, windowSeconds, leaseSeconds) {
  const server = await launch(db, client, 4, workerBVersion, windowSeconds, leaseSeconds);
  port = server.port;
  return server.child;
}

async function request(path, token, body, status = 200, headers = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json",
      Connection: "close", ...headers },
    body: JSON.stringify(body), signal: AbortSignal.timeout(12000),
  });
  const data = response.status === 204 ? await response.text() : await response.json();
  if (response.status === 204) assert.equal(data, "");
  if (Array.isArray(status)) {
    assert.ok(status.includes(response.status), path + " HTTP " + response.status);
    return { status: response.status, data };
  }
  assert.equal(response.status, status, path + " HTTP " + response.status);
  return data;
}

const submit = async () => (await request("/runs", client,
  { agent: "fixed", version: "1", input: "示例" }, 202)).id;
const get = id => request("/runs/" + id, client);
const read = id => request(`/runs/${id}/heartbeat`, client);

async function withWorker(id, after, exercise) {
  const worker = spawn("python", ["worker/fixed_worker.py", id, "--port", String(port),
    "--pause", "--after", String(after)], { windowsHide: true, timeout: 25000,
    env: { ...runtime, PYTHONUTF8: "1", AF_WORKER_KEY: after ? b : a,
      ...(after ? { AF_HANDOFF_KEY: handoff } : {}) } });
  let output = "";
  let errors = "";
  const exited = once(worker, "close");
  worker.stdout.on("data", chunk => output += chunk);
  worker.stderr.on("data", chunk => errors += chunk);
  try {
    await until(() => {
      if (worker.exitCode !== null) throw new Error(errors);
      return output.includes(`execute ${id} ${after + 1}`);
    }, "Worker 未进入执行入口");
    await exercise(async (conflict = false) => {
      worker.stdin.end("\n");
      assert.equal((await exited)[0], conflict ? 1 : 0, errors);
      if (conflict) assert.match(errors, /HTTP 409/);
      assert.equal(output.match(/execute /g)?.length, 1);
    });
  } finally {
    await stop(worker);
  }
}

async function dualWorker() {
  const id = await submit();
  await withWorker(id, 0, async finishA => {
    await withWorker(id, 1, async finishB => {
      await finishA(true);
      const running = await get(id);
      assert.equal(running.state, "running");
      assert.equal(running.worker, "B");
      assert.equal(running.result, null);
      await finishB();
      const final = await get(id);
      assert.equal(final.state, "succeeded");
      assert.deepEqual(final.result, { body: "报告乙", sources: ["fixture-2"] });
    });
  });
  console.log("两个 Python 进程：A 迟报被拒绝，仅取回 B 的报告乙和来源");
}

async function reconnect(db) {
  const one = await submit(), two = await submit();
  assert.notEqual(one, two);
  assert.equal((await get(one)).state, "waiting");
  await request("/runs/" + one, a, undefined, 403);
  await withWorker(one, 0, async finish => {
    const counts = async () => (await db.query(
      "SELECT run_id, count(*)::int AS n FROM af_attempt WHERE run_id IN ($1,$2) GROUP BY run_id",
      [one, two])).rows;
    const expected = [{ run_id: one, n: 1 }];
    assert.deepEqual(await counts(), expected);
    for (const id of [one, two, one, two, one]) {
      const run = await get(id);
      assert.equal(run.id, id);
      assert.equal(run.state, id === one ? "running" : "waiting");
      assert.equal(run.attempt, id === one ? 1 : 0);
      assert.equal(run.result, null);
    }
    assert.deepEqual(await counts(), expected);
    await finish();
    assert.deepEqual((await get(one)).result, { body: "报告甲", sources: ["fixture-1"] });
    assert.equal((await get(two)).state, "waiting");
    console.log("1.1 / 1.2 两个独立编号，交替重连，执行次数 1 和 0，取回报告甲");
  });
  return one;
}

const claim = (id, token, expectedAttempt = 0, status = 200, extra = {}) =>
  request(`/worker/runs/${id}/claim`, token, { expectedAttempt }, status, extra);
const takeOver = (id, status = 200) => claim(id, b, 1, status, { "X-Handoff-Key": handoff });
const complete = ({ id, attempt, grantId }, token, outcome, status = 200) =>
  request(`/worker/runs/${id}/complete`, token, { attempt, grantId, ...outcome }, status);
const alpha = { result: { body: "报告甲", sources: ["来源甲"] } };
const beta = { result: { body: "报告乙", sources: ["来源乙"] } };
const failed = { failure: "输出缺少来源" };

async function ownership() {
  const id = await submit(), first = await claim(id, a);
  await claim(id, b, 0, 409);
  await claim(id, b, 1, 403);
  await complete(first, b, alpha, 403);
  const other = await submit();
  await claim(other, a);
  await complete({ ...first, id: other }, a, alpha, 403);
  const second = await takeOver(id);
  await takeOver(id, 409);
  await complete(first, a, alpha, 409);
  const running = await get(id);
  assert.deepEqual(running, { id, agent: "fixed", version: "1", state: "running",
    attempt: 2, worker: "B", publicationId: null, result: null, failure: null });
  assert.equal(second.attempt, 2);
  assert.notEqual(second.grantId, first.grantId);
  console.log("2.1 交接后拒绝原尝试、冒用身份、跨任务上报和重复交接");
}

// 测试连接锁住同一 Run，按顺序发起两个真实 HTTP 写请求。
// 从独立连接观测两个数据库会话都已被阻塞，再释放测试锁。
async function queueWrites(lock, observer, id, order, beforeRelease) {
  const pending = [];
  await lock.query("BEGIN");
  try {
    await lock.query("SELECT id FROM af_run WHERE id=$1 FOR UPDATE", [id]);
    for (const operation of order) {
      pending.push(operation().catch(error => error));
      await until(async () => {
        const { rows } = await observer.query(`
          SELECT pid FROM pg_stat_activity WHERE datname=current_database()
            AND state='active' AND query LIKE '%af_run%'
            AND cardinality(pg_blocking_pids(pid)) > 0`);
        return rows.length === pending.length;
      }, "未观察到事务按预期排队");
    }
    if (beforeRelease) await beforeRelease();
    else assert.equal((await get(id)).attempt, 1);
  } finally {
    await lock.query("ROLLBACK");
  }
  const results = await Promise.all(pending);
  for (const result of results) if (result instanceof Error) throw result;
  return results;
}

async function compete(lock, observer, handoffFirst) {
  const id = await submit(), first = await claim(id, a);
  const publish = () => complete(first, a, alpha, handoffFirst ? 409 : 200);
  const transfer = () => takeOver(id, handoffFirst ? 200 : 409);
  const results = await queueWrites(lock, observer, id, handoffFirst ? [transfer, publish] : [publish, transfer]);
  const run = await get(id);
  assert.equal(run.id, id);
  if (handoffFirst) {
    assert.equal(run.state, "running");
    assert.equal(run.worker, "B");
    assert.equal(run.attempt, 2);
    assert.equal(run.publicationId, null);
    assert.equal(run.result, null);
    await complete(results[0], b, beta);
    assert.deepEqual((await get(id)).result, beta.result);
  } else {
    assert.equal(run.state, "succeeded");
    assert.equal(run.worker, "A");
    assert.equal(run.attempt, 1);
    assert.deepEqual(run.result, alpha.result);
    assert.deepEqual(run, results[0]);
  }
  console.log("2.2", handoffFirst ? "交接先于提交" : "提交先于交接", run.worker, run.state);
}

async function conclusions(db) {
  const id = await submit(), first = await claim(id, a);
  const second = await takeOver(id);
  await complete(second, b, { ...beta, ...failed }, 400);
  await complete(second, b, { failure: " " }, 400);
  assert.equal((await get(id)).state, "running");

  // 丢弃首次响应，模拟上报方没有收到确认。只能通过原查询入口恢复收据。
  await complete(second, b, beta);
  const success = await get(id);
  assert.equal(success.state, "succeeded");
  assert.equal(success.attempt, 2);
  assert.ok(success.publicationId);
  assert.deepEqual(success.result, beta.result);
  assert.equal(success.failure, null);

  // 除了检查返回内容，也检查 PostgreSQL 行版本，防止重放再次写入相同结果。
  const revision = async runId => (await db.query(
    "SELECT xmin::text AS rev FROM af_run WHERE id=$1", [runId])).rows[0].rev;
  const published = await revision(id);
  assert.deepEqual(await complete(second, b, beta), success);
  assert.deepEqual(await get(id), success);
  await complete(first, a, failed, 409);
  assert.deepEqual(await get(id), success);
  await complete(second, b, { result: { ...beta.result, sources: ["其他来源"] } }, 409);
  assert.deepEqual(await get(id), success);
  await complete(second, b, alpha, 409);
  assert.deepEqual(await get(id), success);
  assert.equal(await revision(id), published);

  const failureId = await submit(), grant = await claim(failureId, a);
  const receipt = await complete(grant, a, failed);
  const rejected = await get(failureId);
  assert.deepEqual(rejected, receipt);
  assert.equal(rejected.state, "failed");
  assert.equal(rejected.failure, failed.failure);
  assert.equal(rejected.result, null);
  assert.ok(rejected.publicationId);
  const terminal = await revision(failureId);
  assert.deepEqual(await complete(grant, a, failed), receipt);
  await complete(grant, a, alpha, 409);
  await complete(grant, a, { failure: "其他错误" }, 409);
  assert.deepEqual(await get(failureId), rejected);
  assert.equal(await revision(failureId), terminal);
  console.log("3.1 / 3.2 成功、失败、原收据重发、旧尝试迟报、冲突内容，终态行版本不变");
}

await withIsolatedSuite(new URL(import.meta.url), async db => {
  await verifyUpgrade(db, { start, stop, get, submit, pull: () => request("/worker/claim", a, {}) });
  const observer = await db.connect();
  const lock = await db.connect();
  await observer.query("CREATE SCHEMA leases");
  for (const conn of [observer, lock]) await conn.query("SET search_path TO leases");
  await verifyLeases(observer, {
    start: seconds => start({ ...db, database: db.database + "?currentSchema=leases" }, "1", 2, seconds),
    stop, request, submit, claim, get, read, complete, takeOver, client, a, b, alpha, failed, until,
    runtime, port: () => port,
    race: (...args) => queueWrites(lock, observer, ...args),
  });
  for (const conn of [observer, lock]) await conn.query("RESET search_path");
  await observer.query("CREATE SCHEMA permissions");
  await observer.query("SET search_path TO permissions");
  const restricted = await start({ ...db, database: db.database + "?currentSchema=permissions" }, "2");
  try {
    await verifyPermissions(observer, { request, client, a, b, handoff, get, complete });
  } finally {
    await stop(restricted);
    await observer.query("RESET search_path");
  }
  await observer.query("CREATE SCHEMA polling");
  await observer.query("SET search_path TO polling");
  const polling = await start({ ...db, database: db.database + "?currentSchema=polling" }, "1", 2);
  try {
    await verifyPolling(observer, { port, runtime, until, stop, submit, request, get, read,
      a, b, client, takeOver, complete });
  } finally {
    await stop(polling);
    await observer.query("RESET search_path");
  }
  let service = await start(db);
  try {
    await verifyRead(observer, { submit, claim, get, complete, request, read, client, a, alpha, failed });
    const checkHeartbeatRestart = await verifyWrites(observer, {
      submit, claim, get, complete, request, read, client, a, b, alpha, takeOver,
      race: (id, order) => queueWrites(lock, observer, id, order),
    });
    await verifyQueue(observer, lock, { request, client, a, b, get, complete, until, submit });
    await verifyRequests(observer, { request, port, client, worker: a, get });
    const id = await reconnect(observer);
    const published = await get(id);
    const afterRestart = await verifyLifecycle(observer, {
      request, client, get, run: id => claim(id, a),
      finish: (grant, state) => complete(grant, a, state === "succeeded" ? alpha : failed),
    });
    await stop(service);
    service = await start(db);
    await checkHeartbeatRestart();
    await afterRestart();
    assert.deepEqual(await get(id), published);
    console.log("控制服务重启后，原编号和完整收据不变");
    await ownership();
    await dualWorker();
    const rotated = key();
    const peer = await launch(db, rotated, 1);
    try {
      await verifyConcurrency(observer, lock, { until, port, client, get,
        peer: { port: peer.port, client: rotated } });
    } finally {
      await stop(peer.child);
    }
    await compete(lock, observer, true);
    await compete(lock, observer, false);
    await conclusions(observer);
  } finally {
    await stop(service);
  }
});
