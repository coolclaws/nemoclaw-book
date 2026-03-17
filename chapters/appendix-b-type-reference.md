## 附录 B 核心类型速查

本附录汇总了 NemoClaw 源码中最重要的 TypeScript 接口和类型定义，方便读者在阅读各章时快速查阅。所有类型均来自实际源码。

### OpenClaw 插件 SDK 类型

以下类型定义在 `nemoclaw/src/index.ts` 中，是 OpenClaw 插件 SDK 的本地镜像。

#### OpenClawPluginApi

插件宿主注入的 API 对象，定义于 `nemoclaw/src/index.ts` L120-133。

```typescript
# 文件: nemoclaw/src/index.ts L120-133
interface OpenClawPluginApi {
  id: string;                    // 插件唯一标识符
  name: string;                  // 插件显示名称
  version?: string;              // 插件版本号
  config: OpenClawConfig;        // OpenClaw 全局配置
  pluginConfig?: Record<string, unknown>;  // 插件私有配置
  logger: PluginLogger;          // 日志接口
  registerCommand: (command: PluginCommandDefinition) => void;
  registerCli: (registrar: PluginCliRegistrar, opts?: { commands?: string[] }) => void;
  registerProvider: (provider: ProviderPlugin) => void;
  registerService: (service: PluginService) => void;
  resolvePath: (input: string) => string;
  on: (hookName: string, handler: (...args: unknown[]) => void) => void;
}
```

#### ProviderPlugin

推理提供者注册结构，定义于 `nemoclaw/src/index.ts` L99-107。

```typescript
# 文件: nemoclaw/src/index.ts L99-107
interface ProviderPlugin {
  id: string;                    // 提供者唯一标识（如 "nvidia-nim"）
  label: string;                 // 显示标签
  docsPath?: string;             // 文档 URL
  aliases?: string[];            // 别名列表（如 ["nvidia", "nim"]）
  envVars?: string[];            // 相关环境变量名
  models?: ModelProviderConfig;  // 模型目录
  auth: ProviderAuthMethod[];    // 认证方式列表
}
```

#### ModelProviderEntry

模型目录条目，定义于 `nemoclaw/src/index.ts` L85-90。

```typescript
# 文件: nemoclaw/src/index.ts L85-90
interface ModelProviderEntry {
  id: string;              // 模型完整标识（如 "nvidia/nemotron-3-super-120b-a12b"）
  label: string;           // 人类可读标签
  contextWindow?: number;  // 上下文窗口大小（token 数）
  maxOutput?: number;      // 单次最大输出 token 数
}
```

#### PluginCommandContext

斜杠命令处理器的上下文对象，定义于 `nemoclaw/src/index.ts` L37-47。

```typescript
# 文件: nemoclaw/src/index.ts L37-47
interface PluginCommandContext {
  senderId?: string;             // 消息发送者 ID
  channel: string;               // 频道/会话标识
  isAuthorizedSender: boolean;   // 发送者是否已授权
  args?: string;                 // 命令参数字符串
  commandBody: string;           // 完整命令体
  config: OpenClawConfig;        // OpenClaw 配置
  from?: string;
  to?: string;
  accountId?: string;
}
```

### NemoClaw 插件配置类型

#### NemoClawConfig

插件级别配置，定义于 `nemoclaw/src/index.ts` L139-144。

```typescript
# 文件: nemoclaw/src/index.ts L139-144
interface NemoClawConfig {
  blueprintVersion: string;     // Blueprint 版本（如 "latest" 或 "0.1.0"）
  blueprintRegistry: string;    // Blueprint 镜像仓库地址
  sandboxName: string;          // 沙箱名称（默认 "openclaw"）
  inferenceProvider: string;    // 推理提供者 ID
}
```

### Onboard 配置类型

#### EndpointType

推理端点类型联合，定义于 `nemoclaw/src/onboard/config.ts` L9。

```typescript
# 文件: nemoclaw/src/onboard/config.ts L9
type EndpointType = "build" | "ncp" | "nim-local" | "vllm" | "ollama" | "custom";
```

六种变体分别对应 NVIDIA 云端 API、云合作伙伴、自托管 NIM、本地 vLLM、本地 Ollama 和自定义端点。

#### NemoClawOnboardConfig

Onboard 配置持久化结构，定义于 `nemoclaw/src/onboard/config.ts` L11-19。

```typescript
# 文件: nemoclaw/src/onboard/config.ts L11-19
interface NemoClawOnboardConfig {
  endpointType: EndpointType;      // 端点类型
  endpointUrl: string;             // 推理端点 URL
  ncpPartner: string | null;       // NCP 合作伙伴名称
  model: string;                   // 选定的模型 ID
  profile: string;                 // Blueprint Profile 名称
  credentialEnv: string;           // 凭证环境变量名
  onboardedAt: string;             // Onboard 时间戳（ISO 8601）
}
```

### Blueprint 类型

#### BlueprintManifest

Blueprint 清单信息，定义于 `nemoclaw/src/blueprint/resolve.ts` L9-15。

```typescript
# 文件: nemoclaw/src/blueprint/resolve.ts L9-15
interface BlueprintManifest {
  version: string;              // Blueprint 版本号
  minOpenShellVersion: string;  // 最低 OpenShell 版本要求
  minOpenClawVersion: string;   // 最低 OpenClaw 版本要求
  profiles: string[];           // 支持的推理 Profile 列表
  digest: string;               // 内容摘要
}
```

#### ResolvedBlueprint

解析完成的 Blueprint 结构，定义于 `nemoclaw/src/blueprint/resolve.ts` L17-22。

```typescript
# 文件: nemoclaw/src/blueprint/resolve.ts L17-22
interface ResolvedBlueprint {
  version: string;              // 解析后的版本号
  localPath: string;            // 本地缓存路径
  manifest: BlueprintManifest;  // 清单信息
  cached: boolean;              // 是否命中缓存
}
```

### 状态管理类型

#### NemoClawState

插件运行状态，定义于 `nemoclaw/src/blueprint/state.ts` L9-18。

```typescript
# 文件: nemoclaw/src/blueprint/state.ts L9-18
interface NemoClawState {
  lastRunId: string | null;          // 最近操作的运行 ID
  lastAction: string | null;         // 最近操作类型
  blueprintVersion: string | null;   // 当前 Blueprint 版本
  sandboxName: string | null;        // 沙箱名称
  migrationSnapshot: string | null;  // 迁移快照标识
  hostBackupPath: string | null;     // 宿主机备份路径
  createdAt: string | null;          // 创建时间
  updatedAt: string;                 // 最后更新时间
}
```

### 状态查询类型

#### StatusOptions

状态命令参数，定义于 `nemoclaw/src/commands/status.ts` L11-15。

```typescript
# 文件: nemoclaw/src/commands/status.ts L11-15
interface StatusOptions {
  json: boolean;                // 是否 JSON 格式输出
  logger: PluginLogger;         // 日志接口
  pluginConfig: NemoClawConfig; // 插件配置
}
```

#### SandboxStatus 与 InferenceStatus

内部查询结果类型，定义于 `nemoclaw/src/commands/status.ts` L87-91 和 L114-119。

```typescript
# 文件: nemoclaw/src/commands/status.ts L87-91
interface SandboxStatus {
  name: string;           // 沙箱名称
  running: boolean;       // 是否运行中
  uptime: string | null;  // 运行时长
}

# 文件: nemoclaw/src/commands/status.ts L114-119
interface InferenceStatus {
  configured: boolean;       // 推理是否已配置
  provider: string | null;   // 提供者名称
  model: string | null;      // 模型 ID
  endpoint: string | null;   // 端点 URL
}
```

> 完整类型定义请参考源码 `nemoclaw/src/` 目录下的各 TypeScript 文件。
