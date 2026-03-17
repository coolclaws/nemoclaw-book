# 第四章 OpenShell 沙盒模型

> 安全策略不应该是事后补丁，而应该是架构的基石。NemoClaw 通过一个 YAML 策略文件定义了文件系统、网络和进程三个维度的隔离规则，由 OpenShell 运行时在内核层面强制执行，实现了真正的"默认拒绝"安全模型。

## 4.1 OpenShell 容器运行时概述

OpenShell 是 NVIDIA Agent Toolkit 中的安全容器运行时，它与传统 Docker 容器的关键区别在于：OpenShell 专门为智能体工作负载设计，内置了网络拦截、推理路由和策略热更新能力。

NemoClaw 与 OpenShell 的交互主要通过两个接口：`openshell` CLI 命令和 YAML 策略文件。`connect.ts` 展示了最直接的交互方式：

```typescript
// 文件: nemoclaw/src/commands/connect.ts L20-23
const proc = spawn("openshell", ["sandbox", "connect", sandboxName], {
  stdio: "inherit",
});
```

`stdio: "inherit"` 将子进程的标准输入输出直接绑定到当前终端，用户"进入"沙盒后，体验与 SSH 登录远程服务器几乎一致。当 `openshell` 未安装时，代码通过检测 `ENOENT` 错误给出明确提示，而非让用户面对一个晦涩的堆栈跟踪。

## 4.2 文件系统策略：读写分离

沙盒的文件系统策略定义了哪些路径可读、哪些可写：

```yaml
# 文件: nemoclaw-blueprint/policies/openclaw-sandbox.yaml L18-31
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
```

`read_only` 列表中的路径覆盖了系统二进制文件（`/usr`、`/lib`）、进程信息（`/proc`）、应用代码（`/app`）和配置文件（`/etc`）。智能体可以读取这些路径以正常运行，但不能修改它们。

`read_write` 只开放了两个目录：`/sandbox` 是智能体的工作空间，`/tmp` 是临时文件目录。这意味着智能体产生的所有持久化数据都必须写入 `/sandbox`，便于审计和备份。`/dev/null` 的可写权限是 Linux 程序正常运行的基本需求。

`include_workdir: true` 表示容器的工作目录（通常是 `/sandbox`）自动包含在可写路径中。这个标志避免了在策略文件中硬编码工作目录路径，提高了策略的可移植性。

为什么不直接使用 Docker 的卷挂载来控制读写权限？因为 Docker 的权限控制粒度不够——它只能在卷级别设置只读，而 Landlock 可以精确到单个路径。此外，Docker 的安全边界在宿主内核层面存在已知的逃逸风险，而 Landlock 是 Linux 5.13+ 引入的安全模块，提供了更细粒度的文件系统访问控制。

## 4.3 网络命名空间隔离

网络策略是沙盒安全模型中最复杂的部分。策略文件定义了多个命名策略组，每组控制特定服务的网络访问：

```yaml
# 文件: nemoclaw-blueprint/policies/openclaw-sandbox.yaml L41-61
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
    binaries:
      - { path: /usr/local/bin/claude }
```

几个关键设计决策值得解读。首先，每个策略组都有 `binaries` 字段——网络规则不仅限制"访问哪里"，还限制"谁来访问"。只有 `/usr/local/bin/claude` 才能连接 `api.anthropic.com`，其他进程即使知道目标地址也无法建立连接。

其次，`tls: terminate` 表示 OpenShell 网关会终止 TLS 连接并重新加密，从而可以在应用层检查请求内容。`enforcement: enforce` 表示策略为强制模式，违规请求会被直接阻断。

NVIDIA 推理端点的策略同样限制了可调用的二进制：

```yaml
# 文件: nemoclaw-blueprint/policies/openclaw-sandbox.yaml L63-81
  nvidia:
    endpoints:
      - host: integrate.api.nvidia.com
        port: 443
        protocol: rest
        enforcement: enforce
        tls: terminate
    binaries:
      - { path: /usr/local/bin/claude }
      - { path: /usr/local/bin/openclaw }
```

注意 `openclaw` 被允许访问 NVIDIA API 而 `claude` 也被允许——这是因为 OpenClaw 可能通过 Claude 作为底层推理客户端发起请求。

策略文件还为 GitHub、ClawHub、npm 注册表和 Telegram Bot API 定义了独立的网络策略组。OpenClaw 相关的端点（`openclaw.ai`、`docs.openclaw.ai`）仅允许 GET 和 POST 方法，并且只有 `openclaw` 二进制可以访问，这体现了最小权限原则。

## 4.4 进程策略：无特权用户

```yaml
# 文件: nemoclaw-blueprint/policies/openclaw-sandbox.yaml L36-38
process:
  run_as_user: sandbox
  run_as_group: sandbox
```

沙盒内的所有进程以 `sandbox` 用户身份运行，而非 root。这是一道重要的防线——即使智能体找到了某种方式执行任意代码，它也无法获得 root 权限来修改系统配置或安装 rootkit。策略文件头部的注释明确提到了"no privilege escalation"作为设计原则。

## 4.5 Landlock 兼容模式

```yaml
# 文件: nemoclaw-blueprint/policies/openclaw-sandbox.yaml L33-34
landlock:
  compatibility: best_effort
```

`best_effort` 模式意味着在不支持 Landlock 的老旧内核上，策略会优雅降级而非直接失败。这是一个务实的选择——NemoClaw 的目标用户可能运行在 Ubuntu 22.04（Linux 5.15，支持 Landlock）或更早的系统上。完美安全不应该成为可用性的障碍，但代码通过日志警告用户降级情况，确保安全状态的透明性。

## 4.6 为什么"默认拒绝"是正确的方法

策略文件头部的注释道出了核心哲学：

```yaml
# 文件: nemoclaw-blueprint/policies/openclaw-sandbox.yaml L5-6
# Principle: deny by default, allow only what's needed for core functionality.
# Dynamic updates (network_policies, inference) can be applied post-creation
```

"默认允许、逐项禁止"的策略模型在实践中注定失败——你永远无法穷举所有危险操作。而"默认拒绝、逐项允许"则只需要确保白名单是完整的。当智能体尝试访问未列入白名单的主机时，OpenShell 会阻断请求并在 TUI 中展示给操作员审批，形成了一个持续反馈的安全闭环。

同时，网络策略标记为"Hot-reloadable at runtime"（可在运行时热更新），而文件系统和进程策略则"Locked at sandbox creation"（创建时锁定）。这种区分反映了不同策略的风险等级：网络端点可能需要动态调整（例如添加新的 API 服务），但文件系统和进程权限变更风险更高，需要重新创建沙盒。

## 本章小结

NemoClaw 的沙盒模型通过一个声明式 YAML 策略文件定义了三维安全边界：文件系统的读写分离将数据限制在 `/sandbox` 和 `/tmp`，网络策略通过主机白名单加二进制限制实现精细的出站控制，进程策略强制以非特权用户运行。Landlock 的 `best_effort` 模式兼顾了安全性与兼容性。下一章我们将追踪 Blueprint 的完整生命周期，看看这些策略是如何被应用到实际沙盒中的。
