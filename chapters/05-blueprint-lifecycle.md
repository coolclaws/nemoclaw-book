# 第五章 Blueprint 生命周期

> Blueprint 是 NemoClaw 的编排核心——一个版本化的 Python 制品，精确描述"如何"创建沙盒、应用安全策略和配置推理服务。它的生命周期分为四个阶段：解析、验证、计划和应用，每个阶段都有独立的 TypeScript 模块负责，环环相扣又互不耦合。

## 5.1 四阶段管道模型

Blueprint 的执行遵循 resolve -> verify -> plan -> apply 的管道模式，这种设计明显借鉴了 Terraform 等成熟的基础设施即代码工具的架构思想。管道的每个阶段都是幂等的，可以在失败后单独重试而不会产生不可预期的副作用。

对应的源码模块清晰地分布在 `nemoclaw/src/blueprint/` 目录下：

| 阶段 | 模块 | 职责 |
|------|------|------|
| resolve | `resolve.ts` | 定位 Blueprint 制品，优先使用本地缓存 |
| verify | `verify.ts` | SHA-256 摘要校验 + 版本兼容性检查 |
| plan | `exec.ts` (action: plan) | 生成执行计划，预览将要创建的资源 |
| apply | `exec.ts` (action: apply) | 实际执行编排，创建沙盒并应用策略 |

为什么不将四个阶段合并为一个端到端的函数？因为阶段分离带来了极大的可调试性和故障定位效率。`resolve` 阶段失败通常指向网络连接或本地缓存损坏问题；`verify` 阶段失败意味着制品的完整性遭到破坏或版本不兼容；`plan` 阶段失败说明目标环境存在资源冲突；`apply` 阶段失败则是运行时的具体执行错误。每种失败模式都有截然不同的排查路径和修复策略，合并处理反而会模糊问题的根因。

## 5.2 Blueprint 解析与版本缓存

`resolve.ts` 模块负责将配置文件中指定的 Blueprint 版本号解析为本地文件系统上实际可用的制品路径。缓存策略的设计是这个模块的核心关注点：

```typescript
// 文件: nemoclaw/src/blueprint/resolve.ts L24-27
const CACHE_DIR = join(process.env.HOME ?? "/tmp",
                       ".nemoclaw", "blueprints");

export function getCachedBlueprintPath(version: string): string {
  return join(CACHE_DIR, version);
}
```

缓存目录采用 `~/.nemoclaw/blueprints/{version}/` 的结构，每个版本独占一个子目录，互不干扰。这种按版本隔离的缓存布局使得多个版本可以同时共存，便于在版本升级出现问题时快速切换回旧版本。

`resolveBlueprint` 函数实现了清晰的缓存优先逻辑：

```typescript
// 文件: nemoclaw/src/blueprint/resolve.ts L62-80
export async function resolveBlueprint(
    config: NemoClawConfig): Promise<ResolvedBlueprint> {
  const version = config.blueprintVersion;
  if (version !== "latest" && isCached(version)) {
    const manifest = readCachedManifest(version);
    if (manifest) {
      return { version, localPath: getCachedBlueprintPath(version),
               manifest, cached: true };
    }
  }
  return fetchBlueprint(config.blueprintRegistry, version);
}
```

这里 `version !== "latest"` 这个条件判断揭示了重要的缓存语义：当版本号为具体数字（如 `"0.1.0"`）时，本地缓存中的制品被视为权威副本，直接使用无需远端校验；但当版本号为 `"latest"` 这个浮动标签时，即使本地存在缓存也必须重新从远端获取，以确保始终使用最新版本。这是"确定性版本走缓存、浮动版本走网络"策略的典型实现。

Blueprint 的清单文件 `blueprint.yaml` 中包含了元数据和约束信息：

```typescript
// 文件: nemoclaw/src/blueprint/resolve.ts L9-15
export interface BlueprintManifest {
  version: string;
  minOpenShellVersion: string;
  minOpenClawVersion: string;
  profiles: string[];
  digest: string;
}
```

`profiles` 字段支持同一个 Blueprint 制品根据不同的使用场景应用不同的配置参数集（例如 `default` 严格模式和 `relaxed` 宽松模式），这与安全策略文件头部注释中提到的"策略分层"设计思路相呼应。

## 5.3 SHA-256 摘要验证与兼容性检查

`verify.ts` 模块承担 Blueprint 制品的完整性校验职责。摘要计算算法将目录中所有文件的相对路径和内容一同纳入哈希运算：

```typescript
// 文件: nemoclaw/src/blueprint/verify.ts L71-79
function computeDirectoryDigest(dirPath: string): string {
  const hash = createHash("sha256");
  const files = collectFiles(dirPath).sort();
  for (const file of files) {
    hash.update(file); // include relative path
    hash.update(readFileSync(join(dirPath, file)));
  }
  return hash.digest("hex");
}
```

这段代码有两个值得关注的实现细节。第一，文件列表在进入哈希运算前经过了字母排序（`.sort()`），消除了不同操作系统文件系统遍历顺序差异对摘要值的影响，保证了跨平台的确定性。第二，哈希输入同时包含文件的相对路径字符串和二进制内容，这意味着仅仅重命名或移动一个文件（即使内容完全不变）也会导致摘要值变化，从而被检测为篡改。

兼容性检查函数验证当前环境是否满足 Blueprint 声明的最低版本要求：

```typescript
// 文件: nemoclaw/src/blueprint/verify.ts L59-69
function satisfiesMinVersion(actual: string, minimum: string): boolean {
  const aParts = actual.split(".").map(Number);
  const mParts = minimum.split(".").map(Number);
  for (let i = 0; i < Math.max(aParts.length, mParts.length); i++) {
    const a = aParts[i] ?? 0;
    const m = mParts[i] ?? 0;
    if (a > m) return true;
    if (a < m) return false;
  }
  return true;
}
```

版本比较采用逐段数字对比的简洁实现，没有引入 semver 等第三方库。这个选择是经过深思熟虑的——Blueprint 的版本约束只需要"大于等于"这一种语义，不需要处理预发布标签、构建元数据等复杂的语义化版本规则。减少一个依赖就是减少一个潜在的故障点和安全风险。

## 5.4 Blueprint 执行：跨语言子进程协议

`exec.ts` 是 TypeScript 插件与 Python 编排器之间的通信桥梁。它通过子进程调用 Blueprint 目录中的 Python 脚本来执行实际的编排操作：

```typescript
// 文件: nemoclaw/src/blueprint/exec.ts L58-66
const proc = spawn("python3", args, {
  cwd: options.blueprintPath,
  env: {
    ...process.env,
    NEMOCLAW_BLUEPRINT_PATH: options.blueprintPath,
    NEMOCLAW_ACTION: options.action,
  },
  stdio: ["pipe", "pipe", "pipe"],
});
```

与 `connect.ts` 中继承终端输入输出不同，这里使用 `"pipe"` 模式完全捕获子进程的所有输出流。TypeScript 侧通过解析标准输出中的约定格式行来提取运行元信息：

```typescript
// 文件: nemoclaw/src/blueprint/exec.ts L80-81
const runIdMatch = output.match(/^RUN_ID:(.+)$/m);
```

这是一种简洁高效的进程间通信协议设计：Python 编排器在标准输出中发送以 `RUN_ID:` 为前缀的特殊行，TypeScript 侧通过正则表达式匹配提取其中的运行标识。标准错误输出则专门作为日志通道，由 TypeScript 侧转发为用户可见的警告消息。这种"标准输出传数据、标准错误传日志"的分离方式是经典的 Unix 设计哲学在跨语言场景中的实践应用。

## 5.5 状态持久化与回滚支撑

`state.ts` 模块将 Blueprint 的每次执行状态持久化到 `~/.nemoclaw/state/nemoclaw.json` 文件中，为后续的状态查询和故障回滚提供必要的上下文信息：

```typescript
// 文件: nemoclaw/src/blueprint/state.ts L9-18
export interface NemoClawState {
  lastRunId: string | null;
  lastAction: string | null;
  blueprintVersion: string | null;
  sandboxName: string | null;
  migrationSnapshot: string | null;
  hostBackupPath: string | null;
  createdAt: string | null;
  updatedAt: string;
}
```

状态结构中的 `migrationSnapshot` 和 `hostBackupPath` 两个字段特别重要——它们记录了从宿主安装迁移到沙盒环境时创建的快照和备份路径，是 `eject` 回滚命令能够正确还原宿主环境的关键依据。`clearState` 函数的实现也很巧妙：它不是删除状态文件，而是将内容重置为空白对象，保留了文件本身作为"系统曾经运行过"的历史痕迹。

## 5.6 为什么版本化 Blueprint 而非即席脚本

Blueprint 版本化设计的核心动机来自一个实际的运维痛点：**编排逻辑会随着项目迭代而演进，但已经部署的沙盒在回滚时需要使用当初创建它的那个版本的编排逻辑**。如果使用无版本管理的即席脚本，那么在脚本更新后对旧沙盒执行回滚操作，很可能因为脚本行为已经改变而产生不可预期的结果。版本化 Blueprint 配合状态文件中记录的 `blueprintVersion` 字段，确保了创建操作和回滚操作始终使用完全相同版本的编排逻辑，从根本上消除了版本漂移的风险。

`fetch.ts` 模块虽然目前尚未实现远端下载功能，但其接口设计已经为从 OCI 容器注册表拉取 Blueprint 制品预留了完整的扩展点，使得 Blueprint 未来可以像容器镜像一样在团队之间标准化分发。

## 本章小结

Blueprint 生命周期的四阶段管道模型将复杂的编排过程分解为解析、验证、计划和应用四个可独立调试和重试的步骤。SHA-256 摘要验证结合文件路径哈希确保了制品的完整性和不可篡改性，按版本隔离的缓存设计避免了重复的网络下载开销。子进程通信协议以标准输出和标准错误的角色分离为基础，实现了 TypeScript 与 Python 之间的松耦合数据交换。状态持久化机制为回滚操作保存了必要的上下文，版本化的 Blueprint 设计从根本上杜绝了编排逻辑漂移的运维风险。下一章我们将研究沙盒注册表的设计，了解多沙盒环境下的实例管理和凭证安全存储机制。
