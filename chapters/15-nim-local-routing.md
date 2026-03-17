## 第十五章 NIM 本地路由

> 云端推理虽好，但有时你需要把模型搬到自己的机器上——延迟、隐私、成本，总有一个理由足够充分。

### Blueprint 推理 Profile 体系

NemoClaw Blueprint 在 `blueprint.yaml` 中定义了四个推理 Profile，每个对应一种部署拓扑：

```yaml
# 文件: nemoclaw-blueprint/blueprint.yaml L9-13
profiles:
  - default
  - ncp
  - nim-local
  - vllm
```

Profile 的本质是一组预定义的推理路由参数。`default` Profile 将请求路由到 NVIDIA Build 云端 API，`ncp` 路由到云合作伙伴端点，`nim-local` 路由到自托管的 NIM 容器，`vllm` 路由到本地 vLLM 推理服务。

### default 与 ncp：云端路由

`default` Profile 是开箱即用的推荐配置：

```yaml
# 文件: nemoclaw-blueprint/blueprint.yaml L28-32
default:
  provider_type: "nvidia"
  provider_name: "nvidia-inference"
  endpoint: "https://integrate.api.nvidia.com/v1"
  model: "nvidia/nemotron-3-super-120b-a12b"
```

`ncp` Profile 面向 NVIDIA Cloud Partner（NCP）场景。与 `default` 的关键区别在于 `dynamic_endpoint: true` 标志：

```yaml
# 文件: nemoclaw-blueprint/blueprint.yaml L34-40
ncp:
  provider_type: "nvidia"
  provider_name: "nvidia-ncp"
  endpoint: ""
  model: "nvidia/nemotron-3-super-120b-a12b"
  credential_env: "NVIDIA_API_KEY"
  dynamic_endpoint: true
```

`endpoint` 为空且 `dynamic_endpoint` 为 `true`，意味着端点地址在 onboard 阶段由用户提供，而非硬编码在 Blueprint 中。这是因为不同 NCP 合作伙伴拥有不同的 API 网关地址，无法在发布时确定。

### nim-local：自托管 NIM 路由

```yaml
# 文件: nemoclaw-blueprint/blueprint.yaml L42-47
nim-local:
  provider_type: "openai"
  provider_name: "nim-local"
  endpoint: "http://nim-service.local:8000/v1"
  model: "nvidia/nemotron-3-super-120b-a12b"
  credential_env: "NIM_API_KEY"
```

自托管 NIM Profile 有两个值得注意的设计选择。第一，`provider_type` 设为 `openai` 而非 `nvidia`，因为 NIM 容器暴露的是 OpenAI 兼容的 API 接口。第二，端点地址使用了 `nim-service.local` 这个内部域名，OpenShell 会在网络层面将其解析到宿主机上运行的 NIM 容器。

Blueprint 还为本地 NIM 服务单独添加了网络策略：

```yaml
# 文件: nemoclaw-blueprint/blueprint.yaml L58-66
policy:
  additions:
    nim_service:
      name: nim_service
      endpoints:
        - host: "nim-service.local"
          port: 8000
          protocol: rest
```

这确保了沙箱在使用 `nim-local` Profile 时，网络策略允许访问本地 NIM 服务端点，而不会被默认的"拒绝一切"策略拦截。

### vLLM 集成（实验性）

```yaml
# 文件: nemoclaw-blueprint/blueprint.yaml L49-55
vllm:
  provider_type: "openai"
  provider_name: "vllm-local"
  endpoint: "http://localhost:8000/v1"
  model: "nvidia/nemotron-3-nano-30b-a3b"
  credential_env: "OPENAI_API_KEY"
  credential_default: "dummy"
```

vLLM Profile 的默认模型是 Nemotron 3 Nano 30B——一个较小的模型。这个选择是务实的：使用 vLLM 的用户通常在单机 GPU 上运行推理，VRAM 有限，30B 参数量是更合理的默认值。`credential_default: "dummy"` 表示 vLLM 不需要真正的 API 密钥，但 OpenAI 兼容接口要求 Authorization header 存在。

在 onboard 流程中，vLLM 的端点 URL 被自动解析为 `http://host.openshell.internal:8000/v1`：

```typescript
// 文件: nemoclaw/src/commands/onboard.ts L252
endpointUrl = `${HOST_GATEWAY_URL}:8000/v1`;
```

`host.openshell.internal` 是 OpenShell 提供的特殊域名，指向宿主机网络。这样沙箱内的请求可以穿透网络命名空间，到达宿主机上运行的 vLLM 进程。

### Ollama 集成（实验性）

Ollama 的集成路径与 vLLM 类似，但增加了自动检测逻辑：

```typescript
// 文件: nemoclaw/src/commands/onboard.ts L117-121
function detectOllama(): { installed: boolean; running: boolean } {
  const installed = testCommand("command -v ollama >/dev/null 2>&1");
  const running = testCommand("curl -sf http://localhost:11434/api/tags >/dev/null 2>&1");
  return { installed, running };
}
```

如果检测到 Ollama 正在运行且环境变量 `NEMOCLAW_EXPERIMENTAL=1` 被设置，onboard 流程会自动跳过端点选择，直接使用 Ollama。默认端口从 Ollama 的标准 11434 映射到 `host.openshell.internal:11434/v1`。

### Profile 到端点 URL 的映射

`resolveProfile` 函数负责将 `EndpointType` 映射到 Blueprint Profile 名称：

```typescript
// 文件: nemoclaw/src/commands/onboard.ts L42-56
function resolveProfile(endpointType: EndpointType): string {
  switch (endpointType) {
    case "build":     return "default";
    case "ncp":
    case "custom":    return "ncp";
    case "nim-local": return "nim-local";
    case "vllm":      return "vllm";
    case "ollama":    return "ollama";
  }
}
```

注意 `custom` 类型复用了 `ncp` Profile，因为两者都需要动态端点配置。这种复用避免了 Profile 数量的膨胀。

### 为何标记为实验性

`nim-local`、`vllm` 和 `ollama` 被标记为实验性（experimental），原因在于 onboard 逻辑中的显式检查：

```typescript
// 文件: nemoclaw/src/commands/onboard.ts L26-27
const SUPPORTED_ENDPOINT_TYPES: EndpointType[] = ["build", "ncp"];
```

只有 `build` 和 `ncp` 被视为正式支持。实验性端点在验证 API 密钥时采用宽松策略——即使无法连通也允许继续（因为本地服务可能尚未启动）。此外，本地推理的模型量化精度、上下文长度限制和工具调用兼容性仍在验证中，标记为实验性是对用户期望的合理管理。

### 本章小结

Blueprint 的推理 Profile 体系通过 `default`、`ncp`、`nim-local`、`vllm` 四个预定义配置覆盖了从云端到本地的全部部署场景。本地路由通过 `host.openshell.internal` 特殊域名穿透网络命名空间，Blueprint 的 `policy.additions` 确保网络策略允许本地服务访问。`nim-local`、`vllm`、`ollama` 被标记为实验性，反映了本地推理在工具调用兼容性方面尚需验证的现实状况。
