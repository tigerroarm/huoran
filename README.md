# 豁然 Huoran

中文学习工作台。写下卡住的地方，它用讲解、画布、练习和讲义帮你把这一步讲通。

[在线演示](https://huoran.vercel.app) · [快速开始](#快速开始) · [文档](docs/README.md) · [协议](LICENSE)

![讲解画布：导数为什么能表示瞬时速度](docs/images/canvas.webp)

演示站可以看界面和交互。数据写在临时目录，实例回收后会清空。要长期学习，用下面的 Docker 方式。自己用 Docker 启动时，工作台是空的；示例讲义和示例课只出现在演示站，或设置了 `LH_DEMO_SEED=1` 的首次启动里。

## 快速开始

需要 [Docker](https://docs.docker.com/get-docker/)。

```bash
git clone https://github.com/tigerroarm/huoran.git
cd huoran
docker compose up -d --build
```

打开 <http://localhost:3000>。第一次构建要装依赖、编译 Next.js，通常 5–15 分钟。

然后：

1. 点「连接模型」，或点右上角的设置。填入模型服务的 API Key。
2. 选好主力、轻量、视觉三个模型。三个都选好、并且至少有一个可用密钥之前，首页点「开始」会打开配置窗口，不会开课。
3. 回到首页，写下卡住的地方，点「开始」。

没有 Key 时，首页可以先试一道导数入门题。试学是离线示范，不调用模型、不计入学习记录；自选问题、写正式讲义和导入资料需要可用模型。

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
| 问一道题，或说「这一步我没懂」 | 首页，选「学新知识」 |
| 做一组练习 | 首页切换到「刷题巩固」 |
| 看它记住了哪些卡点，并修改、删掉或补上 | `/memory` |
| 把一章内容写成可导出的讲义 | `/handbooks` |
| 导入课件、笔记、真题 | 知识地图 `/atlas` 上的「导入资料…」 |

已经记下的学习记忆，会放进之后的学习会话里。讲解、探查和刷题时，模型都可以把新卡点记下来；你也可以在记忆页修改、添加或删除。

资料导入后会进入知识地图，并留下一份正文。讲解、探查和刷题都可以检索命题和这份原文。查不到时，它应当说明资料里没有，而不是编页码。

讲义按章生成，每章写完就保存，中途关掉可以接着写，写完可以导出 Markdown。模型没写出这一章时，会留下离线骨架。还有骨架章时，页面会说明目录写完了，但还不是按主题写完的讲义。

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
│   ├── handbooks/         # 智能讲义
│   └── note-text/         # 导入资料的正文，供检索
└── settings.json          # 模型与界面设置
```

设置 `LH_DATA_DIR` 可以把这些文件放到别处。本地运行时，API Key 写在仓库根目录的 `auth.json`，这个文件已被 Git 忽略。

## 已知限制

- 开始提问前要配齐主力、轻量、视觉三个模型。
- 资料检索是词法检索。这次改动之后新导入的资料会留下正文；更早导入、没有正文副本的资料，仍然只能按文件名和命题查找。
- 讲义骨架是通用结构，章末会标明这是离线骨架。配好模型后，可以点「重写」按主题重写这一章。
- 容器里的 localhost 不是你电脑上的模型服务。Docker 里请用 host.docker.internal。
- 桌面版仍使用上游的 Electron 壳。安装包构建需要 macOS 签名环境。

## 文档

- [上手](docs/getting-started.md)：连接模型、开课、记忆、讲义和导入资料。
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
