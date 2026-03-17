# 第 7 章 Onboarding 七步向导

> 好的向导让复杂的事情看起来简单。NemoClaw 的七步向导将"从零到运行沙盒"这个本来需要几十条命令的过程，压缩成了一次交互式对话。

## 7.1 七步流程总览

```javascript
// 文件: bin/lib/onboard.js L270-285
async function onboard() {
  console.log("\n  NemoClaw Onboarding\n  ===================");

  const gpu = await preflight();           // 第 1 步：环境检查
  await startGateway(gpu);                 // 第 2 步：启动 Gateway
  const sandboxName = await createSandbox(gpu); // 第 3 步：创建沙盒
  const { model, provider } = await setupNim(sandboxName, gpu); // 第 4 步：配置推理
  await setupInference(sandboxName, model, provider); // 第 5 步：设置推理路由
  await setupOpenclaw(sandboxName);        // 第 6 步：设置 OpenClaw
  await setupPolicies(sandboxName);        // 第 7 步：策略预设

  printDashboard(sandboxName, model, provider);
}
```

每一步都是独立的 `async` 函数，串行执行。这种设计让每步的失败都能明确定位，不会因为某步超时影响后续步骤。

## 7.2 step() 辅助函数

```javascript
// 文件: bin/lib/onboard.js L17-22
function step(n, total, msg) {
  console.log("");
  console.log(`  [${n}/${total}] ${msg}`);
  console.log(`  ${"─".repeat(50)}`);
}
```

简单的进度指示器，输出类似 `[3/7] Creating sandbox` 的格式。在长时间运行的 CLI 工具中，这种实时反馈对用户体验至关重要。

## 7.3 第一步：Preflight 检查

```javascript
// 文件: bin/lib/onboard.js L40-75
async function preflight() {
  step(1, 7, "Preflight checks");

  // 检查 Docker
  if (!isDockerRunning()) {
    console.error("  Docker is not running. Please start Docker and try again.");
    process.exit(1);
  }
  console.log("  ✓ Docker is running");

  // 检查 openshell CLI（不存在则尝试自动安装）
  if (!isOpenshellInstalled()) {
    console.log("  openshell CLI not found. Attempting to install...");
    if (!installOpenshell()) {
      console.error("  Failed to install openshell CLI.");
      process.exit(1);
    }
  }

  // 检查 cgroup v2 配置
  const cgroup = checkCgroupConfig();
  if (!cgroup.ok) {
    console.error("  !! cgroup v2 detected but Docker is not configured for cgroupns=host.");
    console.error("     To fix, run: nemoclaw setup-spark");
    process.exit(1);
  }

  // 检测 GPU
  const gpu = nim.detectGpu();
  // ... 显示 GPU 信息
  return gpu;
}
```

Preflight 按优先级检查三类问题：
1. **Docker**：没有 Docker 就无法运行沙盒，直接退出
2. **openshell CLI**：没有则尝试自动安装，安装失败才报错
3. **cgroup 配置**：这是一个常见的 Linux 环境问题，给出明确的修复命令

## 7.4 第二步：启动 Gateway

```javascript
// 文件: bin/lib/onboard.js L78-115
async function startGateway(gpu) {
  step(2, 7, "Starting OpenShell gateway");

  // 销毁旧 gateway（幂等）
  run("openshell gateway destroy -g nemoclaw 2>/dev/null || true", { ignoreError: true });

  const gwArgs = ["--name", "nemoclaw"];
  if (gpu && gpu.nimCapable) gwArgs.push("--gpu");

  run(`openshell gateway start ${gwArgs.join(" ")}`, { ignoreError: false });

  // 等待健康检查（最多 5 次重试）
  for (let i = 0; i < 5; i++) {
    const status = runCapture("openshell status 2>&1", { ignoreError: true });
    if (status.includes("Connected")) {
      console.log("  ✓ Gateway is healthy");
      break;
    }
    if (i === 4) {
      console.error("  Gateway failed to start. Run: openshell gateway info");
      process.exit(1);
    }
    require("child_process").spawnSync("sleep", ["2"]);
  }

  // Colima 特殊处理：修复 CoreDNS
  const colimaSocket = [...].find((s) => fs.existsSync(s));
  if (colimaSocket) {
    run(`bash "${path.join(SCRIPTS, "fix-coredns.sh")}" 2>&1 || true`);
  }
  require("child_process").spawnSync("sleep", ["5"]);
}
```

Gateway 启动后有两个重要的特殊处理：
- **健康等待循环**：检查 `openshell status` 直到出现 "Connected"，最多等 10 秒（5×2s）
- **Colima DNS 修复**：macOS 上使用 Colima 运行 Docker 时，k3s 的 CoreDNS 会有 DNS 解析问题，需要额外的修复脚本

## 7.5 第四步：NIM 配置

```javascript
// 文件: bin/lib/onboard.js L145-210
async function setupNim(sandboxName, gpu) {
  step(4, 7, "Configuring inference (NIM)");

  // 检测本地推理服务
  const hasOllama = !!runCapture("command -v ollama", { ignoreError: true });
  const ollamaRunning = !!runCapture("curl -sf http://localhost:11434/api/tags 2>/dev/null", ...);
  const vllmRunning = !!runCapture("curl -sf http://localhost:8000/v1/models 2>/dev/null", ...);

  // 实验性功能：NEMOCLAW_EXPERIMENTAL=1 时自动选择本地服务
  if (EXPERIMENTAL) {
    if (vllmRunning) {
      console.log("  ✓ vLLM detected on localhost:8000 — using it [experimental]");
      // ...
    }
  }

  // 构建选项列表
  const options = [];
  if (gpu && gpu.nimCapable) {
    options.push({ key: "nim", label: "Local NIM container (NVIDIA GPU) [experimental]" });
  }
  options.push({ key: "cloud", label: "NVIDIA Cloud API (build.nvidia.com)" });
  // ...
}
```

`NEMOCLAW_EXPERIMENTAL=1` 环境变量控制是否自动选择检测到的本地服务。这是一个典型的特性开关（feature flag）设计——实验性功能不直接暴露给普通用户，但开发者和高级用户可以通过环境变量启用。

## 7.6 第七步：策略预设

```javascript
// 文件: bin/lib/onboard.js L238-265
async function setupPolicies(sandboxName) {
  step(7, 7, "Policy presets");

  const suggestions = ["pypi", "npm"];

  // 根据已有凭证自动建议相关策略
  if (getCredential("TELEGRAM_BOT_TOKEN")) {
    suggestions.push("telegram");
    console.log("  Auto-detected: TELEGRAM_BOT_TOKEN → suggesting telegram preset");
  }
  // ... Slack, Discord 同理

  const answer = await prompt(`  Apply suggested presets (${suggestions.join(", ")})? [Y/n/list]: `);

  if (answer.toLowerCase() === "list") {
    // 允许用户手动选择
    const picks = await prompt("  Enter preset names (comma-separated): ");
    // ...
  } else {
    // 应用建议的预设
    for (const name of suggestions) {
      policies.applyPreset(sandboxName, name);
    }
  }
}
```

策略建议的自动化非常巧妙：如果用户的凭证文件中有 `TELEGRAM_BOT_TOKEN`，系统会自动建议应用 `telegram` 预设（开放 Telegram API 的出站权限）。**用户已有的凭证就是他们意图的信号**。

## 7.7 Dashboard 输出

```javascript
// 文件: bin/lib/onboard.js L249-266
function printDashboard(sandboxName, model, provider) {
  console.log(`  ${"─".repeat(50)}`);
  console.log(`  Sandbox      ${sandboxName} (Landlock + seccomp + netns)`);
  console.log(`  Model        ${model} (${providerLabel})`);
  console.log(`  NIM          ${nimLabel}`);
  console.log(`  ${"─".repeat(50)}`);
  console.log(`  Run:         nemoclaw ${sandboxName} connect`);
  console.log(`  Status:      nemoclaw ${sandboxName} status`);
  console.log(`  Logs:        nemoclaw ${sandboxName} logs --follow`);
}
```

Dashboard 在最后打印，给用户一个清晰的"安装完成"确认，同时提供立即可用的操作命令。这是优秀 CLI UX 的标配。

## 本章小结

七步向导是 NemoClaw 用户体验的核心。它通过串行的 async 函数链组织复杂逻辑，通过 `step()` 提供实时进度反馈，通过凭证自动检测提供智能建议。`NEMOCLAW_EXPERIMENTAL` 特性开关和 Colima DNS 修复等细节，体现了开发团队对真实部署环境的深入了解。
