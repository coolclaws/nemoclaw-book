## 附录 C 名词解释

按英文字母顺序排列，收录全书涉及的核心术语。

### B

**Blueprint**
蓝图文件，定义沙箱的完整配置——镜像地址、推理 Profile、安全策略和端口转发规则。Blueprint 是 NemoClaw 编排沙箱生命周期的核心载体，存储在 `nemoclaw-blueprint/` 目录中，主清单文件为 `blueprint.yaml`。

**Brev**
GPU 云开发平台。NemoClaw 提供 `brev-setup.sh` 脚本，可在全新的 Brev VM 上自动完成从 Docker、NVIDIA Container Toolkit 到 OpenShell 的全部环境配置。

### C

**cgroup（Control Group）**
Linux 内核的资源限制机制，用于约束进程组的 CPU、内存、I/O 等资源使用。NemoClaw 在 cgroup v2 系统上需要 Docker 以 `cgroupns=host` 模式运行，以支持 OpenShell 网关内部的 k3s 服务。

**Cloudflared**
Cloudflare 提供的隧道客户端工具，在本地服务和 Cloudflare 网络之间建立加密隧道。NemoClaw 使用它将 Dashboard 端口暴露为临时公网 URL（`*.trycloudflare.com`），无需配置域名或防火墙。

### E

**EndpointType**
TypeScript 联合类型，定义了六种推理端点模式：`build`（NVIDIA 云端 API）、`ncp`（云合作伙伴）、`nim-local`（自托管 NIM）、`vllm`（本地 vLLM）、`ollama`（本地 Ollama）、`custom`（自定义端点）。

### L

**Landlock**
Linux 5.13 引入的内核级文件系统访问控制机制。Landlock 允许非特权进程为自身设置文件系统访问限制。NemoClaw 通过 `best_effort` 兼容模式在不同内核版本上启用最大程度的文件系统保护。

### N

**NCP（NVIDIA Cloud Partner）**
NVIDIA 云合作伙伴计划，合作伙伴提供独立的 API 网关和 SLA 保障。在 NemoClaw 中对应 `ncp` 端点类型和 `ncp` Blueprint Profile。

**NemoClaw**
NVIDIA 开源的 AI Agent 沙箱编排工具，作为 OpenClaw 插件运行。NemoClaw 负责沙箱的创建、迁移、推理路由配置和生命周期管理，核心代码位于 `nemoclaw/` 目录。

**netns（Network Namespace）**
Linux 网络命名空间，为进程提供独立的网络栈（网络接口、路由表、iptables 规则等）。沙箱运行在隔离的 netns 中，所有出站流量必须经过 OpenShell 网关代理。

**NIM（NVIDIA Inference Microservice）**
NVIDIA 推理微服务，将大语言模型打包为标准化的 Docker 容器，暴露 OpenAI 兼容的 API 接口。NemoClaw 支持连接云端 NIM 服务或自托管的 NIM 容器。

### O

**Ollama**
开源的本地大语言模型运行引擎，支持 NVIDIA CUDA 和 Apple Metal 加速。NemoClaw 将 Ollama 作为实验性本地推理后端集成，通过 `host.openshell.internal` 域名从沙箱内访问宿主机上的 Ollama 服务。

**Onboard**
NemoClaw 的初始化配置流程，引导用户选择推理端点、提供 API 密钥、选择模型并将配置持久化到 `~/.nemoclaw/config.json`。通过 `openclaw nemoclaw onboard` 命令触发。

**OpenClaw**
开源的 AI Agent 管理框架，提供插件系统、CLI、网关和设备管理等基础设施。NemoClaw 作为 OpenClaw 的插件运行，通过 `OpenClawPluginApi` 接口注册命令、Provider 和 CLI 子命令。

**OpenShell**
沙箱运行时环境，负责容器管理、网络隔离、安全策略执行和推理网关代理。OpenShell 提供 `openshell` CLI 工具，NemoClaw 通过调用 OpenShell CLI 来操作沙箱。

### P

**PID Namespace**
Linux 进程 ID 命名空间，使沙箱内的进程看到独立的进程树。沙箱内的进程无法看到或干扰宿主机上的其他进程。

**Policy Preset**
安全策略预设，定义了沙箱的文件系统权限、网络访问白名单、Landlock 配置和进程身份。NemoClaw 的基础策略预设存储在 `openclaw-sandbox.yaml` 中，遵循"默认拒绝"原则。

**Profile（推理 Profile）**
Blueprint 中的推理路由预设，包含 Provider 类型、端点 URL、模型 ID 和凭证环境变量等信息。预定义的 Profile 有 `default`、`ncp`、`nim-local` 和 `vllm`。

**Provider**
推理提供者，封装了连接特定推理后端所需的配置——端点地址、认证方式、模型目录。NemoClaw 注册的 `nvidia-nim` Provider 通过 OpenClaw 的插件 API 管理。

### S

**Sandbox**
沙箱，一个受安全策略约束的隔离运行环境。AI Agent 在沙箱内执行代码，其文件系统访问、网络通信和进程权限都受到严格限制。NemoClaw 通过 Blueprint 定义沙箱配置，通过 OpenShell 管理沙箱生命周期。

**seccomp（Secure Computing Mode）**
Linux 内核的系统调用过滤机制。seccomp profile 定义了允许和禁止的系统调用列表，阻止沙箱进程调用危险的内核接口（如 `ptrace`、`mount`、`reboot`）。NemoClaw 将 seccomp 配置委托给 OpenShell 运行时。

### V

**vLLM**
高性能大语言模型推理引擎，支持 PagedAttention 等优化技术。NemoClaw 将 vLLM 作为实验性本地推理后端集成，默认使用 Nemotron 3 Nano 30B 模型，通过 `host.openshell.internal:8000` 从沙箱内访问。
