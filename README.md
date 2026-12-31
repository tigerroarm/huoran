# 豁然 Huoran

**一个越教越懂你的 AI 私人老师。** 把卡住的那一步写下来，让它换个方法讲，做一道变式题，再过几天看看自己还记不记得。换模型时，课程、学习记忆和答题记录都留在你的学习空间里。

[豁然官网](https://huoran.vercel.app/) · [免密钥示范课](https://huoran.vercel.app/demo) · [上手指南](docs/getting-started.md) · [下载豁然](https://huoran.vercel.app/demo/downloads) · [开发文档](docs/README.md) · [协议](LICENSE)

Huoran is an open-source learning harness for AI-native education. It combines a local learning record, structured lessons, practice, assessment and spaced review with the model of your choice.

![豁然的图文讲解、练习与学习记忆](docs/images/canvas.webp)

## 快速开始

先打开[免密钥示范课](https://huoran.vercel.app/demo)，无需注册或密钥。学习自己的主题时，请使用[桌面版](https://huoran.vercel.app/demo/downloads)或[个人网页版](#个人网页版)：在学习首页写下问题，选择「开始问答」，按引导连接自己的模型。已有内置题库可以离线练习、查看错题和复习。

如果按[部署指南](docs/deploy.md)设置 `LH_WEB_WORKSPACE=1`，可在自己部署的轻量网页版中学习。这个模式由浏览器直接请求模型服务，刷新后需重新输入密钥；课程、对话、资料和作答保存在当前浏览器，清理站点数据前请先导出学习记录。需要本机插件、完整讲义和文件管理时，请使用桌面版或完整的个人实例。

### 先体验一节课

打开[为什么导数能表示瞬时速度？](https://huoran.vercel.app/demo)，拖动滑块，再试着独立做三道题。示范课无需账号或密钥。

还可以[动手搭配电压和电阻](https://huoran.vercel.app/demo/lab?lesson=ohms-law)，观察电流怎样变化，或[用二分查找找一个不存在的数](https://huoran.vercel.app/demo/lab?lesson=binary-search)。两节短课都可以换一道题再试，练习结果只在当前页面保留。

公开示范课页脚还可以把这三节课保存到当前浏览器，之后没有网络也能打开和练习。具体做法见[上手指南](docs/getting-started.md)。

在个人版里，三节示范课都可以接着练。导数、欧姆定律和二分查找各有 12 道新题，离线也能批改、记录错题和安排复习。

### 桌面客户端

[下载豁然](https://huoran.vercel.app/demo/downloads) 优先显示正式版。只有预览版时，页面会标明试用限制。macOS Apple Silicon 选 DMG，Windows 10 或 11 x64 选安装程序，Linux x64 选 AppImage 或 Debian 包。预览版可在 [GitHub Releases](https://github.com/tigerroarm/huoran/releases) 验证构建来源。macOS 预览包未使用 Developer ID 签名，也未通过 Apple 公证，Windows 安装包未使用 Authenticode 签名。系统可能阻止安装，也可以直接体验[网页版示范课](https://huoran.vercel.app/demo)。

桌面版会启动本机服务，把个人数据保存在系统的应用数据目录。开发者可按[桌面版构建和发布](docs/desktop-release.md)从源码启动。

### 个人网页版

已安装 Docker 的电脑可以在项目目录启动个人实例。

```bash
git clone https://github.com/tigerroarm/huoran.git
cd huoran
docker compose up -d --build
```

打开 <http://localhost:3000>。个人实例只有一个学习空间。请限制访问范围，多人使用请看[分班部署](docs/classroom.md)。

从源码运行推荐使用 Node.js 26，在仓库目录执行以下命令。桌面开发可将最后一行换成 `npm run desktop:dev`。

```bash
npm ci
npm run plugins:setup
npm run dev
```

## 从问题到复习

| 想做什么 | 入口 | 需要模型吗 |
| --- | --- | --- |
| 问一道题，或系统学一章 | 首页「问答」「系统课」「刷题」 | 文字模型就能开始，发图时才需要视觉能力 |
| 分页看板书、圈住卡点、复述给导师听 | 桌面版或个人实例的「图文讲解 → 进入板书」 | 已有板书离线可读；主动答疑和复述反馈需要模型 |
| 制订考试目标，安排每天的时间 | 我的课程 | 手动建课、导入课程包和排课均可离线 |
| 看课件、搜原文、按章节建课 | 我的资料 | 本地整理无需模型，按目标提取和生成新题需要模型 |
| 重练错题、做模拟考试、查看报告 | 错题本、复习 | 现有题目可以离线作答和判分。主动请老师检查解题思路时才使用文字模型 |
| 调整老师记住的偏好和卡点 | 学习记忆 | 查看、编辑和删除可离线操作 |
| 阅读讲义、回到知识点 | 智能讲义、知识地图 | 阅读已有内容无需模型 |

同一道题看过答案再做、得到提示才做对、独立答对，记录会分开保存。先独立答对并通过变式，至少七天后再通过独立复习，同时订正原来的错题，才记为稳定掌握。生成的解答可能有错，重要结论请对照教材核实。

## 数据和部署

个人网页版默认使用 `data/`，Docker 使用 `huoran-data` 卷。课程、答题、掌握状态、模拟试卷和排课设置保存在 `huoran/learning.sqlite`。聊天、讲义、学习记忆、原始资料、校对文字和老师反馈保留为本地文件。

归档课程会退出每日安排，恢复后可以接着学。个人版的示范课进度和首课用时存在当前浏览器。出题、检查思路、生成资料大纲和讲义的用量存在学习空间中，可以[核对学习进度和模型费用](docs/learning-api.md)。

设置 `LH_DATA_DIR` 可以更改工作区，`LH_AUTH_FILE` 指定模型凭据文件。备份工具默认排除密钥。使用云模型时，问题和解题所需的相关资料会发送给所选服务。分享课程包前检查题目、课程目标和引用，分享报告前检查课程名和知识点。

- [上手指南](docs/getting-started.md)介绍免密钥学习、模型连接、按资料出题和师生反馈。
- [数据备份与迁移](docs/huoran-backup.md)介绍备份、完整性检查、恢复和导出。
- [教学评测](docs/teaching-evaluation.md)展示模型面对连续没听懂、结果碰巧正确、资料缺失等情况时的表现和局限。
- [部署指南](docs/deploy.md)介绍个人服务和公开示范课的区别。
- [开发指南](docs/development.md)、[图文讲解](docs/study-ui.md)和[参与贡献](CONTRIBUTING.md)介绍扩展方式。

## 已知限制

- 联网搜索有免费来源，结果随地区、网络和限流情况而变。资料检索以本地词法匹配为主，较早导入且缺少正文副本的文件需要重新导入。
- 图片、扫描版 PDF 的文字识别和无字幕视频转写需[安装本地工具](docs/deploy.md#可选的本机媒体工具)。识别结果可能误读术语和公式，核对后才能用于按资料出题。
- 在 Docker 中，`localhost` 指向容器本身。连接宿主机模型可用 `host.docker.internal`。

## 协议与来源

本项目基于 [LearnHarness](https://github.com/amosblomqvist/learnharness) 改造，协议是 [AGPL-3.0-only](LICENSE)。项目保留了上游的插件体系、学习数据格式和部分贡献者成果。

能力设计参考了 [DeepTutor](https://github.com/HKUDS/DeepTutor)，没有使用它的代码或 Python 运行时。图标来自 [Lucide](https://lucide.dev)，公式渲染使用 [KaTeX](https://katex.org)。


[离线语音安装与隐私说明](docs/local-voice.md)
