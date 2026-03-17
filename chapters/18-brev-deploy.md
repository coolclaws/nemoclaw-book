## 第十八章 Brev 云部署

> 本地开发验证完毕，下一步是把 Agent 部署到云端——Brev 提供了一条从零开始的快车道。

### 远程部署的场景与需求

NemoClaw 的核心运行环境是 Docker + OpenShell，理论上可以部署在任何 Linux 服务器上。但在实践中，GPU 云服务器的环境配置往往繁琐且容易出错——Docker 版本、NVIDIA 驱动、Container Toolkit、网络配置等环节都可能成为阻碍。Brev 作为 GPU 云开发平台，提供了预配置的 VM 环境，`brev-setup.sh` 脚本进一步自动化了剩余的配置步骤。

### brev-setup.sh：一键环境引导

`brev-setup.sh` 是一个五阶段的引导脚本，设计目标是在全新的 Brev VM 上完成从零到可运行的全部配置：

```bash
# 文件: scripts/brev-setup.sh L30
[ -n "${NVIDIA_API_KEY:-}" ] || fail "NVIDIA_API_KEY not set"
```

脚本首先验证 `NVIDIA_API_KEY` 环境变量——这是唯一需要用户手动提供的信息。

**阶段 0：Node.js 安装。** 通过 NodeSource 仓库安装 Node.js 22，这是 NemoClaw 的运行时依赖。

**阶段 1：Docker 安装。** 安装 `docker.io` 并将当前用户加入 `docker` 组。

**阶段 2：NVIDIA Container Toolkit。** 当检测到 GPU 时，安装 NVIDIA Container Toolkit 并配置 Docker 运行时：

```bash
# 文件: scripts/brev-setup.sh L58-73
if command -v nvidia-smi > /dev/null 2>&1; then
  if ! dpkg -s nvidia-container-toolkit > /dev/null 2>&1; then
    # ... 安装并配置
    sudo nvidia-ctk runtime configure --runtime=docker > /dev/null 2>&1
    sudo systemctl restart docker
  fi
fi
```

`nvidia-ctk runtime configure` 会自动修改 Docker 的 `daemon.json`，添加 NVIDIA 运行时。重启 Docker 使配置生效。

**阶段 3：OpenShell CLI 安装。** 从 GitHub Release 下载预编译的二进制文件，根据 CPU 架构（x86_64 或 aarch64）选择正确的资产：

```bash
# 文件: scripts/brev-setup.sh L83-88
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64) ASSET="openshell-x86_64-unknown-linux-musl.tar.gz" ;;
  aarch64|arm64) ASSET="openshell-aarch64-unknown-linux-musl.tar.gz" ;;
  *) fail "Unsupported architecture: $ARCH" ;;
esac
```

使用 `musl` 静态链接的二进制文件避免了 glibc 版本不兼容的问题。

**阶段 3b：Cloudflared 安装。** 安装 Cloudflare Tunnel 客户端，为后续的公网访问做准备。

**阶段 4：vLLM 本地推理（可选）。** 如果检测到 GPU，安装 vLLM 并启动本地推理服务：

```bash
# 文件: scripts/brev-setup.sh L118-154
VLLM_MODEL="nvidia/nemotron-3-nano-30b-a3b"
if command -v nvidia-smi > /dev/null 2>&1; then
  # ... 安装 vLLM 并启动推理服务
  nohup python3 -m vllm.entrypoints.openai.api_server \
    --model "$VLLM_MODEL" --port 8000 --host 0.0.0.0 \
    > /tmp/vllm-server.log 2>&1 &
fi
```

脚本最后通过 `sg docker` 执行 `setup.sh`，`sg` 命令在当前会话中激活 Docker 组权限，无需重新登录。

### 辅助服务管理：start-services.sh

`start-services.sh` 管理两个辅助服务：Telegram Bridge 和 Cloudflared Tunnel。脚本支持三种操作模式：

```bash
# 文件: scripts/start-services.sh L8-12
#   TELEGRAM_BOT_TOKEN=... ./scripts/start-services.sh         # start all
#   ./scripts/start-services.sh --status                       # check status
#   ./scripts/start-services.sh --stop                         # stop all
```

### Telegram Bridge 集成

Telegram Bridge 允许用户通过 Telegram 机器人与沙箱中的 Agent 交互。启动条件是 `TELEGRAM_BOT_TOKEN` 环境变量存在：

```bash
# 文件: scripts/start-services.sh L142-145
if [ -n "${TELEGRAM_BOT_TOKEN:-}" ]; then
  start_service telegram-bridge \
    node "$REPO_DIR/scripts/telegram-bridge.js"
fi
```

如果未设置 Token，脚本会发出警告但不会中断，其余服务照常启动。这种"优雅降级"设计确保 Telegram 集成是可选的附加功能，而非启动的硬性依赖。

### Cloudflared Tunnel 公网访问

Cloudflared 创建一个从 Cloudflare 网络到本地 Dashboard 端口的加密隧道：

```bash
# 文件: scripts/start-services.sh L148-150
if command -v cloudflared > /dev/null 2>&1; then
  start_service cloudflared \
    cloudflared tunnel --url "http://localhost:$DASHBOARD_PORT"
fi
```

隧道建立后，Cloudflare 会分配一个形如 `https://xxx.trycloudflare.com` 的临时公网 URL。脚本会等待最多 15 秒解析这个 URL 并展示给用户。这种方式无需配置域名或开放防火墙端口，特别适合 Brev 这类云开发环境。

### 服务 PID 管理

所有辅助服务的 PID 文件统一存储在 `/tmp/nemoclaw-services-{sandbox_name}/` 目录下：

```bash
# 文件: scripts/start-services.sh L45
PIDDIR="/tmp/nemoclaw-services-${SANDBOX_NAME}"
```

`is_running` 函数通过 `kill -0` 检查进程是否存活，`stop_service` 先尝试 `SIGTERM` 优雅停止，失败时再使用 `SIGKILL` 强制终止：

```bash
# 文件: scripts/start-services.sh L76-91
stop_service() {
  local name="$1"
  local pidfile="$PIDDIR/$name.pid"
  if [ -f "$pidfile" ]; then
    local pid
    pid="$(cat "$pidfile")"
    if kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || kill -9 "$pid" 2>/dev/null || true
```

`--sandbox` 标志支持多沙箱场景——不同沙箱的辅助服务使用不同的 PID 目录，互不干扰。

### 为何辅助服务独立管理

辅助服务（Telegram Bridge、Cloudflared）之所以不运行在沙箱内部，有三个原因。第一，这些服务需要直接访问外部网络，而沙箱的网络命名空间受到严格限制。第二，Cloudflared 需要绑定宿主机端口，沙箱内无法完成这一操作。第三，将辅助服务与核心沙箱解耦，使得重启沙箱不会中断 Telegram 通道和公网隧道，提升了整体可用性。

`start-services.sh` 在启动前还会检查沙箱状态：

```bash
# 文件: scripts/start-services.sh L133-136
if command -v openshell > /dev/null 2>&1; then
  if ! openshell sandbox list 2>&1 | grep -q "Ready"; then
    warn "No sandbox in Ready state. ..."
  fi
fi
```

这个检查只发出警告而非中止，因为辅助服务可以先于沙箱启动，等沙箱就绪后自动衔接。

### 本章小结

Brev 云部署通过 `brev-setup.sh` 实现了五阶段的环境自动化配置，从 Node.js、Docker 到 NVIDIA Container Toolkit 和 OpenShell 一键就绪。辅助服务（Telegram Bridge 和 Cloudflared Tunnel）由 `start-services.sh` 独立管理，运行在沙箱外部以避免网络命名空间限制。PID 文件机制支持多沙箱隔离，优雅降级设计确保可选服务的缺失不会阻断核心功能。
