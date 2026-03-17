# 第 13 章 多层保护架构

> 纵深防御（Defense in Depth）不是把同一道墙建得更厚，而是建多道不同类型的墙。NemoClaw 的四层保护各自独立，任何一层被绕过，其他层仍然有效。

## 13.1 四层保护一览

```
README.md 保护层表格:
| Layer      | What it protects                                    | When it applies             |
|------------|-----------------------------------------------------|-----------------------------|
| Network    | Blocks unauthorized outbound connections.           | Hot-reloadable at runtime.  |
| Filesystem | Prevents reads/writes outside /sandbox and /tmp.   | Locked at sandbox creation. |
| Process    | Blocks privilege escalation and dangerous syscalls. | Locked at sandbox creation. |
| Inference  | Reroutes model API calls to controlled backends.    | Hot-reloadable at runtime.  |
```

## 13.2 第一层：网络隔离（netns）

Linux 网络命名空间（Network Namespace，netns）为沙盒提供了完全独立的网络栈：

- 独立的路由表
- 独立的网络接口
- 独立的防火墙规则

沙盒内的 OpenClaw Agent 无法直接看到宿主机的网络，所有出站流量都必须通过 OpenShell Gateway 转发。Gateway 在转发时应用网络策略，未授权的请求直接被丢弃。

这一层的优势在于它是**操作系统级别的隔离**——即使沙盒内有漏洞，攻击者也无法绕过内核的 netns 边界。

## 13.3 第二层：文件系统访问控制（Landlock）

```yaml
# 文件: nemoclaw-blueprint/policies/openclaw-sandbox.yaml L17-32
filesystem_policy:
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
```

Landlock 是 Linux 5.13+ 引入的沙盒机制，允许非特权进程限制自身的文件系统访问权限。与 AppArmor/SELinux 不同，Landlock 不需要 root 配置，沙盒可以自我约束。

NemoClaw 的文件系统策略将 Agent 限制在 `/sandbox` 和 `/tmp` 两个目录的写入权限内。即使 Agent 被提示注入攻击诱导执行 `rm -rf /etc`，也只会收到 `Permission Denied`。

**`compatibility: best_effort` 的取舍**：在不支持 Landlock 的旧内核上降级运行而非报错。这在 Alpha 阶段是合理的（提高可用性），但生产级部署应考虑改为 `strict` 模式。

## 13.4 第三层：系统调用过滤（seccomp）

seccomp（Secure Computing Mode）通过 BPF 程序过滤系统调用，阻止沙盒内的进程使用危险的内核接口：

```
README.md L94-95:
| Process | Blocks privilege escalation and dangerous syscalls. | Locked at sandbox creation. |
```

NemoClaw 依托 OpenShell 提供的 seccomp profile，阻止的典型系统调用包括：

- `ptrace`：进程跟踪（可用于沙盒逃逸）
- `mount`：挂载文件系统
- `setuid/setgid`：提升权限
- `kexec_load`：加载新内核

```yaml
# 文件: nemoclaw-blueprint/policies/openclaw-sandbox.yaml L33-36
process:
  run_as_user: sandbox
  run_as_group: sandbox
```

进程以 `sandbox` 用户和组运行，而非 `root`。这是最基本的特权限制——即使 seccomp 有漏洞，攻击者也只获得了一个低权限用户的访问权限。

## 13.5 第四层：推理拦截

```
README.md L86-88:
Inference requests from the agent never leave the sandbox directly.
OpenShell intercepts every call and routes it to the NVIDIA cloud provider.
```

所有推理请求（Agent 调用模型的 API 调用）都被 OpenShell Gateway 透明拦截：

1. Agent 发出 `POST https://inference.local/v1/chat/completions`
2. OpenShell Gateway 拦截，验证请求合法性
3. Gateway 将请求转发到配置的推理提供者（NVIDIA Cloud / NIM / Ollama）
4. 响应原路返回给 Agent

`https://inference.local` 是 OpenShell 虚拟的推理端点，只在沙盒内部可解析。

```
# 文件: Dockerfile L54-72
RUN python3 -c "\
config = { \
  'models': {'mode': 'merge', 'providers': {'nvidia': { \
    'baseUrl': 'https://inference.local/v1', \
    ...
  }}} \
}; ..."
```

这个设计有一个重要的安全含义：**Agent 永远不知道它真正使用的推理端点**。`inference.local` 是一个抽象，后面可以接任何受信任的推理服务，而不需要修改 Agent 的配置。

## 13.6 四层保护的交叉覆盖

各层保护之间存在有意设计的交叉覆盖：

| 攻击场景 | 主要防御层 | 备用防御层 |
|---------|-----------|-----------|
| 提示注入 → 读取 /etc/shadow | Landlock（只读） | Process（低权限用户） |
| 提示注入 → 连接恶意服务器 | Network（出站控制） | TLS 终止检查 |
| 提示注入 → 调用未授权模型 | Inference（拦截路由） | Network（域名过滤） |
| 代码执行 → 提权 | Process（seccomp） | Landlock（文件访问） |

没有单一的防御层能覆盖所有场景，但四层组合起来的覆盖面远超任何单一技术。

## 13.7 热重载 vs 锁定的哲学

两类可修改性的设计反映了不同的安全需求：

**热重载**（网络策略、推理路由）：
- 业务需求变化频繁（Agent 今天需要访问 PyPI，明天需要访问 npm）
- 在人工审批的前提下，动态调整是安全的

**创建时锁定**（文件系统、进程）：
- 这些是防止"沙盒内部提权"的核心保证
- 如果允许运行时修改，攻击者可能通过提示注入诱导 Operator 放宽约束
- **不可修改性本身就是安全属性**

## 本章小结

NemoClaw 的四层保护形成了纵深防御体系：网络层（netns）阻断未授权出站，文件系统层（Landlock）限制读写范围，进程层（seccomp）阻止权限提升，推理层透明拦截模型调用。热重载与锁定的区分不是技术限制，而是安全设计的刻意选择——把不该变的东西设计成不能变。
