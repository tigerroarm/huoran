# 部署

豁然是自带服务端的应用：聊天、记忆、讲义、知识图谱都要读写数据文件，不是纯静态站点。推荐用 Docker 跑在自己的服务器或 NAS 上，数据落在挂载卷里，升级和备份都简单。

## 为什么不推荐 Vercel

- 项目有 56 个 API 路由，超出 Vercel Hobby 的函数数量限制。
- 数据层是本地 JSON 文件。Serverless 只有 `/tmp` 可写，实例一换数据就没了。
- 长连接流式输出、后台任务都需要常驻进程。

如果以后要做“多人共用的在线版”，需要先把存储层换成对象存储或数据库，那是另一件事，不是改个环境变量能解决的。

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
npm run build
node scripts/build-server.mjs
LH_DATA_DIR=/var/lib/huoran PORT=3000 node .next/standalone/server.js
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

模型 Key 在界面里填，保存在 `LH_DATA_DIR` 下的 `auth.json`，不要提交到 Git。

## 桌面版

仓库保留了 LearnHarness 的 Electron 壳：

```bash
npm run desktop:dev
```

打包安装包需要 macOS 签名环境，见 `package.json` 里的 `desktop:dist`。普通用户建议先用 Docker 版。
