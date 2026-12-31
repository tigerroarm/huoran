# 部署

个人实例由一个学习者使用。聊天、资料和学习档案由运行服务的机器保存。在不同设备登录同一个受保护的实例可以看到相同的数据。独立安装的两份数据不会自动合并。

## 公开示范课与个人数据

Vercel 默认以[公开官网](https://huoran.vercel.app/)为首页，[/demo](https://huoran.vercel.app/demo) 提供免密钥示范课。若需要轻量浏览器学习工作区，在非 Vercel 的自托管服务设置 `LH_WEB_WORKSPACE=1`，访问自己的服务地址。该模式下浏览器直接向所选服务商发送请求，密钥只在页面内存中使用，学习记录存入浏览器。请使用 HTTPS。官网公开模式和轻量模式都拒绝服务端个人工作区 API 请求，请勿向公开实例挂载私人资料或模型密钥。

公开示范课页脚提供自愿离线保存。用户点击后，浏览器才注册 `/demo/sw.js`（范围 `/demo`），并把三节课的公开页面与同源静态资源保存到本机；`/demo/manifest.webmanifest` 提供添加到主屏幕的入口。私人部署不输出这个清单，也不会提供上述 Service Worker 路由。离线缓存不包含 API、个人页面或学习数据。若 CDN 改写了资源路径或加入未知查询参数，需要重新验证保存、断网打开和清除流程。

个人实例本身没有多人账户系统。请用本机回环、受控内网或带身份验证的 HTTPS 入口限制访问。Host 和同源检查不能代替登录。需要同时服务多位同学时，按[学习组部署](classroom.md)为每人分配独立实例、网络和数据卷。

## Docker Compose（推荐）

```bash
git clone https://github.com/tigerroarm/huoran.git
cd huoran
docker compose up -d --build
```

打开 <http://localhost:3000>。第一次构建要装依赖、编译 Next.js，通常 5–15 分钟。

个人版 Compose 默认只把 3000 端口发布到本机回环地址。升级已有部署时，若反向代理在另一台机器，请在项目的 `.env` 里把 `HUORAN_BIND_ADDRESS` 设为指定的内网地址，并仅允许受信代理访问。公开域名应在代理上启用登录和 HTTPS。

数据保存在 `huoran-data` 卷。升级前先暂停学习，避免备份时同时修改讲义或聊天。下面的命令在仓库目录执行，向新目录写入 SQLite 一致性快照和资料文件。凭据默认排除，请单独妥善保管。

```bash
mkdir -p "$HOME/huoran-backups"
docker run --rm --network none -v huoran-data:/data -v "$PWD/scripts:/scripts:ro" -v "$HOME/huoran-backups:/backup" node:22-bookworm-slim node /scripts/huoran-backup.mjs backup --data /data --out /backup/before-upgrade
docker run --rm --network none -v "$PWD/scripts:/scripts:ro" -v "$HOME/huoran-backups:/backup:ro" node:22-bookworm-slim node /scripts/huoran-backup.mjs verify /backup/before-upgrade
```

每次备份选一个新目录。核验通过后运行 `git pull --ff-only` 和 `docker compose up -d --build`。第一次打开学习档案时会更新表结构，保留课程、作答和未交卷记录。[恢复与迁移](huoran-backup.md)会把备份还原到空目录，方便核对后再切换。

## 直接跑 Node

使用带有 `node:sqlite` 的 Node.js。推荐 Node.js 26，Docker 镜像使用 22 系列的最新补丁版。

```bash
npm ci
npm run plugins:setup
npm run build
node scripts/build-server.mjs
LH_DATA_DIR=/var/lib/huoran LH_AUTH_FILE=/var/lib/huoran/auth.json HOSTNAME=127.0.0.1 PORT=3000 node .next/standalone/server.js
```

前面可以放 Nginx 或 Caddy 做 HTTPS 反向代理。流式回答用的是普通 HTTP 流，记得关掉代理缓冲：

```nginx
location / {
	proxy_pass http://127.0.0.1:3000;
	proxy_http_version 1.1;
	proxy_set_header Host $host;
	proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
	proxy_set_header X-Forwarded-Proto $scheme;
	proxy_buffering off;
	proxy_read_timeout 3600s;
}
```

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `LH_DATA_DIR` | 仓库下的 `data/` | 全部可变数据的存放目录 |
| `PORT` | `3000` | 监听端口 |
| `HOSTNAME` | `0.0.0.0` | 监听地址 |
| `NEXT_PUBLIC_SITE_URL` | `http://localhost:3000` | 对外域名，用于 Open Graph 图片等绝对地址；上线时记得改成真实域名 |
| `LH_ALLOWED_HOSTS` | 空 | 用域名访问时必填。逗号分隔，例如 `huoran.example.com`；不填时 API 只接受 localhost 和 IP |
| `LH_WEB_WORKSPACE` | 空 | 非 Vercel 自托管服务设为 `1` 启用轻量浏览器学习工作区；Vercel 首页显示公开官网 |
| `LH_PUBLIC_DEMO` | 空 | 未启用浏览器学习工作区时，设为 `1` 只提供公开示范课 |
| `LH_DEMO_SEED` | 空 | 设为 `1` 时，首次启动会把 `demo-data/` 里的示例聊天、记忆和讲义复制到数据目录。只适合演示站 |

模型 Key 在界面里填。Docker 和上面的 Node 启动方式把密钥写到数据目录里的 `auth.json`，不要提交到 Git。本机直接 `npm run dev` 时，密钥默认在仓库根目录的 `auth.json`。

容器里的 `localhost` 是容器自己。本机模型服务请填 `http://host.docker.internal:11434/v1` 这类地址。

用 Nginx 反代到域名时，记得同时设置：

```bash
LH_ALLOWED_HOSTS=huoran.example.com
NEXT_PUBLIC_SITE_URL=https://huoran.example.com
```

## 可选的本机媒体工具

图片识别使用 Tesseract，默认加载 `chi_sim+eng`。`LH_TESSERACT_CMD` 指定可执行文件，`LH_TESSDATA_DIR` 指定语言包目录，`LH_TESSERACT_LANG` 可修改识别语言。

在「我的资料」导入纯扫描版 PDF 时，设置过 `LH_TESSERACT_CMD` 或 `LH_TESSDATA_DIR` 就会启用本机识别。若 Tesseract 已经在系统路径中，也可以直接设置 `LH_PDF_OCR=1`。这一开关还会对混排 PDF 中只有图像的页面补做识别，保留已有文字页。默认只提取混排文档的文字页。

一次最多识别 20 个扫描页，渲染长边上限为 2000 像素，整份文档的识别限时 120 秒。扫描页多或超时时请分批导入。核对前请保留全部页码行，确认后才能搜索、整理大纲和建课。知识地图里的旧笔记导入仍只提取文字。

视频先用 FFmpeg 提取文字字幕。需要语音转写时，设置 `LH_WHISPER_CMD` 指向 whisper.cpp 的 `whisper-cli`，并将 `LH_WHISPER_MODEL` 指向已下载的多语言模型文件。应用不会代为下载。容器部署时工具和语言包需要在容器内可用。也可以导入 SRT 或 VTT 字幕。

## 桌面版

桌面客户端与网页版共用同一套本地服务：

```bash
npm run desktop:dev
```

生成 macOS Apple Silicon 的本地无签名验收包：

```bash
npm run desktop:pack
```

正式分发包需要 Apple Developer ID 签名和公证，见 [桌面版构建与发布](desktop-release.md)。桌面端的学习数据放在系统的应用数据目录，不会写进 `.app` 包。
