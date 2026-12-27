#!/usr/bin/env node
/**
 * 豁然学习效果本地只读聚合 CLI。
 *
 * 约束：
 * - 只读取 --data / LH_DATA_DIR（默认仓库 data/）下真实存在的学习档案与聊天记录；
 * - 不创建目录/空库，不写任何文件，不访问网络，不读取密钥或认证文件；
 * - SQLite 只用 node:sqlite 的 readOnly 连接，遇到更新版本的档案明确报告不可用；
 * - 输出只含聚合数字、状态与口径，绝不包含课程名、题目、答案、聊天内容或内部 ID；
 * - 缺失的数据与真实的 0 分开表达：缺失/不可读使用 null + status/reason。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const FORMAT = "huoran-learning-outcomes";
const VERSION = 1;
const DAY_MS = 86_400_000;
const MAX_MODEL_CATALOG_BYTES = 8 * 1024 * 1024;
const MAX_FIRST_LESSON_BYTES = 4 * 1024;
// 多年累积的真实调用日志可以超过旧 8MiB 上限；整文件仍设 I/O 上限，
// 行读取使用固定块缓冲，避免把超大单行或整份历史同时读入内存。
const MAX_MODEL_USAGE_BYTES = 128 * 1024 * 1024;
const MAX_MODEL_USAGE_LINE_BYTES = 16 * 1024;
const MODEL_USAGE_CHUNK_BYTES = 64 * 1024;
const MODEL_USAGE_TOKEN_KEYS = new Set(["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "cacheWrite1hTokens", "reasoningTokens"]);
// v1-v5 没有暂停题表；v6+（含 v7）必须校验真实表结构，缺表或坏表不能冒充“没有暂停题”。
const LEARNING_SCHEMA_MAX = 7;
const CHAT_SCHEMA_MAX = 2;
const VALID_CHAT_ID = /^[A-Za-z0-9_-]+$/;
const NATIVE_SUBSCRIPTION_PREFIXES = ["chatgpt:", "github-copilot-subscription:", "xai-subscription:"];
const EXCLUDED_PRICING_PROVIDERS = new Set(["chatgpt", "claude-code", "custom"]);

class CliError extends Error {}

function assertSafeArgumentPath(raw, label) {
	if (typeof raw !== "string" || raw.length === 0) throw new CliError(`${label} is required`);
	if (raw.includes("\0")) throw new CliError(`${label} contains a NUL byte`);
	// POSIX 允许反斜杠文件名，但把它当分隔符一起查可以挡住 Windows 风格的 ..\ 穿越。
	if (raw.split(/[\\/]+/).some((part) => part === "..")) {
		throw new CliError(`${label} must not contain path traversal ("..")`);
	}
	return raw;
}

function resolveDataRoot(raw, label) {
	const abs = path.resolve(assertSafeArgumentPath(raw, label));
	let stat;
	try {
		stat = fs.lstatSync(abs);
	} catch (error) {
		if (error?.code === "ENOENT") return { status: "missing", root: null };
		throw new CliError(`${label} cannot be inspected`);
	}
	if (stat.isSymbolicLink()) throw new CliError(`${label} must not be a symbolic link`);
	if (!stat.isDirectory()) throw new CliError(`${label} is not a directory`);
	try {
		return { status: "ok", root: fs.realpathSync(abs) };
	} catch {
		throw new CliError(`${label} cannot be resolved`);
	}
}

/** 逐段检查真实数据目录下的固定路径；任一被访问路径是符号链接都直接拒绝。 */
function inspectChildPath(root, segments, kind) {
	let current = root;
	for (let index = 0; index < segments.length; index += 1) {
		const next = path.join(current, segments[index]);
		let stat;
		try {
			stat = fs.lstatSync(next);
		} catch (error) {
			if (error?.code === "ENOENT") return { status: "missing", path: null };
			throw new CliError("Data path cannot be inspected");
		}
		if (stat.isSymbolicLink()) throw new CliError("Data path must not contain symbolic links");
		const last = index === segments.length - 1;
		if (!last && !stat.isDirectory()) throw new CliError("Data path component is not a directory");
		if (last) {
			if (kind === "directory" && !stat.isDirectory()) throw new CliError("Expected data directory path is not a directory");
			if (kind === "file" && !stat.isFile()) throw new CliError("Expected data file path is not a regular file");
		}
		current = next;
	}
	return { status: "ok", path: current };
}

function readRegularFileNoFollow(abs, maxBytes = Infinity) {
	const noFollow = fs.constants.O_NOFOLLOW ?? 0;
	const fd = fs.openSync(abs, fs.constants.O_RDONLY | noFollow);
	try {
		const stat = fs.fstatSync(fd);
		if (!stat.isFile()) throw new CliError("Expected a regular data file");
		if (stat.size > maxBytes) throw new CliError("Data file is too large");
		return fs.readFileSync(fd, "utf8");
	} finally {
		fs.closeSync(fd);
	}
}

function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 读取用户主动从本浏览器示范课导出的严格契约 JSON。
 * 失败信息只说明原因，绝不回显文件路径、内容或时间戳。
 */
function readFirstLessonExport(raw, asOf) {
	const abs = path.resolve(assertSafeArgumentPath(raw, "--first-lesson"));
	let stat;
	try {
		stat = fs.lstatSync(abs);
	} catch {
		throw new CliError("--first-lesson file cannot be inspected");
	}
	if (stat.isSymbolicLink()) throw new CliError("--first-lesson file must not be a symbolic link");
	if (!stat.isFile()) throw new CliError("--first-lesson must be a regular file");
	if (stat.size > MAX_FIRST_LESSON_BYTES) throw new CliError("--first-lesson file is too large (max 4 KiB)");
	let text;
	try {
		text = readRegularFileNoFollow(abs, MAX_FIRST_LESSON_BYTES);
	} catch (error) {
		if (error instanceof CliError && error.message === "Data file is too large") {
			throw new CliError("--first-lesson file is too large (max 4 KiB)");
		}
		if (error instanceof CliError) throw new CliError("--first-lesson must be a regular file");
		throw new CliError("--first-lesson file cannot be read");
	}
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new CliError("--first-lesson file must contain valid JSON");
	}
	if (!isRecord(parsed)) throw new CliError("--first-lesson JSON must be an object");
	const keys = ["format", "version", "openedAt", "startedAt", "completedAt"];
	if (Object.keys(parsed).length !== keys.length || keys.some((key) => !Object.hasOwn(parsed, key))) {
		throw new CliError("--first-lesson JSON must contain exactly format, version, openedAt, startedAt and completedAt");
	}
	if (parsed.format !== "huoran-first-lesson") throw new CliError("--first-lesson format must be huoran-first-lesson");
	if (parsed.version !== 1) throw new CliError("--first-lesson version must be 1");
	const isValidTimestamp = (value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
	if (!isValidTimestamp(parsed.openedAt) || !isValidTimestamp(parsed.startedAt)
		|| (parsed.completedAt !== null && !isValidTimestamp(parsed.completedAt))) {
		throw new CliError("--first-lesson timestamps must be positive safe-integer UTC milliseconds and completedAt may be null");
	}
	if (parsed.openedAt > parsed.startedAt) {
		throw new CliError("--first-lesson openedAt must not be after startedAt");
	}
	if (parsed.completedAt !== null && parsed.completedAt < parsed.startedAt) {
		throw new CliError("--first-lesson completedAt must not be before startedAt");
	}
	if (parsed.openedAt > asOf || parsed.startedAt > asOf || (parsed.completedAt !== null && parsed.completedAt > asOf)) {
		throw new CliError("--first-lesson timestamps must not be in the future (later than --as-of)");
	}
	return {
		openedAt: parsed.openedAt,
		startedAt: parsed.startedAt,
		completedAt: parsed.completedAt,
	};
}

function computeFirstLessonMetrics(firstLesson) {
	if (firstLesson === null) {
		return {
			firstOpenToFirstLesson: {
				value: null,
				status: "unsupported",
				reason: "no_reliable_first_open_or_first_lesson_timestamp",
				definition: "Not derivable from local records: there is no first-open event and no explicit lesson-start timestamp; chat createdAt/updatedAt are not opens and the transcript teaching boundary is not a lesson start",
			},
			completionRate: {
				value: null,
				status: "unsupported",
				reason: "no_reliable_completion_signal",
				definition: "Not derivable from local records: no course or session completion record exists; asking questions is not mastery and topic mastery is not course completion",
			},
		};
	}
	const completed = firstLesson.completedAt !== null;
	const seconds = (deltaMs) => roundNumber(deltaMs / 1000, 3);
	return {
		firstOpenToFirstLesson: {
			value: completed ? seconds(firstLesson.completedAt - firstLesson.openedAt) : null,
			unit: "seconds",
			status: completed ? "ok" : "incomplete",
			reason: completed ? null : "first_lesson_not_completed",
			timeToStartSeconds: seconds(firstLesson.startedAt - firstLesson.openedAt),
			answeringSeconds: completed ? seconds(firstLesson.completedAt - firstLesson.startedAt) : null,
			definition: "elapsed seconds from first visible demo lesson open to completion of the three-question practice submission for one browser-exported local lesson sample; timeToStartSeconds covers first visible open to lesson start; answeringSeconds covers lesson start to practice completion and is null while incomplete",
		},
		completionRate: {
			value: completed ? 1 : 0,
			status: "ok",
			reason: null,
			definition: "1 if this single started local first-lesson sample submitted all three practice questions to completion, else 0; it describes only this browser's own first demo-lesson practice submission and is not a score, mastery, or population completion rate",
		},
	};
}

// ─── 时间与时区 ─────────────────────────────────────────────────────────────

function parseTimestamp(value) {
	if (typeof value === "number") {
		return Number.isFinite(value) && value > 0 && Number.isFinite(new Date(value).getTime()) ? value : null;
	}
	if (typeof value === "string" && value.trim()) {
		const ms = Date.parse(value);
		return Number.isFinite(ms) && ms > 0 && Number.isFinite(new Date(ms).getTime()) ? ms : null;
	}
	return null;
}

function resolveTimeZone(raw) {
	const explicit = typeof raw === "string" ? raw.trim() : "";
	if (explicit) {
		try {
			new Intl.DateTimeFormat("en-US", { timeZone: explicit });
			return explicit;
		} catch {
			throw new CliError(`Invalid time zone: ${explicit}`);
		}
	}
	const candidates = [Intl.DateTimeFormat().resolvedOptions().timeZone, "UTC"];
	for (const candidate of candidates) {
		if (!candidate) continue;
		try {
			new Intl.DateTimeFormat("en-US", { timeZone: candidate });
			return candidate;
		} catch {
			// 继续尝试下一个候选
		}
	}
	return "UTC";
}

function createDayKeyer(timeZone) {
	const formatter = new Intl.DateTimeFormat("en-US", {
		timeZone,
		calendar: "gregory",
		numberingSystem: "latn",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	});
	return (ms) => {
		const date = new Date(ms);
		if (Number.isNaN(date.getTime())) return "";
		let year = "";
		let month = "";
		let day = "";
		for (const part of formatter.formatToParts(date)) {
			if (part.type === "year") year = part.value;
			else if (part.type === "month") month = part.value;
			else if (part.type === "day") day = part.value;
		}
		return year && month && day ? `${year}-${month}-${day}` : "";
	};
}

function addLocalDays(dateKey, offset) {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
	if (!match) return null;
	return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + offset)).toISOString().slice(0, 10);
}

function sevenLocalDayKeys(todayKey) {
	const keys = [];
	for (let offset = 6; offset >= 0; offset -= 1) {
		const key = addLocalDays(todayKey, -offset);
		if (key) keys.push(key);
	}
	return keys;
}

// ─── 学习档案（只读 SQLite） ─────────────────────────────────────────────────

function emptyLearningSource(status, schemaVersion, issueCodes = []) {
	return {
		status,
		schemaVersion,
		attemptsRead: 0,
		validAttempts: 0,
		invalidAttempts: 0,
		pausedQuestions: 0,
		pausedExcludedAttempts: 0,
		usableAttempts: 0,
		rows: [],
		activityTimestamps: [],
		issueCodes,
	};
}

/** v6+ 的暂停表决定哪些作答不再作为掌握/延迟复习证据；坏表或坏行必须失败关闭。 */
function inspectPausedQuestions(db, schemaVersion) {
	if (schemaVersion < 6) return { ok: true, ids: new Set(), count: 0 };
	const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='paused_questions'").get();
	if (!table) return { ok: false, issueCode: "missing_paused_questions_table" };
	let rows;
	try {
		const columns = db.prepare("PRAGMA table_info(paused_questions)").all();
		const byName = new Map(columns.map((column) => [String(column.name), column]));
		const questionColumn = byName.get("question_id");
		const pausedColumn = byName.get("paused_at");
		if (!questionColumn || !pausedColumn
			|| String(questionColumn.type ?? "").toUpperCase() !== "TEXT"
			|| String(pausedColumn.type ?? "").toUpperCase() !== "INTEGER") {
			return { ok: false, issueCode: "invalid_paused_questions_table" };
		}
		rows = db.prepare("SELECT question_id, paused_at FROM paused_questions").all();
	} catch {
		return { ok: false, issueCode: "invalid_paused_questions_table" };
	}
	const ids = new Set();
	for (const row of rows) {
		const questionId = row.question_id;
		const pausedAt = row.paused_at;
		if (typeof questionId !== "string" || questionId.trim().length === 0
			|| typeof pausedAt !== "number" || !Number.isSafeInteger(pausedAt)
			|| pausedAt < 0 || pausedAt > 8.64e15) {
			return { ok: false, issueCode: "invalid_paused_questions_rows" };
		}
		ids.add(questionId);
	}
	return { ok: true, ids, count: ids.size };
}

function inspectSidecar(file, suffix) {
	try {
		const stat = fs.lstatSync(`${file}${suffix}`);
		if (stat.isSymbolicLink()) return { kind: "symlink" };
		if (!stat.isFile()) return { kind: "other" };
		return { kind: "file" };
	} catch (error) {
		if (error?.code === "ENOENT") return { kind: "absent" };
		return { kind: "other" };
	}
}

async function readLearningSource(dataRoot) {
	if (dataRoot.status !== "ok") {
		return emptyLearningSource("missing", null);
	}
	const huoranDir = inspectChildPath(dataRoot.root, ["huoran"], "directory");
	if (huoranDir.status === "missing") return emptyLearningSource("missing", null);
	const file = inspectChildPath(dataRoot.root, ["huoran", "learning.sqlite"], "file");
	if (file.status === "missing") return emptyLearningSource("missing", null);

	let sqlite;
	try {
		sqlite = await import("node:sqlite");
	} catch {
		return emptyLearningSource("corrupt", null, ["sqlite_module_unavailable"]);
	}
	// 只读打开也要避免在源目录生成 -wal/-shm：SQLite 的 readOnly 连接在
	// 没有 sidecar 的 WAL 库上会创建它们。先嗅探头与 sidecar：
	// - 普通回滚日志库直接 readOnly；
	// - 已 checkpoint 且无 sidecar 的 WAL 库改用 immutable URI；
	// - 有完整 sidecar 的运行中 WAL 库用 readOnly 读取（不创建新文件）；
	// - sidecar 不完整或为符号链接时不冒险打开，报告档案不可读。
	let header;
	try {
		const fd = fs.openSync(file.path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
		try {
			const buffer = Buffer.alloc(100);
			const count = fs.readSync(fd, buffer, 0, buffer.length, 0);
			header = buffer.subarray(0, count);
		} finally { fs.closeSync(fd); }
	} catch {
		return emptyLearningSource("corrupt", null, ["sqlite_open_failed"]);
	}
	if (header.length === 0) return emptyLearningSource("empty", 0);
	const isWal = header.length >= 20 && (header[18] === 2 || header[19] === 2);
	const walInfo = inspectSidecar(file.path, "-wal");
	const shmInfo = inspectSidecar(file.path, "-shm");
	const journalInfo = inspectSidecar(file.path, "-journal");
	if (journalInfo.kind === "symlink" || walInfo.kind === "symlink" || shmInfo.kind === "symlink") {
		throw new CliError("Data path must not contain symbolic links");
	}
	if (journalInfo.kind === "other" || walInfo.kind === "other" || shmInfo.kind === "other") {
		throw new CliError("Expected data file path is not a regular file");
	}
	let openTarget = file.path;
	if (isWal) {
		if (walInfo.kind === "absent" && shmInfo.kind === "absent") {
			openTarget = `${pathToFileURL(file.path).href}?mode=ro&immutable=1`;
		} else if (walInfo.kind === "file" && shmInfo.kind === "file") {
			openTarget = file.path;
		} else {
			return emptyLearningSource("corrupt", null, ["incomplete_wal_sidecars"]);
		}
	} else if (walInfo.kind !== "absent" || shmInfo.kind !== "absent") {
		return emptyLearningSource("corrupt", null, ["unexpected_wal_sidecars"]);
	}
	let db;
	try {
		db = new sqlite.DatabaseSync(openTarget, { readOnly: true });
	} catch {
		return emptyLearningSource("corrupt", null, ["sqlite_open_failed"]);
	}
	try {
		db.exec("PRAGMA busy_timeout=5000; PRAGMA query_only=ON;");
		const versionRow = db.prepare("PRAGMA user_version").get();
		const schemaVersion = Number(versionRow?.user_version ?? 0);
		if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 0) {
			return emptyLearningSource("corrupt", null, ["invalid_schema_version"]);
		}
		if (schemaVersion > LEARNING_SCHEMA_MAX) {
			return emptyLearningSource("unsupported-version", schemaVersion, ["unsupported_learning_schema_version"]);
		}
		const tables = new Set(
			db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => String(row.name)),
		);
		if (!tables.has("attempts")) {
			if (schemaVersion === 0) return emptyLearningSource("empty", 0);
			return emptyLearningSource("corrupt", schemaVersion, ["missing_attempts_table"]);
		}
		const paused = inspectPausedQuestions(db, schemaVersion);
		if (!paused.ok) return emptyLearningSource("corrupt", schemaVersion, [paused.issueCode]);
		// body 里的正确性/辅助/类型是判定掌握与延迟复习的必要字段；不读取解析、题干或学生作答。
		const rows = db.prepare(`
			SELECT topic_id, question_id, at, mastered,
				CASE WHEN json_valid(body) THEN json_extract(body, '$.correct') END AS correct,
				CASE WHEN json_valid(body) THEN json_extract(body, '$.assistance') END AS assistance,
				CASE WHEN json_valid(body) THEN json_extract(body, '$.kind') END AS kind,
				CASE WHEN json_valid(body) THEN 1 ELSE 0 END AS body_valid
			FROM attempts
			ORDER BY at, rowid
		`).all();
		let invalidAttempts = 0;
		const parsed = [];
		const activityTimestamps = [];
		for (const row of rows) {
			const at = Number(row.at);
			const validTime = Number.isFinite(at) && at > 0 && at <= 8.64e15;
			const bodyValid = Number(row.body_valid) === 1;
			const topicId = typeof row.topic_id === "string" && row.topic_id.length > 0 ? row.topic_id : null;
			const questionId = typeof row.question_id === "string" ? row.question_id : null;
			if (!validTime || !bodyValid || topicId === null) invalidAttempts += 1;
			if (validTime) activityTimestamps.push(at);
			if (!validTime) continue;
			parsed.push({
				topicId,
				paused: questionId !== null && paused.ids.has(questionId),
				at,
				mastered: Number(row.mastered) === 1,
				bodyValid,
				correct: row.correct === null || row.correct === undefined ? null : Number(row.correct),
				assistance: typeof row.assistance === "string" ? row.assistance : null,
				kind: typeof row.kind === "string" ? row.kind : null,
			});
		}
		const validAttempts = parsed.filter((row) => row.bodyValid && row.topicId !== null).length;
		const pausedExcludedAttempts = parsed.filter((row) => row.bodyValid && row.topicId !== null && row.paused).length;
		const issueCodes = [];
		if (invalidAttempts > 0) issueCodes.push("invalid_attempt_rows");
		return {
			status: invalidAttempts > 0 ? "partial" : "ok",
			schemaVersion,
			attemptsRead: rows.length,
			validAttempts,
			invalidAttempts,
			pausedQuestions: paused.count,
			pausedExcludedAttempts,
			usableAttempts: validAttempts - pausedExcludedAttempts,
			rows: parsed,
			activityTimestamps,
			issueCodes,
		};
	} catch {
		return emptyLearningSource("corrupt", null, ["sqlite_read_failed"]);
	} finally {
		try { db.close(); } catch { /* 关闭失败不覆盖已有诊断 */ }
	}
}

// ─── 聊天记录（只读 JSON） ───────────────────────────────────────────────────

function isValidLearnerContent(content) {
	if (typeof content === "string") return content.trim().length > 0;
	if (!Array.isArray(content) || content.length === 0) return false;
	let hasPayload = false;
	for (const part of content) {
		if (!isRecord(part)) return false;
		if (part.type === "text") {
			if (typeof part.text !== "string" || part.text.trim().length === 0) return false;
			hasPayload = true;
		} else if (part.type === "image") {
			if (typeof part.data !== "string" || part.data.length === 0) return false;
			if (typeof part.mimeType !== "string" || part.mimeType.length === 0) return false;
			hasPayload = true;
		} else {
			return false;
		}
	}
	return hasPayload;
}

/** 与 core/study-stats 的结构验证一致：只认真实学习者文本/图片消息，不认 marker/tool。 */
function isLearnerUserMessage(raw) {
	if (!isRecord(raw)) return false;
	if (raw.role !== "user") return false;
	if (typeof raw.id !== "string" || raw.id.trim().length === 0) return false;
	if ("customType" in raw || "display" in raw) return false;
	if ("toolCallId" in raw || "toolName" in raw || "isError" in raw) return false;
	const timestamp = raw.timestamp;
	if (typeof timestamp !== "number" || !Number.isFinite(timestamp) || timestamp <= 0) return false;
	return isValidLearnerContent(raw.content);
}

function emptyUsageCounts() {
	return {
		inWindowEntries: 0,
		pricedEntries: 0,
		unpricedEntries: 0,
		subscriptionEntries: 0,
		missingTimeEntries: 0,
		invalidUsageEntries: 0,
		outsideWindowEntries: 0,
		duplicatesSkipped: 0,
	};
}

function emptyUnpricedReasons() {
	return {
		unknownModel: 0,
		missingTokens: 0,
		invalidUsage: 0,
		missingUsage: 0,
	};
}

function emptyChatSource(status) {
	return {
		status,
		records: 0,
		readableRecords: 0,
		unreadableRecords: 0,
		unsupportedVersionRecords: 0,
		version1Records: 0,
		version2Records: 0,
		invalidMessageStructureRecords: 0,
		learnerMessages: 0,
		activityTimestamps: [],
		activityIncomplete: false,
		usage: emptyUsageCounts(),
		unpricedReasons: emptyUnpricedReasons(),
		pricedUsd: 0,
		invalidUsageRecords: 0,
		usedInvalidUsageShape: false,
		issueCodes: [],
	};
}

function isSubscriptionModel(modelId) {
	return typeof modelId === "string" && NATIVE_SUBSCRIPTION_PREFIXES.some((prefix) => modelId.startsWith(prefix));
}

function parseModelId(modelId) {
	if (typeof modelId !== "string") return null;
	const colon = modelId.indexOf(":");
	if (colon <= 0 || colon === modelId.length - 1) return null;
	const provider = modelId.slice(0, colon);
	const id = modelId.slice(colon + 1);
	if (!provider || !id) return null;
	return { provider, id };
}

function validRate(value) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function normalizeCatalogCost(raw) {
	if (!isRecord(raw)) return null;
	if (!["input", "output", "cacheRead", "cacheWrite"].every((key) => validRate(raw[key]))) return null;
	const cost = {
		input: raw.input,
		output: raw.output,
		cacheRead: raw.cacheRead,
		cacheWrite: raw.cacheWrite,
	};
	if (raw.tiers !== undefined) {
		if (!Array.isArray(raw.tiers)) return null;
		const tiers = [];
		for (const tier of raw.tiers) {
			if (!isRecord(tier)) return null;
			if (!validRate(tier.inputTokensAbove)) return null;
			if (!["input", "output", "cacheRead", "cacheWrite"].every((key) => validRate(tier[key]))) return null;
			tiers.push({
				inputTokensAbove: tier.inputTokensAbove,
				input: tier.input,
				output: tier.output,
				cacheRead: tier.cacheRead,
				cacheWrite: tier.cacheWrite,
			});
		}
		if (tiers.length > 8) return null;
		cost.tiers = tiers;
	}
	return cost;
}

async function loadPricing(dataRoot) {
	let getBuiltinModel = null;
	let calculateCost = null;
	try {
		const [all, core] = await Promise.all([
			import("@earendil-works/pi-ai/providers/all"),
			import("@earendil-works/pi-ai"),
		]);
		if (typeof all.getBuiltinModel === "function" && typeof core.calculateCost === "function") {
			getBuiltinModel = all.getBuiltinModel;
			calculateCost = core.calculateCost;
		}
	} catch {
		// 没有共享依赖时仍可运行；所有 usage 将诚实标为无报价。
	}
	const builtinAvailable = getBuiltinModel !== null && calculateCost !== null;
	const overlay = new Map();
	let localOverlayStatus = "not-present";
	if (dataRoot.status === "ok") {
		let fileInfo;
		try {
			fileInfo = inspectChildPath(dataRoot.root, ["model-catalog.json"], "file");
		} catch (error) {
			if (error instanceof CliError) throw error;
			fileInfo = { status: "ignored" };
		}
		if (fileInfo.status === "ok") {
			try {
				const raw = readRegularFileNoFollow(fileInfo.path, MAX_MODEL_CATALOG_BYTES);
				const parsed = JSON.parse(raw);
				if (isRecord(parsed) && parsed.version === 1 && isRecord(parsed.providers)) {
					let count = 0;
					for (const [provider, rows] of Object.entries(parsed.providers)) {
						if (!Array.isArray(rows) || EXCLUDED_PRICING_PROVIDERS.has(provider)) continue;
						for (const row of rows) {
							if (!isRecord(row) || typeof row.id !== "string" || !row.id) continue;
							const cost = normalizeCatalogCost(row.cost);
							if (!cost) continue;
							overlay.set(`${provider}:${row.id}`, { id: row.id, provider, cost });
							count += 1;
						}
					}
					localOverlayStatus = count > 0 ? "loaded" : "empty";
				} else {
					localOverlayStatus = "ignored";
				}
			} catch {
				localOverlayStatus = "ignored";
			}
		} else if (fileInfo.status === "ignored") {
			localOverlayStatus = "ignored";
		}
	}
	const lookup = (provider, id, cache) => {
		const key = `${provider}:${id}`;
		if (cache.has(key)) return cache.get(key);
		let model = null;
		if (overlay.has(key)) model = overlay.get(key);
		else if (builtinAvailable && !EXCLUDED_PRICING_PROVIDERS.has(provider)) {
			const builtin = getBuiltinModel(provider, id);
			if (builtin && typeof builtin === "object") model = builtin;
		}
		cache.set(key, model ?? null);
		return model ?? null;
	};
	return {
		builtinAvailable,
		localOverlayStatus,
		status: builtinAvailable
			? (localOverlayStatus === "loaded" ? "pi-catalog+local-overlay" : "pi-catalog")
			: (localOverlayStatus === "loaded" ? "local-overlay" : "unavailable"),
		lookup,
		calculateCost,
	};
}

function priceStep(step, modelId, pricing, modelCache) {
	if (!isRecord(step)) return { ok: false, reason: "invalidUsage" };
	const inputTokens = step.inputTokens;
	const outputTokens = step.outputTokens;
	if (inputTokens === undefined || outputTokens === undefined) return { ok: false, reason: "missingTokens" };
	const cacheReadTokens = step.cacheReadTokens ?? 0;
	const cacheWriteTokens = step.cacheWriteTokens ?? 0;
	const cacheWrite1hTokens = step.cacheWrite1hTokens ?? 0;
	if ([inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, cacheWrite1hTokens].some((value) => typeof value !== "number" || !Number.isFinite(value) || value < 0)
		|| cacheWrite1hTokens > cacheWriteTokens) {
		return { ok: false, reason: "invalidUsage" };
	}
	const parsed = parseModelId(modelId);
	if (!parsed || EXCLUDED_PRICING_PROVIDERS.has(parsed.provider)) return { ok: false, reason: "unknownModel" };
	const model = pricing.lookup(parsed.provider, parsed.id, modelCache);
	if (!model || typeof pricing.calculateCost !== "function") return { ok: false, reason: "unknownModel" };
	const cost = model.cost;
	if (!isRecord(cost) || !["input", "output", "cacheRead", "cacheWrite"].every((key) => validRate(cost[key]))) {
		return { ok: false, reason: "unknownModel" };
	}
	// 旧记录缺少长缓存拆分时，只有不影响结果（长写与短写同价）才可估价；
	// 不把缺失字段伪造成 0 精度。
	if (cacheWriteTokens > 0 && step.cacheWrite1hTokens === undefined) {
		const rateSets = [cost, ...(Array.isArray(cost.tiers) ? cost.tiers : [])];
		if (rateSets.some((rate) => !isRecord(rate) || rate.cacheWrite !== 2 * rate.input)) {
			return { ok: false, reason: "missingTokens" };
		}
	}
	const usage = {
		input: inputTokens,
		output: outputTokens,
		cacheRead: cacheReadTokens,
		cacheWrite: cacheWriteTokens,
		cacheWrite1h: cacheWrite1hTokens,
		totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
	try {
		const total = pricing.calculateCost(model, usage).total;
		if (typeof total !== "number" || !Number.isFinite(total) || total < 0) return { ok: false, reason: "invalidUsage" };
		return { ok: true, usd: total };
	} catch {
		return { ok: false, reason: "invalidUsage" };
	}
}

function roundNumber(value, digits = 12) {
	if (typeof value !== "number" || !Number.isFinite(value)) return null;
	const factor = 10 ** digits;
	return Math.round(value * factor) / factor;
}

function processTurnUsage(turn, source, context) {
	const { asOf, dayKeyOf, windowKeySet } = context;
	if (!isRecord(turn)) {
		source.usage.invalidUsageEntries += 1;
		return;
	}
	const at = parseTimestamp(turn.at);
	if (at === null) {
		source.usage.missingTimeEntries += 1;
		return;
	}
	if (at > asOf || !windowKeySet.has(dayKeyOf(at))) {
		source.usage.outsideWindowEntries += 1;
		return;
	}
	source.usage.inWindowEntries += 1;
	if (typeof turn.model !== "string" || !turn.model) {
		source.usage.invalidUsageEntries += 1;
		return;
	}
	if (isSubscriptionModel(turn.model)) {
		source.usage.subscriptionEntries += 1;
		return;
	}
	if (!Array.isArray(turn.steps) || turn.steps.length === 0) {
		source.usage.unpricedEntries += 1;
		source.unpricedReasons.missingUsage += 1;
		return;
	}
	let total = 0;
	let failure = null;
	for (const step of turn.steps) {
		const priced = priceStep(step, turn.model, context.pricing, context.modelCache);
		if (!priced.ok) { failure = priced.reason; break; }
		total += priced.usd;
	}
	if (failure) {
		source.usage.unpricedEntries += 1;
		if (failure === "missingTokens") source.unpricedReasons.missingTokens += 1;
		else if (failure === "unknownModel") source.unpricedReasons.unknownModel += 1;
		else source.unpricedReasons.invalidUsage += 1;
		return;
	}
	source.usage.pricedEntries += 1;
	source.pricedUsd += total;
}

function processExtractionUsage(run, source, context) {
	const { asOf, dayKeyOf, windowKeySet } = context;
	if (!isRecord(run)) {
		source.usage.invalidUsageEntries += 1;
		return;
	}
	let at = parseTimestamp(run.at);
	if (at === null) {
		const startedAt = typeof run.startedAt === "number" ? parseTimestamp(run.startedAt) : null;
		if (startedAt !== null) at = startedAt;
	}
	if (at === null) {
		source.usage.missingTimeEntries += 1;
		return;
	}
	if (at > asOf || !windowKeySet.has(dayKeyOf(at))) {
		source.usage.outsideWindowEntries += 1;
		return;
	}
	source.usage.inWindowEntries += 1;
	if (!isRecord(run.stages)) {
		source.usage.invalidUsageEntries += 1;
		return;
	}
	const stageEntries = [run.stages.extractor, run.stages.auditor];
	let sawSteps = false;
	let sawSubscription = false;
	let sawPriced = false;
	let sawUnpriced = false;
	let pricedTotal = 0;
	let failure = null;
	let invalidStage = false;
	for (const stage of stageEntries) {
		if (stage === undefined) continue;
		if (!isRecord(stage) || !Array.isArray(stage.steps)) {
			invalidStage = true;
			continue;
		}
		if (stage.steps.length === 0) continue;
		sawSteps = true;
		if (typeof stage.model !== "string" || !stage.model) {
			sawUnpriced = true;
			failure = "unknownModel";
			continue;
		}
		if (isSubscriptionModel(stage.model)) {
			sawSubscription = true;
			continue;
		}
		let stageTotal = 0;
		let stageFailure = null;
		for (const step of stage.steps) {
			const priced = priceStep(step, stage.model, context.pricing, context.modelCache);
			if (!priced.ok) { stageFailure = priced.reason; break; }
			stageTotal += priced.usd;
		}
		if (stageFailure) {
			sawUnpriced = true;
			failure = stageFailure;
		} else {
			sawPriced = true;
			pricedTotal += stageTotal;
		}
	}
	if (invalidStage) {
		source.usage.unpricedEntries += 1;
		source.unpricedReasons.invalidUsage += 1;
		return;
	}
	if (!sawSteps) {
		source.usage.unpricedEntries += 1;
		source.unpricedReasons.missingUsage += 1;
		return;
	}
	if (sawSubscription) source.usage.subscriptionEntries += 1;
	if (sawPriced) {
		source.pricedUsd += pricedTotal;
		source.usage.pricedEntries += 1;
	}
	if (sawUnpriced) {
		source.usage.unpricedEntries += 1;
		if (failure === "missingTokens") source.unpricedReasons.missingTokens += 1;
		else if (failure === "unknownModel") source.unpricedReasons.unknownModel += 1;
		else source.unpricedReasons.invalidUsage += 1;
		return;
	}
	if (sawPriced) return;
	if (sawSubscription) {
		// 订阅用量已在 subscriptionEntries 计数；不冒充 API 美元花费。
		return;
	}
	source.usage.unpricedEntries += 1;
	source.unpricedReasons.missingUsage += 1;
}

async function readChatSource(dataRoot, context) {
	const { asOf } = context;
	if (dataRoot.status !== "ok") {
		const source = emptyChatSource("missing");
		return source;
	}
	const chatsDir = inspectChildPath(dataRoot.root, ["chats"], "directory");
	if (chatsDir.status === "missing") return emptyChatSource("missing");
	const source = emptyChatSource("ok");
	let names;
	try {
		names = fs.readdirSync(chatsDir.path).sort();
	} catch {
		source.status = "corrupt";
		source.issueCodes.push("chats_directory_unreadable");
		return source;
	}
	let unreadable = 0;
	let unsupported = 0;
	let parsedRecords = 0;
	const seenLearnerTimestamps = new Set();
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		const id = name.slice(0, -5);
		if (!VALID_CHAT_ID.test(id)) continue;
		source.records += 1;
		let filePath;
		try {
			const info = inspectChildPath(dataRoot.root, ["chats", name], "file");
			if (info.status !== "ok") {
				unreadable += 1;
				continue;
			}
			filePath = info.path;
		} catch (error) {
			if (error instanceof CliError) throw error;
			unreadable += 1;
			continue;
		}
		let record;
		try {
			const text = readRegularFileNoFollow(filePath);
			record = JSON.parse(text);
		} catch (error) {
			if (error instanceof CliError) throw error;
			unreadable += 1;
			continue;
		}
		if (!isRecord(record)) {
			unreadable += 1;
			continue;
		}
		const rawVersion = record.version;
		const version = rawVersion === undefined ? 1 : rawVersion;
		if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
			unreadable += 1;
			continue;
		}
		if (version > CHAT_SCHEMA_MAX) {
			unsupported += 1;
			source.activityIncomplete = true;
			continue;
		}
		parsedRecords += 1;
		if (version === 1) source.version1Records += 1;
		else if (version === 2) source.version2Records += 1;
		if (Array.isArray(record.messages)) {
			for (const message of record.messages) {
				if (isLearnerUserMessage(message)) {
					source.learnerMessages += 1;
					const timestamp = message.timestamp;
					if (timestamp <= asOf && !seenLearnerTimestamps.has(timestamp)) {
						seenLearnerTimestamps.add(timestamp);
						source.activityTimestamps.push(timestamp);
					}
				}
			}
		} else {
			// 记录可能只有 usage 日志；但缺少 messages 无法证明没有学习者活动。
			source.invalidMessageStructureRecords += 1;
			source.activityIncomplete = true;
		}
		if (record.turns !== undefined) {
			if (!Array.isArray(record.turns)) {
				source.invalidUsageRecords += 1;
				source.usedInvalidUsageShape = true;
			} else {
				const seenTurnIds = new Set();
				for (const turn of record.turns) {
					if (isRecord(turn) && typeof turn.id === "string" && turn.id) {
						if (seenTurnIds.has(turn.id)) {
							source.usage.duplicatesSkipped += 1;
							continue;
						}
						seenTurnIds.add(turn.id);
					}
					processTurnUsage(turn, source, context);
				}
			}
		}
		if (record.extractions !== undefined) {
			if (!Array.isArray(record.extractions)) {
				source.invalidUsageRecords += 1;
				source.usedInvalidUsageShape = true;
			} else {
				const seenStartedAt = new Set();
				for (const run of record.extractions) {
					if (isRecord(run) && typeof run.startedAt === "number" && Number.isFinite(run.startedAt)) {
						if (seenStartedAt.has(run.startedAt)) {
							source.usage.duplicatesSkipped += 1;
							continue;
						}
						seenStartedAt.add(run.startedAt);
					}
					processExtractionUsage(run, source, context);
				}
			}
		}
	}
	source.readableRecords = parsedRecords;
	source.unreadableRecords = unreadable;
	source.unsupportedVersionRecords = unsupported;
	if (unreadable > 0) {
		source.status = "partial";
		source.activityIncomplete = true;
		source.issueCodes.push("unreadable_chat_records");
	}
	if (unsupported > 0) {
		source.status = "partial";
		source.activityIncomplete = true;
		source.issueCodes.push("unsupported_chat_versions");
	}
	if (source.invalidMessageStructureRecords > 0) source.issueCodes.push("invalid_message_structure");
	if (source.invalidUsageRecords > 0) source.issueCodes.push("invalid_usage_structure");
	return source;
}

// ─── 独立模型调用日志（只读 JSONL） ─────────────────────────────────────────

function emptyModelUsageSource(status) {
	return {
		status,
		linesRead: 0,
		validCalls: 0,
		invalidLines: 0,
		duplicatesSkipped: 0,
		usage: emptyUsageCounts(),
		unpricedReasons: emptyUnpricedReasons(),
		pricedUsd: 0,
		issueCodes: [],
	};
}

/** 严格只认固定五个字段与六项 token 数；额外字段/畸形行按坏行部分覆盖。 */
function isValidModelUsageLine(value) {
	if (!isRecord(value)) return false;
	const keys = Object.keys(value);
	if (keys.length !== 5 || !["id", "at", "operation", "model", "usage"].every((key) => Object.hasOwn(value, key))) return false;
	if (typeof value.id !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(value.id)) return false;
	if (typeof value.at !== "string" && typeof value.at !== "number") return false;
	if (typeof value.operation !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(value.operation)) return false;
	if (typeof value.model !== "string" || value.model.length === 0 || value.model.length > 400) return false;
	if (/[\s\u0000-\u001f\u007f]/.test(value.model)) return false;
	if (!isRecord(value.usage)) return false;
	if (Object.keys(value.usage).some((key) => !MODEL_USAGE_TOKEN_KEYS.has(key))) return false;
	return true;
}

function processModelUsageRecord(record, source, context) {
	const at = parseTimestamp(record.at);
	if (at === null) {
		source.usage.missingTimeEntries += 1;
		return;
	}
	if (at > context.asOf || !context.windowKeySet.has(context.dayKeyOf(at))) {
		source.usage.outsideWindowEntries += 1;
		return;
	}
	source.usage.inWindowEntries += 1;
	if (isSubscriptionModel(record.model)) {
		source.usage.subscriptionEntries += 1;
		return;
	}
	const priced = priceStep(record.usage, record.model, context.pricing, context.modelCache);
	if (!priced.ok) {
		source.usage.unpricedEntries += 1;
		if (priced.reason === "missingTokens") source.unpricedReasons.missingTokens += 1;
		else if (priced.reason === "unknownModel") source.unpricedReasons.unknownModel += 1;
		else source.unpricedReasons.invalidUsage += 1;
		return;
	}
	source.usage.pricedEntries += 1;
	source.pricedUsd += priced.usd;
}

function addIssueCode(source, code) {
	if (!source.issueCodes.includes(code)) source.issueCodes.push(code);
}

function readModelUsageSource(dataRoot, context) {
	if (dataRoot.status !== "ok") return emptyModelUsageSource("missing");
	const file = inspectChildPath(dataRoot.root, ["huoran", "model-usage.jsonl"], "file");
	if (file.status === "missing") return emptyModelUsageSource("missing");
	const source = emptyModelUsageSource("ok");
	const noFollow = fs.constants.O_NOFOLLOW ?? 0;
	let fd;
	try {
		fd = fs.openSync(file.path, fs.constants.O_RDONLY | noFollow);
	} catch (error) {
		if (error?.code === "ELOOP") throw new CliError("Data path must not contain symbolic links");
		source.status = "corrupt";
		source.issueCodes.push("model_usage_unreadable");
		return source;
	}
	try {
		let stat;
		try {
			stat = fs.fstatSync(fd);
		} catch {
			source.status = "corrupt";
			addIssueCode(source, "model_usage_unreadable");
			return source;
		}
		if (!stat.isFile()) {
			source.status = "corrupt";
			addIssueCode(source, "model_usage_unreadable");
			return source;
		}
		if (stat.size > MAX_MODEL_USAGE_BYTES) {
			source.status = "corrupt";
			source.issueCodes.push("model_usage_file_too_large");
			return source;
		}
		const seenIds = new Set();
		let oversizedLine = false;
		const processLine = (lineBuffer, length) => {
			let contentLength = length;
			if (contentLength > 0 && lineBuffer[contentLength - 1] === 0x0d) contentLength -= 1;
			if (contentLength === 0) return;
			const rawLine = lineBuffer.toString("utf8", 0, contentLength);
			if (rawLine.trim().length === 0) return;
			source.linesRead += 1;
			let record;
			try {
				record = JSON.parse(rawLine);
			} catch {
				source.invalidLines += 1;
				return;
			}
			if (!isValidModelUsageLine(record)) {
				source.invalidLines += 1;
				return;
			}
			if (seenIds.has(record.id)) {
				source.duplicatesSkipped += 1;
				source.usage.duplicatesSkipped += 1;
				return;
			}
			seenIds.add(record.id);
			source.validCalls += 1;
			processModelUsageRecord(record, source, context);
		};
		const completeLine = (lineBuffer, length, tooLong) => {
			if (tooLong) {
				// 超长单行只按块扫描并跳过，既不缓存整行，也不阻断后续有效行。
				source.linesRead += 1;
				source.invalidLines += 1;
				oversizedLine = true;
				return;
			}
			processLine(lineBuffer, length);
		};
		const chunk = Buffer.allocUnsafe(MODEL_USAGE_CHUNK_BYTES);
		const lineBuffer = Buffer.allocUnsafe(MAX_MODEL_USAGE_LINE_BYTES);
		let lineLength = 0;
		let lineTooLong = false;
		let totalBytes = 0;
		while (true) {
			let bytesRead;
			try {
				bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null);
			} catch {
				source.status = "corrupt";
				addIssueCode(source, "model_usage_unreadable");
				return source;
			}
			if (bytesRead === 0) break;
			totalBytes += bytesRead;
			if (totalBytes > MAX_MODEL_USAGE_BYTES) {
				source.status = "corrupt";
				addIssueCode(source, "model_usage_file_too_large");
				return source;
			}
			// 最后一块可能只写入了缓冲区的前几个字节。旧内容不能参与末行解析。
			const filled = chunk.subarray(0, bytesRead);
			let start = 0;
			while (start < bytesRead) {
				const newline = filled.indexOf(0x0a, start);
				const end = newline === -1 ? bytesRead : newline;
				const segmentLength = end - start;
				if (!lineTooLong) {
					if (lineLength + segmentLength > MAX_MODEL_USAGE_LINE_BYTES) {
						lineTooLong = true;
						lineLength = 0;
					} else if (segmentLength > 0) {
						filled.copy(lineBuffer, lineLength, start, end);
						lineLength += segmentLength;
					}
				}
				if (newline === -1) break;
				completeLine(lineBuffer, lineLength, lineTooLong);
				lineLength = 0;
				lineTooLong = false;
				start = newline + 1;
			}
		}
		if (lineLength > 0 || lineTooLong) completeLine(lineBuffer, lineLength, lineTooLong);
		if (oversizedLine) addIssueCode(source, "model_usage_file_too_large");
		if (source.invalidLines > 0) addIssueCode(source, "invalid_usage_lines");
		// 只剩一个无法读取的超长行时保持原来的 corrupt 判定；若后续有有效行则按
		// partial 保留已算出的当周金额与标记。
		if (oversizedLine && source.validCalls === 0) source.status = "corrupt";
		else if (source.invalidLines > 0) source.status = "partial";
		return source;
	} finally {
		try { fs.closeSync(fd); } catch { /* 关闭失败不覆盖已有诊断 */ }
	}
}

function addUsageCounts(...sources) {
	const total = emptyUsageCounts();
	for (const counts of sources) {
		for (const key of Object.keys(total)) total[key] += counts[key] ?? 0;
	}
	return total;
}

function addUnpricedReasons(...sources) {
	const total = emptyUnpricedReasons();
	for (const reasons of sources) {
		for (const key of Object.keys(total)) total[key] += reasons[key] ?? 0;
	}
	return total;
}

// ─── 指标聚合 ───────────────────────────────────────────────────────────────

function computeLearningMetrics(learning, context) {
	const readable = ["ok", "empty", "partial"].includes(learning.status);
	if (!readable) {
		return {
			readable: false,
			firstMasteriesLast7Days: {
				count: null,
				status: learning.status === "missing" ? "missing" : "unavailable",
				definition: "distinct topics whose earliest verified mastery evidence (mastered flag with independent review attempt) on enabled non-paused questions falls in the local 7-day window; in schema v6 attempts on currently paused questions are excluded from mastery evidence while still counting as real activity for d7Return",
			},
			delayedReview: {
				status: learning.status === "missing" ? "missing" : "unavailable",
				allTime: { correct: null, total: null, accuracy: null, zeroDenominator: null },
				last7Days: { correct: null, total: null, accuracy: null, zeroDenominator: null },
				definition: "independent delayed review attempts (assistance=none, kind=review) on enabled non-paused questions; any failed attempt stays in the denominator; in schema v6 attempts on currently paused questions are excluded",
			},
		};
	}
	// 暂停题只从掌握/延迟复习证据中排除；activityTimestamps 已保留其真实活动时刻。
	const usableRows = learning.rows.filter((row) => row.at <= context.asOf && !row.paused);
	const firstMasteryByTopic = new Map();
	for (const row of usableRows) {
		if (!row.bodyValid || row.topicId === null) continue;
		if (!row.mastered || row.assistance !== "none") continue;
		if (row.correct !== null && row.correct !== 1) continue;
		if (row.kind !== null && row.kind !== "review") continue;
		const current = firstMasteryByTopic.get(row.topicId);
		if (current === undefined || row.at < current) firstMasteryByTopic.set(row.topicId, row.at);
	}
	let masteredInWindow = 0;
	for (const at of firstMasteryByTopic.values()) {
		if (context.windowKeySet.has(context.dayKeyOf(at))) masteredInWindow += 1;
	}
	const delayedAll = { correct: 0, total: 0 };
	const delayedWindow = { correct: 0, total: 0 };
	for (const row of usableRows) {
		if (!row.bodyValid) continue;
		if (row.assistance !== "none" || row.kind !== "review") continue;
		if (row.correct !== 0 && row.correct !== 1) continue;
		delayedAll.total += 1;
		if (row.correct === 1) delayedAll.correct += 1;
		if (context.windowKeySet.has(context.dayKeyOf(row.at))) {
			delayedWindow.total += 1;
			if (row.correct === 1) delayedWindow.correct += 1;
		}
	}
	const rate = (bucket) => bucket.total === 0 ? null : roundNumber(bucket.correct / bucket.total, 12);
	const partial = learning.status === "partial";
	const status = partial ? "partial" : "ok";
	return {
		readable: true,
		firstMasteriesLast7Days: {
			count: masteredInWindow,
			status,
			definition: "distinct topics whose earliest verified mastery evidence (mastered flag with independent review attempt) on enabled non-paused questions falls in the local 7-day window; in schema v6 attempts on currently paused questions are excluded from mastery evidence while still counting as real activity for d7Return",
		},
		delayedReview: {
			status,
			allTime: {
				correct: delayedAll.correct,
				total: delayedAll.total,
				accuracy: rate(delayedAll),
				zeroDenominator: delayedAll.total === 0,
			},
			last7Days: {
				correct: delayedWindow.correct,
				total: delayedWindow.total,
				accuracy: rate(delayedWindow),
				zeroDenominator: delayedWindow.total === 0,
			},
			definition: "independent delayed review attempts (assistance=none, kind=review) on enabled non-paused questions up to as-of; any failed attempt stays in the denominator; in schema v6 attempts on currently paused questions are excluded",
		},
	};
}

function computeD7Return(learning, chats, context) {
	const learningReadable = ["ok", "empty", "partial"].includes(learning.status);
	const learningIncomplete = learning.status === "corrupt" || learning.status === "unsupported-version" || learning.status === "partial";
	const chatsIncomplete = chats.status === "corrupt" || chats.status === "partial" || chats.activityIncomplete;
	const timestamps = new Set();
	if (learningReadable) {
		for (const timestamp of learning.activityTimestamps) if (timestamp <= context.asOf) timestamps.add(timestamp);
	}
	if (["ok", "partial"].includes(chats.status)) {
		for (const timestamp of chats.activityTimestamps) if (timestamp <= context.asOf) timestamps.add(timestamp);
	}
	const base = {
		flag: null,
		mature: null,
		cohort: "single_user",
		firstActiveDay: null,
		targetDay: null,
		reason: null,
		definition: "single-user flag: genuine learner activity (recorded answer attempt, including attempts on questions currently paused in schema v6, or validated learner message) on local calendar day firstActiveDay+7; mature only after the target local day ends; multi-user retention requires a separate cohort calculation and is not computed here",
	};
	if (learningIncomplete || chatsIncomplete) {
		return { ...base, status: "incomplete", reason: "activity_source_incomplete" };
	}
	if (timestamps.size === 0) {
		return { ...base, status: "no_cohort", reason: "no_active_learning" };
	}
	const firstActive = Math.min(...timestamps);
	const firstActiveDay = context.dayKeyOf(firstActive);
	const targetDay = addLocalDays(firstActiveDay, 7);
	const asOfDay = context.dayKeyOf(context.asOf);
	const mature = asOfDay > targetDay;
	if (!mature) {
		return { ...base, status: "immature", mature: false, firstActiveDay, targetDay, reason: "window_not_mature" };
	}
	let visited = false;
	for (const timestamp of timestamps) {
		if (context.dayKeyOf(timestamp) === targetDay) { visited = true; break; }
	}
	return { ...base, status: "ok", flag: visited, mature: true, firstActiveDay, targetDay, reason: null };
}

function computeWeeklyCost(chats, modelUsage) {
	const chatsReadable = chats.status !== "missing" && chats.status !== "corrupt";
	const modelReadable = modelUsage.status === "ok" || modelUsage.status === "partial";
	const counts = addUsageCounts(chats.usage, modelUsage.usage);
	const unpricedReasons = addUnpricedReasons(chats.unpricedReasons, modelUsage.unpricedReasons);
	const chatArchiveIncomplete = chats.unreadableRecords > 0 || chats.unsupportedVersionRecords > 0
		|| chats.invalidUsageRecords > 0 || chats.usedInvalidUsageShape;
	const modelArchiveIncomplete = modelUsage.status === "corrupt"
		|| modelUsage.invalidLines > 0 || modelUsage.status === "partial";
	const sourceIncomplete = (chatsReadable && chatArchiveIncomplete)
		|| (chats.status === "corrupt")
		|| (modelUsage.status !== "missing" && modelArchiveIncomplete);
	const uncertainty = sourceIncomplete
		|| counts.unpricedEntries > 0
		|| counts.missingTimeEntries > 0
		|| counts.invalidUsageEntries > 0;
	const pricedAmount = roundNumber(chats.pricedUsd + modelUsage.pricedUsd, 12);
	const usage = { ...counts, unpricedReasons: { ...unpricedReasons } };
	if (modelUsage.status !== "missing") {
		usage.bySource = {
			chats: { ...chats.usage, unpricedReasons: { ...chats.unpricedReasons } },
			modelUsage: { ...modelUsage.usage, unpricedReasons: { ...modelUsage.unpricedReasons } },
		};
	}
	const base = {
		currency: "USD",
		amount: null,
		status: "unavailable",
		complete: false,
		reason: null,
		usage,
		definition: modelUsage.status === "missing"
			? "sum of API-priced model usage (chat turns and chat extraction runs) timestamped inside the local 7-day window, in USD per the Pi catalog; subscription usage is excluded and counted; unpriced/missing-time/incomplete records make the result non-complete"
			: "sum of API-priced model usage (chat turns, chat extraction runs, and independent lesson calls including question generation, reasoning reviews, outlines, and handbooks in huoran/model-usage.jsonl) timestamped inside the local 7-day window, in USD per the Pi catalog; subscription usage is excluded and counted; unpriced/missing-time/incomplete records make the result non-complete",
	};
	if (chats.status === "missing" && modelUsage.status === "missing") {
		return { ...base, status: "missing", reason: "chats_data_missing" };
	}
	if (!chatsReadable && !modelReadable) {
		if (chats.status === "corrupt") return { ...base, status: "unavailable", reason: "chats_data_unreadable" };
		if (modelUsage.status === "corrupt") return { ...base, status: "unavailable", reason: "model_usage_unreadable" };
		return { ...base, status: "missing", reason: "chats_data_missing" };
	}
	if (counts.pricedEntries > 0) {
		if (uncertainty) {
			return { ...base, amount: pricedAmount, status: "partial", complete: false, reason: "some_usage_unpriced_or_incomplete" };
		}
		return { ...base, amount: pricedAmount, status: "complete", complete: true, reason: null };
	}
	if (counts.unpricedEntries > 0 || counts.invalidUsageEntries > 0) {
		return { ...base, status: "unavailable", reason: "no_priced_usage" };
	}
	if (counts.missingTimeEntries > 0) {
		return { ...base, status: "unavailable", reason: "usage_time_missing" };
	}
	if (sourceIncomplete) {
		const reason = chats.status === "corrupt" ? "chats_data_unreadable"
			: modelUsage.status === "corrupt" ? "model_usage_unreadable"
			: modelUsage.invalidLines > 0 || modelUsage.status === "partial" ? "model_usage_incomplete"
			: "archive_incomplete";
		return { ...base, status: "unavailable", reason };
	}
	// 可读来源在窗口内没有需要计价的 API usage：这是可证实的 0，而非缺失。
	return { ...base, amount: 0, status: "complete", complete: true, reason: null };
}

function buildReport({ dataRoot, learning, chats, modelUsage, pricing, context, firstLesson }) {
	const learningMetrics = computeLearningMetrics(learning, context);
	const d7 = computeD7Return(learning, chats, context);
	const weekly = computeWeeklyCost(chats, modelUsage);
	const firstLessonMetrics = computeFirstLessonMetrics(firstLesson);
	const masteredCount = learningMetrics.firstMasteriesLast7Days.count;
	const denominator = masteredCount;
	let costPerMastery;
	if (denominator === null) {
		costPerMastery = {
			currency: "USD",
			amount: null,
			status: "unavailable",
			complete: false,
			reason: "mastery_data_missing",
			numeratorUsd: weekly.amount,
			denominatorMasteredTopics: null,
			definition: "weeklyModelCost.amount divided by firstMasteriesLast7Days.count (which excludes mastery evidence from currently paused questions in schema v6); null when the denominator is zero or either input is unavailable",
		};
	} else if (denominator === 0) {
		costPerMastery = {
			currency: "USD",
			amount: null,
			status: "unavailable",
			complete: false,
			reason: "zero_denominator",
			numeratorUsd: weekly.amount,
			denominatorMasteredTopics: 0,
			definition: "weeklyModelCost.amount divided by firstMasteriesLast7Days.count (which excludes mastery evidence from currently paused questions in schema v6); null when the denominator is zero or either input is unavailable",
		};
	} else if (weekly.amount === null) {
		costPerMastery = {
			currency: "USD",
			amount: null,
			status: weekly.status === "missing" ? "missing" : "unavailable",
			complete: false,
			reason: weekly.reason ?? "weekly_cost_unavailable",
			numeratorUsd: null,
			denominatorMasteredTopics: denominator,
			definition: "weeklyModelCost.amount divided by firstMasteriesLast7Days.count (which excludes mastery evidence from currently paused questions in schema v6); null when the denominator is zero or either input is unavailable",
		};
	} else {
		costPerMastery = {
			currency: "USD",
			amount: roundNumber(weekly.amount / denominator, 12),
			status: weekly.complete ? "complete" : "partial",
			complete: weekly.complete,
			reason: weekly.complete ? null : "weekly_cost_partial",
			numeratorUsd: weekly.amount,
			denominatorMasteredTopics: denominator,
			definition: "weeklyModelCost.amount divided by firstMasteriesLast7Days.count (which excludes mastery evidence from currently paused questions in schema v6); null when the denominator is zero or either input is unavailable",
		};
	}
	const learningStatus = learning.status;
	const chatStatus = chats.status;
	return {
		format: FORMAT,
		version: VERSION,
		asOf: new Date(context.asOf).toISOString(),
		timeZone: context.timeZone,
		window: {
			days: 7,
			startDate: context.windowKeys[0],
			endDate: context.windowKeys[6],
			dateKeys: context.windowKeys,
		},
		sources: {
			data: { status: dataRoot.status },
			learning: {
				status: learningStatus,
				schemaVersion: learning.schemaVersion,
				attemptsRead: learning.attemptsRead,
				validAttempts: learning.validAttempts,
				invalidAttempts: learning.invalidAttempts,
				pausedQuestions: learning.pausedQuestions,
				pausedExcludedAttempts: learning.pausedExcludedAttempts,
				usableAttempts: learning.usableAttempts,
				issueCodes: [...learning.issueCodes],
			},
			chats: {
				status: chatStatus,
				records: chats.records,
				readableRecords: chats.readableRecords,
				unreadableRecords: chats.unreadableRecords,
				unsupportedVersionRecords: chats.unsupportedVersionRecords,
				version1Records: chats.version1Records,
				version2Records: chats.version2Records,
				invalidMessageStructureRecords: chats.invalidMessageStructureRecords,
				learnerMessages: chats.learnerMessages,
				issueCodes: [...chats.issueCodes],
			},
			modelUsage: {
				status: modelUsage.status,
				linesRead: modelUsage.linesRead,
				validCalls: modelUsage.validCalls,
				invalidLines: modelUsage.invalidLines,
				duplicatesSkipped: modelUsage.duplicatesSkipped,
				issueCodes: [...modelUsage.issueCodes],
			},
			pricing: {
				status: pricing.status,
				currency: "USD",
				localOverlay: pricing.localOverlayStatus,
			},
		},
		metrics: {
			firstMasteriesLast7Days: learningMetrics.firstMasteriesLast7Days,
			delayedReview: learningMetrics.delayedReview,
			d7Return: d7,
			weeklyModelCost: weekly,
			costPerNewMastery: costPerMastery,
			firstOpenToFirstLesson: firstLessonMetrics.firstOpenToFirstLesson,
			completionRate: firstLessonMetrics.completionRate,
		},
	};
}

// ─── 参数解析与入口 ─────────────────────────────────────────────────────────

function usage() {
	return `Usage:
  node scripts/learning-outcomes.mjs [--data DIR] [--time-zone IANA_TZ] [--as-of ISO_TIMESTAMP] [--first-lesson FILE]
  node scripts/learning-outcomes.mjs --help

Read-only local summary of learning outcomes. Emits versioned JSON to stdout.

Options:
  --data DIR          Data directory (default: LH_DATA_DIR or repository data/)
  --time-zone IANA    Local calendar time zone (default: system time zone, e.g. Asia/Shanghai)
  --as-of ISO         Evaluation instant / inclusive upper bound (default: now)
  --first-lesson FILE Optional strict huoran-first-lesson v1 JSON exported from this browser's
                      demo lesson; enables single-sample time-to-lesson and completion metrics
  --help, -h          Show this help

The CLI never creates files or SQLite databases, never touches the network, and never
reads credentials. Output contains only aggregate counts, statuses and definitions;
course names, prompts, answers, chat text, keys and internal IDs are never emitted.
Symbolic links or path traversal in the data location are rejected. Missing data is
reported as null/status rather than fabricated as zero.`;
}

function parseCli(argv) {
	if (argv.includes("--help") || argv.includes("-h")) return { help: true };
	const options = { data: undefined, timeZone: undefined, asOf: undefined, firstLesson: undefined };
	const takeValue = (arg, index, rest, key) => {
		if (options[key] !== undefined) throw new CliError(`Duplicate option: ${arg}`);
		const raw = rest[index + 1];
		if (raw === undefined || raw.startsWith("--")) throw new CliError(`${arg} requires a value`);
		options[key] = raw;
		return index + 1;
	};
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === "--data") index = takeValue(arg, index, argv, "data");
		else if (arg.startsWith("--data=")) {
			if (options.data !== undefined) throw new CliError("Duplicate option: --data");
			const value = arg.slice("--data=".length);
			if (!value) throw new CliError("--data requires a value");
			options.data = value;
		} else if (arg === "--time-zone") index = takeValue(arg, index, argv, "timeZone");
		else if (arg.startsWith("--time-zone=")) {
			if (options.timeZone !== undefined) throw new CliError("Duplicate option: --time-zone");
			const value = arg.slice("--time-zone=".length);
			if (!value) throw new CliError("--time-zone requires a value");
			options.timeZone = value;
		} else if (arg === "--as-of") index = takeValue(arg, index, argv, "asOf");
		else if (arg.startsWith("--as-of=")) {
			if (options.asOf !== undefined) throw new CliError("Duplicate option: --as-of");
			const value = arg.slice("--as-of=".length);
			if (!value) throw new CliError("--as-of requires a value");
			options.asOf = value;
		} else if (arg === "--first-lesson") index = takeValue(arg, index, argv, "firstLesson");
		else if (arg.startsWith("--first-lesson=")) {
			if (options.firstLesson !== undefined) throw new CliError("Duplicate option: --first-lesson");
			const value = arg.slice("--first-lesson=".length);
			if (!value) throw new CliError("--first-lesson requires a value");
			options.firstLesson = value;
		} else if (arg.startsWith("--")) {
			throw new CliError(`Unknown option: ${arg}`);
		} else {
			throw new CliError(`Unexpected positional argument: ${arg}`);
		}
	}
	return { help: false, ...options };
}

function resolveAsOf(raw) {
	if (raw === undefined) return Date.now();
	const ms = parseTimestamp(raw);
	if (ms === null) throw new CliError("Invalid --as-of timestamp; expected ISO timestamp");
	return ms;
}

async function main() {
	const args = parseCli(process.argv.slice(2));
	if (args.help) {
		process.stdout.write(`${usage()}\n`);
		return;
	}
	const timeZone = resolveTimeZone(args.timeZone);
	const asOf = resolveAsOf(args.asOf);
	const dayKeyOf = createDayKeyer(timeZone);
	const asOfDay = dayKeyOf(asOf);
	const windowKeys = sevenLocalDayKeys(asOfDay);
	if (windowKeys.length !== 7) throw new CliError("Could not resolve the local 7-day window");
	const context = {
		timeZone,
		asOf,
		dayKeyOf,
		windowKeys,
		windowKeySet: new Set(windowKeys),
	};
	const firstLesson = args.firstLesson === undefined ? null : readFirstLessonExport(args.firstLesson, asOf);
	const dataRaw = args.data !== undefined ? args.data : (process.env.LH_DATA_DIR ? process.env.LH_DATA_DIR : path.join(REPO_ROOT, "data"));
	const dataLabel = args.data !== undefined ? "--data" : (process.env.LH_DATA_DIR ? "LH_DATA_DIR" : "data directory");
	const dataRoot = resolveDataRoot(dataRaw, dataLabel);
	const pricing = await loadPricing(dataRoot);
	context.pricing = pricing;
	context.modelCache = new Map();
	const learning = await readLearningSource(dataRoot);
	const chats = await readChatSource(dataRoot, context);
	const modelUsage = readModelUsageSource(dataRoot, context);
	const report = buildReport({ dataRoot, learning, chats, modelUsage, pricing, context, firstLesson });
	process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

try {
	await main();
} catch (error) {
	const message = error instanceof CliError ? error.message : "Unexpected failure";
	process.stderr.write(`huoran-outcomes: ${message}\n`);
	process.exitCode = 1;
}
