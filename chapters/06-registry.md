# 第 6 章 沙盒注册表设计

> 注册表是系统的记忆。NemoClaw 用一个 600 权限的 JSON 文件记住了你创建的每一个沙盒。

## 6.1 注册表的存储位置

```javascript
// 文件: bin/lib/registry.js L8-10
const REGISTRY_FILE = path.join(
  process.env.HOME || "/tmp",
  ".nemoclaw", "sandboxes.json"
);
```

注册表存储在用户主目录的 `~/.nemoclaw/sandboxes.json`。选择用户主目录而非系统目录，有几个原因：

- 无需 root 权限即可读写
- 每个用户有独立的沙盒空间
- 随用户账户自然隔离

## 6.2 数据结构

注册表的 JSON 格式如下：

```json
{
  "sandboxes": {
    "my-assistant": {
      "name": "my-assistant",
      "createdAt": "2026-03-15T10:30:00.000Z",
      "model": "nvidia/nemotron-3-super-120b-a12b",
      "nimContainer": "nemoclaw-nim-my-assistant",
      "provider": "nvidia-nim",
      "gpuEnabled": false,
      "policies": ["pypi", "npm"]
    }
  },
  "defaultSandbox": "my-assistant"
}
```

每个沙盒条目包含了运行时需要的所有元数据：模型配置、GPU 状态、已应用的策略列表。

## 6.3 文件安全权限

```javascript
// 文件: bin/lib/registry.js L24-28
function save(data) {
  const dir = path.dirname(REGISTRY_FILE);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(REGISTRY_FILE, JSON.stringify(data, null, 2), { mode: 0o600 });
}
```

`mode: 0o600` 意味着只有文件所有者可以读写，其他用户和组没有任何权限。目录权限 `0o700` 同样限制只有所有者可以列目录。

这两个权限设置非常重要——注册表可能包含模型名称、提供者配置等敏感信息，限制访问权限是最基本的安全措施。

## 6.4 CRUD 操作

注册表提供完整的增删改查接口：

### 查询单个沙盒

```javascript
// 文件: bin/lib/registry.js L30-33
function getSandbox(name) {
  const data = load();
  return data.sandboxes[name] || null;
}
```

### 注册新沙盒

```javascript
// 文件: bin/lib/registry.js L40-55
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

**第一个注册的沙盒自动成为默认沙盒**——这是一个对新用户友好的设计，避免了"创建了沙盒但不知道怎么连接"的困惑。

### 更新沙盒

```javascript
// 文件: bin/lib/registry.js L57-63
function updateSandbox(name, updates) {
  const data = load();
  if (!data.sandboxes[name]) return false;
  Object.assign(data.sandboxes[name], updates);
  save(data);
  return true;
}
```

`Object.assign` 实现的是**浅合并**——只更新传入的字段，保留其他字段不变。这允许分步构建沙盒元数据（先注册名称，再更新模型，再更新策略）。

### 删除沙盒

```javascript
// 文件: bin/lib/registry.js L65-77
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

删除默认沙盒时，自动将第一个剩余沙盒设为新的默认。这防止了默认沙盒指向不存在沙盒的"孤儿引用"问题。

## 6.5 默认沙盒的容错逻辑

```javascript
// 文件: bin/lib/registry.js L35-42
function getDefault() {
  const data = load();
  if (data.defaultSandbox && data.sandboxes[data.defaultSandbox]) {
    return data.defaultSandbox;
  }
  // 如果默认沙盒丢失，回退到第一个
  const names = Object.keys(data.sandboxes);
  return names.length > 0 ? names[0] : null;
}
```

`getDefault` 不仅读取 `defaultSandbox` 字段，还**验证其指向的沙盒是否真实存在**。如果不存在（可能被手动删除），自动回退到第一个沙盒。这种防御性设计让系统在注册表部分损坏时仍能正常工作。

## 6.6 每次读取都从磁盘加载

```javascript
// 文件: bin/lib/registry.js L12-22
function load() {
  try {
    if (fs.existsSync(REGISTRY_FILE)) {
      return JSON.parse(fs.readFileSync(REGISTRY_FILE, "utf-8"));
    }
  } catch {}
  return { sandboxes: {}, defaultSandbox: null };
}
```

注意：`load()` 在每次操作时都从磁盘读取，没有内存缓存。这是一个**简单但正确的设计**——NemoClaw 的操作频率很低（用户手动执行命令），不需要缓存，而每次读磁盘确保了多进程并发时的数据一致性。

## 6.7 注册表在 Onboarding 中的使用流程

注册表在七步 Onboarding 过程中被多次操作：

1. `createSandbox`：`registry.registerSandbox({ name, gpuEnabled })`
2. `setupNim`：`registry.updateSandbox(sandboxName, { model, provider, nimContainer })`
3. `setupInference`：`registry.updateSandbox(sandboxName, { model, provider })`
4. `setupPolicies`：`registry.updateSandbox(sandboxName, { policies: [...] })`

这个分步更新模式清晰地体现了 Onboarding 的阶段性——每个步骤只更新自己负责的字段。

## 本章小结

NemoClaw 的沙盒注册表是一个精心设计的简单系统：600 权限的 JSON 文件，每次操作读磁盘保证一致性，默认沙盒自动管理防止孤儿引用。它的简单性本身就是设计的一部分——对于用户通常只有几个沙盒的场景，复杂的数据库或缓存机制是过度设计。
