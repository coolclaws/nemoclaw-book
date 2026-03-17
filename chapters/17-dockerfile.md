## 第十七章 Sandbox 镜像构建

> Docker 镜像是沙箱的"出厂设置"——每一层都需要精心设计，因为它定义了 Agent 的整个运行环境。

### 多阶段构建概览

NemoClaw 的 Dockerfile 虽然只有一个构建阶段，但层次分明，每一步都有明确的职责。整体结构可以分为六个逻辑层：基础环境安装、沙箱用户创建、OpenClaw CLI 安装、NemoClaw 插件复制、推理网关配置和启动脚本注入。

### 基础镜像：Node.js 22-slim

```dockerfile
# 文件: Dockerfile L3-11
FROM node:22-slim

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
        python3 python3-pip python3-venv \
        curl git ca-certificates \
        iproute2 \
    && rm -rf /var/lib/apt/lists/*
```

选择 `node:22-slim` 作为基础镜像有两个原因。第一，OpenClaw CLI 是 Node.js 应用，需要 Node.js 运行时。第二，`slim` 变体去除了编译工具链，最小化了镜像体积和攻击面。

额外安装的包各有用途：`python3` 用于 Blueprint 运行器和配置脚本，`curl` 和 `git` 是 Agent 的常用工具，`ca-certificates` 确保 HTTPS 连接可用，`iproute2` 提供 `ip` 命令用于网络命名空间操作。`--no-install-recommends` 标志进一步压缩了不必要的依赖。

### 沙箱用户创建

```dockerfile
# 文件: Dockerfile L14-16
RUN groupadd -r sandbox && useradd -r -g sandbox -d /sandbox -s /bin/bash sandbox \
    && mkdir -p /sandbox/.openclaw /sandbox/.nemoclaw \
    && chown -R sandbox:sandbox /sandbox
```

`-r` 标志创建系统用户，其 UID 不在普通用户范围内。家目录设为 `/sandbox`，与安全策略中的可写目录一致。`.openclaw` 和 `.nemoclaw` 两个隐藏目录预先创建并设置正确权限，避免运行时因权限问题导致初始化失败。

这个用户与安全策略文件中 `process.run_as_user: sandbox` 的定义相呼应——Docker 镜像层面创建用户，OpenShell 策略层面强制以该用户身份运行。

### OpenClaw 预安装

```dockerfile
# 文件: Dockerfile L19-22
RUN npm install -g openclaw@2026.3.11
RUN pip3 install --break-system-packages pyyaml
```

OpenClaw CLI 使用固定版本号安装（`@2026.3.11`），而非 `@latest`。这是镜像构建的基本原则：确定性构建。每次构建都应该产出相同的镜像，避免因上游版本更新导致行为变化。`pyyaml` 是 Blueprint 运行器解析 YAML 文件所需的 Python 依赖。

### NemoClaw 插件与 Blueprint 复制

```dockerfile
# 文件: Dockerfile L25-32
COPY nemoclaw/dist/ /opt/nemoclaw/dist/
COPY nemoclaw/openclaw.plugin.json /opt/nemoclaw/
COPY nemoclaw/package.json /opt/nemoclaw/
COPY nemoclaw-blueprint/ /opt/nemoclaw-blueprint/

WORKDIR /opt/nemoclaw
RUN npm install --omit=dev
```

注意复制的是 `dist/` 目录（编译后的 JavaScript），而非 TypeScript 源码。`--omit=dev` 跳过开发依赖，进一步压缩镜像体积。Blueprint 文件被复制到 `/opt/nemoclaw-blueprint/`，随后在本地缓存中创建版本化的符号链接：

```dockerfile
# 文件: Dockerfile L35-36
RUN mkdir -p /sandbox/.nemoclaw/blueprints/0.1.0 \
    && cp -r /opt/nemoclaw-blueprint/* /sandbox/.nemoclaw/blueprints/0.1.0/
```

### 推理网关配置

Dockerfile 中最复杂的部分是推理网关的配置：

```dockerfile
# 文件: Dockerfile L52-65
RUN python3 -c "\
import json, os; \
config = { \
    'agents': {'defaults': {'model': {'primary': 'nvidia/nemotron-3-super-120b-a12b'}}}, \
    'models': {'mode': 'merge', 'providers': {'nvidia': { \
        'baseUrl': 'https://inference.local/v1', \
        ...
    }}} \
}; \
```

关键配置是 `baseUrl: 'https://inference.local/v1'`。`inference.local` 是 OpenShell 网关内部的推理代理地址。Agent 发出的推理请求首先到达这个内部端点，网关再根据 Provider 配置转发到实际的推理服务。`apiKey: 'openshell-managed'` 是占位值，真正的 API 密钥由 OpenShell 在运行时注入。

### 启动脚本：nemoclaw-start.sh

```dockerfile
# 文件: Dockerfile L39-40
COPY scripts/nemoclaw-start.sh /usr/local/bin/nemoclaw-start
RUN chmod +x /usr/local/bin/nemoclaw-start
```

启动脚本 `nemoclaw-start.sh` 是沙箱的入口点，承担了五项职责。

第一，修复 OpenClaw 配置并设置默认模型：

```bash
# 文件: scripts/nemoclaw-start.sh L169-171
openclaw doctor --fix > /dev/null 2>&1 || true
openclaw models set nvidia/nemotron-3-super-120b-a12b > /dev/null 2>&1 || true
```

第二，写入认证配置文件，将 `NVIDIA_API_KEY` 环境变量绑定到 Provider：

```bash
# 文件: scripts/nemoclaw-start.sh L58-78
write_auth_profile() {
  # ... 将 NVIDIA_API_KEY 写入 auth-profiles.json
}
```

第三，配置网关模式和 CORS 允许的 Origins，支持远程 Dashboard 访问。

第四，启动 OpenClaw 网关进程，监听在 18789 端口。

第五，启动 auto-pair watcher——一个 Python 脚本，自动批准来自浏览器的设备配对请求。这个机制使得用户打开 Dashboard URL 后无需手动确认配对，改善了首次使用体验。

```bash
# 文件: scripts/nemoclaw-start.sh L181-183
nohup openclaw gateway run > /tmp/gateway.log 2>&1 &
echo "[gateway] openclaw gateway launched (pid $!)"
start_auto_pair
```

### ENTRYPOINT 设计

```dockerfile
# 文件: Dockerfile L71-72
ENTRYPOINT ["/bin/bash"]
CMD []
```

镜像使用 `/bin/bash` 作为 ENTRYPOINT 而非 `nemoclaw-start`，这允许 OpenShell 灵活地传递不同的启动命令。`nemoclaw-start.sh` 中也支持接收外部命令参数并通过 `exec` 执行，实现了"默认启动网关，但可覆盖为任意命令"的灵活性。

### 本章小结

NemoClaw 的 Dockerfile 以 `node:22-slim` 为基础，通过六个逻辑层构建沙箱镜像。沙箱用户 `sandbox` 在镜像构建阶段创建，与安全策略中的进程约束一致。推理网关通过 `inference.local` 内部域名实现透明代理。启动脚本 `nemoclaw-start.sh` 承担了配置修复、认证注入、网关启动和自动配对四项职责，ENTRYPOINT 设计保留了 OpenShell 覆盖启动命令的灵活性。
