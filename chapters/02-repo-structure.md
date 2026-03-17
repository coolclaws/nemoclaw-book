# 第二章 仓库结构解析

> 理解一个项目，从目录树开始。NemoClaw 采用 monorepo 组织方式，将 TypeScript 插件、Python Blueprint 和 Bash 运维脚本统一管理，通过根级 `package.json`、`Makefile` 和 `pyproject.toml` 三套构建配置各司其职。

## 2.1 目录树总览

NemoClaw 的顶层目录结构如下：

```
nemoclaw-src/
├── bin/                    # 宿主 CLI 入口与辅助库
│   ├── nemoclaw.js         # 主入口脚本
│   └── lib/                # registry.js, credentials.js 等
├── nemoclaw/               # TypeScript 插件（OpenClaw 扩展）
│   ├── src/                # 源码：index.ts, cli.ts, commands/, blueprint/
│   ├── openclaw.plugin.json # 插件清单
│   └── package.json        # 插件构建配置
├── nemoclaw-blueprint/     # Python Blueprint 制品
│   ├── blueprint.yaml      # Blueprint 清单
│   ├── orchestrator/       # Python 编排脚本
│   ├── policies/           # YAML 安全策略
│   ├── migrations/         # 数据迁移脚本
│   └── pyproject.toml      # Python 项目配置
├── scripts/                # 运维与部署 Bash 脚本
├── test/                   # 单元测试与 E2E 测试
├── docs/                   # Sphinx 文档源码
├── package.json            # 根级 npm 配置
├── Makefile                # 顶层构建入口
├── pyproject.toml          # 文档构建的 Python 依赖
└── install.sh              # 一键安装脚本
```

为什么采用 monorepo 而非拆分为多个仓库？原因在于 NemoClaw 的三层代码之间存在紧密耦合：TypeScript 插件需要引用 Blueprint 的版本号，Blueprint 的策略文件需要与插件的网络配置保持一致，安装脚本需要同时打包两者。monorepo 保证了这些跨层依赖可以在一次提交中原子性地更新。

## 2.2 技术栈：TypeScript + Python + Bash

NemoClaw 是一个典型的多语言项目，三种语言各有其选择理由：

**TypeScript**（`nemoclaw/` 目录）承担插件开发。OpenClaw 本身是 Node.js 应用，插件必须以 JavaScript/TypeScript 编写才能使用其 SDK。插件的 `package.json` 声明了关键依赖：

```json
// 文件: nemoclaw/package.json L23-27
"dependencies": {
  "commander": "^13.1.0",
  "json5": "^2.2.3",
  "tar": "^7.0.0",
  "yaml": "^2.4.0"
}
```

`commander` 用于 CLI 子命令注册，`tar` 用于 Blueprint 归档的解压，`yaml` 用于解析策略文件。这些依赖刻意保持精简，避免在 OpenClaw 宿主进程中引入过多第三方代码。

**Python**（`nemoclaw-blueprint/` 目录）承担编排逻辑。Blueprint 的 `pyproject.toml` 要求 Python 3.11+，这是因为 OpenShell 的 API 绑定和策略引擎都是 Python 生态的一部分。

**Bash**（`scripts/` 和 `bin/` 目录）承担安装和运维任务。`install.sh` 长达近 300 行，负责检测系统环境、安装 Node.js、配置 OpenShell 并运行引导向导。`scripts/` 下还包括 `setup.sh`、`start-services.sh` 等部署脚本。

## 2.3 构建系统

三套构建配置通过根级 Makefile 统一协调：

```makefile
# 文件: Makefile L1-12
check: lint-ts lint-py
	@echo "All checks passed."

lint-ts:
	cd nemoclaw && npm run check

lint-py:
	cd nemoclaw-blueprint && $(MAKE) check
```

`make check` 一条命令即可同时检查 TypeScript 和 Python 代码。TypeScript 侧使用 ESLint + Prettier + `tsc --noEmit` 三道关卡；Python 侧有自己的 Makefile，通常包含 ruff 和 mypy 检查。

根级 `package.json` 有一个值得注意的 `prepublishOnly` 钩子：

```json
// 文件: package.json L11
"prepublishOnly": "cd nemoclaw && npm install --ignore-scripts && npm run build"
```

这确保在 `npm publish` 之前，TypeScript 代码一定会被编译为 JavaScript。发布产物通过 `files` 字段精确控制，只包含 `bin/`、`nemoclaw/dist/`、`nemoclaw-blueprint/` 和 `scripts/` 等必要目录。

## 2.4 关键配置文件详解

**根级 `package.json`** 定义了全局入口。`"bin": {"nemoclaw": "./bin/nemoclaw.js"}` 使得 `npm install -g` 后可以直接使用 `nemoclaw` 命令。版本号 `0.1.0` 和 alpha 标签一致，表明项目处于早期阶段。

**`nemoclaw/openclaw.plugin.json`** 是 OpenClaw 插件清单，声明了插件 ID、名称和配置 schema。其中四个配置项（`blueprintVersion`、`blueprintRegistry`、`sandboxName`、`inferenceProvider`）都有合理的默认值，用户无需修改即可开箱使用。

**`pyproject.toml`**（根级）专门服务于文档构建，使用 Sphinx 生态和 NVIDIA 自定义主题。这是一个巧妙的分离：文档构建的 Python 依赖不会污染 Blueprint 的运行环境。

**`.editorconfig`** 和 **`.gitignore`** 保证了多人协作时的代码风格一致性。`engines` 字段要求 Node.js 20+，与 OpenClaw 的运行环境保持对齐。

## 2.5 测试目录结构

`test/` 目录包含两类测试：Node.js 单元测试（`*.test.js`）和 Bash E2E 测试（`e2e-test.sh`）。单元测试覆盖了注册表、凭证管理、策略生成和 CLI 参数解析等核心模块。E2E 测试则启动真实的 OpenShell 沙盒进行端到端验证。`Dockerfile.sandbox` 提供了 E2E 测试所需的容器镜像定义。

测试使用 Node.js 内置的 `node --test` 运行器，无需额外依赖 Jest 或 Mocha，这与项目"保持精简"的哲学一脉相承。

## 本章小结

NemoClaw 的 monorepo 结构将 TypeScript 插件、Python Blueprint 和 Bash 脚本三种技术栈统一管理，通过 Makefile 协调构建，通过根级 `package.json` 控制发布产物。这种组织方式确保了跨层依赖的原子性更新，同时保持了每层内部的技术栈独立性。下一章我们将深入 TypeScript 插件的注册机制，看看 NemoClaw 是如何融入 OpenClaw 生态的。
