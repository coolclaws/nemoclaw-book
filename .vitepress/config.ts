import { defineConfig } from 'vitepress'

export default defineConfig({
  title: 'NemoClaw 源码解析',
  description: 'NVIDIA 开源 OpenClaw 插件，沙盒隔离与 NIM 推理路由架构',
  lang: 'zh-CN',
  base: '/',

  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/icons/overview.svg' }],
  ],

  themeConfig: {
    logo: { src: '/logo.svg', alt: 'NVIDIA NemoClaw' },

    nav: [
      { text: '开始阅读', link: '/chapters/01-overview' },
      { text: '目录', link: '/contents' },
      { text: 'GitHub', link: 'https://github.com/coolclaws/nemoclaw-book' },
      { text: '源码', link: 'https://github.com/NVIDIA/NemoClaw' },
    ],

    sidebar: [
      {
        text: '第一部分：宏观认知',
        items: [
          { text: '第 1 章 项目概览', link: '/chapters/01-overview' },
          { text: '第 2 章 仓库结构解析', link: '/chapters/02-repo-structure' },
        ],
      },
      {
        text: '第二部分：核心抽象',
        items: [
          { text: '第 3 章 插件系统与注册机制', link: '/chapters/03-plugin-system' },
          { text: '第 4 章 OpenShell 沙盒模型', link: '/chapters/04-sandbox-model' },
          { text: '第 5 章 Blueprint 生命周期', link: '/chapters/05-blueprint-lifecycle' },
          { text: '第 6 章 沙盒注册表设计', link: '/chapters/06-registry' },
        ],
      },
      {
        text: '第三部分：执行引擎',
        items: [
          { text: '第 7 章 Onboarding 七步向导', link: '/chapters/07-onboard-wizard' },
          { text: '第 8 章 NIM 容器管理', link: '/chapters/08-nim-management' },
          { text: '第 9 章 Blueprint Runner（Python）', link: '/chapters/09-blueprint-runner' },
          { text: '第 10 章 CLI 调度器', link: '/chapters/10-cli-dispatcher' },
        ],
      },
      {
        text: '第四部分：安全策略',
        items: [
          { text: '第 11 章 网络策略引擎', link: '/chapters/11-network-policy' },
          { text: '第 12 章 策略预设机制', link: '/chapters/12-policy-presets' },
          { text: '第 13 章 多层保护架构', link: '/chapters/13-protection-layers' },
        ],
      },
      {
        text: '第五部分：推理路由',
        items: [
          { text: '第 14 章 推理提供者抽象', link: '/chapters/14-inference-provider' },
          { text: '第 15 章 NIM 本地路由', link: '/chapters/15-nim-local-routing' },
          { text: '第 16 章 GPU 检测与 VRAM 匹配', link: '/chapters/16-gpu-detection' },
        ],
      },
      {
        text: '第六部分：部署与生态',
        items: [
          { text: '第 17 章 Sandbox 镜像构建', link: '/chapters/17-dockerfile' },
          { text: '第 18 章 Brev 云部署', link: '/chapters/18-brev-deploy' },
        ],
      },
      {
        text: '附录',
        items: [
          { text: '附录 A 推荐阅读路径', link: '/chapters/appendix-a-reading-path' },
          { text: '附录 B 核心类型速查', link: '/chapters/appendix-b-type-reference' },
          { text: '附录 C 名词解释', link: '/chapters/appendix-c-glossary' },
        ],
      },
    ],

    outline: { level: [2, 3], label: '本页目录' },
    search: { provider: 'local' },
    footer: {
      message: '基于 Apache 2.0 协议发布',
      copyright: 'Copyright © 2026-present',
    },

    socialLinks: [
      { icon: 'github', link: 'https://github.com/NVIDIA/NemoClaw' },
    ],
  },

  markdown: { lineNumbers: true },

  vite: {
    css: {
      preprocessorOptions: {
        css: {},
      },
    },
  },
})
