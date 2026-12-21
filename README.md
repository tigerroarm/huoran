# 豁然 Huoran

中文学习工作台。写下卡住的地方，它用讲解、画布、练习和讲义帮你把这一步讲通。

[在线演示](https://huoran.vercel.app) · [快速开始](#快速开始) · [文档](docs/README.md) · [协议](LICENSE)

![讲解画布：导数为什么能表示瞬时速度](docs/images/canvas.webp)

演示站可以看界面和交互。数据写在临时目录，实例回收后会清空。要长期学习，用下面的 Docker 方式。

## 快速开始

需要 [Docker](https://docs.docker.com/get-docker/)。

```bash
git clone https://github.com/tigerroarm/huoran.git
cd huoran
docker compose up -d --build
```

打开 <http://localhost:3000>。第一次构建通常要几分钟。

然后：

1. 点右上角设置，填入模型服务的 API Key。
2. 配好主力、轻量、视觉三个模型。三个都选好之前，工作台不能开始提问。
3. 回到首页，写下卡住的地方，点「开始」。

没有 Key 也能打开界面、看示例讲义。聊天和按主题写讲义需要可用模型。

从源码跑：

```bash
git clone https://github.com/tigerroarm/huoran.git
cd huoran
npm ci
npm run plugins:setup
npm run dev
```

需要 Node.js 22 或更新版本。打开 <http://localhost:3000>。

## 用它做什么

在首页写下问题，例如「导数为什么能表示瞬时速度？我只会算，不会想。」讲解过程中，模型可以画出一张讲解画布：先给结论，再拆步骤，并放对照、公式、记忆卡或检查题。

| 你想做的事 | 去哪里 |
| --- | --- |
| 问一道题，或说「这一步我没懂」 | 首页，或侧栏「学新知识」 |
| 做一组练习 | 首页切换到「刷题巩固」 |
| 看它记住了哪些卡点，并删掉或补上 | `/memory` |
| 把一章内容写成可导出的讲义 | `/handbooks` |
| 导入课件、笔记、真题 | `/atlas` 里的「导入资料」 |

学习记忆会在之后的讲解里提供给你。它只写入已经记下的条目：模型调用了记录，或你在记忆页手动添加。刷题时暴露的新卡点，不会自动记进去。

资料导入后会进入知识图谱。问答时检索的是抽出来的命题和资料文件名，不是课件原文。查不到时，它应当说明资料里没有，而不是编页码。

讲义按章生成，每章写完就保存，中途关掉可以接着写，写完可以导出 Markdown。没配模型或生成失败时，会留下标明待补的骨架。

## 部署

长期使用请自托管。演示站不保存数据。

```bash
docker compose up -d --build
```

数据在名为 `huoran-data` 的卷里。备份、升级、Nginx 和直接跑 Node 的步骤见 [docs/deploy.md](docs/deploy.md)。

默认数据目录是仓库下的 `data/`：

```text
data/
├── chats/                 # 学习记录
├── graph/                 # 知识图谱
├── huoran/
│   ├── memory.json        # 学习记忆
│   └── handbooks/         # 智能讲义
└── settings.json          # 模型与界面设置
```

设置 `LH_DATA_DIR` 可以把这些文件放到别处。API Key 存在 `auth.json`，不要提交到 Git。

## 已知限制

- 开始提问前要配齐主力、轻量、视觉三个模型。
- 资料检索是词法检索，而且目前搜的是图谱命题和文件名。
- 讲解画布依赖模型把结构写对。写坏时，界面可能先显示重试，不一定立刻落成一张完整画布。
- 讲义骨架是通用结构，配好模型后才会按主题写完整。
- 桌面版仍使用上游的 Electron 壳。安装包构建需要 macOS 签名环境。

## 文档

- [上手](docs/getting-started.md)：模型、会话、听写、资料导入
- [部署](docs/deploy.md)
- [开发](docs/development.md)
- [讲解画布](docs/study-ui.md)
- [参与贡献](CONTRIBUTING.md)

常用命令：

```bash
npm run dev
npm run build
npm test
npm run typecheck
npm run lint
```

## 协议与来源

本项目基于 [LearnHarness](https://github.com/amosblomqvist/learnharness) 改造，协议是 [AGPL-3.0-only](LICENSE)。

能力设计参考了 [DeepTutor](https://github.com/HKUDS/DeepTutor)，没有使用它的代码或 Python 运行时。图标来自 [Lucide](https://lucide.dev)。公式渲染使用 [KaTeX](https://katex.org)。
