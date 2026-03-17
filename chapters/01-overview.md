# 第一章 项目概览

> NemoClaw 是 NVIDIA 开源的沙盒化智能体运行栈，它将 OpenClaw 智能体封装在 OpenShell 安全容器中，通过声明式策略管控网络、文件系统和推理调用，使自主智能体可以安全地"始终在线"运行。

## 1.1 NemoClaw 解决了什么问题

自主智能体（autonomous agent）需要长时间无人值守地运行，它们拥有执行代码、访问网络和操作文件系统的全部能力。一旦智能体发出未经授权的网络请求或意外修改关键文件，后果不堪设想。在传统的软件开发实践中，我们通过代码审查和自动化测试来保障行为的可预测性，但大语言模型驱动的自主智能体天然具有行为不确定性——你无法预判它下一步会尝试访问哪个端点或者写入哪个文件。传统做法是在应用层堆叠各种权限检查逻辑，但这种方式既脆弱又难以全面审计。

NemoClaw 选择了一条截然不同的路径：**将安全边界下沉到操作系统层面**。它利用 NVIDIA OpenShell 提供的 Landlock、seccomp 和网络命名空间等 Linux 内核机制，在容器级别实施"默认拒绝"策略。智能体在沙盒内部可以自由运行，但沙盒外部的一切访问都需要通过策略文件显式声明和操作员审批。这种方式的核心优势在于：安全边界由内核强制执行，应用层代码无法绕过。

README 中开宗明义地说明了这一定位：

```text
# 文件: README.md L9
NVIDIA NemoClaw is an open source stack that simplifies running OpenClaw
always-on assistants safely.
```

## 1.2 与 OpenClaw、OpenShell、NVIDIA Agent Toolkit 的关系

理解 NemoClaw 需要先厘清三个上游项目各自的角色和定位：

- **OpenClaw** 是智能体框架本身，提供终端用户界面、命令行接口、插件系统和会话管理。NemoClaw 以 OpenClaw 插件的形式加载，是 OpenClaw 生态的扩展，而非替代品。
- **OpenShell** 是 NVIDIA 开发的安全容器运行时，负责沙盒的完整生命周期管理、安全策略的内核级执行和网络流量的拦截转发。NemoClaw 通过调用 `openshell` 命令行工具与之交互。
- **NVIDIA Agent Toolkit** 是 NVIDIA 面向智能体应用的产品套件，OpenShell 是其中专注安全隔离的组件。NemoClaw 将 Agent Toolkit 的云端推理能力（通过 NVIDIA Cloud API 调用 Nemotron 系列模型）引入 OpenClaw 的智能体生态。

三者的关系可以用一句话概括：NemoClaw 是**胶水层**——它把 OpenClaw 的智能体业务能力和 OpenShell 的操作系统级安全能力粘合在一起，同时为智能体接入 NVIDIA 的云端大模型推理服务。这种架构选择让每个项目都专注于自己的核心职责，NemoClaw 不重复造轮子，而是编排已有的组件。

## 1.3 三层架构

NemoClaw 的代码分为三层，每层使用不同的技术栈，承担不同的职责：

| 层级 | 技术 | 职责 | 入口 |
|------|------|------|------|
| TypeScript 插件 | Node.js + Commander.js | CLI 命令注册、用户交互、状态管理 | `nemoclaw/src/index.ts` |
| Python Blueprint | Python 3.11+ | 沙盒编排、策略应用、迁移脚本 | `nemoclaw-blueprint/` |
| OpenShell 运行时 | Linux 内核机制 | 容器隔离、网络拦截、文件系统强制 | `openshell` CLI |

这种分层设计背后有清晰的工程考量。TypeScript 层选择与 OpenClaw 宿主进程相同的语言，因此可以直接调用插件 SDK 来注册命令和推理提供者，无需跨语言的进程间通信。Python 层承担实际的编排逻辑，原因是 OpenShell 的配置管理和策略引擎工具链以 Python 为主，使用 Python 可以直接复用这些工具。底层运行时则完全由 OpenShell 项目独立维护，NemoClaw 仅通过命令行接口和 YAML 策略文件与之交互，保持了清晰的职责边界。

## 1.4 四大核心组件

```text
# 文件: README.md L100-105
| Component        | Role                                                     |
| Plugin           | TypeScript CLI commands for launch, connect, status...   |
| Blueprint        | Versioned Python artifact that orchestrates sandbox...   |
| Sandbox          | Isolated OpenShell container running OpenClaw...         |
| Inference        | NVIDIA cloud model calls, routed through the gateway...  |
```

**Plugin** 是用户的直接接触面，提供 `nemoclaw onboard`、`connect`、`status` 等日常操作命令，负责将用户意图翻译为底层操作。**Blueprint** 是版本化的编排制品，它不是一个简单的脚本，而是一个包含清单文件、策略定义和迁移逻辑的结构化包，精确描述"如何"创建和配置一个安全沙盒。**Sandbox** 是最终运行智能体的隔离环境，其安全策略在创建时锁定，内部进程无法修改。**Inference** 层确保所有推理请求都不会直接从沙盒发出，而是经由 OpenShell 网关路由到 NVIDIA Cloud 的受控端点。

## 1.5 为什么沙盒隔离对自主智能体至关重要

NemoClaw 的安全模型基于一个核心假设：**智能体会犯错，而且会以你未曾预料的方式犯错**。

与传统应用不同，自主智能体的行为由大语言模型的推理结果动态决定，同一个提示词在不同场景下可能产生完全不同的行动序列。README 中列出了四层纵深保护机制，每一层都针对不同的威胁向量：

```text
# 文件: README.md L128-134
| Network    | Blocks unauthorized outbound connections.           |
| Filesystem | Prevents reads/writes outside /sandbox and /tmp.    |
| Process    | Blocks privilege escalation and dangerous syscalls. |
| Inference  | Reroutes model API calls to controlled backends.    |
```

网络层阻止未授权的出站连接，防止智能体泄露数据到外部服务器。文件系统层将可写范围严格限制在 `/sandbox` 和 `/tmp` 之内，保护系统文件不被篡改。进程层阻止权限提升和危险的系统调用，杜绝容器逃逸的可能性。推理层将模型调用重定向到受控后端，防止智能体绕过预设的模型提供者。

这种"纵深防御"策略意味着，即使智能体的某次推理结果试图执行恶意操作，操作系统级别的隔离也会将其阻断在内核层面。同时，被阻断的请求会在终端用户界面中展示给操作员进行审批，形成"人在回路"的持续监督机制。安全不是单点防护，而是多层过滤——任何一层的突破都会被下一层拦截。

## 本章小结

NemoClaw 是 NVIDIA 为 OpenClaw 智能体打造的安全运行栈，它通过三层架构——TypeScript 插件、Python Blueprint 和 OpenShell 运行时——将智能体的业务能力与操作系统级别的安全隔离结合在一起。四大核心组件各司其职：插件处理用户交互，Blueprint 编排沙盒创建，沙盒提供运行时隔离，推理层管控模型访问。项目的核心理念是"默认拒绝"：智能体在沙盒内自由运行，但一切对外访问都必须通过声明式策略显式授权。下一章我们将深入仓库结构，了解这些代码是如何组织的。
