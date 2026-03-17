# 第六章 沙盒注册表设计

> 当用户创建多个沙盒实例时，需要一个中心化的注册表来统一跟踪它们的配置状态和生命周期。NemoClaw 选择了工程上最简洁的方案——一个本地 JSON 文件，配合严格的 Unix 文件权限保护凭证安全。这种设计在单机开发场景下既优雅又实用。

## 6.1 本地注册表数据结构

NemoClaw 的沙盒注册表存储在用户主目录下的 `~/.nemoclaw/sandboxes.json` 文件中，由 `bin/lib/registry.js` 模块统一管理全部的读写操作。注册表的顶层数据结构简洁直观：

```javascript
// 文件: bin/lib/registry.js L9-18
const REGISTRY_FILE = path.join(
  process.env.HOME || "/tmp", ".nemoclaw", "sandboxes.json"
);

function load() {
  try {
    if (fs.existsSync(REGISTRY_FILE)) {
      return JSON.parse(fs.readFileSync(REGISTRY_FILE, "utf-8"));
    }
  } catch {}
  return { sandboxes: {}, defaultSandbox: null };
}
```

整个注册表由两个顶层字段组成：`sandboxes` 是一个以沙盒名称为键的映射对象，存储每个沙盒实例的完整配置信息；`defaultSandbox` 是一个字符串，记录当前默认沙盒的名称。`load()` 函数在注册表文件不存在或者 JSON 解析失败时，统一返回一个空的注册表对象而非抛出异常——这种容错设计使得系统在首次运行时无需任何显式的初始化步骤，也不会因为文件损坏而完全无法启动。

沙盒条目的注册过程记录了运行实例的全部关键元数据：

```javascript
// 文件: bin/lib/registry.js L41-56
function registerSandbox(entry) {
  const data = load();
  data.sandboxes[entry.name] = {
    name: entry.name,
    createdAt: entry.createdAt || new Date().toISOString(),
    model: entry.model || null,
    nimContainer: entry.nimContainer || null,
    provider: entry.provider || null,
    gpuEnabled: entry.gpuEnabled || false,
    policies: entry.policies || [],
  };
  if (!data.defaultSandbox) {
    data.defaultSandbox = entry.name;
  }
  save(data);
}
```

每个条目包含了沙盒名称、创建时间戳、使用的模型标识、NIM 容器配置、推理提供者类型、GPU 加速状态和已应用的策略列表。所有可选字段都有合理的空值或布尔假值作为默认，调用方无需在每次注册时提供完整的字段集合。

特别值得注意的是第 52 行的默认沙盒设置逻辑：只有当 `defaultSandbox` 当前为空时，新注册的沙盒才会被自动提升为默认。这意味着用户创建的第一个沙盒会自动成为系统默认，而后续创建的新沙盒不会静默覆盖用户此前的选择。这种遵循"最少惊讶原则"的设计减少了用户的认知负担。

## 6.2 完整的增删改查操作

注册表对外暴露了一组完整的增删改查接口函数，覆盖了沙盒管理的所有基本操作。

**更新操作**使用 `Object.assign` 进行浅层属性合并，调用方只需传入需要变更的字段：

```javascript
// 文件: bin/lib/registry.js L58-64
function updateSandbox(name, updates) {
  const data = load();
  if (!data.sandboxes[name]) return false;
  Object.assign(data.sandboxes[name], updates);
  save(data);
  return true;
}
```

函数返回布尔值而非在沙盒不存在时抛出异常，这种设计让调用方可以用简单的条件判断来优雅处理"目标沙盒不存在"这一常见边界场景，无需编写冗长的异常捕获逻辑。

**删除操作**不仅移除目标沙盒的条目，还需要处理默认沙盒指针可能失效的级联问题：

```javascript
// 文件: bin/lib/registry.js L66-76
function removeSandbox(name) {
  const data = load();
  if (!data.sandboxes[name]) return false;
  delete data.sandboxes[name];
  if (data.defaultSandbox === name) {
    const remaining = Object.keys(data.sandboxes);
    data.defaultSandbox = remaining.length > 0 ? remaining[0] : null;
  }
  save(data);
  return true;
}
```

当被删除的恰好是当前默认沙盒时，系统自动将剩余沙盒中的第一个提升为新的默认。如果没有剩余沙盒则将默认值设为空。这个级联逻辑防止了注册表进入"存在沙盒实例但默认指针悬空"的不一致状态。

## 6.3 默认沙盒的容错回退机制

默认沙盒的获取函数包含了额外的容错层，应对注册表数据可能出现的不一致情况：

```javascript
// 文件: bin/lib/registry.js L31-39
function getDefault() {
  const data = load();
  if (data.defaultSandbox && data.sandboxes[data.defaultSandbox]) {
    return data.defaultSandbox;
  }
  const names = Object.keys(data.sandboxes);
  return names.length > 0 ? names[0] : null;
}
```

这段代码应对了一种在实际使用中很可能发生的情况：用户手动编辑了注册表 JSON 文件，导致 `defaultSandbox` 字段指向了一个已经被删除或根本不存在的沙盒名称。在这种情况下，函数不会返回一个无效的名称，而是自动回退到第一个实际存在的沙盒。这种防御性编程风格在面向终端用户的命令行工具中尤为重要——工具应该尽最大努力完成用户的意图，而不是因为一个配置文件的小问题就完全拒绝工作。

## 6.4 凭证存储与安全防护

`credentials.js` 模块管理 API 密钥等高敏感凭证信息。凭证文件独立于注册表存储在 `~/.nemoclaw/credentials.json` 中，并施加了严格的 Unix 文件权限保护：

```javascript
// 文件: bin/lib/credentials.js L21-25
function saveCredential(key, value) {
  fs.mkdirSync(CREDS_DIR, { recursive: true, mode: 0o700 });
  const creds = loadCredentials();
  creds[key] = value;
  fs.writeFileSync(CREDS_FILE, JSON.stringify(creds, null, 2),
                   { mode: 0o600 });
}
```

这里实施了两层文件权限防护：目录权限 `0o700` 表示只有文件所有者可以进入、列出和修改该目录的内容；文件权限 `0o600` 表示只有文件所有者可以读取和写入凭证数据。同一台机器上的其他用户账户完全无法访问这些凭证信息。这种权限模型与 SSH 的 `~/.ssh/` 目录所采用的安全标准完全一致。

凭证的读取优先级设计也经过了仔细考量：

```javascript
// 文件: bin/lib/credentials.js L28-31
function getCredential(key) {
  if (process.env[key]) return process.env[key];
  const creds = loadCredentials();
  return creds[key] || null;
}
```

环境变量的优先级高于凭证文件。这种分层策略同时服务了两种截然不同的使用场景：在持续集成和自动化部署环境中，运维人员可以通过环境变量安全注入密钥而无需在构建机器上留下持久化的凭证文件；在本地开发环境中，凭证文件作为长期存储，让开发者不必在每次启动工具时重复输入密钥。

交互式密钥获取流程还包含了轻量级的格式校验逻辑：

```javascript
// 文件: bin/lib/credentials.js L64-65
if (!key || !key.startsWith("nvapi-")) {
  console.error("  Invalid key. Must start with nvapi-");
```

通过检查 `nvapi-` 前缀可以在不发起任何网络请求的情况下立即排除明显无效的密钥输入，避免用户在后续的 API 调用阶段才发现密钥格式错误。

## 6.5 注册表文件的安全写入

注册表自身的文件写入操作同样采用了保护性的权限设置：

```javascript
// 文件: bin/lib/registry.js L20-24
function save(data) {
  const dir = path.dirname(REGISTRY_FILE);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(REGISTRY_FILE,
    JSON.stringify(data, null, 2), { mode: 0o600 });
}
```

尽管注册表数据本身不直接包含密钥等高敏感信息，但沙盒条目中可能记录了推理端点地址、NIM 容器标识等在特定威胁模型下需要保密的运维信息。统一对所有 NemoClaw 的数据文件施加 `0o600` 权限是一种"防御在先"的安全策略——宁可过度保护也不要留下攻击面。

## 6.6 为什么选择本地 JSON 文件而非数据库

NemoClaw 当前的定位是面向单机环境的开发者工具，在这个使用场景下，本地 JSON 文件相比嵌入式数据库具有三个显著优势。第一是**零外部依赖**——不需要安装和维护任何数据库服务进程，降低了工具的部署门槛。第二是**可直接调试**——当注册表出现异常时，用户可以直接用任何文本编辑器打开 JSON 文件检查和修复数据，不需要学习数据库查询语言。第三是**写入语义简单**——`writeFileSync` 在绝大多数文件系统上保证了单次写入操作的原子性，不需要事务管理。

当然这种方案也有明确的局限性：不支持多进程并发写入（两个 `nemoclaw` 进程同时修改注册表可能导致后写入的数据覆盖先写入的变更），也不支持多台机器之间共享注册表状态。但对于 alpha 阶段的单机开发工具而言，简洁就是最好的工程选择。更重要的是，注册表模块对外暴露的函数接口（`load`、`save`、`getSandbox`、`registerSandbox`、`removeSandbox` 等）构成了一个清晰的抽象层——未来如果需要支持分布式场景，只需要替换这些函数的内部实现（例如切换到 SQLite 嵌入式数据库或远端状态服务），上层的所有调用代码可以保持完全不变。

## 本章小结

NemoClaw 的沙盒注册表采用本地 JSON 文件实现，以最小的复杂度提供了完整的沙盒实例增删改查和默认沙盒管理能力。默认沙盒的容错回退机制和删除操作的级联更新逻辑确保了注册表始终处于一致状态。凭证存储模块通过 `0o600` 文件权限和环境变量优先策略，在安全性与易用性之间取得了恰当的平衡。整个存储层的设计遵循"零依赖、可调试、接口抽象"三个原则，在满足当前单机场景需求的同时，为未来的架构演进预留了清晰的扩展路径。
