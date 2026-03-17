# 第 11 章 网络策略引擎

> "默认拒绝"是零信任安全的核心原则。NemoClaw 的网络策略从最严格的基线出发，通过声明式 YAML 精确描述每一条允许的出站连接。

## 11.1 基础策略文件

```yaml
# 文件: nemoclaw-blueprint/policies/openclaw-sandbox.yaml L1-55
version: 1

filesystem_policy:
  include_workdir: true
  read_only:
    - /usr
    - /lib
    - /proc
    - /dev/urandom
    - /app
    - /etc
    - /var/log
  read_write:
    - /sandbox
    - /tmp
    - /dev/null

landlock:
  compatibility: best_effort

process:
  run_as_user: sandbox
  run_as_group: sandbox

network_policies:
  claude_code:
    name: claude_code
    endpoints:
      - host: api.anthropic.com
        port: 443
        protocol: rest
        enforcement: enforce
        tls: terminate
        rules:
          - allow: { method: "*", path: "/**" }
```

这个基础策略定义了三类约束：

### 文件系统策略

| 路径 | 权限 | 说明 |
|------|------|------|
| `/usr`, `/lib`, `/etc` 等 | 只读 | 系统文件不可修改 |
| `/sandbox`, `/tmp` | 读写 | Agent 工作目录 |
| `/dev/null` | 读写 | 标准 sink |

### Landlock 配置

`compatibility: best_effort` 表示如果内核不支持完整的 Landlock 功能，降级而非报错。这是一个可用性与安全性的权衡——在不支持 Landlock v3+ 的旧内核上，系统仍能运行（虽然保护级别降低）。

### 默认允许的网络出站

基础策略只允许 `api.anthropic.com:443`，这是 OpenClaw 本身运行所必需的（Claude Code 的 API 调用）。所有其他出站连接都被拒绝，需要通过策略预设或动态审批来开放。

## 11.2 网络策略的语义

```yaml
# 示例策略条目
network_policies:
  claude_code:
    name: claude_code
    endpoints:
      - host: api.anthropic.com
        port: 443
        protocol: rest
        enforcement: enforce
        tls: terminate
        rules:
          - allow: { method: "*", path: "/**" }
```

关键字段语义：

| 字段 | 值 | 含义 |
|------|-----|------|
| `enforcement` | `enforce` | 严格执行，违规请求被阻断 |
| `tls` | `terminate` | OpenShell Gateway 终止 TLS，检查内容 |
| `rules` | `allow: method: "*"` | 允许所有 HTTP 方法 |
| `rules` | `allow: path: "/**"` | 允许所有路径 |

`tls: terminate` 是一个重要的安全能力——Gateway 作为 TLS 中间人，可以检查加密流量的内容，而沙盒内的应用只看到明文（至 Gateway 的连接）。

## 11.3 热重载机制

网络策略支持**运行时热重载**，无需重启沙盒：

```
README.md 保护层表格:
| Network | Blocks unauthorized outbound connections. | Hot-reloadable at runtime. |
| Inference | Reroutes model API calls to controlled backends. | Hot-reloadable at runtime. |
```

网络策略和推理路由都可以热更新，而文件系统策略和进程策略在沙盒创建时锁定，不可修改。这个区分非常合理：

- **文件系统和进程约束**：这些是沙盒的基本安全保证，不应在运行时改变
- **网络策略**：随着 Agent 的工作内容变化，需要灵活开放或收紧出站规则

## 11.4 OpenShell TUI 审批流

当 Agent 试图访问策略外的主机时：

```
README.md L118-120:
When the agent tries to reach an unlisted host, OpenShell blocks the request
and surfaces it in the TUI for operator approval.
```

这个"阻断 + 人工审批"的流程是 NemoClaw 安全设计的精华：

1. Agent 发出出站请求
2. OpenShell Gateway 检查策略，发现目标主机未在白名单
3. 请求被阻断，并在 TUI 中显示审批提示
4. Operator（人类）可以选择：允许一次、添加到白名单、或永久拒绝

这个设计将安全决策权保留在人类手中，而不是让 AI Agent 自主决定自己的网络访问权限。

## 11.5 策略的静态字段 vs 动态字段

NemoClaw 文档中明确区分了两类字段：

```
README.md 保护层表格（组合理解）:
| Filesystem | Prevents reads/writes outside /sandbox and /tmp. | Locked at sandbox creation. |
| Process    | Blocks privilege escalation and dangerous syscalls. | Locked at sandbox creation. |
```

**创建时锁定**的字段：
- `filesystem_policy`：文件系统访问边界
- `process`：用户/组配置、syscall 过滤
- `landlock`：文件系统访问控制配置

**可热更新**的字段：
- `network_policies`：出站网络规则
- 推理路由配置

这种设计反映了一个重要的安全原则：**最核心的约束应该是不可绕过的**。即使有人入侵了沙盒内的系统，也无法通过修改网络策略来提升文件系统权限。

## 11.6 策略查询接口

运维人员可以通过 openshell 查询当前策略：

```bash
# 由 policies.js 调用
openshell policy get --full {sandboxName}
```

返回值包含元数据头（Version, Hash 等）和实际 YAML 内容，通过 `---` 分隔：

```javascript
// 文件: bin/lib/policies.js L63-70
function parseCurrentPolicy(raw) {
  if (!raw) return "";
  const sep = raw.indexOf("---");
  if (sep === -1) return raw;
  return raw.slice(sep + 3).trim();
}
```

这个解析函数处理了 openshell 输出格式的特殊性——元数据头与 YAML 内容之间的 `---` 分隔符。

## 本章小结

NemoClaw 的网络策略引擎基于"默认拒绝"原则，通过 YAML 声明的白名单精确控制出站流量。热重载能力和 TUI 审批流程共同构成了动态的安全运维机制。静态字段（文件系统、进程）与动态字段（网络、推理）的明确区分，确保了核心安全约束的不可绕过性。
