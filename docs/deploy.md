# 部署

豁然自带服务端，聊天、记忆、讲义和知识图谱会读写本地数据文件。推荐用 Docker 跑在自己的服务器或 NAS 上，数据落在挂载卷里，升级和备份都简单。

## 在线演示站

<https://huoran.vercel.app> 部署在 Vercel Hobby 上，用来快速看界面和交互。它有两个硬限制：

- 数据写在 Serverless 实例的 `/tmp`，实例回收后聊天、记忆、讲义都会清空，也无法在多个实例之间共享。
- 后台任务和长连接依赖常驻进程，Serverless 只能尽力而为。

所以演示站只适合“点开看看”。要真正拿来学习，用下面的 Docker 方式。

如果以后要做多人共用的在线版，需要先把存储层换成数据库或对象存储，那是另一件事。

## Docker Compose（推荐）

```bash
git clone https://github.com/tigerroarm/huoran.git
cd huoran
docker compose up -d --build
```

打开 <http://localhost:3000>。第一次构建要装依赖、编译 Next.js，通常 5–15 分钟。

数据在名为 `huoran-data` 的卷里。备份：

```bash
docker run --rm -v huoran-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/huoran-data.tgz -C /data .
```

升级：

```bash
git pull
docker compose up -d --build
```

## 直接跑 Node

需要 Node.js 22+：

```bash
npm ci
npm run plugins:setup
npm run build
node scripts/build-server.mjs
LH_DATA_DIR=/var/lib/huoran LH_AUTH_FILE=/var/lib/huoran/auth.json PORT=3000 node .next/standalone/server.js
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
| `LH_DEMO_SEED` | 空 | 设为 `1` 时，首次启动会把 `demo-data/` 里的示例聊天、记忆和讲义复制到数据目录。只适合演示站 |

模型 Key 在界面里填。Docker 和上面的 Node 启动方式把密钥写到数据目录里的 `auth.json`，不要提交到 Git。本机直接 `npm run dev` 时，密钥默认在仓库根目录的 `auth.json`。

容器里的 `localhost` 是容器自己。本机模型服务请填 `http://host.docker.internal:11434/v1` 这类地址。

用 Nginx 反代到域名时，记得同时设置：

```bash
LH_ALLOWED_HOSTS=huoran.example.com
NEXT_PUBLIC_SITE_URL=https://huoran.example.com
```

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
