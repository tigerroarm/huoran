# 豁然 Huoran

豁然是一个中文学习工作台。写下没听懂的那一步，在讲解画布上看图和推导，再做一道练习。复习时，可以从知识地图回到相关概念，查看学习记忆里记录的难点，或把一章内容整理成智能讲义。

没有 API Key 时，在首页点“免密钥试学 · 骑车看速度”。选一个答案看解析，可以改选。样题在浏览器内运行，不写入学习记录。

![豁然桌面首页，左侧是学习记录，中间可以免密钥试学或输入问题](docs/assets/huoran-home.webp)

连接模型后，可以复制这个问题，点“开始”。

~~~text
导数为什么能表示瞬时速度？请用骑车的例子画图讲清楚，再出一道题让我试试，先别给答案。
~~~

[打开在线演示](https://huoran.vercel.app) · 演示站的临时记录会随实例回收而清空。请用示例问题体验，别填私人资料或密钥。

## 在本机运行

安装 Node.js 22 或更高版本和 Git，然后运行以下命令。首次启动前，必须用 `npm run plugins:setup` 安装源码插件的依赖并准备 SDK。

~~~bash
git clone --branch huoran-v1 https://github.com/tigerroarm/huoran.git
cd huoran
npm ci
npm run plugins:setup
npm run dev
~~~

打开 [本机首页](http://localhost:3000)。没有 API Key 也能浏览界面、选择示例问题、查看已有讲义。新安装的工作区默认没有学习记录。要生成讲解、练习或讲义，需要连接可用的模型。

点击首页提问框右下角的“连接模型”，按提示配置模型服务。回到首页，粘贴上面的问题，按 Enter 发送。按 Shift + Enter 可以换行。使用远程模型时，服务商会收到请求内容，并可能按用量收费。

## 保存学习记录

本机运行时，会话、知识地图、学习记忆和讲义默认保存在仓库的 `data/` 目录。迁移前先停止服务，备份整个目录。要换存储位置，可在启动前设置 `LH_DATA_DIR`。请妥善保管备份，避免把个人记录和配置提交到 Git。

## 用 Docker 运行

镜像构建时会自动安装源码插件依赖并准备 SDK。安装 Docker 和 Compose 后，在仓库根目录运行以下命令。若开发服务已占用 3000 端口，请先停止它。

~~~bash
docker compose up -d --build
~~~

打开 [豁然](http://localhost:3000)。Compose 将命名卷 `huoran-data` 挂载到容器的 `/data`。重建容器会沿用这个卷，删除卷会丢失记录。默认端口映射会对外监听，仅供本机使用时请先将端口映射改为 `127.0.0.1:3000:3000`。

## 开发与贡献

[架构说明](docs/architecture.md) · [设计规范](docs/design-system.md) · [部署说明](docs/deploy.md)

提交改动前运行 `npm run typecheck`、`npm run lint`、`npm test` 和 `npm run build`。反馈问题时，请附上复现步骤和脱敏后的截图。

## 开源协议与致谢

豁然基于 [LearnHarness](https://github.com/amosblomqvist/learnharness) 改造，沿用 [AGPL-3.0-only 许可证](LICENSE)。学习记忆和讲义生成的设计参考了 [DeepTutor](https://github.com/HKUDS/DeepTutor)。图标来自 [Lucide](https://lucide.dev)（ISC），数学公式由 [KaTeX](https://katex.org)（MIT）渲染。
