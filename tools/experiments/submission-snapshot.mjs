// 同一组并发写入，对照单条 SQL 回读与分两条 SQL 回读。
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { withPostgres } from "../temporary-postgres.mjs";

await withPostgres(async ({ connect }) => {
  const writer = await connect(), retry = await connect(), observer = await connect();
  await writer.query("CREATE TABLE sample (submission_key text UNIQUE, id int PRIMARY KEY)");
  const insert = `INSERT INTO sample VALUES ($1, $2)
    ON CONFLICT (submission_key) DO NOTHING RETURNING id`;
  const select = "SELECT id FROM sample WHERE submission_key=$1";
  const combined = `WITH inserted AS (${insert}) SELECT id FROM inserted UNION ALL ${select}`;
  const rounds = 5;
  for (let i = 0; i < rounds; i++) {
    for (const split of [false, true]) {
      const key = "trial-" + i;
      await writer.query("TRUNCATE sample");
      await writer.query("BEGIN");
      await retry.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      try {
        await writer.query(insert, [key, 17]);
        const pending = retry.query(split ? insert : combined, [key, 18]).catch(e => e);
        const deadline = performance.now() + 2500;
        while (true) {
          const { rows } = await observer.query(
            "SELECT $1 = ANY(pg_blocking_pids($2)) AS waiting", [writer.processID, retry.processID]);
          if (rows[0].waiting) break;
          assert.ok(performance.now() < deadline, "未观察到唯一键等待");
          await delay(10);
        }
        await writer.query("COMMIT");
        const result = await pending;
        if (result instanceof Error) throw result;
        assert.deepEqual(result.rows, []);
        const recovered = split ? await retry.query(select, [key]) : result;
        assert.deepEqual(recovered.rows, split ? [{ id: 17 }] : []);
        await retry.query("COMMIT");
        assert.deepEqual((await observer.query("SELECT id FROM sample")).rows, [{ id: 17 }]);
      } catch (error) {
        await Promise.allSettled([writer.query("ROLLBACK"), retry.query("ROLLBACK")]);
        throw error;
      }
    }
  }
  console.log(`同一语句回读 ${rounds} 次均为空，下一条语句回读 ${rounds} 次均得到 17，两组都只保存 17`);
});
