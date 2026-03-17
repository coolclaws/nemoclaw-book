# 目录

## 第一部分：宏观认知

- [第 1 章 项目概览](/chapters/01-overview) — NemoClaw 是什么，解决什么问题
- [第 2 章 仓库结构解析](/chapters/02-repo-structure) — 目录布局、技术栈与构建系统

## 第二部分：核心抽象

- [第 3 章 插件系统与注册机制](/chapters/03-plugin-system) — OpenClaw 插件 SDK 与 register() 入口
- [第 4 章 OpenShell 沙盒模型](/chapters/04-sandbox-model) — 容器隔离、网络命名空间与进程安全
- [第 5 章 Blueprint 生命周期](/chapters/05-blueprint-lifecycle) — 从解析到验证再到执行的完整流程
- [第 6 章 沙盒注册表设计](/chapters/06-registry) — 本地沙盒注册、模型绑定与状态持久化

## 第三部分：执行引擎

- [第 7 章 Onboarding 七步向导](/chapters/07-onboard-wizard) — 端点选择、凭证验证与提供者注册
- [第 8 章 NIM 容器管理](/chapters/08-nim-management) — Docker 镜像映射、GPU 检测与容器生命周期
- [第 9 章 Blueprint Runner（Python）](/chapters/09-blueprint-runner) — plan / apply / rollback 执行协议
- [第 10 章 CLI 调度器](/chapters/10-cli-dispatcher) — 命令分发、沙盒作用域与全局命令

## 第四部分：安全策略

- [第 11 章 网络策略引擎](/chapters/11-network-policy) — openclaw-sandbox.yaml 深度解读
- [第 12 章 策略预设机制](/chapters/12-policy-presets) — YAML 预设、热加载与合并逻辑
- [第 13 章 多层保护架构](/chapters/13-protection-layers) — Landlock + seccomp + netns 协同设计

## 第五部分：推理路由

- [第 14 章 推理提供者抽象](/chapters/14-inference-provider) — nvidia-nim 注册、凭证注入与模型列表
- [第 15 章 NIM 本地路由](/chapters/15-nim-local-routing) — 本地 NIM / vLLM / Ollama 实验性支持
- [第 16 章 GPU 检测与 VRAM 匹配](/chapters/16-gpu-detection) — nvidia-smi 查询、DGX Spark 与 Apple Silicon

## 第六部分：部署与生态

- [第 17 章 Sandbox 镜像构建](/chapters/17-dockerfile) — 多阶段 Dockerfile 与入口脚本
- [第 18 章 Brev 云部署](/chapters/18-brev-deploy) — 远程实例部署与辅助服务管理

## 附录

- [附录 A 推荐阅读路径](/chapters/appendix-a-reading-path)
- [附录 B 核心类型速查](/chapters/appendix-b-type-reference)
- [附录 C 名词解释](/chapters/appendix-c-glossary)
