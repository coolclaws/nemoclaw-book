# 第三章 插件系统与注册机制

> NemoClaw 以 OpenClaw 插件的形式存在，通过一个 `register()` 函数完成斜杠命令、CLI 子命令和推理提供者的三重注册。这种设计让安全沙盒能力无缝嵌入现有的 OpenClaw 工作流，而非要求用户切换到一个全新的工具。

## 3.1 插件清单：openclaw.plugin.json

每个 OpenClaw 插件都需要一个清单文件来向宿主声明自身的元信息和配置约束。NemoClaw 的清单文件采用标准 JSON Schema 来定义配置模式：

```json
// 文件: nemoclaw/openclaw.plugin.json L1-32
{
  "id": "nemoclaw",
  "name": "NemoClaw",
  "version": "0.1.0",
  "description": "Migrate and run OpenClaw inside OpenShell...",
  "configSchema": {
    "type": "object",
    "properties": {
      "blueprintVersion": { "type": "string", "default": "latest" },
      "blueprintRegistry": { "type": "string",
        "default": "ghcr.io/nvidia/nemoclaw-blueprint" },
      "sandboxName": { "type": "string", "default": "openclaw" },
      "inferenceProvider": { "type": "string", "default": "nvidia" }
    },
    "additionalProperties": false
  }
}
```

使用 JSON Schema 定义配置模式意味着 OpenClaw 宿主可以在加载插件时自动验证用户配置的合法性，无需插件自己编写验证逻辑。`additionalProperties: false` 是一个重要的防御性设计决策——它要求宿主拒绝任何未在 schema 中声明的配置字段，从源头避免因拼写错误导致的隐性配置失效问题。

为什么四个配置项都提供了默认值？因为 NemoClaw 的目标用户群体是希望"开箱即用"的开发者和运维人员。`blueprintVersion` 默认为 `"latest"` 自动获取最新版本的编排制品，`sandboxName` 默认为 `"openclaw"` 提供了合理的命名约定，`blueprintRegistry` 指向 GitHub Container Registry 上的官方制品仓库，`inferenceProvider` 默认使用 NVIDIA 云端推理服务。只有在需要精细控制的高级场景中，用户才需要覆盖这些默认值。

## 3.2 register() 函数：插件的入口

`register()` 是 OpenClaw 插件 SDK 规定的标准入口函数，宿主在加载插件时会调用它并传入 API 对象。NemoClaw 在这个函数中完成三项独立的注册操作：

```typescript
// 文件: nemoclaw/src/index.ts L179-194
export default function register(api: OpenClawPluginApi): void {
  // 1. Register /nemoclaw slash command (chat interface)
  api.registerCommand({
    name: "nemoclaw",
    description: "NemoClaw sandbox management (status, eject).",
    acceptsArgs: true,
    handler: (ctx) => handleSlashCommand(ctx, api),
  });

  // 2. Register `openclaw nemoclaw` CLI subcommands (commander.js)
  api.registerCli(
    (cliCtx) => { registerCliCommands(cliCtx, api); },
    { commands: ["nemoclaw"] },
  );

  // 3. Register nvidia-nim provider
  // ...
}
```

**第一项注册**是斜杠命令 `/nemoclaw`，它在 OpenClaw 的聊天界面中直接可用。用户可以在终端用户界面中输入 `/nemoclaw status` 来查看沙盒的运行状态，无需退出聊天窗口切换到系统终端。`acceptsArgs: true` 表明这个命令接受参数，具体的参数解析和子命令分发由 `handleSlashCommand` 处理函数负责。

**第二项注册**是命令行子命令。`registerCli` 方法接收一个回调函数，OpenClaw 在构建其完整的命令行接口时会调用该回调，并传入 Commander.js 的 `program` 对象。`registerCliCommands` 函数在这个对象上挂载了七个子命令，涵盖了沙盒管理的完整生命周期：

```typescript
// 文件: nemoclaw/src/cli.ts L24
const nemoclaw = program.command("nemoclaw")
  .description("NemoClaw sandbox management");
```

所有子命令都注册在 `openclaw nemoclaw` 命名空间下，这种设计遵循了插件命令隔离的最佳实践——不同插件的命令不会互相冲突，用户也能清楚地知道每个命令来自哪个插件。

## 3.3 推理提供者注册

第三项注册是将 NVIDIA NIM 作为推理提供者接入 OpenClaw 的模型选择系统。这是 NemoClaw 最核心的集成点之一，它让 OpenClaw 的智能体可以透明地使用 NVIDIA 的 Nemotron 系列大语言模型：

```typescript
// 文件: nemoclaw/src/index.ts L203-245
api.registerProvider({
  id: "nvidia-nim",
  label: providerLabel,
  aliases: ["nvidia", "nim"],
  envVars: [providerCredentialEnv],
  models: {
    chat: [
      { id: "nvidia/nemotron-3-super-120b-a12b",
        label: "Nemotron 3 Super 120B (March 2026)",
        contextWindow: 131072, maxOutput: 8192 },
      // ... 其他三个模型
    ],
  },
  auth: [{ type: "bearer", envVar: providerCredentialEnv,
           headerName: "Authorization" }],
});
```

模型目录当前注册了四个 Nemotron 系列模型，上下文窗口统一为 128K token，覆盖了从 30B 到 253B 参数量的不同规模。`auth` 字段声明使用 Bearer Token 认证方式，凭证通过环境变量注入。值得特别注意的是 `providerCredentialEnv` 并非硬编码为固定值——如果用户通过引导向导配置了不同的端点类型（例如 NCP 合作伙伴端点或本地部署的 NIM 实例），凭证环境变量名会根据配置动态调整，保证了对多种部署场景的适配能力。

## 3.4 插件配置的类型安全读取

`getPluginConfig` 函数负责将 OpenClaw 宿主传入的原始配置数据合并为类型安全的 `NemoClawConfig` 对象：

```typescript
// 文件: nemoclaw/src/index.ts L146-173
const DEFAULT_PLUGIN_CONFIG: NemoClawConfig = {
  blueprintVersion: "latest",
  blueprintRegistry: "ghcr.io/nvidia/nemoclaw-blueprint",
  sandboxName: "openclaw",
  inferenceProvider: "nvidia",
};

export function getPluginConfig(api: OpenClawPluginApi): NemoClawConfig {
  const raw = api.pluginConfig ?? {};
  return {
    blueprintVersion:
      typeof raw["blueprintVersion"] === "string"
        ? raw["blueprintVersion"]
        : DEFAULT_PLUGIN_CONFIG.blueprintVersion,
    // ... 其他字段同理
  };
}
```

这里对每个字段都进行了显式的 `typeof` 类型检查，而不是简单地使用空值合并运算符。这种做法看似繁琐，实则是必要的防御措施——`pluginConfig` 的数据来源是外部的 JSON 配置文件，完全可能包含错误类型的值（例如用户误将布尔值写入本应是字符串的 `sandboxName` 字段）。逐字段的类型守卫确保了即使外部输入不合规，运行时也始终能获得类型正确的配置值。

## 3.5 启动横幅显示

三项注册全部完成后，`register()` 函数在终端输出一个格式化的信息横幅，向用户确认插件已成功加载：

```typescript
// 文件: nemoclaw/src/index.ts L250-258
api.logger.info("  ┌─────────────────────────────────────────────────────┐");
api.logger.info("  │  NemoClaw registered                                │");
api.logger.info(`  │  Endpoint:  ${bannerEndpoint.padEnd(40)}│`);
api.logger.info(`  │  Model:     ${bannerModel.padEnd(40)}│`);
api.logger.info("  │  Commands:  openclaw nemoclaw <command>             │");
api.logger.info("  └─────────────────────────────────────────────────────┘");
```

这个横幅并非纯粹的视觉装饰。在多插件并存的运行环境中，启动时的横幅让用户能够立即确认 NemoClaw 已被正确加载，并直观地看到当前配置的推理端点和模型名称。`padEnd(40)` 方法保证了不同长度的端点和模型名称不会破坏框线对齐，这是对命令行用户体验细节的关注。

## 3.6 为什么选择插件架构而非独立工具

NemoClaw 完全可以设计为一个独立运行的工具，但团队选择了插件架构。核心原因是**复用已有的信任链和基础设施**。OpenClaw 已经拥有成熟的用户认证体系、会话持久化管理和交互式终端界面等基础能力。如果 NemoClaw 作为独立进程运行，它需要从零重新实现这些功能，还需要设计与 OpenClaw 进程之间的通信协议。通过插件架构，NemoClaw 直接运行在 OpenClaw 的宿主进程空间内，可以无缝使用 `api.config` 读取全局配置、`api.logger` 输出日志、`registerProvider` 将推理能力注入到模型选择流程中。这种"寄生式"的集成方式将开发成本降到了最低，同时让用户获得了统一的操作体验。

## 本章小结

NemoClaw 的插件注册机制通过单一的 `register()` 入口函数完成三重注册：斜杠命令为聊天界面提供快捷操作入口，七个 CLI 子命令覆盖沙盒管理的完整生命周期，推理提供者注册将 NVIDIA Nemotron 模型接入 OpenClaw 生态。插件清单的 JSON Schema 定义和 TypeScript 侧的逐字段类型检查共同确保了配置处理的健壮性。下一章我们将深入 OpenShell 沙盒模型，探索这些命令最终操作的安全隔离层是如何在内核层面实现的。
