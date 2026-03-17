# 第三章 插件系统与注册机制

> NemoClaw 以 OpenClaw 插件的形式存在，通过一个 `register()` 函数完成斜杠命令、CLI 子命令和推理提供者的三重注册。这种设计让安全沙盒能力无缝嵌入现有的 OpenClaw 工作流，而非要求用户切换到一个全新的工具。

## 3.1 插件清单：openclaw.plugin.json

每个 OpenClaw 插件都需要一个清单文件来声明自身的元信息和配置 schema。NemoClaw 的清单文件结构清晰：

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
      "blueprintRegistry": { "type": "string", "default": "ghcr.io/nvidia/nemoclaw-blueprint" },
      "sandboxName": { "type": "string", "default": "openclaw" },
      "inferenceProvider": { "type": "string", "default": "nvidia" }
    },
    "additionalProperties": false
  }
}
```

`configSchema` 使用标准 JSON Schema 格式，这意味着 OpenClaw 宿主可以在加载插件时自动验证用户配置的合法性。`additionalProperties: false` 是一个防御性设计——拒绝任何未知字段，避免拼写错误导致的隐性配置失效。

为什么四个配置项都有默认值？因为 NemoClaw 的目标用户是希望"开箱即用"的开发者。`blueprintVersion: "latest"` 自动拉取最新版本，`sandboxName: "openclaw"` 提供合理的命名约定，`inferenceProvider: "nvidia"` 指向 NVIDIA Cloud 推理服务。只有在需要精细控制时，用户才需要覆盖这些默认值。

## 3.2 register() 函数：插件的入口

`register()` 是 OpenClaw 插件 SDK 约定的入口函数。NemoClaw 在这个函数中完成三项注册：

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

**第一项注册**是斜杠命令 `/nemoclaw`，它在 OpenClaw 的聊天界面中可用。用户可以在 TUI 中输入 `/nemoclaw status` 来查看沙盒状态，无需切换到终端。`acceptsArgs: true` 表示命令接受参数，由 `handleSlashCommand` 解析和分发。

**第二项注册**是 CLI 子命令。`registerCli` 接收一个回调函数，OpenClaw 在构建 CLI 时会调用它，传入 Commander.js 的 `program` 对象。`registerCliCommands` 在此对象上挂载 `status`、`migrate`、`launch`、`connect`、`logs`、`eject`、`onboard` 七个子命令：

```typescript
// 文件: nemoclaw/src/cli.ts L24
const nemoclaw = program.command("nemoclaw").description("NemoClaw sandbox management");
```

这种设计的好处是所有命令都在 `openclaw nemoclaw` 命名空间下，不会与其他插件冲突。

## 3.3 推理提供者注册

第三项注册是将 NVIDIA NIM 作为推理提供者接入 OpenClaw 的模型选择系统：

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
        label: "Nemotron 3 Super 120B...",
        contextWindow: 131072 },
      // ... 其他模型
    ],
  },
  auth: [{ type: "bearer", envVar: providerCredentialEnv,
           headerName: "Authorization" }],
});
```

模型目录当前包含四个 Nemotron 系列模型，上下文窗口统一为 128K token。`auth` 字段声明使用 Bearer Token 认证，环境变量名默认为 `NVIDIA_API_KEY`。值得注意的是，`providerCredentialEnv` 并非硬编码——如果用户通过 `onboard` 命令配置了不同的端点类型（如 NCP 合作伙伴），凭证环境变量名会随之改变。

## 3.4 插件配置读取与默认值

`getPluginConfig` 函数负责将 OpenClaw 传入的原始配置合并为类型安全的 `NemoClawConfig` 对象：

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

每个字段都进行了 `typeof` 检查而非简单的 `??` 合并。这是因为 `pluginConfig` 来自外部 JSON，可能包含错误类型的值（例如用户误将数字写入 `sandboxName`）。逐字段类型检查确保了运行时的类型安全性。

## 3.5 Banner 显示

注册完成后，`register()` 函数会在终端输出一个信息横幅：

```typescript
// 文件: nemoclaw/src/index.ts L250-258
api.logger.info("  ┌─────────────────────────────────────────────────────┐");
api.logger.info("  │  NemoClaw registered                                │");
api.logger.info(`  │  Endpoint:  ${bannerEndpoint.padEnd(40)}│`);
api.logger.info(`  │  Model:     ${bannerModel.padEnd(40)}│`);
api.logger.info("  │  Commands:  openclaw nemoclaw <command>             │");
api.logger.info("  └─────────────────────────────────────────────────────┘");
```

这不只是装饰——在多插件环境中，启动时的 banner 让用户立即确认 NemoClaw 已正确加载，并显示当前配置的端点和模型。使用 `padEnd(40)` 保证了框线对齐，体现了对 CLI 体验的细节关注。

## 3.6 为什么选择插件架构

NemoClaw 完全可以作为独立工具存在，为什么要做成 OpenClaw 插件？核心原因是**复用已有的信任链**。OpenClaw 已经有了用户认证、会话管理和 TUI 交互等基础设施。如果 NemoClaw 独立运行，它需要重新实现这些能力，还需要与 OpenClaw 进程建立进程间通信。通过插件架构，NemoClaw 运行在 OpenClaw 宿主进程内部，可以直接使用 `api.config`、`api.logger` 等已有设施，同时通过 `registerProvider` 将 NVIDIA 推理能力注入到 OpenClaw 的模型选择流程中。

## 本章小结

NemoClaw 的插件注册机制通过一个 `register()` 函数完成三重注册：斜杠命令提供聊天界面入口，CLI 子命令提供终端操作入口，推理提供者将 NVIDIA 模型接入 OpenClaw 生态。插件清单的 JSON Schema 配置和逐字段类型检查确保了配置的健壮性。下一章我们将深入 OpenShell 沙盒模型，看看这些命令最终操作的安全隔离层是如何设计的。
