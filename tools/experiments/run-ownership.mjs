import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { withPostgres } from "../temporary-postgres.mjs";

// 弱对照分别去掉尝试号判断和终态判断。所有写入使用同一行。
const handoff = "UPDATE runs SET attempt=2 WHERE id=1 AND state='running' AND attempt=1";
const publish = (attempt, state, payload, guard = "both") => ({
  text: `UPDATE runs SET state=$1, payload=$2, publications=publications+1
         WHERE id=1 ${guard === "no-state" ? "" : "AND state='running'"}
                    ${guard === "no-attempt" ? "" : "AND attempt=$3"}`,
  values: guard === "no-attempt" ? [state, payload] : [state, payload, attempt],
});
const a = { report: "甲", source: "source-A" };
const b = { report: "乙", source: "source-B" };
const error = { reason: "invalid_output" };
const reset = db => db.query("UPDATE runs SET attempt=1, state='running', payload=NULL, publications=0");
async function expect(db, attempt, state, payload, publications) {
  const { rows } = await db.query("SELECT * FROM runs WHERE id=1");
  assert.deepEqual(rows, [{ id: 1, attempt, state, payload, publications }]);
}

// 先观察到第二个会话确实被第一个阻塞，再放行。不能用固定延时猜执行顺序。
async function race(first, second, observer, leading, waiting, affected, finish = "COMMIT") {
  await first.query("BEGIN");
  assert.equal((await first.query(leading)).rowCount, 1);
  const pending = second.query(waiting).catch(e => e);
  const deadline = performance.now() + 2500;
  while (true) {
    const { rows } = await observer.query("SELECT $1 = ANY(pg_blocking_pids($2)) AS waiting",
      [first.processID, second.processID]);
    if (rows[0].waiting) break;
    assert.ok(performance.now() < deadline, "未观察到锁竞争");
    await delay(5);
  }
  await expect(observer, 1, "running", null, 0);
  await first.query(finish);
  const result = await pending;
  if (result instanceof Error) throw result;
  assert.equal(result.rowCount, affected);
}

async function verify({ connect }) {
  const first = await connect(), second = await connect(), observer = await connect();
  console.log((await observer.query("SELECT version(), current_setting('transaction_isolation') AS isolation")).rows[0]);
  await observer.query(`CREATE TABLE runs (
    id int PRIMARY KEY, attempt int, state text, payload jsonb, publications int
  ); INSERT INTO runs VALUES (1, 1, 'running', NULL, 0)`);

  await race(first, second, observer, handoff, publish(1, "success", a, "no-attempt"), 1);
  await expect(observer, 2, "success", a, 1);
  console.log("对照一复现：漏检尝试号，B 接手后 A 的结果仍被写入");
  await reset(observer);
  await race(first, second, observer, publish(1, "failed", error), publish(1, "success", a, "no-state"), 1);
  await expect(observer, 1, "success", a, 2);
  console.log("对照二复现：漏检终态，迟到成功覆盖了最终失败");

  const rounds = 10;
  for (let i = 0; i < rounds; i++) {
    await reset(observer);
    await race(first, second, observer, handoff, publish(1, "success", a), 0);
    await expect(observer, 2, "running", null, 0);
    assert.equal((await second.query(publish(2, "success", b))).rowCount, 1);
    for (const replay of [publish(2, "success", b), publish(1, "failed", error),
      publish(2, "success", { ...b, source: "changed" })]) {
      assert.equal((await first.query(replay)).rowCount, 0);
      await expect(observer, 2, "success", b, 1);
    }
    await reset(observer);
    await race(first, second, observer, publish(1, "success", a), handoff, 0);
    await expect(observer, 1, "success", a, 1);
    await reset(observer);
    await race(first, second, observer, publish(1, "failed", error), publish(1, "success", a), 0);
    await expect(observer, 1, "failed", error, 1);
    // 只模拟交接竞争，假定 A 仍在有效期内，也未单独撤销其授权。
    await reset(observer);
    await race(first, second, observer, handoff, publish(1, "success", a), 1, "ROLLBACK");
    await expect(observer, 1, "success", a, 1);
  }
  console.log(`通过 ${rounds * 4} 次受控竞争、${rounds * 3} 次重放检查`);
}

await withPostgres(verify);
