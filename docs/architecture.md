# 技术架构与状态归属

**已确认的选型**。Java 21 与 Spring Boot 模块化单体管理任务，Python Worker 独立执行，使用 HTTP / JSON 和 PostgreSQL。[本机样例](run-tracking.md)直接启动进程和临时数据库。下图与接口草案描述目标架构，[场景矩阵](mvp.md)标明各项实现进度。

## 组件边界

```mermaid
flowchart LR
    Call["Python SDK / HTTP"] --> API["Java 21 · Spring Boot 控制服务"]
    Web["同源只读控制台"] --> API
    API --> PG[("PostgreSQL 17<br/>Run · Attempt · Event · 结果")]
    A["Python Worker A"] -->|领取 / 续约 / 上报| API
    B["Python Worker B"] -->|领取 / 续约 / 上报| API
    A --> Model["已有 Agent 的工具和模型<br/>验收时用本地模拟"]
    B --> Model
```

| 选择 | 适合首版的理由 | 代价和替换条件 |
| --- | --- | --- |
| Java 21、Maven、Spring Boot 模块化单体 | [Spring MVC](https://docs.spring.io/spring-boot/reference/web/servlet.html) 提供 HTTP 接口，[Spring JDBC](https://docs.spring.io/spring-framework/reference/data-access/jdbc/core.html) 显式表达领取和条件更新，用[事务](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative/annotations.html)保护状态切换 | 多维护一套构建与接口契约，换来开发者可独立排查的 Java 核心。运行版本与依赖见 [pom.xml](../control/pom.xml) |
| PostgreSQL，建议 17，单主库短事务 | 任务、领取、切换与小结果共享提交边界，无需消息代理与数据库双写 | 需维护租约扫描、索引和回收。观察锁等待、空轮询及最老待领取年龄。需要工作流重放时先比较 Temporal，不自行扩展成编排引擎 |
| 两个常驻 Python Worker，各一槽，长任务独立子进程 | 同一镜像可启动两份。父进程负责心跳和观察子进程，控制服务不加载 Agent 代码 | 子进程仅隔离退出和阻塞，不是安全沙箱。若已有 Agent 是远程黑盒，须先约定重发语义 |
| 同源 HTML、少量浏览器脚本、轮询 | 列表与详情复用 HTTP 查询，服务不依赖页面或 Node 构建 | 无实时逐字流。出现大量长连接或复杂交互需求再评估推送和独立前端 |
| Docker Compose，本地持久卷 | 数据库健康后再接入服务，两个 Worker 只走内部 API | 无跨主机高可用。多进程可验证协议，不能证明生产容灾 |

- **联调先行**。双方共用一份 HTTP 契约和固定样例，约定 ID 字符串、UTC 时间、可选字段与稳定错误码。先让 Python 回传固定结果，验证同一任务的重复上报和失效拒绝。再换成 Agent。用 Run ID 和尝试号关联两边日志。
- **Spring Cloud 按需**。目前 Worker 只需找到一个固定的服务入口，心跳与尝试授权仍由业务协议处理。以后出现多个独立服务、动态发现、配置或网关需求再选择对应的 [Spring Cloud 组件](https://spring.io/projects/spring-cloud/)。不预先拆分服务。

## 状态模型与接口草案

**一个 Run 对应一次受理，一次 Attempt 对应一次执行权授予。** Worker 可重复领取不同任务。框架会话、检查点、单次工具或模型请求均不可代替 Run ID。一个 Run 可产生多次模型请求。控制服务是运行库唯一写入者。

| 操作者 | 入口建议 | 关键约束 |
| --- | --- | --- |
| 调用方 | `POST /runs`，携带 Agent 名称、版本、输入，可选提交键 | [本机接口](run-tracking.md#提交响应丢失时找回编号)按调用方和键唯一，比较解析后的三个字符串，重复同内容返回 202 与原编号，内容冲突返回 409。无键按次创建。将来增加容量限制时先处理已有提交 |
| 调用方和控制台 | `GET /runs`、`GET /runs/{id}`、`GET /runs/{id}/result` | 列表分页，详情只读。按调用者鉴权。详情带当前尝试、事件、证据时间与发布版本。未交付时不返回成功产物，未确认的原始返回有明确标志 |
| 可信 Worker | [自动领取](worker-dispatch.md)、按编号领取或交接、提交结论 | 服务端按身份和名称、版本匹配。授权返回编号、尝试号、凭据、名称、版本和输入。限时授权可续约，任务总截止时间和事件仍待实现 |

- **Run** 保存调用者、提交键、版本化输入、接受与截止时间、状态、当前尝试号、结果类型、获选尝试号和失败原因。初始为排队，领取后执行中，最终为已结束或失败。已结束再区分确认交付和未确认。内容核验独立保存。
- **Attempt** 保存所属 Run、尝试号、执行者、心跳、租约、起止时间和结束原因。每次领取一条，失效记录保留。Worker 在线信息可过期，不能反推历史执行者。
- **Event** 记录尝试、事件编号、服务接收顺序、可选调用 ID、阶段、调用方测量的持续时间、状态和脱敏错误码。不同并行调用的耗时不能直接相加。过期尝试的审计与当前进度分开。阶段上报失败不阻止提交，缺口标未知。
- **Result** 每个 Run 至多一个已发布的小结果，与结论同一事务提交。正文和来源作为一份不可变负载，先限制序列化大小，超限明确失败。将来分离大文件时按尝试存不可变对象，只发布校验过的引用。

## 一致性与故障

### 当前样例

控制服务以数据库提交为生效点。变更同一 Run 的执行权或终态时使用行锁或条件更新，核对状态和授权。短事务内不等待模型。设计依据见 [PostgreSQL 条件更新](https://www.postgresql.org/docs/17/transaction-iso.html)和[队列表行锁](https://www.postgresql.org/docs/17/sql-select.html)，并发对照见[单行竞争实验](experiments/2026-12-20-run-ownership.md)。

- [自动领取](../control/src/main/java/cloud/agentflow/RunStore.java)优先选择最早受理的兼容任务。`FOR UPDATE SKIP LOCKED` 跳过被锁住的行，因此不保证严格先来先服务。登记 Attempt 和授予执行权在同一事务内完成。
- [心跳](attempt-heartbeats.md)由独立线程发送，只说明最近联系。查询用同一条 SQL 关联当前尝试与数据库时间。心跳过时不影响仍有效的尝试提交。
- [显式交接与终态](run-tracking.md#执行权和终态)按提交顺序裁定。A 已发布时 B 不能接手。B 先接手则 A 的迟报无效。已发布的原内容重发可取回原收据。
- [执行租约](attempt-leases.md)为新授权增加可选期限，独立续约。有限授权在锁定 Run 后按数据库时间裁定，过期后即使 B 尚未接手，A 也不能首次发布。已发布结果仍可按原授权重放。过期本身不触发重派。

### 后续设计，仍需评审

- **恢复**。父进程仅在子进程存活且未超时时续约。无法确认授权时停止新调用并尽力终止本地工作。数据库不可用时停止受理和领取，恢复后先查原提交。扫描器和领取请求可在事务中按重跑许可和预算决定重新排队或终结。控制服务重启后继续扫描，超过总期限的任务即使无人领取也应可查失败。
- **检查点**。首版从头重算。将来续跑需验证代码兼容性，从已确认的快照派生独立状态，防止旧进程污染共享检查点。
- **外部操作**。失联后两个进程仍可能同时消耗资源。唯一发布无法撤回已扣费的推理、已发邮件或外部写入。业务方需按操作标识查询或去重，缺少保障的高风险操作禁止自动重跑。

## 本机验证参数

当前观察间隔和窗口见[心跳指南](attempt-heartbeats.md#业务查询)。[租期](attempt-leases.md#配置与升级)单独配置，默认关闭。

**后续容量与重派实验建议**。两个单槽 Worker，最多 20 个未结束 Run。每 2 秒检查一次，整项自受理起 10 分钟截止。只读示例最多 2 次尝试，其余默认 1 次。仅失联或明确的进程意外退出可触发一次重派，业务错误、模型 429 和结构错误不重跑整项。调用级重试由 Agent 单独负责，演示中关闭隐藏重试。上限、检查周期与期限均可调整，不能由此推算恢复承诺。

只允许本机试用。服务入口仅回环暴露，数据库不映射公网端口。预置调用者和 Worker 分离的凭据，Worker 仅能获取指派的输入，不下发数据库凭据。页面使用同一套授权，结果以转义文本展示，不执行返回的 HTML。敏感配置通过部署环境注入，不放入任务输入、URL 和事件。首版仅用公开样本，结果上限建议 1 MiB，保留终态记录及其提交键 7 天后一起清理。窗口结束后不再承诺重发去重。跨主机前需另验 HTTPS、凭据轮换、备份、恢复和网络中断。

## 可替换边界

备选数据库为 MySQL 8.4 InnoDB。两者都能用行锁、短事务、条件更新与唯一约束完成交接。[MySQL](https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html) 和 [PostgreSQL](https://www.postgresql.org/docs/17/sql-select.html) 都允许多个消费者用 SKIP LOCKED 跳过被锁住的任务。领取互斥只覆盖短事务，旧结果仍需独立校验提交权。

PostgreSQL 的 [UPDATE RETURNING](https://www.postgresql.org/docs/17/dml-returning.html) 便于取回成功领取的版本和期限，后续也有 [LangGraph 的 PostgresSaver](https://docs.langchain.com/oss/python/langgraph/add-memory) 可评估。Agent 检查点应独立授权和管理，首版不依赖它。若已有 MySQL 运维环境或统一要求，可选 MySQL。注意 [InnoDB 默认隔离级别下的范围锁](https://dev.mysql.com/doc/refman/8.4/en/innodb-transaction-isolation-levels.html)，用实际领取索引验证并发插入、锁等待和死锁恢复。首版只测一种库，未做性能排名。

模型调用首版直连。平台只记录调用方或供应商提供的证据。后续若引入统一入口，只有经该入口的请求可受强制配额约束。模型实例负责组批和显存，资源池只设一个扩缩容写入者。替换执行引擎时只保留一个终态判定来源，见[成熟方案对照](research.md#复用判断)。
