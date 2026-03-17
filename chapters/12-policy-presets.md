# 第 12 章 策略预设机制

> 策略预设是最小权限原则的实用化包装——它把"开放 PyPI 访问"这个人人都需要但没人记得怎么写的配置，封装成一条 `nemoclaw my-assistant policy-add` 命令。

## 12.1 预设目录结构

```
nemoclaw-blueprint/policies/presets/
├── discord.yaml       # Discord API 出站权限
├── docker.yaml        # Docker Hub 镜像拉取权限
├── huggingface.yaml   # HuggingFace Hub 访问权限
├── jira.yaml          # Jira API 集成权限
├── npm.yaml           # npm registry 访问权限
├── outlook.yaml       # Microsoft Outlook API 权限
├── pypi.yaml          # PyPI 包安装权限
├── slack.yaml         # Slack API 集成权限
└── telegram.yaml      # Telegram Bot API 权限
```

预设文件覆盖了 AI Agent 最常需要的服务访问权限。每个 YAML 文件是一个自包含的网络策略片段，可以独立加载并合并到沙盒的主策略中。

## 12.2 预设文件格式

预设文件遵循统一的格式：

```yaml
# 示例：pypi.yaml（推测结构，基于代码分析）
preset:
  name: pypi
  description: "Allow pip to install packages from PyPI"

network_policies:
  pypi:
    name: pypi
    endpoints:
      - host: pypi.org
        port: 443
        protocol: rest
      - host: files.pythonhosted.org
        port: 443
        protocol: rest
```

`preset:` 元数据头包含 `name` 和 `description`，用于 CLI 展示；`network_policies:` 部分是实际的策略内容，会被提取并合并到主策略中。

## 12.3 预设加载与解析

```javascript
// 文件: bin/lib/policies.js L18-32
function listPresets() {
  if (!fs.existsSync(PRESETS_DIR)) return [];
  return fs
    .readdirSync(PRESETS_DIR)
    .filter((f) => f.endsWith(".yaml"))
    .map((f) => {
      const content = fs.readFileSync(path.join(PRESETS_DIR, f), "utf-8");
      const nameMatch = content.match(/^\s*name:\s*(.+)$/m);
      const descMatch = content.match(/^\s*description:\s*"?([^"]*)"?$/m);
      return {
        file: f,
        name: nameMatch ? nameMatch[1].trim() : f.replace(".yaml", ""),
        description: descMatch ? descMatch[1].trim() : "",
      };
    });
}
```

这里使用正则表达式解析 YAML 文件中的元数据，而不是完整解析 YAML。这是一个刻意的选择：只需要提取两个字段（`name` 和 `description`），引入 YAML 解析库会增加不必要的依赖。

## 12.4 策略合并算法

```javascript
// 文件: bin/lib/policies.js L55-110
function applyPreset(sandboxName, presetName) {
  const presetContent = loadPreset(presetName);
  const presetEntries = extractPresetEntries(presetContent);

  // 获取当前策略
  let rawPolicy = runCapture(`openshell policy get --full ${sandboxName} 2>/dev/null`, ...);
  const currentPolicy = parseCurrentPolicy(rawPolicy);

  // 合并策略
  let merged;
  if (currentPolicy && currentPolicy.includes("network_policies:")) {
    // 将预设条目插入到 network_policies: 区块内
    const lines = currentPolicy.split("\n");
    const result = [];
    let inNetworkPolicies = false;
    let inserted = false;

    for (const line of lines) {
      const isTopLevel = /^\S.*:/.test(line);  // 顶级键检测

      if (line.trim().startsWith("network_policies:")) {
        inNetworkPolicies = true;
        result.push(line);
        continue;
      }

      if (inNetworkPolicies && isTopLevel && !inserted) {
        // 遇到下一个顶级键前，插入预设内容
        result.push(presetEntries);
        inserted = true;
        inNetworkPolicies = false;
      }

      result.push(line);
    }

    // 如果 network_policies 是最后一个 section，追加到末尾
    if (inNetworkPolicies && !inserted) {
      result.push(presetEntries);
    }

    merged = result.join("\n");
  } else if (currentPolicy) {
    // 当前策略没有 network_policies 段，追加
    merged = currentPolicy + "\n\nnetwork_policies:\n" + presetEntries;
  } else {
    // 策略为空，从头创建
    merged = "version: 1\n\nnetwork_policies:\n" + presetEntries;
  }

  // 写入临时文件并应用
  const tmpFile = path.join(os.tmpdir(), `nemoclaw-policy-${Date.now()}.yaml`);
  fs.writeFileSync(tmpFile, merged, "utf-8");
  try {
    run(`openshell policy set --policy "${tmpFile}" --wait ${sandboxName}`);
  } finally {
    fs.unlinkSync(tmpFile);
  }
}
```

合并算法处理了三种情况：
1. **现有策略包含 `network_policies:` 段**：将预设条目插入到该段内
2. **现有策略没有 `network_policies:` 段**：追加整个段
3. **策略为空**：从头创建完整的策略文件

算法通过行级扫描实现，使用"顶级键检测"（`/^\S.*:/`）来找到 `network_policies:` 段的结束位置。这个方法假设 YAML 使用标准缩进，是合理的假设。

## 12.5 临时文件的生命周期管理

```javascript
// 文件: bin/lib/policies.js L107-115
const tmpFile = path.join(os.tmpdir(), `nemoclaw-policy-${Date.now()}.yaml`);
fs.writeFileSync(tmpFile, merged, "utf-8");
try {
  run(`openshell policy set --policy "${tmpFile}" --wait ${sandboxName}`);
  console.log(`  Applied preset: ${presetName}`);
} finally {
  fs.unlinkSync(tmpFile);
}
```

`try/finally` 确保临时文件无论命令成功还是失败都会被删除。这防止了临时文件在失败时残留在系统中。注意临时文件名包含时间戳，避免并发冲突。

## 12.6 `--wait` 标志的意义

`openshell policy set --wait ${sandboxName}` 中的 `--wait` 表示等待策略热重载完成后才返回。这个同步等待是必要的——如果命令立即返回，后续的沙盒操作可能在新策略生效前就开始，导致被旧策略拦截。

## 12.7 已应用预设的追踪

```javascript
// 文件: bin/lib/policies.js L118-127
// 更新注册表
const sandbox = registry.getSandbox(sandboxName);
if (sandbox) {
  const pols = sandbox.policies || [];
  if (!pols.includes(presetName)) {
    pols.push(presetName);
  }
  registry.updateSandbox(sandboxName, { policies: pols });
}
```

已应用的预设名称列表存储在注册表中（`sandboxes.json` 的 `policies` 字段）。通过 `policy-list` 命令展示时，用 `●` 标记已应用，`○` 标记未应用：

```javascript
// 文件: bin/nemoclaw.js L279-283
allPresets.forEach((p) => {
  const marker = applied.includes(p.name) ? "●" : "○";
  console.log(`    ${marker} ${p.name} — ${p.description}`);
});
```

## 本章小结

策略预设机制是 NemoClaw 将复杂安全配置用户化的关键设计。行级 YAML 合并算法简单而有效，处理了空策略、有/无 `network_policies` 段等多种边界情况。`try/finally` 的临时文件管理和 `--wait` 的同步等待体现了对可靠性的重视。预设应用状态在注册表中的持久化，使得 `policy-list` 命令能准确展示当前的策略配置。
