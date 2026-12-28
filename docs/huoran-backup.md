# 本机备份、校验、迁移与恢复

`scripts/huoran-backup.mjs` 是个人学习数据的本机维护 CLI，不依赖模型、网络或 shell。
它把 `LH_DATA_DIR`（或 `--data` 指定的目录）视为数据根，兼容现有 JSON 聊天、图谱、
记忆、讲义、学习资料、设置、提示词、主题、任务和插件数据，以及新增的 SQLite 学习档案。

备份包括归档课程、作答思路和批阅评语。`huoran/model-usage.jsonl` 只记录出题、检查思路、生成资料大纲和讲义时的调用编号、时间、操作、模型标识与用量。题面和回答不会写进用量日志。备份目录含个人学习内容，请妥善保管。

浏览器里的示范课进度和首课计时保存在本机，未发送的首页草稿只在当前标签页的内存里。它们都在备份范围之外。个人版示范课摘要里可以单独下载首课计时。

## 命令

```bash
# 备份到新的（或空的）目录；根默认取 LH_DATA_DIR，未设置时与 config.ts 一致落到仓库 data/
node scripts/huoran-backup.mjs backup [--data DIR] --out BACKUP_DIR

# 校验清单、路径、校验值、JSON/JSONL 结构和 SQLite 完整性
node scripts/huoran-backup.mjs verify BACKUP_DIR

# 恢复到新的或已存在的空目录；绝不覆盖现有数据
node scripts/huoran-backup.mjs restore BACKUP_DIR TARGET_DIR

# 把备份导出为单个可读的结构化 JSON；不给 --out 时输出到 stdout
node scripts/huoran-backup.mjs export BACKUP_DIR [--out NEW_FILE.json]

# 迁移旧数据目录：默认只预览；--apply 时才复制到目标
node scripts/huoran-backup.mjs migrate SOURCE_DIR TARGET_DIR [--apply | --dry-run]
```

路径参数只要包含 `..` 就会被拒绝。所有命令失败时退出码为 1，错误信息写到 stderr；
成功时向 stdout 输出 JSON 摘要（`export` 无 `--out` 时 stdout 是导出文档本身）。

## 备份内容与默认排除

默认复制数据根内的普通文件，并保留原始字节、相对路径、文件内 schema 版本和校验值。
以下内容不进入备份（目录按路径段匹配，文件按名字匹配）：

- 密钥与连接凭据：`auth.json`、`keys.json`、`secrets.json`、`*.pem`/`*.key`/`*.p12`/`*.pfx`、
  `.netrc`、`.npmrc`、`.pypirc`、`.git-credentials`、`id_rsa`、`id_ed25519`；
- OAuth/凭据文件：名字中含 `credential(s)`、`oauth`、`token(s)`、`secret(s)` 的文件
  （例如 `chatgpt-credentials.json`、`github-copilot-credentials.json`、`xai-credentials.json`）；
- 环境文件：`.env`、`.env.*`；
- `debug/` 目录以及任意路径段名为 `debug` 的内容；
- 运行中临时文件：`*.tmp`、`*.tmp-*`（含原子写入残留）、`*.swp`、`*~`、`*.part`、
  `*.lock`、`.DS_Store`、SQLite 的 `-wal`/`-shm`/`-journal` 旁侧文件；
- 符号链接、特殊文件，以及任何指向数据根之外的引用。导入资料记录里的外部路径只是
  普通文本，不会被打开、跟随或复制；CLI 从根目录内部逐级 `lstat` 枚举文件。

遇到符号链接会直接拒绝整次备份/迁移/校验，而不是静默跳过。用户可在备份摘要的
`exclusions` 中看到按类别统计的排除数量（不含被排除的文件名或内容）。

## SQLite 快照

个人空间的 `huoran/learning.sqlite` 从版本 6 起用 `paused_questions` 保存暂停题目和时间。备份和恢复会保留这张表、原题、作答记录和试卷。课程分享包会略过暂停题，搬家时请使用完整备份。

版本 1 到 6 的学习档案在首次打开课程时会自动升级到版本 7。升级时会按知识点、题面和选项内容识别重复题，重新核对受影响的掌握记录。升级前请备份，旧版应用无法打开新版档案。备份、校验和导出都保留原库版本。

`*.sqlite`/`*.sqlite3` 或带 SQLite 文件头的普通数据库使用 `node:sqlite` 的
`backup()` 在线备份 API 生成事务一致的快照，因此服务运行中、WAL 尚未 checkpoint 的
已提交数据也会进入备份。

快照在暂存区被转换为自包含的 rollback-journal 文件（`PRAGMA journal_mode=DELETE`），
关闭后再运行 `PRAGMA integrity_check` 并记录 `PRAGMA user_version`。`-wal`/`-shm`/`-journal`
不会进入清单；恢复/迁移产物中是可直接重启打开的单文件数据库。没有旁侧 WAL 文件的
WAL 数据库会先复制到私有暂存目录再备份，避免只读打开时在源目录生成 sidecar 文件。
`huoran/materials/*/original` 视为用户上传的原始字节，即使它本身是 SQLite 也不会被替换。

## 备份目录格式（v1）

```text
BACKUP_DIR/
├── manifest.json
└── payload/
    └── <与数据根相同的相对路径>
```

`manifest.json` 包含：

- `format: "huoran-backup"`、`version: 1`、`createdAt`、`producer`（含应用版本）；
- `source`: `root: "LH_DATA_DIR"`、条目数和总字节数（不记录本机绝对路径）；
- `schemaVersions`: 按类别汇总的版本（如 `chat: [1, 2]`、`graph: [1]`、`sqlite: [1]`）；
- `exclusions`: 排除计数；
- `entries`: 按路径排序的条目，每项有 `path`、`kind`、`encoding`（`raw` 或
  `sqlite-snapshot`）、`schemaVersion`、`size`、`sha256`。

校验会严格检查：清单字段与版本上限、路径无穿越/绝对路径/反斜杠、无重复条目、
`payload` 中不存在清单外的文件或符号链接、每个文件的字节数和 SHA-256、JSON/JSONL
可解析、SQLite 是可自包含且通过 `integrity_check` 的数据库，以及清单中的计数、
`kind` 和 `schemaVersion` 与内容一致。

## 恢复与原子性

`restore` 先完整验证备份，再在目标父目录下创建隐藏暂存目录，逐文件复制并重新核对
大小和 SHA-256，全部完成后才一次重命名到目标位置。验证或复制失败会清理暂存目录，
目标目录保持原样（不存在或仍为空目录），不会中途暴露不完整的数据。

目标只允许两种情况：尚不存在的目录，或已存在且完全为空的目录；已存在任何文件、
非空目录、同名文件或符号链接都会被拒绝。备份目录与目标目录也不允许互相包含。

## 迁移

`migrate` 用于把旧数据目录搬到新位置，规则与备份的数据选择/排除/SQLite 快照一致：

- 不带 `--apply`（或显式 `--dry-run`）只读扫描并输出条目预览、SQLite 动作和排除计数；
  不创建目标、不修改源目录；
- `--apply` 把安全数据复制到新目标（同样先暂存后提交），SQLite 写成独立快照；
- 源目录不被删除、不被移动，源 SQLite 的 WAL 文件也不会被清理；
- 迁移目标是普通数据目录（不含 `manifest.json`/`payload` 外壳），便于直接作为新的
  `LH_DATA_DIR` 使用；目标同样要求不存在或为空目录。

## 结构化 JSON 导出

`export` 先校验备份，再输出单个文档：

```json
{
  "format": "huoran-backup-export",
  "version": 1,
  "backup": { "format": "huoran-backup", "version": 1, "schemaVersions": {}, "exclusions": {} },
  "entries": [
    {
      "path": "chats/chat_x.json",
      "kind": "chat",
      "schemaVersion": 2,
      "size": 123,
      "sha256": "…",
      "contentType": "json",
      "content": {}
    }
  ]
}
```

- JSON 文件导出为对象，JSONL 导出为逐行对象数组，Markdown/文本导出为字符串；
- SQLite 导出为 `{ userVersion, tables: { 表名: { columns, rows, sql } } }`，其中名为
  `body` 的 JSON 文本列会解码成对象方便阅读，二进制列以 base64 表示；
- 其他二进制（例如资料的 `original`）导出为 `{ "encoding": "base64", "data": "…" }`。

`--out` 指向的文件必须不存在，写入通过同目录临时文件加硬链接原子落盘，不会覆盖已有
文件，也禁止写到备份目录内部。导出文档包含个人学习内容，请按敏感文件保管。

## 安全与运行约束

- 不使用 shell、`exec` 或网络；所有路径经 `path.resolve`、`lstat`/`O_NOFOLLOW` 和真实路径校验。
- 备份/导出/迁移/恢复目标可以是文件系统任意显式位置，但请不要放在源数据目录内。
- 备份不是加密保险箱；默认排除密钥等敏感文件，但聊天/讲义/资料本身仍可能含隐私内容。
- 本 CLI 不修改应用代码、CI、包管理文件或已有数据；SQLite 的一致性由 `node:sqlite`
  的在线备份 API 保证。建议仍然只在单个服务实例运行时备份，避免在其它写操作进行中
  同时手工编辑数据文件。
- 验证测试只使用临时合成数据（`tests/huoran-backup.test.ts`），覆盖 WAL 运行中备份、
  重启回读、损坏与篡改、路径穿越、符号链接、恢复不覆盖和迁移预览不写源目录。
