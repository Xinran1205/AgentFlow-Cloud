# 扩展阅读

[返回学习地图](README.md) · 这些是独立知识点，不属于首版交付范围。

## 沙箱与隔离

<details>
<summary>已经有 Git 分支，为什么还要做沙箱快照？</summary>

Git 记录代码版本。E2B 快照还保存沙箱内的文件系统和内存，可从同一份已准备好的环境启动多个沙箱。外部数据库不会随快照复制，测试数据仍需分开。

[E2B 沙箱快照](https://docs.e2b.dev/sandbox/snapshots)

</details>

<details>
<summary>100 个沙箱读同一份快照，为什么不用把每页都复制 100 次？</summary>

按需分页决定何时读入，Swap 可把暂时不用的匿名页移出内存。Firecracker 从同一快照文件恢复时，可共享未修改的页。写时复制（CoW）让写入的沙箱只复制要改的页，其他沙箱仍读原页。改得越多，共享越少。

[Firecracker 快照与内存映射](https://github.com/firecracker-microvm/firecracker/blob/main/docs/snapshotting/snapshot-support.md)

</details>

<details>
<summary>同样启动一个 Java 服务，为什么普通 Linux 容器通常比虚拟机冷启动快？</summary>

镜像已在本地时，普通容器直接用宿主 Linux 内核运行隔离的进程。虚拟机冷启动要先引导自己的内核。Firecracker MicroVM 保留独立内核，精简虚拟设备。三者都要付出 JVM 和应用自身的启动成本，除非从预热状态恢复。

[Docker 容器与虚拟机](https://docs.docker.com/get-started/docker-concepts/the-basics/what-is-a-container/) · [Firecracker](https://firecracker-microvm.github.io/)

</details>

## 强化学习基础设施

<details>
<summary>同一题让模型做多次，为什么只存最后一次正确答案还不够？</summary>

在多轮 Agent 强化学习中，采样（Rollout）记录一次尝试的模型输出、工具调用和反馈，形成轨迹。验证器给出奖励，训练器利用这些样本更新模型。只统计调用次数看不出拿到了多少可用于训练的轨迹。

[verl Agent Loop](https://verl.readthedocs.io/en/latest/advance/agent_loop.html)

</details>

## 端云协同与机器人

<details>
<summary>远端 GPU 更快，端侧就一定更早拿到结果吗？</summary>

从采集到结果可用，还要算上传、排队、返回和网络波动。机器人拿到动作时，观测可能已经过时。模型选择和部署位置是两个可以分开考虑的问题。

[RouteLLM](https://github.com/lm-sys/routellm) · [LeRobot](https://huggingface.co/blog/lerobot/lerobot-release-v070)

</details>
