# 自托管学习组（隔离部署）

`scripts/create-classroom.mjs` 为一个小型、受管理的学习组生成 Docker Compose 和 Caddy 2 配置：
每个成员有自己的豁然容器、命名数据卷和独立 Docker 网络，只有一个 Caddy 2 反向代理对外提供端口。
生成器只写出 `Caddyfile` 和 `docker-compose.yml`，**不会**启动容器、拉取镜像、发布端口、修改 DNS/防火墙或写入已有目录。

个人单用户部署仍使用 [部署](deploy.md) 里的 `docker-compose.yml`，本生成器不会改动它。

> **适用范围与边界**
>
> - 面向由受信任管理员维护固定名单的私有学习组；没有公开注册、用户数据库、找回密码或企业级多租户能力。
> - 每人的容器只隔离应用数据卷和容器间网络，**不是**面向恶意租户的安全沙箱。容器内的豁然工具仍能读容器自己的文件、访问网络、使用该成员保存的模型密钥；能控制宿主机或 Docker 的管理员可以看到所有卷和 Caddy 配置里的密码哈希。
> - 生产域名必须使用 HTTPS；本地 HTTP 只用于回环验收。Basic Auth 只是每组独立入口口令，不等同于强身份认证，请使用独立账号、保管好名单和哈希。
> - 不提供资源配额、限流、审计、备份自动化、高可用或多机调度。请只部署在自己管理的单台 Docker 主机上。

## 前置条件

- 已安装 Docker 与 Docker Compose v2，且已用仓库的 `Dockerfile` 构建好镜像（例如默认的 `huoran:local`）。
- 生成器本身只依赖 Node.js，不需要运行中的 Docker。
- 为每个成员生成独立密码哈希。使用 Caddy 官方命令（交互式输入密码，不要把明文写进名单）：

```bash
caddy hash-password
# 没有本机 caddy 时：
docker run --rm -it caddy:2 caddy hash-password
```

输出形如 `$2a$14$...` 的 bcrypt 哈希。名单只接受由 `caddy hash-password` 生成的 bcrypt 哈希
（成本 10–31），不接受明文口令、默认口令或其他格式；每个站点的用户名就是成员 `id`。

## 生成配置

### 本地回环验收（`domain: "localhost"`）

1. 写名单 `roster.json`（权限建议 `chmod 600 roster.json`）：

```json
{
  "domain": "localhost",
  "members": [
    { "id": "alice", "passwordHash": "<caddy hash-password 的输出>" },
    { "id": "bob", "passwordHash": "<caddy hash-password 的输出>" }
  ]
}
```

2. 生成到一个**尚不存在**的新目录：

```bash
node scripts/create-classroom.mjs \
  --roster ./roster.json \
  --out ./classroom-local \
  --image huoran:local \
  --port 43180
```

3. 按输出提示启动（生成器不会替你启动）：

```bash
docker compose -f ./classroom-local/docker-compose.yml up -d
```

浏览器访问 `http://alice.localhost:43180`、`http://bob.localhost:43180`，各自输入自己 `id` 对应的
Basic Auth 口令。现代浏览器通常把 `*.localhost` 解析到回环地址；如果本机解析器不支持，可临时在
`/etc/hosts` 加 `127.0.0.1 alice.localhost bob.localhost`，最终解析仍必须指向本机回环。

本地模式只绑定回环地址（默认 `127.0.0.1`，`--bind` 也只允许回环 IP），Caddy 关闭自动 HTTPS，
URL 中必须保留 `:<port>`。它只用于本机验收，不要通过改 `--bind` 或端口转发把它暴露到局域网/公网。

### HTTPS 生产（真实域名）

名单改为真实域名，例如：

```json
{
  "domain": "learn.example.com",
  "members": [
    { "id": "alice", "passwordHash": "<caddy hash-password 的输出>" }
  ]
}
```

生成后每个站点是 `https://<id>.<domain>`（例如 `https://alice.learn.example.com`）。
Caddy 2 会自动申请并续期 TLS 证书，证书和自动保存的配置放在该项目的 `caddy-data`/`caddy-config` 命名卷中。

**默认不会自动对外开放**：生成的 `docker-compose.yml` 仍然只发布 `127.0.0.1:80` 和 `127.0.0.1:443`。
要让外部访问，需先自行完成所有前置决定：

1. 为每个成员的精确子域名配置 DNS（A/AAAA 指向本机）；Caddy 配置不会使用通配符站点。
2. 放行/映射公网 80 和 443（TCP，以及可选的 443/UDP HTTP/3），由你的网络边界决定是否允许。
3. 确认主机防火墙与访问范围后，显式传入对外绑定地址重新生成（输出到另一个新目录）：

```bash
node scripts/create-classroom.mjs \
  --roster ./roster.json \
  --out ./classroom-prod \
  --image huoran:local \
  --bind 0.0.0.0
```

`--bind 0.0.0.0`（或指定的网卡 IP）是明确的人工放行步骤，生成器不会替你检测或修改防火墙。
域名必须能解析到本机且 80/443 可达，否则 Caddy 无法完成 ACME 验证。若只需要内网访问，可绑定具体内网 IP，
但客户端必须能正确解析这些子域名并信任对应证书。

## 生成器接口与文件

```text
node scripts/create-classroom.mjs --roster FILE --out NEW_DIR
  [--image huoran:local] [--port 43180] [--bind 127.0.0.1]
```

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `--roster FILE` | 必填 | 固定格式 JSON，`{ "domain": ..., "members": [{ "id", "passwordHash" }] }` |
| `--out DIR` | 必填 | 必须是尚不存在的新目录；已有目录（包括空目录）、文件或符号链接一律拒绝 |
| `--image NAME` | `huoran:local` | 每个成员容器使用的豁然镜像 |
| `--port PORT` | `43180` | `localhost` 本地验收的监听端口（1–65535） |
| `--bind IP` | `127.0.0.1` | Caddy 发布端口绑定的宿主 IP；本地模式只允许回环地址 |

成功时向 stdout 输出不含哈希的 JSON 摘要（目录、项目名、模式和各成员 URL）；失败时退出码为 1，
错误信息写 stderr。所有进入配置文件的值都经过白名单校验；非法成员 `id`、域名、端口、镜像或
bcrypt 哈希会在创建目录前报错，因此不会留下半成品。未知字段（例如误填的 `password`）会被拒绝，
错误信息不会打印明文口令或哈希值。

生成目录只包含两个权限为 `0600` 的文件：

- `Caddyfile`：每个成员一个精确子域名站点（本地模式附带未知 Host 返回 421 的兜底响应）。
- `docker-compose.yml`：单个 `caddy` 服务和每个成员一个 `huoran-<id>` 服务。

项目名固定为 `huoran-classroom-<domain 点号替换为连字符>`，因此同一域名重新生成到新目录时仍会沿用
同一组命名卷（Docker Compose 卷名形如 `<项目名>_huoran-data-<id>`、`<项目名>_caddy-data`）。
**不要修改 `domain` 后直接启动**：域名变化会改变项目名，Docker 会创建新的空卷；需要跨域名迁移数据时按下面的备份/恢复处理。
同一台 Docker 主机不要为同一个域名同时保留两套独立项目。

## 隔离、认证与转发行为

- **每成员独立容器**：`huoran-<id>` 使用同一个豁然镜像，但分别运行；每个容器的 `/data` 只挂载自己的
  `huoran-data-<id>` 命名卷，`LH_DATA_DIR=/data`、`LH_AUTH_FILE=/data/auth.json`，聊天、资料、设置和
  模型密钥都在自己的卷里。每个容器只设置自己精确域名的 `LH_ALLOWED_HOSTS`，不使用跨成员共享的全局变量。
- **网络与端口**：只有 `caddy` 声明 `ports`。每个成员只接入自己的 `edge-<id>` 网络，Caddy 同时接入各成员
  网络；成员容器之间没有共享网络，也没有任何宿主机端口，不能直接互相访问。成员容器仍需要出站网络来访问
  模型服务，Docker 网络隔离不等于禁止外网出站。
- **独立站点与 Basic Auth**：每个成员站点只配置该成员的 `basic_auth` 用户名和 bcrypt 哈希，站点地址
  精确到 `<id>.<domain>`（没有通配符路由），因此访问其他成员的 Host 不会复用本成员的身份，也不会命中
  自己的后端。Caddy 关闭 admin API（`admin off`）。
- **不转发凭据**：反向代理显式 `header_up -Authorization`，应用的 API 和页面请求不会收到 Basic Auth
  的 `Authorization` 头；应用自己的模型密钥保存在该成员卷内，与站点登录口令无关。
- **Host 与协议一致性**：Caddy 把原始 `Host` 保留并设为 `X-Forwarded-Host`，同时把原始
  `X-Forwarded-Proto` 设为当前请求协议（本地 `http`，生产 `https`）。应用的 Host 白名单和同源写请求
  校验因此与浏览器地址一致；伪造的 Host/协议不会绕到其他成员或错误来源。
- **SSE 流式响应**：反向代理使用 `flush_interval -1` 立即刷新，不启用压缩/响应缓冲，保留聊天和事件流。
- **本地/生产差异**：`localhost` 模式显式 `auto_https off`，只监听回环 HTTP；真实域名模式使用 HTTPS
  站点地址和 Caddy 自动 TLS，不允许以 HTTP 明文对外提供登录口令。

## 账号、名单与升级

更新成员名单或轮换口令后，把新配置生成到独立目录。先核对两份配置的项目名、域名、成员编号和卷名，保留原有成员的编号。备份完成后，再用新镜像更新服务。曾用 `-p` 指定项目名的部署需要继续使用相同的名称。

```bash
docker compose -f ./old/docker-compose.yml ps
docker compose -f ./new/docker-compose.yml config --quiet
docker compose -f ./new/docker-compose.yml up -d
docker compose -f ./new/docker-compose.yml ps
```

Compose 会重建配置或镜像有变化的服务，重新挂载成员卷。若只替换了 Caddyfile，需单独重载 Caddy。核对新口令能登录、旧口令已失效，再按旧配置逐个停止已移除成员的服务。卷中可能有学生需要取回的记录，先保留备份。

## 备份与恢复

每个成员的卷相互独立，请逐个备份。卷中还包含私密学习记录和 `auth.json` 里的模型密钥；备份文件要按敏感数据保管。

1. 先停止对应成员容器，避免复制到写入中的文件：

```bash
docker compose -f ./classroom-local/docker-compose.yml stop huoran-alice
```

2. 从命名卷复制到宿主目录（卷名用 `docker volume ls` 确认；下面按默认项目名举例）：

```bash
docker run --rm -v huoran-classroom-localhost_huoran-data-alice:/data:ro \
  -v "$PWD":/backup alpine \
  tar czf /backup/alice-data.tgz -C /data .
```

如果需要页面可读的结构化导出，也可以把卷内容挂到临时目录后使用 `scripts/huoran-backup.mjs`；
该 CLI 出于安全默认不备份 `auth.json` 等密钥，恢复后需要重新填写模型连接。

恢复时停掉该成员容器，把备份解压到新的空命名卷（或按相同方式恢复到原卷前先留好当前备份），再启动项目。
`caddy-data`/`caddy-config` 只是证书和 Caddy 状态，可以一起备份，也可以丢失后重新申请。

## 移除

```bash
# 停止并移除容器、网络；保留所有命名卷
docker compose -f ./classroom-local/docker-compose.yml down

# 确认已备份、确实不再需要这些人的数据时，才删除指定卷
docker volume rm huoran-classroom-localhost_huoran-data-alice
```

`docker compose down -v` 会删除所有成员卷，请先核对备份和名单。删除生成的配置目录不会删除命名卷；
删除卷前确认没有其他部署或容器仍在使用它。不要对个人版或其他服务执行 `down`/`down -v`。
