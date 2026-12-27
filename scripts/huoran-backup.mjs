#!/usr/bin/env node
/**
 * 豁然个人数据本机备份、校验、迁移、恢复与结构化导出 CLI。
 *
 * 设计约束（与产品方案一致）：
 * - 根目录只来自 --data 或 LH_DATA_DIR（未设置时与 config.ts 一样落到仓库 data/）；
 * - 不读取、不跟随、不复制密钥/OAuth/.env/debug/临时文件；遇到符号链接直接拒绝；
 * - SQLite 必须用 node:sqlite 的在线备份 API 生成事务一致的独立快照，
 *   运行中尚未 checkpoint 的 WAL 已提交数据也会进入快照；
 * - 所有路径参数和各处相对路径都严格校验，绝不拼接 shell；
 * - 恢复/迁移/备份都先写同级隐藏暂存目录，成功后一次重命名，失败清理暂存，
 *   不覆盖任何已有数据。
 */

import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const BACKUP_FORMAT = "huoran-backup";
const BACKUP_FORMAT_VERSION = 1;
const EXPORT_FORMAT = "huoran-backup-export";
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const SQLITE_MAGIC = "SQLite format 3\0";
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const ALLOWED_ENTRY_KINDS = new Set([
	"chat", "graph-format", "graph-json", "graph-jsonl", "settings", "memory", "handbook",
	"material-meta", "material-text", "material-original", "note-text", "wiki", "job",
	"prompt", "theme", "plugin", "coaching", "json", "jsonl", "text", "binary", "sqlite",
]);
const MANIFEST_KEYS = new Set([
	"format", "version", "createdAt", "producer", "source", "schemaVersions", "exclusions", "entries",
]);
const ENTRY_KEYS = new Set(["path", "kind", "encoding", "schemaVersion", "size", "sha256"]);

const APP_VERSION = (() => {
	try {
		const value = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")).version;
		return typeof value === "string" ? value : "unknown";
	} catch {
		return "unknown";
	}
})();

let sqlitePromise;
async function sqliteModule() {
	if (!sqlitePromise) {
		sqlitePromise = import("node:sqlite").then((mod) => {
			if (typeof mod.DatabaseSync !== "function" || typeof mod.backup !== "function") {
				throw new Error("This Node.js build lacks node:sqlite backup() support");
			}
			return mod;
		});
	}
	return sqlitePromise;
}

// ─── CLI 参数与路径安全 ────────────────────────────────────────────────────

function assertSafeArgumentPath(raw, label) {
	if (typeof raw !== "string" || raw.length === 0) throw new Error(`${label} is required`);
	if (raw.includes("\0")) throw new Error(`${label} contains a NUL byte`);
	// POSIX 文件名可以含反斜杠，但把它当分隔符检查可同时挡住 Windows 风格的 ..\ 穿越。
	if (raw.split(/[\\/]+/).some((part) => part === "..")) {
		throw new Error(`${label} must not contain path traversal ("..")`);
	}
	return raw;
}

function resolveExistingDir(raw, label) {
	const abs = path.resolve(assertSafeArgumentPath(raw, label));
	let stat;
	try {
		stat = fs.lstatSync(abs);
	} catch (error) {
		if (error?.code === "ENOENT") throw new Error(`${label} does not exist: ${abs}`);
		throw error;
	}
	if (stat.isSymbolicLink()) throw new Error(`${label} must not be a symbolic link: ${abs}`);
	if (!stat.isDirectory()) throw new Error(`${label} is not a directory: ${abs}`);
	return fs.realpathSync(abs);
}

/** 目标只能是尚不存在的新目录，或已存在的空目录；父目录可以有系统级符号链接，
 * 但落点本身必须不是符号链接，且最终使用父目录的真实路径。 */
function inspectTarget(raw, label) {
	const abs = path.resolve(assertSafeArgumentPath(raw, label));
	const parent = path.dirname(abs);
	const base = path.basename(abs);
	if (!base || base === "." || base === "..") throw new Error(`${label} must name a directory`);
	let parentStat;
	try {
		parentStat = fs.statSync(parent);
	} catch (error) {
		if (error?.code === "ENOENT") throw new Error(`${label} parent directory does not exist: ${parent}`);
		throw error;
	}
	if (!parentStat.isDirectory()) throw new Error(`${label} parent is not a directory: ${parent}`);
	const realParent = fs.realpathSync(parent);
	const target = path.join(realParent, base);
	let stat;
	try {
		stat = fs.lstatSync(target);
	} catch (error) {
		if (error?.code !== "ENOENT") throw error;
		return { path: target, existedEmpty: false };
	}
	if (stat.isSymbolicLink()) throw new Error(`${label} must not be a symbolic link: ${target}`);
	if (!stat.isDirectory()) throw new Error(`${label} must be an empty directory or absent: ${target}`);
	if (fs.readdirSync(target).length !== 0) {
		throw new Error(`${label} must be empty; refusing to overwrite existing data: ${target}`);
	}
	return { path: target, existedEmpty: true };
}

function inspectNewFile(raw, label) {
	const abs = path.resolve(assertSafeArgumentPath(raw, label));
	const parent = path.dirname(abs);
	const base = path.basename(abs);
	if (!base || base === "." || base === "..") throw new Error(`${label} must name a file`);
	let parentStat;
	try {
		parentStat = fs.statSync(parent);
	} catch (error) {
		if (error?.code === "ENOENT") throw new Error(`${label} parent directory does not exist: ${parent}`);
		throw error;
	}
	if (!parentStat.isDirectory()) throw new Error(`${label} parent is not a directory: ${parent}`);
	const realParent = fs.realpathSync(parent);
	const target = path.join(realParent, base);
	try {
		fs.lstatSync(target);
		throw new Error(`${label} already exists; refusing to overwrite: ${target}`);
	} catch (error) {
		if (error?.code !== "ENOENT") throw error;
	}
	return target;
}

function isWithin(root, target) {
	const rel = path.relative(root, target);
	return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel));
}

function assertDisjoint(rootA, rootB, label) {
	if (isWithin(rootA, rootB) || isWithin(rootB, rootA)) {
		throw new Error(`${label} directories must not overlap: ${rootA} / ${rootB}`);
	}
}

function validateName(name) {
	if (!name || name === "." || name === "..") throw new Error("Invalid empty/dot path segment");
	if (/[\u0000-\u001f\u007f]/.test(name)) throw new Error(`Refusing control characters in filename: ${JSON.stringify(name)}`);
	if (name.includes("/") || name.includes("\\")) throw new Error(`Refusing separator in filename: ${JSON.stringify(name)}`);
	if (Buffer.byteLength(name, "utf8") > 255) throw new Error("Refusing overlong filename");
}

function validateRelativePath(value) {
	if (typeof value !== "string" || value.length === 0 || value.length > 4096) {
		throw new Error("Backup entry path is invalid");
	}
	if (value.includes("\\") || /[\u0000-\u001f\u007f]/.test(value)) {
		throw new Error(`Refusing unsafe backup entry path: ${JSON.stringify(value)}`);
	}
	if (value.startsWith("/") || value.endsWith("/") || value.startsWith("//")) {
		throw new Error(`Refusing absolute or malformed backup entry path: ${JSON.stringify(value)}`);
	}
	const parts = value.split("/");
	for (const part of parts) {
		if (!part || part === "." || part === "..") {
			throw new Error(`Refusing path traversal in backup entry: ${JSON.stringify(value)}`);
		}
		if (/^[A-Za-z]:/.test(part)) throw new Error(`Refusing drive-qualified backup entry path: ${JSON.stringify(value)}`);
		validateName(part);
	}
	if (path.posix.normalize(value) !== value) throw new Error(`Refusing non-normalized backup entry path: ${value}`);
	return parts;
}

function createStage(parent) {
	const dir = fs.mkdtempSync(path.join(parent, ".huoran-backup-stage-"));
	fs.chmodSync(dir, DIR_MODE);
	return dir;
}

function cleanupStage(stage) {
	try {
		fs.rmSync(stage, { recursive: true, force: true });
	} catch {
		/* 清理失败不掩盖原始错误；暂存目录仍在父目录中可见，便于人工检查 */
	}
}

function commitStagedDirectory(stage, targetInfo, label) {
	if (targetInfo.existedEmpty) {
		const stat = fs.lstatSync(targetInfo.path);
		if (stat.isSymbolicLink() || !stat.isDirectory() || fs.readdirSync(targetInfo.path).length !== 0) {
			throw new Error(`${label} target changed while staging; refusing to overwrite`);
		}
		fs.rmdirSync(targetInfo.path);
	} else {
		try {
			fs.lstatSync(targetInfo.path);
			throw new Error(`${label} target appeared while staging; refusing to overwrite`);
		} catch (error) {
			if (error?.code !== "ENOENT") throw error;
		}
	}
	try {
		fs.renameSync(stage, targetInfo.path);
	} catch (error) {
		if (targetInfo.existedEmpty) {
			try { fs.mkdirSync(targetInfo.path, { mode: DIR_MODE }); } catch { /* 保留原始失败 */ }
		}
		throw new Error(`Could not finalize ${label}: ${error.message}`);
	}
}

// ─── 遍历与排除规则 ────────────────────────────────────────────────────────

function exclusionReason(rel, name) {
	const lower = name.toLowerCase();
	const segments = rel.split("/").map((part) => part.toLowerCase());
	if (segments.includes("debug")) return "debug";
	if (lower === ".env" || lower.startsWith(".env.")) return "env";
	if (
		lower === "auth.json" || lower.startsWith("auth.json.") || lower === "keys.json" || lower.startsWith("keys.json.") ||
		lower === "secrets.json" || lower === "secret.json" ||
		lower === ".netrc" || lower === ".npmrc" || lower === ".pypirc" || lower === ".git-credentials" ||
		lower === "id_rsa" || lower === "id_ed25519" || lower.endsWith(".pem") || lower.endsWith(".key") ||
		lower.endsWith(".p12") || lower.endsWith(".pfx") ||
		/(?:^|[._-])(?:credential|credentials|oauth|token|tokens|secret|secrets)(?:[._-]|$)/i.test(name)
	) {
		return /oauth|credential|token/i.test(name) ? "oauth" : "secrets";
	}
	if (
		/\.tmp(?:$|[-.])/i.test(name) || name.startsWith(".tmp") || name.endsWith("~") ||
		/\.(?:swp|part|partial|lock)$/i.test(name) || /-(?:wal|shm|journal)$/i.test(name) ||
		lower === ".ds_store"
	) {
		return "temp";
	}
	return null;
}

function scanTree(root) {
	const excluded = { secrets: 0, oauth: 0, env: 0, debug: 0, temp: 0 };
	const files = [];
	function walk(absDir, relParts) {
		const names = fs.readdirSync(absDir).sort();
		for (const name of names) {
			validateName(name);
			const rel = [...relParts, name].join("/");
			const abs = path.join(absDir, name);
			const stat = fs.lstatSync(abs);
			if (stat.isSymbolicLink()) throw new Error(`Refusing symbolic link in data root: ${rel}`);
			const reason = exclusionReason(rel, name);
			if (reason) {
				excluded[reason] += 1;
				continue;
			}
			if (stat.isDirectory()) {
				walk(abs, [...relParts, name]);
				continue;
			}
			if (!stat.isFile()) throw new Error(`Refusing special file in data root: ${rel}`);
			files.push({ rel, abs, size: stat.size });
		}
	}
	walk(root, []);
	files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
	return { files, excluded };
}

function openNoFollow(abs, flags) {
	const noFollow = fs.constants.O_NOFOLLOW ?? 0;
	return fs.openSync(abs, flags | noFollow);
}

function readHeader(abs, length = 100) {
	const fd = openNoFollow(abs, fs.constants.O_RDONLY);
	try {
		const stat = fs.fstatSync(fd);
		if (!stat.isFile()) throw new Error(`Not a regular file: ${abs}`);
		const buffer = Buffer.alloc(length);
		let offset = 0;
		while (offset < length) {
			const count = fs.readSync(fd, buffer, offset, length - offset, null);
			if (count === 0) break;
			offset += count;
		}
		return buffer.subarray(0, offset);
	} finally {
		fs.closeSync(fd);
	}
}

function isSqliteMagic(buffer) {
	return buffer.length >= 16 && buffer.subarray(0, 16).toString("latin1") === SQLITE_MAGIC;
}

function classify(rel, header) {
	const parts = rel.split("/");
	const base = parts.at(-1);
	const lower = base.toLowerCase();
	const ext = path.posix.extname(lower);
	const isSqliteExt = lower.endsWith(".sqlite") || lower.endsWith(".sqlite3");

	// 学习资料 original 是用户上传的原始字节，即使本身是 SQLite 也不能被当成活动数据库替换。
	if (parts.length === 4 && parts[0] === "huoran" && parts[1] === "materials") {
		if (parts[3] === "original") return { kind: "material-original", format: "binary" };
		if (parts[3] === "text.md") return { kind: "material-text", format: "text" };
		if (parts[3] === "meta.json") return { kind: "material-meta", format: "json" };
		if (parts[3] === "proofreading.json") return { kind: "material-meta", format: "json" };
	}
	if (rel === "settings.json") return { kind: "settings", format: "json" };
	if (rel === "huoran/memory.json") return { kind: "memory", format: "json" };
	if (parts[0] === "huoran" && parts[1] === "coaching" && parts.length === 3 && ext === ".json") {
		return { kind: "coaching", format: "json" };
	}
	if (parts[0] === "chats" && parts.length === 2 && ext === ".json") return { kind: "chat", format: "json" };
	if (parts[0] === "graph" && parts.length === 2) {
		if (base === "format.json") return { kind: "graph-format", format: "json" };
		if (ext === ".jsonl") return { kind: "graph-jsonl", format: "jsonl" };
		if (ext === ".json") return { kind: "graph-json", format: "json" };
	}
	if (parts[0] === "jobs" && parts.length === 2 && ext === ".json") return { kind: "job", format: "json" };
	if (parts[0] === "huoran" && parts[1] === "handbooks" && parts.length === 3 && ext === ".json") {
		return { kind: "handbook", format: "json" };
	}
	if (parts[0] === "huoran" && parts[1] === "note-text" && parts.length === 3 && ext === ".txt") {
		return { kind: "note-text", format: "text" };
	}
	if (parts[0] === "huoran" && parts[1] === "wiki") {
		if (ext === ".json") return { kind: "wiki", format: "json" };
		if (ext === ".md" || ext === ".txt") return { kind: "wiki", format: "text" };
	}
	if (parts[0] === "prompts" && ext === ".md") return { kind: "prompt", format: "text" };
	if (parts[0] === "themes" && parts.length === 2 && ext === ".json") return { kind: "theme", format: "json" };
	if (parts[0] === "plugins" || parts[0] === "core-plugin-data") {
		if (isSqliteExt || isSqliteMagic(header)) return { kind: "plugin", format: "sqlite" };
		if (ext === ".json") return { kind: "plugin", format: "json" };
		if (ext === ".jsonl") return { kind: "plugin", format: "jsonl" };
		if (ext === ".md" || ext === ".txt") return { kind: "plugin", format: "text" };
		return { kind: "plugin", format: "binary" };
	}
	if (isSqliteExt || isSqliteMagic(header)) return { kind: "sqlite", format: "sqlite" };
	if (ext === ".json") return { kind: "json", format: "json" };
	if (ext === ".jsonl") return { kind: "jsonl", format: "jsonl" };
	if (ext === ".md" || ext === ".txt") return { kind: "text", format: "text" };
	return { kind: "binary", format: "binary" };
}

function planDataFiles(sourceRoot) {
	const scan = scanTree(sourceRoot);
	const files = scan.files.map((file) => {
		const header = readHeader(file.abs);
		const { kind, format } = classify(file.rel, header);
		return { ...file, kind, format };
	});
	return { files, excluded: scan.excluded };
}

// ─── 文件复制、哈希与结构化内容校验 ────────────────────────────────────────

function makeParentDirs(file) {
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: DIR_MODE });
}

function copyRegularFile(src, dest) {
	makeParentDirs(dest);
	const sourceFd = openNoFollow(src, fs.constants.O_RDONLY);
	let destFd;
	try {
		const before = fs.fstatSync(sourceFd);
		if (!before.isFile()) throw new Error(`Not a regular file: ${src}`);
		destFd = fs.openSync(dest, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, FILE_MODE);
		fs.fchmodSync(destFd, FILE_MODE);
		const hash = createHash("sha256");
		const buffer = Buffer.allocUnsafe(1024 * 1024);
		let size = 0;
		for (;;) {
			const count = fs.readSync(sourceFd, buffer, 0, buffer.length, null);
			if (count === 0) break;
			hash.update(buffer.subarray(0, count));
			size += count;
			let written = 0;
			while (written < count) written += fs.writeSync(destFd, buffer, written, count - written);
		}
		const after = fs.fstatSync(sourceFd);
		if (after.size !== size || after.mtimeMs !== before.mtimeMs || after.ino !== before.ino) {
			throw new Error(`File changed while being copied: ${src}`);
		}
		fs.fsyncSync(destFd);
		return { size, sha256: hash.digest("hex") };
	} finally {
		if (destFd !== undefined) fs.closeSync(destFd);
		fs.closeSync(sourceFd);
	}
}

function readFileBytes(abs) {
	const fd = openNoFollow(abs, fs.constants.O_RDONLY);
	try {
		const stat = fs.fstatSync(fd);
		if (!stat.isFile()) throw new Error(`Not a regular file: ${abs}`);
		return fs.readFileSync(fd);
	} finally {
		fs.closeSync(fd);
	}
}

function readFileText(abs) {
	return readFileBytes(abs).toString("utf8");
}

function hashFile(abs) {
	const fd = openNoFollow(abs, fs.constants.O_RDONLY);
	try {
		const stat = fs.fstatSync(fd);
		if (!stat.isFile()) throw new Error(`Not a regular file: ${abs}`);
		const hash = createHash("sha256");
		const buffer = Buffer.allocUnsafe(1024 * 1024);
		let size = 0;
		for (;;) {
			const count = fs.readSync(fd, buffer, 0, buffer.length, null);
			if (count === 0) break;
			hash.update(buffer.subarray(0, count));
			size += count;
		}
		return { size, sha256: hash.digest("hex") };
	} finally {
		fs.closeSync(fd);
	}
}

function parseJsonLines(text, rel) {
	const out = [];
	for (const [index, line] of text.split(/\r?\n/).entries()) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		try {
			out.push(JSON.parse(trimmed));
		} catch (error) {
			throw new Error(`Invalid JSONL in ${rel} line ${index + 1}: ${error.message}`);
		}
	}
	return out;
}

async function inspectPayloadFile(abs, rel, kind, format) {
	if (format === "sqlite") {
		const { DatabaseSync } = await sqliteModule();
		const header = readHeader(abs, 100);
		if (!isSqliteMagic(header)) throw new Error(`Invalid SQLite database: ${rel}`);
		// 快照必须是自包含的 rollback-journal 文件；WAL 头会让只读打开在旁侧生成 -wal/-shm。
		if (header[18] !== 1 || header[19] !== 1) {
			throw new Error(`SQLite snapshot is not a self-contained rollback-journal file: ${rel}`);
		}
		const db = new DatabaseSync(abs, { readOnly: true });
		try {
			db.exec("PRAGMA busy_timeout=5000;");
			const rows = db.prepare("PRAGMA integrity_check").all();
			const ok = rows.length === 1 && Object.values(rows[0])[0] === "ok";
			if (!ok) throw new Error(`SQLite integrity_check failed: ${rel}`);
			const row = db.prepare("PRAGMA user_version").get();
			const version = Number(row?.user_version ?? 0);
			if (!Number.isSafeInteger(version) || version < 0) throw new Error(`Invalid SQLite user_version: ${rel}`);
			return { schemaVersion: version };
		} finally {
			db.close();
		}
	}
	if (format === "json") {
		const text = readFileText(abs);
		let parsed;
		try {
			parsed = JSON.parse(text);
		} catch (error) {
			throw new Error(`Invalid JSON in ${rel}: ${error.message}`);
		}
		const objectKinds = [
			"chat", "graph-format", "graph-json", "settings", "memory", "handbook",
			"material-meta", "job", "theme", "wiki", "coaching",
		];
		if (objectKinds.includes(kind)) {
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
				throw new Error(`Expected JSON object in ${rel}`);
			}
		}
		// 只把应用 schema 记录的 version 当版本号；插件 manifest/package 的 semver 字符串是普通数据。
		const schemaVersionKinds = ["chat", "graph-format", "settings", "memory", "handbook", "material-meta", "wiki", "coaching"];
		let version = null;
		if (schemaVersionKinds.includes(kind)) {
			if (Object.hasOwn(parsed, "version")) {
				if (!Number.isInteger(parsed.version) || parsed.version < 0) {
					throw new Error(`Invalid schema version in ${rel}`);
				}
				version = parsed.version;
			}
			// 旧记录缺省 version 时应用按 v1 读取，清单也如实记为 1。
			version ??= 1;
		}
		return { schemaVersion: version };
	}
	if (format === "jsonl") {
		const lines = parseJsonLines(readFileText(abs), rel);
		return { schemaVersion: null, lines };
	}
	return { schemaVersion: null };
}

// ─── SQLite 在线备份快照 ───────────────────────────────────────────────────

function removeSidecars(file) {
	for (const suffix of ["-wal", "-shm", "-journal"]) {
		try { fs.unlinkSync(`${file}${suffix}`); } catch (error) { if (error?.code !== "ENOENT") throw error; }
	}
}

async function snapshotSqlite(src, dest) {
	makeParentDirs(dest);
	const header = readHeader(src, 100);
	if (!isSqliteMagic(header)) throw new Error(`Invalid SQLite database: ${src}`);
	const { DatabaseSync, backup } = await sqliteModule();
	const isWal = header[18] === 2 || header[19] === 2;
	const hasWal = fs.existsSync(`${src}-wal`);
	const hasShm = fs.existsSync(`${src}-shm`);
	let tempCopyDir;
	let sourcePath = src;
	let readOnly = true;
	try {
		// 干净关闭的 WAL 数据库若直接只读打开，SQLite 会在源目录生成 -wal/-shm；
		// 没有活跃 sidecar 时先复制到私有暂存目录再备份，保证备份不写源目录。
		if (isWal && (!hasWal || !hasShm)) {
			tempCopyDir = fs.mkdtempSync(path.join(path.dirname(dest), ".sqlite-src-"));
			const copied = path.join(tempCopyDir, "source.sqlite");
			copyRegularFile(src, copied);
			if (hasWal) copyRegularFile(`${src}-wal`, `${copied}-wal`);
			sourcePath = copied;
			readOnly = false;
		}
		const source = new DatabaseSync(sourcePath, { readOnly });
		try {
			source.exec("PRAGMA busy_timeout=5000;");
			await backup(source, dest);
		} finally {
			source.close();
		}
	} finally {
		if (tempCopyDir !== undefined) {
			try { fs.rmSync(tempCopyDir, { recursive: true, force: true }); } catch { /* 清理暂存失败不覆盖主错误 */ }
		}
	}

	const output = new DatabaseSync(dest);
	let userVersion;
	try {
		const mode = output.prepare("PRAGMA journal_mode=DELETE").get();
		if (!mode || String(Object.values(mode)[0]).toLowerCase() !== "delete") {
			throw new Error(`Could not normalize SQLite snapshot journal mode: ${src}`);
		}
		const rows = output.prepare("PRAGMA integrity_check").all();
		const ok = rows.length === 1 && Object.values(rows[0])[0] === "ok";
		if (!ok) throw new Error(`SQLite integrity_check failed for snapshot: ${src}`);
		const row = output.prepare("PRAGMA user_version").get();
		userVersion = Number(row?.user_version ?? 0);
		if (!Number.isSafeInteger(userVersion) || userVersion < 0) throw new Error(`Invalid SQLite user_version: ${src}`);
	} finally {
		output.close();
	}
	removeSidecars(dest);
	const info = hashFile(dest);
	return { ...info, schemaVersion: userVersion };
}

// ─── 清单与数据包构建 ──────────────────────────────────────────────────────

function summarizeVersions(entries) {
	const groups = {};
	const add = (key, value) => {
		if (value === null || value === undefined) return;
		const list = (groups[key] ??= []);
		if (!list.includes(value)) list.push(value);
	};
	for (const entry of entries) {
		if (entry.schemaVersion === null) continue;
		switch (entry.kind) {
			case "chat": add("chat", entry.schemaVersion); break;
			case "graph-format":
			case "graph-json":
			case "graph-jsonl": add("graph", entry.schemaVersion); break;
			case "settings": add("settings", entry.schemaVersion); break;
			case "memory": add("memory", entry.schemaVersion); break;
			case "handbook": add("handbook", entry.schemaVersion); break;
			case "material-meta": add("material", entry.schemaVersion); break;
			case "wiki": add("wiki", entry.schemaVersion); break;
			case "coaching": add("coaching", entry.schemaVersion); break;
			case "sqlite": add("sqlite", entry.schemaVersion); break;
			default: break;
		}
	}
	for (const list of Object.values(groups)) list.sort((a, b) => a - b);
	return groups;
}

async function buildPayload(sourceRoot, destRoot) {
	fs.mkdirSync(destRoot, { recursive: true, mode: DIR_MODE });
	const plan = planDataFiles(sourceRoot);
	const entries = [];
	for (const file of plan.files) {
		const dest = path.join(destRoot, ...file.rel.split("/"));
		let info;
		let schemaVersion;
		if (file.format === "sqlite") {
			const snapshot = await snapshotSqlite(file.abs, dest);
			info = { size: snapshot.size, sha256: snapshot.sha256 };
			schemaVersion = snapshot.schemaVersion;
		} else {
			info = copyRegularFile(file.abs, dest);
			schemaVersion = (await inspectPayloadFile(dest, file.rel, file.kind, file.format)).schemaVersion;
		}
		entries.push({
			path: file.rel,
			kind: file.kind,
			encoding: file.format === "sqlite" ? "sqlite-snapshot" : "raw",
			schemaVersion,
			size: info.size,
			sha256: info.sha256,
		});
	}
	const graphFormat = entries.find((entry) => entry.kind === "graph-format");
	const graphVersion = graphFormat?.schemaVersion ?? 1;
	for (const entry of entries) {
		if (entry.kind === "graph-json" || entry.kind === "graph-jsonl") entry.schemaVersion = graphVersion;
	}
	entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	return { entries, excluded: plan.excluded };
}

function writeNewFile(file, text) {
	makeParentDirs(file);
	const fd = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, FILE_MODE);
	try {
		fs.fchmodSync(fd, FILE_MODE);
		fs.writeFileSync(fd, text, "utf8");
		fs.fsyncSync(fd);
	} finally {
		fs.closeSync(fd);
	}
}

function validateManifest(raw) {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Backup manifest must be a JSON object");
	for (const key of Object.keys(raw)) {
		if (!MANIFEST_KEYS.has(key)) throw new Error(`Unsupported manifest field: ${key}`);
	}
	if (raw.format !== BACKUP_FORMAT) throw new Error("Not a Huoran backup manifest");
	if (!Number.isInteger(raw.version) || raw.version < 1) throw new Error("Invalid backup format version");
	if (raw.version > BACKUP_FORMAT_VERSION) {
		throw new Error(`Backup format version ${raw.version} is newer than supported version ${BACKUP_FORMAT_VERSION}`);
	}
	if (typeof raw.createdAt !== "string" || !Number.isFinite(Date.parse(raw.createdAt))) {
		throw new Error("Invalid manifest createdAt");
	}
	if (!raw.producer || typeof raw.producer !== "object" || Array.isArray(raw.producer)) throw new Error("Invalid manifest producer");
	if (typeof raw.producer.name !== "string" || typeof raw.producer.appVersion !== "string") throw new Error("Invalid manifest producer fields");
	if (!raw.source || typeof raw.source !== "object" || Array.isArray(raw.source)) throw new Error("Invalid manifest source");
	if (raw.source.root !== "LH_DATA_DIR" || !Number.isSafeInteger(raw.source.entryCount) || raw.source.entryCount < 0 ||
		!Number.isSafeInteger(raw.source.totalBytes) || raw.source.totalBytes < 0) {
		throw new Error("Invalid manifest source fields");
	}
	if (!raw.schemaVersions || typeof raw.schemaVersions !== "object" || Array.isArray(raw.schemaVersions)) {
		throw new Error("Invalid manifest schemaVersions");
	}
	for (const [key, value] of Object.entries(raw.schemaVersions)) {
		if (!Array.isArray(value) || value.some((item) => !Number.isInteger(item) || item < 0)) {
			throw new Error(`Invalid schemaVersions.${key}`);
		}
	}
	if (!raw.exclusions || typeof raw.exclusions !== "object" || Array.isArray(raw.exclusions)) {
		throw new Error("Invalid manifest exclusions");
	}
	for (const key of ["secrets", "oauth", "env", "debug", "temp"]) {
		if (!Number.isSafeInteger(raw.exclusions[key]) || raw.exclusions[key] < 0) {
			throw new Error(`Invalid exclusions.${key}`);
		}
	}
	if (!Array.isArray(raw.entries)) throw new Error("Manifest entries must be an array");
	const seenPaths = new Set();
	let totalBytes = 0;
	for (const entry of raw.entries) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Invalid manifest entry");
		for (const key of Object.keys(entry)) {
			if (!ENTRY_KEYS.has(key)) throw new Error(`Unsupported manifest entry field: ${key}`);
		}
		const parts = validateRelativePath(entry.path);
		if (seenPaths.has(entry.path)) throw new Error(`Duplicate manifest entry path: ${entry.path}`);
		seenPaths.add(entry.path);
		if (!ALLOWED_ENTRY_KINDS.has(entry.kind)) throw new Error(`Unsupported manifest entry kind: ${entry.kind}`);
		if (entry.encoding !== "raw" && entry.encoding !== "sqlite-snapshot") {
			throw new Error(`Invalid encoding for ${entry.path}`);
		}
		if (entry.schemaVersion !== null && (!Number.isInteger(entry.schemaVersion) || entry.schemaVersion < 0)) {
			throw new Error(`Invalid schemaVersion for ${entry.path}`);
		}
		if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw new Error(`Invalid size for ${entry.path}`);
		if (typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
			throw new Error(`Invalid sha256 for ${entry.path}`);
		}
		totalBytes += entry.size;
		void parts;
	}
	if (raw.source.entryCount !== raw.entries.length || raw.source.totalBytes !== totalBytes) {
		throw new Error("Manifest counts do not match entries");
	}
	const expectedVersions = summarizeVersions(raw.entries);
	const manifestKeys = Object.keys(raw.schemaVersions).sort();
	const expectedKeys = Object.keys(expectedVersions).sort();
	if (JSON.stringify(manifestKeys) !== JSON.stringify(expectedKeys)) {
		throw new Error("Manifest schemaVersions do not match entries");
	}
	for (const key of expectedKeys) {
		const declared = raw.schemaVersions[key];
		const expected = expectedVersions[key];
		if (declared.length !== expected.length || declared.some((value, index) => value !== expected[index])) {
			throw new Error(`Manifest schemaVersions.${key} does not match entries`);
		}
	}
	// 文件路径不能同时充当另一个条目的父目录。
	for (const file of seenPaths) {
		const parts = file.split("/");
		for (let index = 1; index < parts.length; index += 1) {
			const parent = parts.slice(0, index).join("/");
			if (seenPaths.has(parent)) throw new Error(`Manifest path conflicts with file: ${parent}`);
		}
	}
	return raw;
}

async function verifyBackup(backupRaw) {
	const root = resolveExistingDir(backupRaw, "backup");
	const top = fs.readdirSync(root).sort();
	for (const name of top) {
		if (name !== "manifest.json" && name !== "payload") {
			throw new Error(`Unexpected top-level entry in backup: ${name}`);
		}
	}
	if (!top.includes("manifest.json")) throw new Error("Backup manifest.json is missing");
	if (!top.includes("payload")) throw new Error("Backup payload directory is missing");
	const manifestPath = path.join(root, "manifest.json");
	const manifestStat = fs.lstatSync(manifestPath);
	if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) throw new Error("Backup manifest must be a regular file");
	if (manifestStat.size > MAX_MANIFEST_BYTES) throw new Error("Backup manifest is too large");
	let raw;
	try {
		raw = JSON.parse(readFileText(manifestPath));
	} catch (error) {
		throw new Error(`Invalid backup manifest JSON: ${error.message}`);
	}
	const manifest = validateManifest(raw);
	const payloadDir = path.join(root, "payload");
	const payloadStat = fs.lstatSync(payloadDir);
	if (payloadStat.isSymbolicLink() || !payloadStat.isDirectory()) throw new Error("Backup payload must be a regular directory");

	const expectedFiles = new Map(manifest.entries.map((entry) => [entry.path, entry]));
	const expectedDirs = new Set();
	for (const entry of manifest.entries) {
		const parts = entry.path.split("/");
		for (let index = 1; index < parts.length; index += 1) expectedDirs.add(parts.slice(0, index).join("/"));
	}
	const seen = new Set();
	function walk(dir, prefix) {
		for (const name of fs.readdirSync(dir).sort()) {
			validateName(name);
			const rel = prefix ? `${prefix}/${name}` : name;
			const abs = path.join(dir, name);
			const stat = fs.lstatSync(abs);
			if (stat.isSymbolicLink()) throw new Error(`Refusing symbolic link in backup payload: ${rel}`);
			if (stat.isDirectory()) {
				if (!expectedDirs.has(rel)) throw new Error(`Unexpected directory in backup payload: ${rel}`);
				walk(abs, rel);
				continue;
			}
			if (!stat.isFile()) throw new Error(`Refusing special file in backup payload: ${rel}`);
			if (!expectedFiles.has(rel)) throw new Error(`Unexpected file in backup payload: ${rel}`);
			seen.add(rel);
		}
	}
	walk(payloadDir, "");
	const computedVersions = new Map();
	for (const entry of manifest.entries) {
		if (!seen.has(entry.path)) throw new Error(`Backup payload is missing: ${entry.path}`);
		const abs = path.join(payloadDir, ...entry.path.split("/"));
		const info = hashFile(abs);
		if (info.size !== entry.size) throw new Error(`Size mismatch for ${entry.path}`);
		if (info.sha256 !== entry.sha256) throw new Error(`Checksum mismatch for ${entry.path}`);
		const header = readHeader(abs);
		const detected = classify(entry.path, header);
		const expectedEncoding = detected.format === "sqlite" ? "sqlite-snapshot" : "raw";
		if (detected.kind !== entry.kind || entry.encoding !== expectedEncoding) {
			throw new Error(`Manifest kind does not match payload for ${entry.path}`);
		}
		const inspected = await inspectPayloadFile(abs, entry.path, entry.kind, detected.format);
		computedVersions.set(entry.path, inspected.schemaVersion);
	}
	const graphFormat = manifest.entries.find((entry) => entry.kind === "graph-format");
	const graphVersion = computedVersions.get(graphFormat?.path) ?? 1;
	for (const entry of manifest.entries) {
		const expectedVersion = entry.kind === "graph-json" || entry.kind === "graph-jsonl"
			? graphVersion
			: computedVersions.get(entry.path);
		if (expectedVersion !== entry.schemaVersion) {
			throw new Error(`Schema version mismatch for ${entry.path}`);
		}
	}
	return { root, payloadDir, manifest };
}

// ─── 命令实现 ──────────────────────────────────────────────────────────────

function defaultDataRoot() {
	return process.env.LH_DATA_DIR ? path.resolve(process.env.LH_DATA_DIR) : path.join(REPO_ROOT, "data");
}

async function createBackup(sourceRaw, outRaw) {
	const sourceRoot = resolveExistingDir(sourceRaw, "data directory");
	if (!outRaw) throw new Error("backup requires --out <directory>");
	const target = inspectTarget(outRaw, "backup --out");
	assertDisjoint(sourceRoot, target.path, "data and backup");
	const stage = createStage(path.dirname(target.path));
	try {
		const payloadDir = path.join(stage, "payload");
		const built = await buildPayload(sourceRoot, payloadDir);
		const manifest = {
			format: BACKUP_FORMAT,
			version: BACKUP_FORMAT_VERSION,
			createdAt: new Date().toISOString(),
			producer: { name: "huoran-backup", appVersion: APP_VERSION },
			source: {
				root: "LH_DATA_DIR",
				entryCount: built.entries.length,
				totalBytes: built.entries.reduce((sum, entry) => sum + entry.size, 0),
			},
			schemaVersions: summarizeVersions(built.entries),
			exclusions: built.excluded,
			entries: built.entries,
		};
		writeNewFile(path.join(stage, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
		commitStagedDirectory(stage, target, "backup");
		return {
			command: "backup",
			format: BACKUP_FORMAT,
			version: BACKUP_FORMAT_VERSION,
			out: target.path,
			entries: manifest.entries.length,
			totalBytes: manifest.source.totalBytes,
			schemaVersions: manifest.schemaVersions,
			exclusions: manifest.exclusions,
		};
	} catch (error) {
		cleanupStage(stage);
		throw error;
	}
}

async function verifyCommand(backupRaw) {
	const backup = await verifyBackup(backupRaw);
	const totalBytes = backup.manifest.entries.reduce((sum, entry) => sum + entry.size, 0);
	return {
		ok: true,
		command: "verify",
		backup: backup.root,
		format: backup.manifest.format,
		version: backup.manifest.version,
		createdAt: backup.manifest.createdAt,
		entries: backup.manifest.entries.length,
		totalBytes,
		schemaVersions: backup.manifest.schemaVersions,
	};
}

async function restoreCommand(backupRaw, targetRaw) {
	const backup = await verifyBackup(backupRaw);
	if (!targetRaw) throw new Error("restore requires a target directory");
	const target = inspectTarget(targetRaw, "restore target");
	assertDisjoint(backup.root, target.path, "backup and restore target");
	const stage = createStage(path.dirname(target.path));
	try {
		for (const entry of backup.manifest.entries) {
			const source = path.join(backup.payloadDir, ...entry.path.split("/"));
			const dest = path.join(stage, ...entry.path.split("/"));
			const info = copyRegularFile(source, dest);
			if (info.size !== entry.size || info.sha256 !== entry.sha256) {
				throw new Error(`Backup changed during restore: ${entry.path}`);
			}
			if (entry.encoding === "sqlite-snapshot") await inspectPayloadFile(dest, entry.path, entry.kind, "sqlite");
		}
		commitStagedDirectory(stage, target, "restore");
		return {
			command: "restore",
			restored: target.path,
			entries: backup.manifest.entries.length,
			totalBytes: backup.manifest.entries.reduce((sum, entry) => sum + entry.size, 0),
			backupVersion: backup.manifest.version,
		};
	} catch (error) {
		cleanupStage(stage);
		throw error;
	}
}

function migrationPreview(sourceRoot, target, plan) {
	return {
		command: "migrate",
		mode: "preview",
		applied: false,
		source: sourceRoot,
		target: target.path,
		entries: plan.files.map((file) => ({
			path: file.rel,
			kind: file.kind,
			action: file.format === "sqlite" ? "sqlite-snapshot" : "copy",
			size: file.size,
		})),
		excluded: plan.excluded,
	};
}

async function migrateCommand(sourceRaw, targetRaw, apply) {
	const sourceRoot = resolveExistingDir(sourceRaw, "migrate source");
	if (!targetRaw) throw new Error("migrate requires a target directory");
	const target = inspectTarget(targetRaw, "migrate target");
	assertDisjoint(sourceRoot, target.path, "migrate source and target");
	if (!apply) return migrationPreview(sourceRoot, target, planDataFiles(sourceRoot));
	const stage = createStage(path.dirname(target.path));
	try {
		const built = await buildPayload(sourceRoot, stage);
		commitStagedDirectory(stage, target, "migrate");
		return {
			command: "migrate",
			mode: "apply",
			applied: true,
			source: sourceRoot,
			target: target.path,
			entries: built.entries.map((entry) => ({
				path: entry.path,
				kind: entry.kind,
				action: entry.encoding === "sqlite-snapshot" ? "sqlite-snapshot" : "copy",
				size: entry.size,
				sha256: entry.sha256,
				schemaVersion: entry.schemaVersion,
			})),
			totalBytes: built.entries.reduce((sum, entry) => sum + entry.size, 0),
			schemaVersions: summarizeVersions(built.entries),
			excluded: built.excluded,
		};
	} catch (error) {
		cleanupStage(stage);
		throw error;
	}
}

function quoteSqlIdentifier(name) {
	return `"${String(name).replaceAll('"', '""')}"`;
}

function exportSqliteValue(value, column) {
	if (typeof value === "bigint") return value.toString();
	if (value instanceof Uint8Array) return { encoding: "base64", data: Buffer.from(value).toString("base64") };
	if (column === "body" && typeof value === "string") {
		try { return JSON.parse(value); } catch { return value; }
	}
	return value;
}

async function exportSqliteSnapshot(abs) {
	const { DatabaseSync } = await sqliteModule();
	const db = new DatabaseSync(abs, { readOnly: true });
	try {
		const tables = db.prepare(
			"SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
		).all();
		const result = {
			userVersion: Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0),
			tables: {},
		};
		for (const table of tables) {
			const name = String(table.name);
			const info = db.prepare(`PRAGMA table_info(${quoteSqlIdentifier(name)})`).all();
			const columns = info.map((column) => String(column.name));
			const rows = db.prepare(`SELECT * FROM ${quoteSqlIdentifier(name)}`).all().map((row) => {
				const out = {};
				for (const [key, value] of Object.entries(row)) out[key] = exportSqliteValue(value, key);
				return out;
			});
			result.tables[name] = {
				columns,
				rows,
				...(typeof table.sql === "string" ? { sql: table.sql } : {}),
			};
		}
		return result;
	} finally {
		db.close();
	}
}

function writeExportFile(target, text) {
	const parent = path.dirname(target);
	const temp = path.join(parent, `.huoran-export-${randomUUID()}.tmp`);
	const fd = fs.openSync(temp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, FILE_MODE);
	try {
		fs.fchmodSync(fd, FILE_MODE);
		fs.writeFileSync(fd, text, "utf8");
		fs.fsyncSync(fd);
	} finally {
		fs.closeSync(fd);
	}
	try {
		// 硬链接在目标已存在时原子失败，避免 rename 覆盖别人的文件。
		fs.linkSync(temp, target);
	} finally {
		try { fs.unlinkSync(temp); } catch { /* temp 已清理 */ }
	}
}

async function exportCommand(backupRaw, outRaw) {
	const backup = await verifyBackup(backupRaw);
	let target;
	if (outRaw !== undefined) {
		target = inspectNewFile(outRaw, "export --out");
		if (isWithin(backup.root, target)) throw new Error("export --out must be outside the backup directory");
	}
	const exportedEntries = [];
	for (const entry of backup.manifest.entries) {
		const abs = path.join(backup.payloadDir, ...entry.path.split("/"));
		const header = readHeader(abs);
		const { format } = classify(entry.path, header);
		let contentType;
		let content;
		if (format === "sqlite") {
			contentType = "sqlite";
			content = await exportSqliteSnapshot(abs);
		} else if (format === "json") {
			contentType = "json";
			content = JSON.parse(readFileText(abs));
		} else if (format === "jsonl") {
			contentType = "jsonl";
			content = parseJsonLines(readFileText(abs), entry.path);
		} else if (format === "text") {
			contentType = "text";
			content = readFileText(abs);
		} else {
			contentType = "base64";
			content = { encoding: "base64", data: readFileBytes(abs).toString("base64") };
		}
		exportedEntries.push({
			path: entry.path,
			kind: entry.kind,
			schemaVersion: entry.schemaVersion,
			size: entry.size,
			sha256: entry.sha256,
			contentType,
			content,
		});
	}
	const exported = {
		format: EXPORT_FORMAT,
		version: 1,
		backup: {
			format: backup.manifest.format,
			version: backup.manifest.version,
			createdAt: backup.manifest.createdAt,
			producer: backup.manifest.producer,
			source: backup.manifest.source,
			schemaVersions: backup.manifest.schemaVersions,
			exclusions: backup.manifest.exclusions,
		},
		entries: exportedEntries,
	};
	const text = `${JSON.stringify(exported, null, 2)}\n`;
	if (target === undefined) {
		process.stdout.write(text);
		return undefined;
	}
	writeExportFile(target, text);
	return { command: "export", out: target, entries: exportedEntries.length };
}

// ─── 参数解析与入口 ────────────────────────────────────────────────────────

function usage() {
	return `Usage:
  node scripts/huoran-backup.mjs backup [--data DIR] --out NEW_DIR
  node scripts/huoran-backup.mjs verify BACKUP_DIR
  node scripts/huoran-backup.mjs restore BACKUP_DIR TARGET_DIR
  node scripts/huoran-backup.mjs export BACKUP_DIR [--out NEW_FILE.json]
  node scripts/huoran-backup.mjs migrate SOURCE_DIR TARGET_DIR [--apply | --dry-run]

Root defaults to LH_DATA_DIR (or repo data/ when unset). Restore/migrate only write
to a new or existing empty directory. Migrate previews by default and never deletes
the source. Backups exclude credentials/OAuth/.env/debug/temp files and reject
symbolic links or path traversal.`;
}

function parseCli(argv) {
	if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) return { command: "help" };
	const [command, ...rest] = argv;
	const positional = [];
	const options = { data: undefined, out: undefined, apply: false, dryRun: false };
	for (let index = 0; index < rest.length; index += 1) {
		const arg = rest[index];
		if (arg === "--data" || arg === "--out") {
			const value = rest[index + 1];
			if (value === undefined || value.startsWith("--")) throw new Error(`${arg} requires a value`);
			if (options[arg.slice(2)] !== undefined) throw new Error(`Duplicate option: ${arg}`);
			options[arg.slice(2)] = value;
			index += 1;
		} else if (arg.startsWith("--data=") || arg.startsWith("--out=")) {
			const key = arg.slice(2, arg.indexOf("="));
			const value = arg.slice(arg.indexOf("=") + 1);
			if (!value) throw new Error(`--${key} requires a value`);
			if (options[key] !== undefined) throw new Error(`Duplicate option: --${key}`);
			options[key] = value;
		} else if (arg === "--apply") {
			options.apply = true;
		} else if (arg === "--dry-run" || arg === "--preview") {
			options.dryRun = true;
		} else if (arg.startsWith("--")) {
			throw new Error(`Unknown option: ${arg}`);
		} else {
			positional.push(arg);
		}
	}
	return { command, positional, ...options };
}

async function main() {
	const args = parseCli(process.argv.slice(2));
	if (args.command === "help") {
		process.stdout.write(`${usage()}\n`);
		return undefined;
	}
	if (args.command === "backup") {
		if (args.positional.length !== 0) throw new Error("backup takes no positional arguments");
		if (args.apply || args.dryRun) throw new Error("backup does not accept --apply/--dry-run");
		return createBackup(args.data ?? defaultDataRoot(), args.out);
	}
	if (args.command === "verify") {
		if (args.positional.length !== 1) throw new Error("verify requires BACKUP_DIR");
		if (args.data !== undefined || args.out !== undefined || args.apply || args.dryRun) throw new Error("verify only accepts BACKUP_DIR");
		return verifyCommand(args.positional[0]);
	}
	if (args.command === "restore") {
		if (args.positional.length !== 2) throw new Error("restore requires BACKUP_DIR and TARGET_DIR");
		if (args.data !== undefined || args.out !== undefined || args.apply || args.dryRun) throw new Error("restore only accepts BACKUP_DIR and TARGET_DIR");
		return restoreCommand(args.positional[0], args.positional[1]);
	}
	if (args.command === "export") {
		if (args.positional.length !== 1) throw new Error("export requires BACKUP_DIR");
		if (args.data !== undefined || args.apply || args.dryRun) throw new Error("export only accepts BACKUP_DIR and optional --out");
		return exportCommand(args.positional[0], args.out);
	}
	if (args.command === "migrate") {
		if (args.positional.length !== 2) throw new Error("migrate requires SOURCE_DIR and TARGET_DIR");
		if (args.data !== undefined || args.out !== undefined) throw new Error("migrate only accepts SOURCE_DIR, TARGET_DIR and --apply/--dry-run");
		if (args.apply && args.dryRun) throw new Error("migrate accepts only one of --apply or --dry-run");
		return migrateCommand(args.positional[0], args.positional[1], args.apply);
	}
	throw new Error(`Unknown command: ${args.command}\n${usage()}`);
}

try {
	const result = await main();
	if (result !== undefined) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} catch (error) {
	process.stderr.write(`huoran-backup: ${error?.message ?? String(error)}\n`);
	process.exitCode = 1;
}
