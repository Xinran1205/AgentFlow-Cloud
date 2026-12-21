# 同键冲突后，能在同一条语句中找回原编号吗？

2026-12-21 · 本机已执行。保留 [RunStore.create](../../control/src/main/java/cloud/agentflow/RunStore.java) 的两条语句。受控并发中，两种做法都只保存一行，但只有使用下一条语句的新快照才稳定取回已有编号。

## 假设和对照

假设首次事务在重试语句开始后才提交。此时唯一索引能阻止重复插入，但普通查询使用的语句快照可能看不到这次提交。[PostgreSQL 17 隔离级别](https://www.postgresql.org/docs/17/transaction-iso.html)说明了这种并发行为。

固定键、候选编号、索引、隔离级别和事务顺序。唯一改变的是回读所在的语句。对照组把插入与按键查询合并为一条 SQL。

```sql
WITH inserted AS (
    INSERT INTO sample VALUES ($1, $2)
    ON CONFLICT (submission_key) DO NOTHING RETURNING id
)
SELECT id FROM inserted
UNION ALL
SELECT id FROM sample WHERE submission_key = $1;
```

实验组先执行相同插入，返回零行时在同一 Read Committed 事务中另发 SELECT。若实验组读不到 17，或任一组出现第二行，测试立即失败。

## 重现与观测

按[本机指南](../run-tracking.md#一键验收)安装隔离测试依赖后运行 `node tools/experiments/submission-snapshot.mjs`。脚本只在临时实例内创建简化表，退出时停止实例并清理。

- Windows x64、PostgreSQL 17.12、Node.js 24.15.0，三个连接，固定合成输入。每组五次，无预热或随机采样。
- 连接一插入 17，暂不提交。连接二用同键尝试插入 18。第三个连接通过 `pg_blocking_pids` 确认连接二在等待连接一，再让连接一提交。等待超过 2.5 秒或断言不符即停止。
- 主指标是重试时拿到原编号的次数，另查最终持久化内容。分母只含上述受控提交顺序。

| 条件 | 取回 17 | 最终仅保存 17 | 未完成 |
| --- | --- | --- | --- |
| 一条语句插入和回读 | 0/5 | 5/5 | 0 |
| 两条语句分开执行 | 5/5 | 5/5 | 0 |

这解释了为什么要单独检查返回编号。分开执行在冲突时多一次数据库往返。实验没有比较性能，也不能估算生产出错概率。实际 HTTP 入口、客户端中止和前事务回滚另见[幂等受理实测](../run-tracking.md#幂等受理实测)。
