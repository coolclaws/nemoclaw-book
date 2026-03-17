# 第 14 章 推理提供者抽象

> 推理提供者抽象是 NemoClaw 与 OpenClaw 生态系统连接的桥梁。通过 `ProviderPlugin` 接口，NemoClaw 将 NVIDIA NIM 变成了 OpenClaw 原生支持的推理后端。

## 14.1 ProviderPlugin 接口

```typescript
// 文件: nemoclaw/src/index.ts L65-84
export interface ProviderPlugin {
  id: string;
  label: string;
  docsPath?: string;
  aliases?: string[];
  envVars?: string[];
  models?: ModelProviderConfig;
  auth: ProviderAuthMethod[];
}

export interface ProviderAuthMethod {
  type: string;
  envVar?: string;
  headerName?: string;
  label?: string;
}

export interface ModelProviderEntry {
  id: string;
  label: string;
  contextWindow?: number;
  maxOutput?: number;
}
```

这个接口的设计非常干净：
- `id` 是内部标识符，`label` 是用户界面显示名
- `aliases` 允许用简短名称引用（`nvidia`、`nim`）
- `envVars` 声明需要的环境变量，供 OpenClaw 主机在设置向导中提示用户
- `auth` 描述认证方式，支持 bearer token、API key 等

## 14.2 NVIDIA NIM 提供者注册

```typescript
// 文件: nemoclaw/src/index.ts L168-210
api.registerProvider({
  id: "nvidia-nim",
  label: providerLabel,
  docsPath: "https://build.nvidia.com/docs",
  aliases: ["nvidia", "nim"],
  envVars: [providerCredentialEnv],
  models: {
    chat: [
      {
        id: "nvidia/nemotron-3-super-120b-a12b",
        label: "Nemotron 3 Super 120B (March 2026)",
        contextWindow: 131072,
        maxOutput: 8192,
      },
      {
        id: "nvidia/llama-3.1-nemotron-ultra-253b-v1",
        label: "Nemotron Ultra 253B",
        contextWindow: 131072,
        maxOutput: 4096,
      },
      {
        id: "nvidia/llama-3.3-nemotron-super-49b-v1.5",
        label: "Nemotron Super 49B v1.5",
        contextWindow: 131072,
        maxOutput: 4096,
      },
      {
        id: "nvidia/nemotron-3-nano-30b-a3b",
        label: "Nemotron 3 Nano 30B",
        contextWindow: 131072,
        maxOutput: 4096,
      },
    ],
  },
  auth: [
    {
      type: "bearer",
      envVar: providerCredentialEnv,
      headerName: "Authorization",
      label: `NVIDIA API Key (${providerCredentialEnv})`,
    },
  ],
});
```

模型列表涵盖了 NVIDIA 的完整 Nemotron 3 系列，以及基于 LLaMA 3 的微调版本。上下文窗口统一为 131072 tokens（128K），这是 NVIDIA 云端模型的标准配置。

## 14.3 动态凭证变量名

```typescript
// 文件: nemoclaw/src/index.ts L163-170
const onboardCfg = loadOnboardConfig();
const providerCredentialEnv = onboardCfg?.credentialEnv ?? "NVIDIA_API_KEY";
const providerLabel = onboardCfg
  ? `NVIDIA NIM (${onboardCfg.endpointType}${onboardCfg.ncpPartner ? ` - ${onboardCfg.ncpPartner}` : ""})`
  : "NVIDIA NIM (build.nvidia.com)";
```

`loadOnboardConfig()` 读取 Onboarding 时保存的配置，其中可能包含非默认的凭证变量名。这支持了 NCP（NVIDIA Cloud Partner）场景：

- 标准用户：`NVIDIA_API_KEY`
- NCP 合作伙伴：可能使用 `NVIDIA_NCP_API_KEY` 或其他名称

动态 label 同样反映了这一点：`NVIDIA NIM (build.nvidia.com)` vs `NVIDIA NIM (NCP - partner-name)`。

## 14.4 Blueprint 中的提供者配置

Blueprint YAML 中的推理配置与 `registerProvider` 的关系：

```yaml
# 文件: nemoclaw-blueprint/blueprint.yaml L21-40
inference:
  profiles:
    default:
      provider_type: "nvidia"
      provider_name: "nvidia-inference"
      endpoint: "https://integrate.api.nvidia.com/v1"
      model: "nvidia/nemotron-3-super-120b-a12b"

    nim-local:
      provider_type: "openai"
      provider_name: "nim-local"
      endpoint: "http://nim-service.local:8000/v1"
      model: "nvidia/nemotron-3-super-120b-a12b"
      credential_env: "NIM_API_KEY"
```

Blueprint 的 `provider_type: "nvidia"` 对应到 OpenClaw 插件系统中注册的提供者 ID（通过 `aliases` 匹配）。`provider_type: "openai"` 表示使用 OpenAI 兼容接口，NIM 完全支持这个标准接口。

## 14.5 OpenClaw 中的提供者配置注入

```
# 文件: Dockerfile L54-72
RUN python3 -c "\
config = { \
  'agents': {'defaults': {'model': {'primary': 'nvidia/nemotron-3-super-120b-a12b'}}}, \
  'models': {'mode': 'merge', 'providers': {'nvidia': { \
    'baseUrl': 'https://inference.local/v1', \
    'apiKey': 'openshell-managed', \
    'api': 'openai-completions', \
    'models': [{'id': 'nemotron-3-super-120b-a12b', ...}] \
  }}} \
}; \
json.dump(config, open(path, 'w'), indent=2)"
```

在沙盒镜像构建时，OpenClaw 的配置文件（`openclaw.json`）被预先注入了 nvidia 提供者配置。几个关键点：

- `baseUrl: 'https://inference.local/v1'`：指向 OpenShell 的虚拟推理端点
- `apiKey: 'openshell-managed'`：占位符，实际认证由 OpenShell Gateway 处理
- `mode: 'merge'`：允许用户后续添加其他提供者

## 14.6 多提供者的推理路由

```javascript
// 文件: bin/lib/onboard.js L220-240（setupInference）
if (provider === "nvidia-nim") {
  run(`openshell provider create --name nvidia-nim --type openai \
    --credential "NVIDIA_API_KEY=${process.env.NVIDIA_API_KEY}" \
    --config "OPENAI_BASE_URL=https://integrate.api.nvidia.com/v1"`);
  run(`openshell inference set --provider nvidia-nim --model ${model}`);

} else if (provider === "vllm-local") {
  run(`openshell provider create --name vllm-local --type openai \
    --credential "OPENAI_API_KEY=dummy" \
    --config "OPENAI_BASE_URL=${HOST_GATEWAY_URL}:8000/v1"`);
  run(`openshell inference set --provider vllm-local --model ${model}`);

} else if (provider === "ollama-local") {
  run(`openshell provider create --name ollama-local --type openai \
    --credential "OPENAI_API_KEY=ollama" \
    --config "OPENAI_BASE_URL=${HOST_GATEWAY_URL}:11434/v1"`);
}
```

所有三种提供者（NVIDIA Cloud、vLLM、Ollama）都使用 `--type openai`——即 OpenAI 兼容接口。这是现代推理引擎的标准，统一的接口抽象让切换提供者变得简单。

## 本章小结

推理提供者抽象通过 `ProviderPlugin` 接口将 NVIDIA NIM 集成到 OpenClaw 的标准推理框架中。动态凭证变量名支持了 NCP 多渠道部署。Blueprint YAML 中的 profile 机制和 `openshell provider create` 命令共同构成了推理路由的配置链路。所有提供者统一使用 OpenAI 兼容接口，这是一个前瞻性的标准化决策。
