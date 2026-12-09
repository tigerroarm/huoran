# 豁然 Huoran

**把不会的地方，讲到豁然开朗。**

名字取自「豁然开朗」：卡了很久的那一步，突然通了。豁然是一个中文学习工作台。你写下卡住的地方，它会先判断你断在哪一层，再用图、例子、对比和练习把知识点拆开讲。讲过的内容会进入学习记忆和知识地图，下次接着讲，而不是从头再来。

它基于开源项目 [LearnHarness](https://github.com/amosblomqvist/learnharness) 改造，能力设计参考了 [DeepTutor](https://github.com/HKUDS/DeepTutor)，但没有集成它的 Python 运行时——我们只保留了真正对学生有用的那部分，并用轻量方式重做。

在线试用：<https://huoran.vercel.app>

> 演示站跑在 Vercel 的 Serverless 环境里，数据写在实例的临时目录，实例回收后会清空。长期使用请按下面的 Docker 方式自托管。

![豁然首页](docs/images/hero.webp)

## 它和普通 AI 问答有什么不同

普通问答给你一段文字。豁然会做四件事：

1. **边讲边画。** 遇到对比、步骤、公式、时间线、记忆卡、检查题，模型可以调用 `study_ui` 生成一张可交互的“讲解画布”，而不是把一切塞进长段落。
2. **记得你的卡点。** 目标、讲法偏好、已经会了、薄弱点、易错点会进入“学习记忆”。下次问相关问题，它先补上次没懂的地方。
3. **用你自己的资料回答。** 课件、笔记、真题导入后进入知识图谱；回答“我课件里怎么说的”之前，先查资料，查不到就直说没有。
4. **把一章内容整理成讲义。** 写一个主题，先排目录，再一章一章写。每章有步骤、易错提醒、检查题和记忆卡，随时可以导出 Markdown。

## 适合谁

- 高中：数学、物理、化学、生物、语文、英语
- 大学：高数、线代、概率、专业课
- 考研、考证、自学编程
- 想要一个“能接着上次讲”的学习工具，而不是每次重新解释背景

## 界面

| 学习记忆 | 智能讲义 |
| --- | --- |
| ![学习记忆](docs/images/memory.webp) | ![智能讲义](docs/images/handbooks.webp) |

讲解画布会把一个知识点拆成卡片：先给结论，再拆步骤，最后用一道小题检查。公式、对比表、时间线、记忆卡都在同一个画布里完成。

![讲解画布](docs/images/canvas.webp)

讲义按章生成、每章落盘，写到一半关掉也能接着写。左侧是进度，右侧是正文，写完可以导出 Markdown。

![讲义阅读器](docs/images/handbook.webp)

## 3 分钟跑起来

需要 Node.js 22+。

```bash
git clone https://github.com/tigerroarm/huoran.git
cd huoran
npm ci
npm run dev
```

打开 <http://localhost:3000>。

第一次使用，点右上角“连接模型”，填入任意一家模型服务的 API Key。推荐：

- **强模型**：Claude Sonnet、GPT-5 系列、Gemini Pro、DeepSeek V3 系列
- **便宜模型**：用于出题、抽取、讲义分章，可以单独选

没有 Key 也能浏览界面、看示例讲义骨架；聊天和生成需要至少一个可用模型。

## 常用命令

```bash
npm run dev          # 开发模式
npm run build        # 生产构建
npm run start        # 启动生产构建
npm run typecheck    # TypeScript 检查
npm run lint         # ESLint
npm test             # 单元测试
npm run desktop:dev  # Electron 桌面壳
```

## 部署

在线演示站是 <https://huoran.vercel.app>，可以直接点开看界面和交互。它不适合长期存数据：Serverless 实例的 `/tmp` 会随实例回收而清空。

要长期用，最省事的是 Docker：

```bash
docker compose up -d --build
```

打开 <http://localhost:3000>，数据存在 `huoran-data` 卷里。也可以直接跑 Node，或者放到自己的服务器上；Nginx 配置、备份和升级步骤都在 [docs/deploy.md](docs/deploy.md)。

## 数据存在哪里

默认都在仓库的 `data/` 下，全部是普通 JSON，方便备份和迁移：

```text
data/
├── chats/                 # 学习记录
├── graph/                 # 知识图谱：命题、关系、资料来源
├── huoran/
│   ├── memory.json        # 学习记忆
│   └── handbooks/         # 智能讲义
└── settings.json          # 模型与界面设置
```

设置 `LH_DATA_DIR=/your/path` 可以把全部可变数据搬到别处。桌面版默认写到系统的应用数据目录，不写进 `.app`。

## 弱模型也能用

这是和 DeepTutor 最大的不同。豁然不假设你一定用最强的模型：

- 画布字段几乎全部可选；模型漏字段、把数组写成字符串、只写一句标题，服务端都会修补成可渲染的结构。
- 生成失败不循环重试：降级成模板画布，正文仍然可读。
- 讲义一章一次生成，每章落盘。模型只负责一小段，跑偏了也只坏一章；模型不可用时落“讲义骨架”，明确标注待补。
- 提示词要求先给结论再拆步骤；工具连续失败时，模型被要求停下来用最朴素的结构继续讲。

## 项目结构

```text
app/                     # Next.js 页面与 API
  page.tsx               # 工作台首页
  memory/                # 学习记忆
  handbooks/             # 智能讲义
  atlas/                 # 知识地图（LearnHarness 原生图谱）
components/huoran/       # 豁然自己的界面层
components/artifacts/    # 工具结果渲染器，含讲解画布
src/core/                # 纯逻辑契约：画布、记忆、讲义
src/server/              # 记忆、讲义、资料检索、聊天编排
src/agent/tools/         # study_ui / remember_learner / search_knowledge
docs/design-system.md    # 视觉规范
docs/study-ui.md         # 讲解画布契约与弱模型修补
```

## 设计

暖纸、墨色、陶土色；中文标题用宋体，正文用系统中文黑体；少阴影、细边框、大留白。详细规范见 [docs/design-system.md](docs/design-system.md)。

我们只参考公开的设计原则和开源设计系统（IBM Carbon、GitHub Primer、Material Design 3），没有复制 Apple、Anthropic 或其他产品的界面资产。

## 已知限制

- 资料检索目前是词法检索，不是向量检索。对课堂笔记和短课件够用；资料特别多时可以后续接入 embedding。
- 智能讲义的离线骨架是通用结构，不针对具体学科生成题目；配好模型后才会按主题写完整。
- 桌面版仍沿用 LearnHarness 的 Electron 壳，安装包构建需要 macOS 签名环境。

## 开源协议与致谢

- 本项目沿用上游 [LearnHarness](https://github.com/amosblomqvist/learnharness) 的 **AGPL-3.0-only** 协议。
- 能力设计参考 [HKUDS/DeepTutor](https://github.com/HKUDS/DeepTutor)：学习记忆、讲义流水线、弱模型降级。未复制其代码或运行时。
- 图标来自 [Lucide](https://lucide.dev)（ISC）。
- 数学公式渲染使用 [KaTeX](https://katex.org)（MIT）。

如果这个项目对你有用，欢迎提 issue、交 PR，或者直接把它改成你所在学科的样子。
