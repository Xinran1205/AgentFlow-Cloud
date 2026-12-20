# 推理与调度

[返回学习地图](README.md) · 从一张 GPU 开始，再看多个请求和多台服务器的取舍。主动调度属于后续实验。

## vLLM 如何服务多个请求

<details>
<summary>短回答已经结束，长文还在生成，新请求要等到什么时候？</summary>

在常规解码中，每轮为每个活跃请求生成一个 Token。**连续批处理（Continuous Batching）**允许在迭代之间调整批次。短请求结束后，资源足够就能加入新请求。

[Orca 论文 · 迭代级调度](https://www.usenix.org/conference/osdi22/presentation/yu)

</details>

<details>
<summary>模型权重可以共享，为什么对话越长，显存压力通常越大？</summary>

**KV Cache** 保存之前 Token 的注意力键和值，供后续生成复用。上下文越长，通常要缓存的内容越多。

**PagedAttention** 借鉴操作系统分页。把缓存切成固定大小的块，按需分配，逻辑上连续的内容可以放在不相邻的显存块里。这样可以减少预留浪费，缓存本身仍占显存。

[PagedAttention 原始论文](https://arxiv.org/abs/2309.06180)

</details>

<details>
<summary>两份报告都读同一本手册，前缀缓存命中了，为什么总耗时可能几乎没变？</summary>

缓存省的是读取相同输入前缀的计算（Prefill）。如果主要时间花在排队或逐字生成长报告（Decode），收益就很小。对照同一组问题的排队、首 Token 延迟与总耗时。

[vLLM 前缀缓存](https://docs.vllm.ai/en/stable/features/automatic_prefix_caching/)

</details>

## 公平调度与缓存路由

<details>
<summary>两类任务轮流各发一次模型请求，为什么一类还能占用大部分推理资源？</summary>

请求长度不同，轮转只能均分发送机会。可以先按估计的输入和输出 Token 预占服务量，再用真实用量校正。远程接口通常不能随时暂停已发出的长请求，Token 数也不能直接换算成 GPU 时间。

[公平调度实验](../docs/experiments.md#推理与调度的验证顺序)

</details>

<details>
<summary>下一轮推理发给最空闲的实例，一定最早出第一个 Token 吗？</summary>

忙的实例可能保留了相同输入前缀的 KV Cache。如果复用省下的计算时间超过额外排队时间，等它反而更快。用同一批请求比较路由策略的首 Token 延迟。

[vLLM Production Stack 负载感知路由](https://docs.vllm.ai/projects/production-stack/en/latest/use_cases/loadaware-routing.html)

</details>

<details>
<summary>预测流量更准，用户就一定等得更短吗？</summary>

还要看扩容能否赶上高峰。用相同流量和预算对比阈值规则与预测策略，观察首 Token 等待、离线完成量和空闲成本。

[Dynamo Planner](https://docs.nvidia.com/dynamo/v1.2.1/components/planner/planner-guide)

</details>

## Ray 的计算分配与结果寿命

<details>
<summary>十台机器各分十万篇文档，为什么最后可能只剩一台在忙？</summary>

文档等量，耗时却可能差很多。最慢的一份拖住整批任务，叫作拖尾（Straggler）。

- **主动拉取**。把工作切成小批，空闲 Worker 从共享队列继续领取。
- **工作窃取**。各自维护队列，空闲 Worker 从别人的队列拿走尚未开始的工作。

两种策略都要考虑数据搬运成本。你当时想到了这两种办法。

</details>

<details>
<summary>一批文档要反复调用同一个大模型，Task、Actor 和 ObjectRef 各管什么？</summary>

- **Task** 执行一次远程计算，比如解析一批 PDF。
- **Actor** 让有状态的 Worker 持续处理请求，比如加载一次模型后反复推理。
- **ObjectRef** 标识远程对象。引用很小，使用数据时仍可能需要跨机器传输。

[Ray Core 核心概念](https://docs.ray.io/en/latest/core/key-concepts.html)

</details>

<details>
<summary>Ray 已经算完报告，把 ObjectRef 存进数据库，明天还能凭它取回报告吗？</summary>

没有保证。即使计算成功，创建原始引用的进程退出后，Ray 也可能清理结果。要长期交付，先把报告和来源存到持久存储，再让任务记录指向已发布的版本。

[Ray 对象故障恢复](https://docs.ray.io/en/latest/core/fault-tolerance/objects.html)

</details>
