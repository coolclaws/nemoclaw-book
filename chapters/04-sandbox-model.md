# 第四章 OpenShell 沙盒模型

> 安全策略不应该是事后补丁，而应该是架构的基石。NemoClaw 通过一个声明式 YAML 策略文件定义了文件系统、网络和进程三个维度的隔离规则，由 OpenShell 运行时在 Linux 内核层面强制执行，实现了真正的"默认拒绝"安全模型。

## 4.1 OpenShell 容器运行时概述

OpenShell 是 NVIDIA Agent Toolkit 中专为智能体工作负载设计的安全容器运行时。它与传统 Docker 容器的关键区别在于：OpenShell 不仅提供资源隔离，还内置了应用层的网络流量拦截、推理请求路由和安全策略热更新能力。对于自主智能体这种行为不可完全预测的工作负载，这些额外的安全机制至关重要。

NemoClaw 与 OpenShell 的交互主要通过两个接口完成：`openshell` 命令行工具和 YAML 格式的策略文件。`connect.ts` 展示了最直接的交互方式——通过子进程调用连接到运行中的沙盒：

```typescript
// 文件: nemoclaw/src/commands/connect.ts L20-23
const proc = spawn("openshell", ["sandbox", "connect", sandboxName], {
  stdio: "inherit",
});
```

`stdio: "inherit"` 将子进程的标准输入输出直接绑定到当前终端，用户"进入"沙盒后的交互体验与通过 SSH 登录远程服务器几乎完全一致。当检测到 `openshell` 命令不存在时，代码通过识别 `ENOENT` 错误给出明确的安装提示，而非让用户面对一个晦涩难懂的堆栈跟踪信息。这种对错误场景的周到处理体现了项目对用户体验的重视。

## 4.2 文件系统策略：精确的读写分离

沙盒的文件系统策略通过白名单机制精确定义了哪些路径可以读取、哪些路径可以写入：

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

`read_only` 列表覆盖了智能体正常运行所需的系统路径：`/usr` 和 `/lib` 包含系统二进制文件和共享库，`/proc` 提供进程信息的虚拟文件系统接口，`/app` 存放应用程序代码，`/etc` 包含系统配置，`/var/log` 用于读取日志。智能体可以读取所有这些路径的内容来完成正常工作，但没有权限修改其中任何一个字节。

可写路径被严格限制为两个目录：`/sandbox` 是智能体的专属工作空间，所有持久化数据都必须写入这里；`/tmp` 是标准的临时文件目录，供程序存放运行时临时数据。`/dev/null` 的可写权限是 Linux 程序正常运行的基本需求，许多程序会将不需要的输出重定向到这个特殊设备文件。

`include_workdir: true` 表示容器的工作目录会自动包含在可写路径集合中。这个看似不起眼的标志实际上提高了策略的可移植性——当容器的工作目录从 `/sandbox` 变更为其他路径时，无需手动更新策略文件。

为什么不使用 Docker 原生的卷挂载机制来控制读写权限？根本原因是粒度不够。Docker 只能在卷（volume）级别设置整体的只读或读写属性，而 Landlock 安全模块可以对文件系统中的任意路径进行独立的访问控制。此外，Landlock 运行在 Linux 安全模块层，其安全保证比用户空间的容器运行时更为坚固。

## 4.3 网络命名空间隔离与出站控制

网络策略是整个沙盒安全模型中最复杂也最关键的部分。策略文件定义了多个命名策略组，每组精确控制特定服务场景下的网络访问权限：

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

这段配置有几个关键的设计决策值得深入理解。首先，每个策略组都包含 `binaries` 字段，这意味着网络规则不仅限制"可以访问哪个目标地址"，还限制"哪个程序可以发起访问"。在上面的例子中，只有 `/usr/local/bin/claude` 这个特定的可执行文件才被允许连接 `api.anthropic.com`，沙盒内的其他任何进程即使知道目标地址也无法建立网络连接。这种双重约束大幅缩小了攻击面。

其次，`tls: terminate` 指示 OpenShell 网关终止并重建 TLS 连接。网关作为中间人解密流量后可以在应用层检查请求内容是否符合策略规则，然后重新加密转发。`enforcement: enforce` 将策略设为强制模式，任何违规请求都会被立即阻断而非仅仅记录告警。

NVIDIA 推理端点有独立的策略组配置：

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

策略文件还为 GitHub 代码托管、ClawHub 插件市场、npm 包注册表和 Telegram 消息推送定义了各自独立的网络策略组。OpenClaw 自身的端点（`openclaw.ai`、`docs.openclaw.ai`）被限制为仅允许 GET 和 POST 两种 HTTP 方法，并且只有 `openclaw` 二进制可以发起访问。这种按服务分组、按二进制限制的精细控制充分体现了最小权限原则的工程实践。

## 4.4 进程策略：无特权运行

```yaml
# 文件: nemoclaw-blueprint/policies/openclaw-sandbox.yaml L36-38
process:
  run_as_user: sandbox
  run_as_group: sandbox
```

沙盒内的所有进程都以专用的 `sandbox` 非特权用户身份运行。这是防止容器逃逸的一道关键防线——即使智能体通过某种方式获得了在容器内执行任意代码的能力，它也无法利用 root 权限来修改系统配置、加载内核模块或安装持久化后门。策略文件头部注释中明确将"禁止权限提升"列为核心设计原则之一。

## 4.5 Landlock 兼容模式

```yaml
# 文件: nemoclaw-blueprint/policies/openclaw-sandbox.yaml L33-34
landlock:
  compatibility: best_effort
```

Landlock 是 Linux 5.13 版本引入的安全模块，`best_effort` 兼容模式意味着在不支持 Landlock 的较旧内核上，系统会尽力应用可用的安全限制并优雅降级，而非直接拒绝启动沙盒。这是一个兼顾安全性与实用性的务实选择——NemoClaw 的目标用户可能运行在从 Ubuntu 20.04 到最新版本的各种环境中，完美的安全保障不应该成为阻碍可用性的绊脚石。当然，系统会通过日志明确告知用户当前的安全降级状态，确保操作员对实际的安全水平有准确的认知。

## 4.6 为什么"默认拒绝"是正确的安全范式

策略文件头部的注释清楚地表达了核心安全哲学：

```yaml
# 文件: nemoclaw-blueprint/policies/openclaw-sandbox.yaml L5-6
# Principle: deny by default, allow only what's needed for core functionality.
```

在安全策略的设计中存在两种截然对立的范式："默认允许、逐项禁止"和"默认拒绝、逐项允许"。前者要求安全工程师穷举所有可能的危险操作并逐一封堵，这在面对大语言模型驱动的不确定行为时注定是不完备的。后者则只需要确保白名单覆盖了业务正常运行的最小需求集——遗漏一项只会导致功能暂时不可用，而非安全漏洞。

策略的可更新性也经过了精心分级。网络策略被标记为"运行时可热更新"——当智能体需要访问新的 API 端点时，操作员可以动态添加网络规则而无需重建沙盒。但文件系统策略和进程策略在沙盒创建时即被锁定，后续无法在线修改。这种分级设计反映了不同安全维度的风险评估：网络端点的变更相对可控，而文件系统权限和进程特权的变更可能带来根本性的安全风险。

## 本章小结

NemoClaw 的沙盒安全模型通过一个声明式 YAML 策略文件定义了三个维度的隔离边界：文件系统的读写分离将所有数据变更限制在 `/sandbox` 和 `/tmp` 两个目录中，网络策略通过目标主机白名单加发起程序限制实现精细的出站流量控制，进程策略强制所有容器内进程以非特权用户身份运行。Landlock 的 `best_effort` 模式在安全性与兼容性之间取得了务实的平衡。下一章我们将追踪 Blueprint 的完整生命周期，了解这些安全策略是如何被编排并应用到实际运行的沙盒中的。
