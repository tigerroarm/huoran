# 豁然 Huoran

豁然是一个开源、本地优先的**学习 harness**：把 AI 知识点讲解、追问、刷题、学习记忆、资料检索和讲义放进同一套学习流程。它同时提供桌面客户端和网页版，既能当个人 AI 学习工具，也能自托管为 AI 教学项目或教学平台的基础。

harness 是围绕模型搭好的整套学习环境。它保存资料、卡点和学习记录，让下一轮能接着上次继续讲。

[在线体验](https://huoran.vercel.app) · [快速开始](#快速开始) · [文档](docs/README.md) · [桌面版说明](docs/desktop-release.md) · [协议](LICENSE)

![豁然 Huoran：图文讲解、练习与学习记忆](docs/images/canvas.webp)

## 快速开始

第一次连接模型时，只填一家模型服务的 API Key。保存后，豁然会按当前服务自动配好主力、轻量、视觉三档模型，可以直接开始学习；想换模型时再进设置调整。联网搜索内置 DuckDuckGo，不需要另配 Key。

### 桌面客户端

需要 Node.js 22 或更新版本：

```bash
git clone https://github.com/tigerroarm/huoran.git
cd huoran
npm ci
npm run plugins:setup
npm run desktop:dev
```

桌面版会启动本机服务并打开独立窗口，学习数据保存在系统的应用数据目录里。本地验收可以运行 `npm run desktop:pack` 生成免签名安装包；正式分发用 `npm run desktop:dist`，并完成 Apple Developer ID 签名和公证。步骤见 [桌面版构建与发布](docs/desktop-release.md)。

### 网页版

最省事的方式是用 Docker：

```bash
git clone https://github.com/tigerroarm/huoran.git
cd huoran
docker compose up -d --build
```

打开 <http://localhost:3000>。第一次构建要装依赖、编译 Next.js，通常需要 5–15 分钟。

也可以直接从源码启动：

```bash
npm ci
npm run plugins:setup
npm run dev
```

在线演示站只用于体验界面，实例回收后会清空数据。长期学习请使用桌面客户端、Docker 或自己的服务器。

## 能做什么

| 你想做的事 | 去哪里 |
| --- | --- |
| 问一个不会的知识点，先看卡点分析，再看图文讲解和检查题 | 首页「学新知识」 |
| 做一组题，写下思路并核对结果 | 首页「刷题巩固」 |
| 查看、修改或删除它记住的卡点和学习偏好 | 学习记忆 `/memory` |
| 按章节写一份可导出的讲义 | 智能讲义 `/handbooks` |
| 导入 PDF、Markdown 或笔记，再按原文检索 | 知识地图 `/atlas` |

讲解会先用几道小问题判断卡在哪里，再按需要给出文字、示意图、公式、对照和检查题。学习记忆会进入后续会话，资料导入后可以检索正文。

## 常见用途

- **AI 学习和知识点讲解**：把一个概念拆成步骤，配图和例题，再确认是否真的理解。
- **AI 刷题与复习**：先写思路再提交，错题和卡点留到下一轮继续练。
- **AI 教学项目**：提示词、工具、插件 API 和本地数据结构都在仓库里，可以继续开发成自己的教学流程。
- **教学平台自托管**：用 Docker 或 Node 运行在自己的服务器、NAS 或电脑上，学习记录留在自己的存储里。

搜索或介绍它时，可以用这些词：AI 学习、AI 知识点讲解、AI 教学项目、教学平台、learning harness、AI tutor、AI study assistant、open-source learning platform。

## 数据和部署

网页版默认把数据放在 `data/`，Docker 使用名为 `huoran-data` 的卷：

```text
data/
├── chats/                 # 学习记录
├── graph/                 # 知识图谱
├── huoran/
│   ├── memory.json        # 学习记忆
│   ├── handbooks/         # 智能讲义
│   └── note-text/         # 导入资料的正文，供检索
└── settings.json          # 模型与界面设置
```

`LH_DATA_DIR` 可以修改数据目录，`LH_AUTH_FILE` 可以修改本机模型密钥文件。仓库本地的 `auth.json` 已被 Git 忽略，不会提交。

备份、升级、Nginx 反代和直接运行 Node 的步骤见 [部署](docs/deploy.md)。

## 已知限制

- 对话、讲义和资料检索需要至少一个可用的模型服务。
- 联网搜索默认使用免费的 DuckDuckGo；遇到频率限制时可能在短时间内不可用，也可以自行接入其他搜索 API。
- 资料检索使用词法检索。较早导入且没有正文副本的资料，只能按文件名和命题查找。
- 模型没有写出某一章时，应用会保留离线骨架，之后可以重写并导出 Markdown。
- Docker 里的 `localhost` 指向容器本身，本机模型服务请使用 `host.docker.internal`。
- macOS 正式安装包需要签名和公证环境；无签名的本地测试包只适合开发验收。

## 文档

- [上手](docs/getting-started.md)：连接模型、开始学习、记忆、讲义和资料导入。
- [部署](docs/deploy.md)：Docker、Node、Nginx、备份和升级。
- [开发](docs/development.md)：本地开发、调试和检查。
- [图文讲解](docs/study-ui.md)：讲解数据结构、降级和渲染规则。
- [参与贡献](CONTRIBUTING.md)

常用命令：

```bash
npm run dev
npm run desktop:dev
npm run build
npm test
npm run typecheck
npm run lint
```

## 协议与来源

本项目基于 [LearnHarness](https://github.com/amosblomqvist/learnharness) 改造，协议是 [AGPL-3.0-only](LICENSE)。项目保留了上游的插件体系、学习数据格式和部分贡献者成果。

能力设计参考了 [DeepTutor](https://github.com/HKUDS/DeepTutor)，没有使用它的代码或 Python 运行时。图标来自 [Lucide](https://lucide.dev)，公式渲染使用 [KaTeX](https://katex.org)。
