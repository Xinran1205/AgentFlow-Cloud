# 扩展阅读

[工程案例](README.md) · [隔离与可观测性](../docs/research.md#隔离与可观测性)

## 沙箱与隔离

假设要让多个 Worker 从同一个环境开始执行。先区分需要恢复的状态。

| 机制 | 能复用什么 | 边界 |
| --- | --- | --- |
| Git 提交 | 受版本控制的文件 | 不含运行中的进程和外部数据库 |
| [容器](https://docs.docker.com/get-started/docker-concepts/the-basics/what-is-a-container/)镜像 | 应用与依赖 | 普通 Linux 容器共享宿主内核，应用仍需启动 |
| [Firecracker 快照](https://github.com/firecracker-microvm/firecracker/blob/main/docs/snapshotting/snapshot-support.md) | 虚拟机状态和内存 | 从同一文件恢复可按需加载、共享未修改页。写入越多，私有副本越多 |

恢复环境后仍需核对任务执行权与外部操作。参见[换机接手](execution.md#保存什么才能继续)。

## 强化学习基础设施

[多轮采样](https://verl.readthedocs.io/en/latest/advance/agent_loop.html)要保留模型输出、工具反馈和奖励对应的轨迹。平台采纳一份报告，只能说明交付结果，无法据此统计可用于训练的样本数。

## 端云协同与机器人

远端推理快，动作也会更早到达吗？把上传、排队、推理和返回都放在时间线上，再检查动作到达时观测是否已过期。延伸阅读见 [LeRobot](https://huggingface.co/blog/lerobot/lerobot-release-v070)。
