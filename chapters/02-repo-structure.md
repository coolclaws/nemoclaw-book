# 第二章 仓库结构解析

> 理解一个项目，从目录树开始。NemoClaw 采用 monorepo 组织方式，将 TypeScript 插件、Python Blueprint 和 Bash 运维脚本统一管理，通过根级 `package.json`、`Makefile` 和 `pyproject.toml` 三套构建配置各司其职。

## 2.1 目录树总览

NemoClaw 的顶层目录结构清晰地反映了三层架构的设计理念。以下是主要目录和文件的功能说明：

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
├── test/                   # 单元测试与端到端测试
├── docs/                   # Sphinx 文档源码
├── package.json            # 根级 npm 配置
├── Makefile                # 顶层构建入口
├── pyproject.toml          # 文档构建的 Python 依赖
└── install.sh              # 一键安装脚本
```

为什么采用 monorepo 而非将三层代码拆分到独立仓库？原因在于 NemoClaw 的三层代码之间存在紧密的版本耦合关系：TypeScript 插件需要引用 Blueprint 的版本号和清单格式，Blueprint 的安全策略文件需要与插件的网络端点配置保持一致，安装脚本需要同时打包插件和 Blueprint 两个制品。如果分仓管理，跨仓库的版本同步会成为持续的维护负担。monorepo 保证了这些跨层依赖可以在同一次提交中原子性地更新，代码审查者也能一眼看到一个变更对所有层的影响。

## 2.2 技术栈：TypeScript + Python + Bash

NemoClaw 是一个典型的多语言项目，三种编程语言各有其明确的选择理由：

**TypeScript**（`nemoclaw/` 目录）承担插件开发。OpenClaw 本身是 Node.js 应用，插件必须以 JavaScript 或 TypeScript 编写才能使用其运行时 SDK。插件的 `package.json` 声明了四个核心依赖：

```json
// 文件: nemoclaw/package.json L23-27
"dependencies": {
  "commander": "^13.1.0",
  "json5": "^2.2.3",
  "tar": "^7.0.0",
  "yaml": "^2.4.0"
}
```

`commander` 用于构建 CLI 子命令树，`tar` 用于 Blueprint 归档文件的解压缩，`yaml` 用于解析安全策略文件，`json5` 用于处理带注释的配置文件。依赖数量刻意保持在最小范围，避免在 OpenClaw 宿主进程中引入过多第三方代码——每增加一个依赖都意味着增加一个潜在的供应链攻击面。

**Python**（`nemoclaw-blueprint/` 目录）承担编排逻辑。Blueprint 的 `pyproject.toml` 要求 Python 3.11 或更高版本，选择 Python 的原因是 OpenShell 的管理 API 和策略引擎的工具链都是 Python 生态的一部分，使用 Python 可以直接调用这些工具而无需额外的绑定层。

**Bash**（`scripts/` 和 `bin/` 目录）承担安装部署和日常运维任务。`install.sh` 是整个项目的入口安装脚本，负责检测操作系统环境、安装必需的 Node.js 运行时、配置 OpenShell 并启动交互式引导向导。`scripts/` 目录下还包括 `setup.sh`、`start-services.sh`、`brev-setup.sh` 等面向不同部署场景的运维脚本，以及 `telegram-bridge.js` 等辅助服务。

## 2.3 构建系统

三套构建配置通过根级 Makefile 统一协调，开发者只需记住一个入口命令：

```makefile
# 文件: Makefile L1-12
check: lint-ts lint-py
	@echo "All checks passed."

lint-ts:
	cd nemoclaw && npm run check

lint-py:
	cd nemoclaw-blueprint && $(MAKE) check
```

执行 `make check` 即可同时检查 TypeScript 和 Python 两侧的代码质量。TypeScript 侧的检查链包含三道关卡：ESLint 进行静态分析、Prettier 检查格式一致性、`tsc --noEmit` 验证类型正确性。Python 侧有自己独立的 Makefile，通常配置了 ruff 代码风格检查和 mypy 类型检查。这种"一个命令跑全部检查"的设计大幅降低了持续集成配置的复杂度。

根级 `package.json` 有一个值得特别注意的发布钩子：

```json
// 文件: package.json L11
"prepublishOnly": "cd nemoclaw && npm install --ignore-scripts && npm run build"
```

这个 `prepublishOnly` 钩子确保在执行 `npm publish` 之前，TypeScript 源码一定会被编译为 JavaScript。`--ignore-scripts` 标志跳过了依赖包的安装脚本，避免了潜在的构建时安全风险。发布产物通过 `files` 字段精确控制：

```json
// 文件: package.json L16-24
"files": [
  "bin/", "nemoclaw/dist/", "nemoclaw/openclaw.plugin.json",
  "nemoclaw/package.json", "nemoclaw-blueprint/",
  "scripts/", "Dockerfile", ".dockerignore"
]
```

只有必要的产物才会被包含在发布包中，源码目录 `nemoclaw/src/` 被排除在外，减小了分发体积并避免了源码泄露。

## 2.4 关键配置文件详解

**根级 `package.json`** 定义了全局入口和项目元信息。`"bin": {"nemoclaw": "./bin/nemoclaw.js"}` 声明了全局命令名，使得通过 `npm install -g` 安装后可以直接在终端使用 `nemoclaw` 命令。版本号 `0.1.0` 与 README 中的 alpha 状态标签一致，表明项目仍处于早期探索阶段，接口可能随时变更。

**`nemoclaw/openclaw.plugin.json`** 是 OpenClaw 插件清单文件，声明了插件的唯一标识、名称和配置模式。其中四个配置项（`blueprintVersion`、`blueprintRegistry`、`sandboxName`、`inferenceProvider`）都设置了合理的默认值，使得用户在首次使用时无需任何额外配置即可开箱运行。

**`pyproject.toml`**（根级）专门服务于文档构建系统，声明了 Sphinx 文档引擎及其扩展插件的依赖。这是一个巧妙的职责分离设计：文档构建所需的 Python 包不会污染 Blueprint 的运行环境，两者使用各自独立的依赖管理。

## 2.5 测试目录结构

`test/` 目录包含两类测试策略。Node.js 单元测试文件（`registry.test.js`、`preflight.test.js`、`policies.test.js` 等）覆盖了注册表管理、环境预检、安全策略生成和命令行参数解析等核心业务模块。Bash 端到端测试脚本 `e2e-test.sh` 则启动真实的 OpenShell 沙盒进行完整的集成验证。`Dockerfile.sandbox` 提供了端到端测试所需的容器镜像构建定义。

测试运行使用 Node.js 内置的 `node --test` 运行器，这与项目始终贯彻的"最小依赖"原则一脉相承——不引入 Jest 或 Mocha 等测试框架就能完成测试任务。

## 本章小结

NemoClaw 的 monorepo 结构将 TypeScript 插件、Python Blueprint 和 Bash 运维脚本三种技术栈统一管理在同一个代码仓库中，通过根级 Makefile 协调跨语言的代码质量检查，通过 `package.json` 的 `files` 字段精确控制发布产物。这种组织方式确保了跨层依赖的原子性更新，同时保持了每层内部技术栈的独立性。测试策略涵盖单元测试和端到端测试两个层级，为代码质量提供了保障。下一章我们将深入 TypeScript 插件的注册机制，看看 NemoClaw 是如何融入 OpenClaw 插件生态的。
