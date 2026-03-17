# 第一章 项目概览

> NemoClaw 是 NVIDIA 开源的沙盒化智能体运行栈，它将 OpenClaw 智能体封装在 OpenShell 安全容器中，通过声明式策略管控网络、文件系统和推理调用，使自主智能体可以安全地"始终在线"运行。

## 1.1 NemoClaw 解决了什么问题

自主智能体（autonomous agent）需要长时间无人值守地运行，但它们拥有执行代码、访问网络和操作文件系统的能力。一旦智能体发出未经授权的网络请求或意外修改关键文件，后果不堪设想。传统做法是在应用层堆叠权限检查，但这种方式既脆弱又难以审计。

NemoClaw 选择了一条不同的路径：**将安全边界下沉到操作系统层面**。它利用 NVIDIA OpenShell 提供的 Landlock、seccomp 和网络命名空间等 Linux 内核机制，在容器级别实施"默认拒绝"策略。智能体在沙盒内自由运行，但沙盒外的一切访问都需要显式声明和审批。

README 中开宗明义地说明了这一定位：

```text
# 文件: README.md L9
NVIDIA NemoClaw is an open source stack that simplifies running OpenClaw
always-on assistants safely.
```

## 1.2 与 OpenClaw、OpenShell、NVIDIA Agent Toolkit 的关系

理解 NemoClaw 需要先厘清三个上游项目的角色：

- **OpenClaw** 是智能体框架本身，提供 TUI、CLI、插件系统和会话管理。NemoClaw 以 OpenClaw 插件的形式加载，而非替代它。
- **OpenShell** 是 NVIDIA 的安全容器运行时，负责沙盒生命周期、策略执行和网络拦截。NemoClaw 通过 `openshell` CLI 与之交互。
- **NVIDIA Agent Toolkit** 是上层产品套件，OpenShell 是其中的安全组件。NemoClaw 将 Agent Toolkit 的推理能力（通过 NVIDIA Cloud API）引入 OpenClaw 生态。

三者的关系可以用一句话概括：NemoClaw 是**胶水层**——它把 OpenClaw 的智能体能力和 OpenShell 的安全能力粘合在一起，同时接入 NVIDIA 的云端推理服务。

## 1.3 三层架构

NemoClaw 的代码分为三层，每层使用不同的技术栈：

| 层级 | 技术 | 职责 | 入口 |
|------|------|------|------|
| TypeScript 插件 | Node.js + Commander.js | CLI 命令注册、用户交互、状态管理 | `nemoclaw/src/index.ts` |
| Python Blueprint | Python 3.11+ | 沙盒编排、策略应用、迁移脚本 | `nemoclaw-blueprint/` |
| OpenShell 运行时 | Linux 内核机制 | 容器隔离、网络拦截、文件系统强制 | `openshell` CLI |

这种分层设计背后有清晰的工程考量。TypeScript 层选择与 OpenClaw 宿主进程同语言，可以直接使用插件 API 注册命令和推理提供者。Python 层承担编排逻辑，因为 OpenShell 的 API 工具链以 Python 为主。底层运行时则完全由 OpenShell 项目维护，NemoClaw 仅通过 CLI 和 YAML 策略文件与之交互。

## 1.4 四大核心组件

```text
# 文件: README.md L100-105
| Component        | Role                                                     |
| Plugin           | TypeScript CLI commands for launch, connect, status...   |
| Blueprint        | Versioned Python artifact that orchestrates sandbox...   |
| Sandbox          | Isolated OpenShell container running OpenClaw...         |
| Inference        | NVIDIA cloud model calls, routed through the gateway...  |
```

**Plugin** 是用户的直接接触面，提供 `nemoclaw onboard`、`connect`、`status` 等命令。**Blueprint** 是版本化的编排制品，描述"如何"创建和配置沙盒。**Sandbox** 是运行中的隔离环境，策略一旦锁定便不可从内部修改。**Inference** 层确保推理请求不会直接从沙盒发出，而是通过 OpenShell 网关路由到 NVIDIA Cloud。

## 1.5 为什么沙盒隔离对自主智能体至关重要

NemoClaw 的安全模型基于一个核心假设：**智能体会犯错，而且会以你未曾预料的方式犯错**。

传统应用可以通过代码审查和测试来保证行为可预测，但自主智能体的行为由 LLM 驱动，天然具有不确定性。README 中列出了四层保护机制：网络层阻止未授权的出站连接，文件系统层限制读写范围在 `/sandbox` 和 `/tmp` 之内，进程层阻止权限提升，推理层将模型 API 调用重路由到受控后端。

```text
# 文件: README.md L128-134
| Network    | Blocks unauthorized outbound connections.           |
| Filesystem | Prevents reads/writes outside /sandbox and /tmp.    |
| Process    | Blocks privilege escalation and dangerous syscalls. |
| Inference  | Reroutes model API calls to controlled backends.    |
```

这种"纵深防御"策略意味着，即使智能体的某次推理结果试图执行恶意操作，操作系统级别的隔离也会将其阻断。同时，被阻断的请求会在 TUI 中展示给操作员进行审批，实现"人在回路"的监督机制。

## 本章小结

NemoClaw 是 NVIDIA 为 OpenClaw 智能体打造的安全运行栈，它通过三层架构——TypeScript 插件、Python Blueprint 和 OpenShell 运行时——将智能体的业务能力与操作系统级别的安全隔离结合在一起。项目的核心理念是"默认拒绝"：智能体在沙盒内自由运行，但一切对外访问都必须通过声明式策略显式授权。下一章我们将深入仓库结构，了解代码是如何组织的。
