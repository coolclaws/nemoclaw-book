---
layout: home

hero:
  name: NemoClaw 源码解析
  text: NVIDIA 开源 OpenClaw 插件
  tagline: 沙盒隔离与 NIM 推理路由架构深度剖析
  actions:
    - theme: brand
      text: 开始阅读
      link: /chapters/01-overview
    - theme: alt
      text: 完整目录
      link: /contents
    - theme: alt
      text: 源码仓库
      link: https://github.com/NVIDIA/NemoClaw

features:
  - icon:
      src: /icons/overview.svg
    title: 架构概览
    details: 从宏观视角理解 NemoClaw 的三层架构——TypeScript 插件、Python Blueprint、OpenShell 容器运行时
  - icon:
      src: /icons/sandbox.svg
    title: 沙盒隔离
    details: 深入 Landlock 文件系统、seccomp 系统调用过滤、网络命名空间三重隔离机制的实现细节
  - icon:
      src: /icons/inference.svg
    title: 推理路由
    details: 解析 NIM 推理透明代理架构，从 Agent 请求到 NVIDIA Cloud API 的完整数据流
  - icon:
      src: /icons/policy.svg
    title: 安全策略
    details: 剖析声明式网络策略引擎、热加载预设系统，以及运行时审批工作流的设计哲学
---
