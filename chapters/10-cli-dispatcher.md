# 第 10 章 CLI 调度器

> 命令调度器是 CLI 工具的骨架。NemoClaw 的调度逻辑优雅地将"全局命令"与"沙盒作用域命令"分开，同时为用户提供友好的错误提示。

## 10.1 命令的两类划分

```javascript
// 文件: bin/nemoclaw.js L20-27
const GLOBAL_COMMANDS = new Set([
  "onboard", "list", "deploy", "setup", "setup-spark",
  "start", "stop", "status",
  "help", "--help", "-h",
]);
```

NemoClaw CLI 的命令分为两类：

| 类型 | 特征 | 示例 |
|------|------|------|
| 全局命令 | 不依赖特定沙盒 | `nemoclaw onboard`、`nemoclaw list` |
| 沙盒作用域命令 | 第一个参数是沙盒名 | `nemoclaw my-assistant connect` |

## 10.2 调度逻辑

```javascript
// 文件: bin/nemoclaw.js L323-367
const [cmd, ...args] = process.argv.slice(2);

(async () => {
  // 无命令 → 显示帮助
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    help();
    return;
  }

  // 全局命令分发
  if (GLOBAL_COMMANDS.has(cmd)) {
    switch (cmd) {
      case "onboard":     await onboard(); break;
      case "setup":       await setup(); break;
      case "deploy":      await deploy(args[0]); break;
      case "start":       await start(); break;
      case "stop":        stop(); break;
      case "status":      showStatus(); break;
      case "list":        listSandboxes(); break;
      default:            help(); break;
    }
    return;
  }

  // 沙盒作用域命令：nemoclaw <name> <action>
  const sandbox = registry.getSandbox(cmd);
  if (sandbox) {
    const action = args[0] || "connect";  // 默认动作是 connect
    const actionArgs = args.slice(1);

    switch (action) {
      case "connect":     sandboxConnect(cmd); break;
      case "status":      sandboxStatus(cmd); break;
      case "logs":        sandboxLogs(cmd, actionArgs.includes("--follow")); break;
      case "policy-add":  await sandboxPolicyAdd(cmd); break;
      case "policy-list": sandboxPolicyList(cmd); break;
      case "destroy":     sandboxDestroy(cmd); break;
      default:
        console.error(`  Unknown action: ${action}`);
        console.error(`  Valid actions: connect, status, logs, policy-add, policy-list, destroy`);
        process.exit(1);
    }
    return;
  }

  // 未知命令 → 友好提示
  console.error(`  Unknown command: ${cmd}`);
  const allNames = registry.listSandboxes().sandboxes.map((s) => s.name);
  if (allNames.length > 0) {
    console.error(`  Registered sandboxes: ${allNames.join(", ")}`);
    console.error(`  Try: nemoclaw <sandbox-name> connect`);
  }
  console.error(`  Run 'nemoclaw help' for usage.`);
  process.exit(1);
})();
```

## 10.3 沙盒名即命令的设计

`nemoclaw my-assistant connect` 中，`my-assistant` 不是一个预定义命令，而是通过 `registry.getSandbox(cmd)` 动态解析的。这个设计有一个隐含的优先级规则：

**全局命令 > 沙盒名**

如果用户把沙盒命名为 `status` 或 `list`，它永远不会被当作沙盒名处理，而是执行全局命令。这是一个潜在的陷阱，但 `GLOBAL_COMMANDS` 的 `Set` 检查在前，逻辑清晰。

## 10.4 默认动作

```javascript
// 文件: bin/nemoclaw.js L341
const action = args[0] || "connect";
```

当用户只输入 `nemoclaw my-assistant` 而不带子命令时，默认执行 `connect`。这符合最常见的使用场景——大多数时候用户找到沙盒就是要连接它。

## 10.5 错误时的上下文提示

```javascript
// 文件: bin/nemoclaw.js L358-367
console.error(`  Unknown command: ${cmd}`);
const allNames = registry.listSandboxes().sandboxes.map((s) => s.name);
if (allNames.length > 0) {
  console.error(`  Registered sandboxes: ${allNames.join(", ")}`);
  console.error(`  Try: nemoclaw <sandbox-name> connect`);
}
console.error(`  Run 'nemoclaw help' for usage.`);
```

当命令识别失败时，系统会从注册表读取已有的沙盒名，给出具体的建议。这对于刚忘记沙盒名的用户非常有帮助——错误信息本身就包含了答案。

## 10.6 `showStatus` vs `sandboxStatus` 的区别

两个 `status` 函数服务于不同的场景：

```javascript
// 全局 status：显示所有沙盒 + 服务状态
// 文件: bin/nemoclaw.js L166-180
function showStatus() {
  const { sandboxes, defaultSandbox } = registry.listSandboxes();
  for (const sb of sandboxes) {
    const def = sb.name === defaultSandbox ? " *" : "";
    console.log(`    ${sb.name}${def}${sb.model ? ` (${sb.model})` : ""}`);
  }
  run(`bash "${SCRIPTS}/start-services.sh" --status`);
}

// 沙盒 status：显示单个沙盒的详细状态
// 文件: bin/nemoclaw.js L244-268
function sandboxStatus(sandboxName) {
  // 详细的单沙盒信息 + NIM 状态
}
```

`nemoclaw status` 是鸟瞰图，`nemoclaw my-assistant status` 是特写镜头。

## 10.7 help 命令的信息密度

```javascript
// 文件: bin/nemoclaw.js L305-320
function help() {
  console.log(`
  nemoclaw — NemoClaw CLI

  Getting Started:
    nemoclaw onboard                 Interactive setup wizard (recommended)
    nemoclaw setup-spark             Set up on DGX Spark (fixes cgroup v2 + Docker)

  Sandbox Management:
    nemoclaw list                    List all sandboxes
    nemoclaw <name> connect          Connect to a sandbox
    nemoclaw <name> status           Show sandbox status and health
    nemoclaw <name> logs [--follow]  View sandbox logs
    nemoclaw <name> destroy          Stop NIM + delete sandbox

  Policy Presets:
    nemoclaw <name> policy-add       Add a policy preset to a sandbox
    nemoclaw <name> policy-list      List presets (● = applied)
  `);
}
```

Help 输出按功能分组（Getting Started、Sandbox Management、Policy、Deploy、Services），比字母序排列更符合用户的思维模型。每个命令都有对齐的简短描述，扫一眼就能找到需要的命令。

## 本章小结

NemoClaw 的 CLI 调度器通过 `GLOBAL_COMMANDS` Set 和动态沙盒名解析，实现了清晰的两级命令路由。默认 `connect` 动作、错误时显示已注册沙盒、分组的 help 输出——这些细节共同构成了良好的 CLI 用户体验。全局命令优先于沙盒名的设计是一个需要注意的约定，避免用保留字命名沙盒。
