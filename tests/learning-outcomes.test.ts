/**
 * 学习效果只读聚合 CLI 的本地夹具回归。
 * 所有数据都落在系统临时目录；不读取仓库 data/、真实 auth.json 或用户文件。
 */
import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const SCRIPT = path.join(REPO_ROOT, "scripts", "learning-outcomes.mjs");
const roots: string[] = [];
after(() => {
	for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

function tempDir(prefix = "huoran-outcomes-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	roots.push(dir);
	return dir;
}

type RunResult = SpawnSyncReturns<string>;

function run(args: string[], options: { envData?: string; env?: Record<string, string | undefined> } = {}): RunResult {
	const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test", NODE_NO_WARNINGS: "1" };
	for (const [key, value] of Object.entries(options.env ?? {})) {
		if (value === undefined) delete env[key];
		else env[key] = value;
	}
	delete env.LH_DATA_DIR;
	if (options.envData !== undefined) env.LH_DATA_DIR = options.envData;
	return spawnSync(process.execPath, [SCRIPT, ...args], {
		cwd: REPO_ROOT,
		encoding: "utf8",
		timeout: 30_000,
		maxBuffer: 16 * 1024 * 1024,
		env,
	});
}

function okStdout(result: RunResult): string {
	assert.equal(result.status, 0, `expected success, stderr=${String(result.stderr)}\nstdout=${String(result.stdout)}`);
	return String(result.stdout);
}

function okJson(args: string[], options: { envData?: string; env?: Record<string, string | undefined> } = {}): any {
	return JSON.parse(okStdout(run(args, options)));
}

function failed(result: RunResult, pattern: RegExp): void {
	assert.notEqual(result.status, 0, `expected failure, stdout=${String(result.stdout)}`);
	assert.match(String(result.stderr), pattern);
}

const AS_OF = "2026-12-28T02:00:00.000Z"; // 北京 2026-12-28 10:00，窗口 12-22..12-28
const TZ = "Asia/Shanghai";
const INSIDE_LATE_UTC = Date.parse("2026-12-22T15:30:00.000Z"); // 北京 12-22 23:30
const OUTSIDE_BEFORE = Date.parse("2026-12-21T15:59:00.000Z"); // 北京 12-21 23:59
const INSIDE_DEC23 = Date.parse("2026-12-22T16:30:00.000Z"); // 北京 12-23 00:30
const INSIDE_DEC27 = Date.parse("2026-12-27T00:30:00.000Z"); // 北京 12-27 08:30
const AFTER_AS_OF = Date.parse("2026-12-28T03:00:00.000Z"); // 北京 12-28 11:00
const TARGET_RETURN = Date.parse("2026-12-26T16:30:00.000Z"); // 北京 12-27 00:30
const FIRST_ACTIVE = Date.parse("2026-12-19T16:30:00.000Z"); // 北京 12-20 00:30

const PRICED_MODEL = "anthropic:claude-haiku-4-5";

function pricedStep(overrides: Record<string, unknown> = {}) {
	return {
		inputTokens: 1_000_000,
		outputTokens: 0,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		cacheWrite1hTokens: 0,
		reasoningTokens: 0,
		...overrides,
	};
}

interface AttemptFixture {
	id: string;
	topicId: string;
	questionId?: string;
	at: number;
	mastered?: boolean;
	correct?: boolean;
	assistance?: string;
	kind?: string;
	secret?: string;
}

interface PausedQuestionFixture {
	questionId: string;
	pausedAt?: number;
}

type PausedTableFixture = "real" | "missing" | "missing-columns" | "wrong-types" | "bad-row";

function createLearningDb(dataDir: string, options: {
	version?: number;
	attempts?: AttemptFixture[];
	noSchema?: boolean;
	pausedQuestions?: PausedQuestionFixture[];
	pausedTable?: PausedTableFixture;
} = {}): string {
	const dir = path.join(dataDir, "huoran");
	fs.mkdirSync(dir, { recursive: true });
	const file = path.join(dir, "learning.sqlite");
	const db = new DatabaseSync(file);
	try {
		if (options.noSchema) return file;
		const version = options.version ?? 5;
		db.exec(`PRAGMA user_version=${version};
			CREATE TABLE courses(id TEXT PRIMARY KEY, body TEXT NOT NULL);
			CREATE TABLE topics(id TEXT PRIMARY KEY, course_id TEXT NOT NULL, body TEXT NOT NULL, schedule TEXT);
			CREATE TABLE questions(id TEXT PRIMARY KEY, topic_id TEXT NOT NULL, body TEXT NOT NULL);
			CREATE TABLE sessions(id TEXT PRIMARY KEY, question_id TEXT NOT NULL, body TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0);
			CREATE TABLE attempts(id TEXT PRIMARY KEY, topic_id TEXT NOT NULL, question_id TEXT NOT NULL, at INTEGER NOT NULL, mastered INTEGER NOT NULL, body TEXT NOT NULL);
		`);
		if (version >= 7) db.exec("CREATE TABLE question_evidence(question_id TEXT PRIMARY KEY, topic_id TEXT, digest TEXT);");
		const pausedTable = version >= 6 ? (options.pausedTable ?? "real") : "missing";
		if (pausedTable === "missing-columns") {
			db.exec("CREATE TABLE paused_questions(question_id TEXT PRIMARY KEY);");
		} else if (pausedTable === "wrong-types") {
			db.exec("CREATE TABLE paused_questions(question_id INTEGER PRIMARY KEY, paused_at TEXT NOT NULL);");
		} else if (pausedTable === "real" || pausedTable === "bad-row") {
			db.exec("CREATE TABLE paused_questions(question_id TEXT PRIMARY KEY REFERENCES questions(id), paused_at INTEGER NOT NULL);");
		}
		const questionIds = new Set((options.attempts ?? []).map((attempt) => attempt.questionId ?? `q_${attempt.id}`));
		for (const paused of options.pausedQuestions ?? []) questionIds.add(paused.questionId);
		if (pausedTable === "bad-row") questionIds.add("q_paused");
		const insertQuestion = db.prepare("INSERT OR IGNORE INTO questions(id,topic_id,body) VALUES (?,?,?)");
		for (const questionId of questionIds) insertQuestion.run(questionId, "fixture-topic", "{}");
		const insert = db.prepare("INSERT INTO attempts(id,topic_id,question_id,at,mastered,body) VALUES (?,?,?,?,?,?)");
		for (const attempt of options.attempts ?? []) {
			const questionId = attempt.questionId ?? `q_${attempt.id}`;
			const body = {
				id: attempt.id,
				topicId: attempt.topicId,
				questionId,
				at: attempt.at,
				choice: 1,
				answer: 0,
				correct: attempt.correct ?? true,
				assistance: attempt.assistance ?? "none",
				kind: attempt.kind ?? "review",
				explanation: attempt.secret ?? "SECRET_EXPLANATION",
				reasoning: attempt.secret ?? "SECRET_REASONING",
			};
			insert.run(attempt.id, attempt.topicId, questionId, attempt.at, attempt.mastered ? 1 : 0, JSON.stringify(body));
		}
		if (pausedTable === "real") {
			const insertPaused = db.prepare("INSERT INTO paused_questions(question_id,paused_at) VALUES (?,?)");
			for (const paused of options.pausedQuestions ?? []) insertPaused.run(paused.questionId, paused.pausedAt ?? INSIDE_DEC27);
		} else if (pausedTable === "bad-row") {
			db.prepare("INSERT INTO paused_questions(question_id,paused_at) VALUES (?,?)").run("q_paused", "not-a-timestamp");
		}
	} finally {
		db.close();
	}
	return file;
}

function createChatsDir(dataDir: string): string {
	const dir = path.join(dataDir, "chats");
	fs.mkdirSync(dir, { recursive: true });
	return dir;
}

function writeChat(dataDir: string, id: string, record: Record<string, unknown>): string {
	createChatsDir(dataDir);
	const file = path.join(dataDir, "chats", `${id}.json`);
	fs.writeFileSync(file, JSON.stringify({
		id,
		title: `SECRET_COURSE_${id}`,
		createdAt: "2026-12-19T00:00:00.000Z",
		updatedAt: "2026-12-28T00:00:00.000Z",
		version: 2,
		messages: [],
		...record,
	}, null, 2));
	return file;
}

function learnerMessage(timestamp: number, id = `m_${timestamp}`, text = "SECRET_CHAT_TEXT") {
	return { id, role: "user", content: [{ type: "text", text }], timestamp };
}

function assistantMessage(timestamp: number, id = `a_${timestamp}`) {
	return {
		id,
		role: "assistant",
		content: [{ type: "text", text: "SECRET_ASSISTANT_TEXT" }],
		timestamp,
		api: "test",
		provider: "test",
		model: "test",
		usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "stop",
	};
}

function treeSnapshot(root: string): Record<string, { hash: string; mtimeMs: number }> {
	const out: Record<string, { hash: string; mtimeMs: number }> = {};
	const walk = (dir: string, prefix: string): void => {
		for (const name of fs.readdirSync(dir).sort()) {
			const abs = path.join(dir, name);
			const rel = prefix ? `${prefix}/${name}` : name;
			const stat = fs.lstatSync(abs);
			if (stat.isSymbolicLink()) throw new Error(`unexpected symlink in fixture: ${rel}`);
			if (stat.isDirectory()) walk(abs, rel);
			else if (stat.isFile()) {
				out[rel] = { hash: createHash("sha256").update(fs.readFileSync(abs)).digest("hex"), mtimeMs: stat.mtimeMs };
			}
		}
	};
	walk(root, "");
	return out;
}

describe("learning-outcomes CLI 契约与缺失语义", () => {
	it("--help 不读数据；非法参数、路径穿越被拒绝", () => {
		const help = run(["--help"]);
		assert.equal(help.status, 0);
		assert.match(help.stdout, /--data/);
		assert.match(help.stdout, /--time-zone/);
		assert.match(help.stdout, /--as-of/);
		assert.match(help.stdout, /read-only/i);

		failed(run(["--unknown"]), /Unknown option/);
		failed(run(["--data"]), /requires a value/);
		failed(run(["--data", "../outside"]), /path traversal/);
		failed(run(["--data", "a", "--data", "b"]), /Duplicate option/);
		failed(run(["--time-zone", "Mars/Olympus"]), /Invalid time zone/);
		failed(run(["--as-of", "not-a-timestamp"]), /Invalid --as-of/);
		failed(run(["extra"]), /Unexpected positional argument/);
	});

	it("无数据与空档案区分：缺失输出 null/status，可读空档案输出真实 0 与空分母", (t) => {
		const missing = path.join(tempDir(), "does-not-exist");
		const missingReport = okJson(["--data", missing, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(missingReport.format, "huoran-learning-outcomes");
		assert.equal(missingReport.version, 1);
		assert.equal(missingReport.asOf, AS_OF);
		assert.equal(missingReport.timeZone, TZ);
		assert.deepEqual(missingReport.window.dateKeys, [
			"2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28",
		]);
		assert.equal(missingReport.sources.data.status, "missing");
		assert.equal(missingReport.sources.learning.status, "missing");
		assert.equal(missingReport.sources.chats.status, "missing");
		assert.equal(missingReport.metrics.firstMasteriesLast7Days.count, null);
		assert.equal(missingReport.metrics.firstMasteriesLast7Days.status, "missing");
		assert.equal(missingReport.metrics.delayedReview.allTime.total, null);
		assert.equal(missingReport.metrics.delayedReview.allTime.accuracy, null);
		assert.equal(missingReport.metrics.d7Return.flag, null);
		assert.equal(missingReport.metrics.d7Return.status, "no_cohort");
		assert.equal(missingReport.metrics.weeklyModelCost.amount, null);
		assert.equal(missingReport.metrics.weeklyModelCost.status, "missing");
		assert.equal(missingReport.metrics.weeklyModelCost.currency, "USD");
		assert.equal(missingReport.metrics.costPerNewMastery.amount, null);
		assert.equal(missingReport.metrics.firstOpenToFirstLesson.value, null);
		assert.equal(missingReport.metrics.firstOpenToFirstLesson.status, "unsupported");
		assert.equal(missingReport.metrics.completionRate.value, null);
		assert.equal(missingReport.metrics.completionRate.status, "unsupported");
		assert.equal(fs.existsSync(missing), false, "只读 CLI 不得创建缺失的数据目录");

		const emptyDir = tempDir();
		const emptyRoot = okJson(["--data", emptyDir, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(emptyRoot.sources.data.status, "ok");
		assert.equal(emptyRoot.metrics.firstMasteriesLast7Days.count, null);
		assert.equal(fs.readdirSync(emptyDir).length, 0, "无数据时也不得落盘任何文件");

		createLearningDb(emptyDir, { attempts: [] });
		createChatsDir(emptyDir);
		const emptyArchive = okJson(["--data", emptyDir, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(emptyArchive.sources.learning.status, "ok");
		assert.equal(emptyArchive.sources.chats.status, "ok");
		assert.equal(emptyArchive.metrics.firstMasteriesLast7Days.count, 0);
		assert.deepEqual(emptyArchive.metrics.delayedReview.allTime, { correct: 0, total: 0, accuracy: null, zeroDenominator: true });
		assert.equal(emptyArchive.metrics.d7Return.flag, null);
		assert.equal(emptyArchive.metrics.d7Return.status, "no_cohort");
		assert.equal(emptyArchive.metrics.weeklyModelCost.amount, 0);
		assert.equal(emptyArchive.metrics.weeklyModelCost.status, "complete");
		assert.equal(emptyArchive.metrics.weeklyModelCost.complete, true);
		assert.equal(emptyArchive.metrics.costPerNewMastery.amount, null);
		assert.equal(emptyArchive.metrics.costPerNewMastery.reason, "zero_denominator");
		assert.equal(emptyArchive.metrics.costPerNewMastery.denominatorMasteredTopics, 0);

		// 空文件（非 SQLite 内容）不是可读空档案：明确报故障而不是 0。
		const brokenDir = tempDir();
		const brokenFile = createLearningDb(brokenDir, { noSchema: true });
		fs.writeFileSync(brokenFile, "not a sqlite database");
		const broken = okJson(["--data", brokenDir, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(broken.sources.learning.status, "corrupt");
		assert.equal(broken.metrics.firstMasteriesLast7Days.count, null);
		assert.ok(broken.sources.learning.issueCodes.includes("sqlite_read_failed") || broken.sources.learning.issueCodes.includes("sqlite_open_failed"));
	});
});

describe("学习效果指标口径", () => {
	it("最近七个本地自然日首次掌握、延迟复习（全时/窗口）与北京时间跨日边界", () => {
		const data = tempDir();
		createLearningDb(data, {
			attempts: [
				// 首次掌握落在北京 12-22 23:30（UTC 仍是 12-22 15:30），应计入。
				{ id: "a1", topicId: "master-inside", at: INSIDE_LATE_UTC, mastered: true },
				// 提示下答对不构成独立掌握，即使 mastered 列/记录异常也不计入。
				{ id: "a2", topicId: "master-hint", at: INSIDE_DEC23, mastered: true, assistance: "hint" },
				// 首个掌握在窗口外，之后窗口内再次掌握不算“首次”。
				{ id: "a3", topicId: "master-remaster", at: OUTSIDE_BEFORE, mastered: true },
				{ id: "a4", topicId: "master-remaster", at: INSIDE_DEC27, mastered: true },
				// 窗口外首次掌握不计入本周。
				{ id: "a5", topicId: "master-outside", at: OUTSIDE_BEFORE, mastered: true },
				// as-of 之后的同本地自然日事件也不计入。
				{ id: "a6", topicId: "master-future", at: AFTER_AS_OF, mastered: true },
				// 独立延迟复习：窗口内对/错、窗口外对；提示复习与普通练习不计分母。
				{ id: "r1", topicId: "review", at: INSIDE_DEC23, correct: true },
				{ id: "r2", topicId: "review", at: INSIDE_DEC27, correct: false },
				{ id: "r3", topicId: "review", at: OUTSIDE_BEFORE, correct: true },
				{ id: "r4", topicId: "review", at: INSIDE_DEC23, correct: true, assistance: "hint" },
				{ id: "r5", topicId: "review", at: INSIDE_DEC23, correct: true, kind: "practice" },
			],
		});
		createChatsDir(data);
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(report.sources.learning.status, "ok");
		assert.equal(report.sources.learning.schemaVersion, 5);
		assert.equal(report.sources.learning.attemptsRead, 11);
		assert.equal(report.metrics.firstMasteriesLast7Days.count, 1);
		assert.equal(report.metrics.firstMasteriesLast7Days.status, "ok");
		// 独立掌握作答本身也是延迟复习：窗口内 3/4，全时 6/7；失败与历史复习保留在分母。
		assert.equal(report.metrics.delayedReview.allTime.correct, 6);
		assert.equal(report.metrics.delayedReview.allTime.total, 7);
		assert.equal(report.metrics.delayedReview.allTime.accuracy, 0.857142857143);
		assert.equal(report.metrics.delayedReview.allTime.zeroDenominator, false);
		assert.equal(report.metrics.delayedReview.last7Days.correct, 3);
		assert.equal(report.metrics.delayedReview.last7Days.total, 4);
		assert.equal(report.metrics.delayedReview.last7Days.accuracy, 0.75);
		assert.equal(report.metrics.delayedReview.last7Days.zeroDenominator, false);
		assert.doesNotMatch(JSON.stringify(report), /SECRET_EXPLANATION|SECRET_REASONING|master-inside/);
	});

	it("历史版本 v1 可读，未来版本/坏行不伪造结果", () => {
		const old = tempDir();
		createLearningDb(old, {
			version: 1,
			attempts: [{ id: "old1", topicId: "topic-old", at: INSIDE_DEC27, mastered: true }],
		});
		createChatsDir(old);
		const oldReport = okJson(["--data", old, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(oldReport.sources.learning.status, "ok");
		assert.equal(oldReport.sources.learning.schemaVersion, 1);
		assert.equal(oldReport.metrics.firstMasteriesLast7Days.count, 1);

		const legacyV4 = tempDir();
		createLearningDb(legacyV4, {
			version: 4,
			attempts: [{ id: "v4", topicId: "topic-v4", at: INSIDE_DEC27, mastered: true }],
		});
		createChatsDir(legacyV4);
		const legacyV4Report = okJson(["--data", legacyV4, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(legacyV4Report.sources.learning.status, "ok");
		assert.equal(legacyV4Report.sources.learning.schemaVersion, 4);
		assert.equal(legacyV4Report.metrics.firstMasteriesLast7Days.count, 1);

		const future = tempDir();
		createLearningDb(future, {
			version: 8,
			attempts: [{ id: "future1", topicId: "topic-future", at: INSIDE_DEC27, mastered: true }],
		});
		createChatsDir(future);
		const futureReport = okJson(["--data", future, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(futureReport.sources.learning.status, "unsupported-version");
		assert.equal(futureReport.sources.learning.schemaVersion, 8);
		assert.equal(futureReport.metrics.firstMasteriesLast7Days.count, null);
		assert.equal(futureReport.metrics.delayedReview.allTime.total, null);
		assert.equal(futureReport.metrics.d7Return.flag, null);
		assert.equal(futureReport.metrics.d7Return.status, "incomplete");
		assert.equal(futureReport.metrics.weeklyModelCost.amount, 0);

		const partial = tempDir();
		const file = createLearningDb(partial, {
			attempts: [{ id: "ok1", topicId: "topic-ok", at: INSIDE_DEC27, mastered: true }],
		});
		const db = new DatabaseSync(file);
		db.prepare("INSERT INTO attempts(id,topic_id,question_id,at,mastered,body) VALUES (?,?,?,?,?,?)")
			.run("bad1", "topic-bad", "q_bad", INSIDE_DEC27, 0, "{broken json");
		db.close();
		const partialReport = okJson(["--data", partial, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(partialReport.sources.learning.status, "partial");
		assert.equal(partialReport.sources.learning.invalidAttempts, 1);
		assert.equal(partialReport.metrics.firstMasteriesLast7Days.count, 1);
		assert.equal(partialReport.metrics.firstMasteriesLast7Days.status, "partial");
		assert.equal(partialReport.metrics.delayedReview.status, "partial");
		assert.ok(partialReport.sources.learning.issueCodes.includes("invalid_attempt_rows"));
	});
});

describe("v6 暂停题排除与真实 schema 兼容", () => {
	it("单题暂停排除掌握、延迟复习与掌握成本分母，保留首日/七日回访；恢复后证据回归", () => {
		const data = tempDir();
		const file = createLearningDb(data, {
			version: 6,
			pausedQuestions: [{ questionId: "q_paused", pausedAt: INSIDE_DEC27 }],
			attempts: [
				{ id: "p-first", topicId: "paused-topic", questionId: "q_paused", at: FIRST_ACTIVE, correct: false, kind: "practice" },
				{ id: "p-return", topicId: "paused-topic", questionId: "q_paused", at: TARGET_RETURN, mastered: true, correct: true, kind: "review" },
				{ id: "e-master", topicId: "enabled-topic", questionId: "q_enabled", at: INSIDE_DEC27, mastered: true, correct: true, kind: "review" },
			],
		});
		writeChat(data, "cost", {
			turns: [{ id: "turn-cost", messageId: "m", at: "2026-12-27T00:10:00.000Z", model: PRICED_MODEL, steps: [pricedStep()] }],
		});
		const paused = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(paused.sources.learning.status, "ok");
		assert.equal(paused.sources.learning.schemaVersion, 6);
		assert.equal(paused.sources.learning.attemptsRead, 3);
		assert.equal(paused.sources.learning.validAttempts, 3);
		assert.equal(paused.sources.learning.pausedQuestions, 1);
		assert.equal(paused.sources.learning.pausedExcludedAttempts, 2);
		assert.equal(paused.sources.learning.usableAttempts, 1);
		assert.equal(paused.metrics.firstMasteriesLast7Days.count, 1);
		assert.equal(paused.metrics.delayedReview.allTime.correct, 1);
		assert.equal(paused.metrics.delayedReview.allTime.total, 1);
		assert.equal(paused.metrics.delayedReview.last7Days.correct, 1);
		assert.equal(paused.metrics.delayedReview.last7Days.total, 1);
		// 暂停题的作答仍是当时真实活动：首日 12-20，目标日 12-27 回访仍成立。
		assert.equal(paused.metrics.d7Return.status, "ok");
		assert.equal(paused.metrics.d7Return.mature, true);
		assert.equal(paused.metrics.d7Return.firstActiveDay, "2026-12-20");
		assert.equal(paused.metrics.d7Return.targetDay, "2026-12-27");
		assert.equal(paused.metrics.d7Return.flag, true);
		// 成本分母只剩未暂停题目的 1 个新掌握知识点。
		assert.equal(paused.metrics.weeklyModelCost.amount, 1);
		assert.equal(paused.metrics.costPerNewMastery.denominatorMasteredTopics, 1);
		assert.equal(paused.metrics.costPerNewMastery.amount, 1);
		assert.match(paused.metrics.firstMasteriesLast7Days.definition, /paused/i);
		assert.match(paused.metrics.delayedReview.definition, /paused/i);
		assert.match(paused.metrics.d7Return.definition, /paused/i);
		assert.match(paused.metrics.costPerNewMastery.definition, /paused/i);

		const db = new DatabaseSync(file);
		db.exec("DELETE FROM paused_questions;");
		db.close();
		const resumed = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(resumed.sources.learning.status, "ok");
		assert.equal(resumed.sources.learning.pausedQuestions, 0);
		assert.equal(resumed.sources.learning.pausedExcludedAttempts, 0);
		assert.equal(resumed.sources.learning.usableAttempts, 3);
		assert.equal(resumed.metrics.firstMasteriesLast7Days.count, 2);
		assert.equal(resumed.metrics.delayedReview.allTime.correct, 2);
		assert.equal(resumed.metrics.delayedReview.allTime.total, 2);
		assert.equal(resumed.metrics.delayedReview.last7Days.correct, 2);
		assert.equal(resumed.metrics.delayedReview.last7Days.total, 2);
		assert.equal(resumed.metrics.costPerNewMastery.denominatorMasteredTopics, 2);
		assert.equal(resumed.metrics.costPerNewMastery.amount, 0.5);
	});

	it("全部题目暂停时掌握与延迟复习为空、成本分母为 0，但活动与七日回访仍保留", () => {
		const data = tempDir();
		createLearningDb(data, {
			version: 6,
			pausedQuestions: [
				{ questionId: "q_paused_1", pausedAt: 0 },
				{ questionId: "q_paused_2", pausedAt: INSIDE_DEC27 },
			],
			attempts: [
				{ id: "a1", topicId: "all-paused", questionId: "q_paused_1", at: FIRST_ACTIVE, mastered: false, correct: false, kind: "practice" },
				{ id: "a2", topicId: "all-paused", questionId: "q_paused_1", at: TARGET_RETURN, mastered: true, correct: true, kind: "review" },
				{ id: "a3", topicId: "other", questionId: "q_paused_2", at: INSIDE_DEC27, mastered: true, correct: true, kind: "review" },
			],
		});
		createChatsDir(data);
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(report.sources.learning.status, "ok");
		assert.equal(report.sources.learning.schemaVersion, 6);
		assert.equal(report.sources.learning.pausedQuestions, 2);
		assert.equal(report.sources.learning.pausedExcludedAttempts, 3);
		assert.equal(report.sources.learning.usableAttempts, 0);
		assert.equal(report.metrics.firstMasteriesLast7Days.count, 0);
		assert.equal(report.metrics.firstMasteriesLast7Days.status, "ok");
		assert.equal(report.metrics.delayedReview.allTime.correct, 0);
		assert.equal(report.metrics.delayedReview.allTime.total, 0);
		assert.equal(report.metrics.delayedReview.allTime.accuracy, null);
		assert.equal(report.metrics.delayedReview.allTime.zeroDenominator, true);
		assert.equal(report.metrics.delayedReview.last7Days.total, 0);
		assert.equal(report.metrics.delayedReview.last7Days.zeroDenominator, true);
		assert.equal(report.metrics.d7Return.status, "ok");
		assert.equal(report.metrics.d7Return.firstActiveDay, "2026-12-20");
		assert.equal(report.metrics.d7Return.flag, true);
		assert.equal(report.metrics.costPerNewMastery.denominatorMasteredTopics, 0);
		assert.equal(report.metrics.costPerNewMastery.reason, "zero_denominator");
		assert.equal(report.metrics.costPerNewMastery.amount, null);
	});

	it("v5 无暂停表仍可读；升级到真实 v6 结构后空表不改变结果，写入暂停记录才排除", () => {
		const data = tempDir();
		const file = createLearningDb(data, {
			version: 5,
			attempts: [
				{ id: "v5-first", topicId: "topic-a", questionId: "q_a", at: FIRST_ACTIVE, correct: false, kind: "practice" },
				{ id: "v5-master", topicId: "topic-a", questionId: "q_a", at: TARGET_RETURN, mastered: true, correct: true, kind: "review" },
				{ id: "v5-other", topicId: "topic-b", questionId: "q_b", at: INSIDE_DEC27, mastered: true, correct: true, kind: "review" },
			],
		});
		createChatsDir(data);
		const v5 = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(v5.sources.learning.status, "ok");
		assert.equal(v5.sources.learning.schemaVersion, 5);
		assert.equal(v5.sources.learning.pausedQuestions, 0);
		assert.equal(v5.sources.learning.pausedExcludedAttempts, 0);
		assert.equal(v5.sources.learning.usableAttempts, 3);
		assert.equal(v5.metrics.firstMasteriesLast7Days.count, 2);
		assert.equal(v5.metrics.delayedReview.allTime.total, 2);

		const migrate = new DatabaseSync(file);
		migrate.exec(`CREATE TABLE paused_questions(question_id TEXT PRIMARY KEY REFERENCES questions(id), paused_at INTEGER NOT NULL);
			PRAGMA user_version=6;`);
		migrate.close();
		const migrated = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(migrated.sources.learning.status, "ok");
		assert.equal(migrated.sources.learning.schemaVersion, 6);
		assert.equal(migrated.sources.learning.pausedQuestions, 0);
		assert.equal(migrated.sources.learning.pausedExcludedAttempts, 0);
		assert.equal(migrated.sources.learning.usableAttempts, 3);
		assert.equal(migrated.metrics.firstMasteriesLast7Days.count, 2);
		assert.equal(migrated.metrics.delayedReview.allTime.total, 2);

		const pause = new DatabaseSync(file);
		pause.prepare("INSERT INTO paused_questions(question_id,paused_at) VALUES (?,?)").run("q_a", INSIDE_DEC27);
		pause.close();
		const paused = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(paused.sources.learning.status, "ok");
		assert.equal(paused.sources.learning.schemaVersion, 6);
		assert.equal(paused.sources.learning.pausedQuestions, 1);
		assert.equal(paused.sources.learning.pausedExcludedAttempts, 2);
		assert.equal(paused.sources.learning.usableAttempts, 1);
		assert.equal(paused.metrics.firstMasteriesLast7Days.count, 1);
		assert.equal(paused.metrics.delayedReview.allTime.total, 1);
		assert.equal(paused.metrics.d7Return.flag, true);
	});

	it("v6 缺暂停表、坏表或坏行都失败关闭而不是误报；未知 v8 仍拒绝", () => {
		for (const [pausedTable, issueCode] of [
			["missing", "missing_paused_questions_table"],
			["missing-columns", "invalid_paused_questions_table"],
			["wrong-types", "invalid_paused_questions_table"],
			["bad-row", "invalid_paused_questions_rows"],
		] as const) {
			const data = tempDir();
			createLearningDb(data, {
				version: 6,
				pausedTable,
				attempts: [
					{ id: "m1", topicId: "topic-m", questionId: "q_m", at: INSIDE_DEC27, mastered: true },
					{ id: "r1", topicId: "topic-m", questionId: "q_m", at: TARGET_RETURN, mastered: true },
				],
			});
			createChatsDir(data);
			const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
			assert.equal(report.sources.learning.status, "corrupt", pausedTable);
			assert.equal(report.sources.learning.schemaVersion, 6);
			assert.ok(report.sources.learning.issueCodes.includes(issueCode), `${pausedTable}: ${report.sources.learning.issueCodes}`);
			assert.equal(report.metrics.firstMasteriesLast7Days.count, null);
			assert.equal(report.metrics.delayedReview.allTime.total, null);
			assert.equal(report.metrics.d7Return.flag, null);
			assert.equal(report.metrics.d7Return.status, "incomplete");
			assert.equal(report.metrics.costPerNewMastery.amount, null);
		}
	});
});

describe("v7 question_evidence 与暂停题兼容", () => {
	it("v7 档案可读，question_evidence 不改变暂停排除与 v6 指标口径", () => {
		const attempts: AttemptFixture[] = [
			{ id: "p-first", topicId: "paused-topic", questionId: "q_paused", at: FIRST_ACTIVE, correct: false, kind: "practice" },
			{ id: "p-return", topicId: "paused-topic", questionId: "q_paused", at: TARGET_RETURN, mastered: true, correct: true, kind: "review" },
			{ id: "e-master", topicId: "enabled-topic", questionId: "q_enabled", at: INSIDE_DEC27, mastered: true, correct: true, kind: "review" },
		];
		const makeData = (version: 6 | 7) => {
			const data = tempDir();
			const file = createLearningDb(data, {
				version,
				pausedQuestions: [{ questionId: "q_paused", pausedAt: INSIDE_DEC27 }],
				attempts,
			});
			if (version === 7) {
				const db = new DatabaseSync(file);
				db.prepare("INSERT INTO question_evidence(question_id,topic_id,digest) VALUES (?,?,?)")
					.run("q_enabled", "enabled-topic", "a".repeat(64));
				db.close();
			}
			writeChat(data, "cost", {
				turns: [{ id: "turn-cost", messageId: "m", at: "2026-12-27T00:10:00.000Z", model: PRICED_MODEL, steps: [pricedStep()] }],
			});
			return okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		};
		const v6 = makeData(6);
		const v7 = makeData(7);
		assert.equal(v7.sources.learning.status, "ok");
		assert.equal(v7.sources.learning.schemaVersion, 7);
		assert.equal(v7.sources.learning.pausedQuestions, 1);
		assert.equal(v7.sources.learning.pausedExcludedAttempts, 2);
		assert.equal(v7.sources.learning.usableAttempts, 1);
		assert.equal(v7.metrics.firstMasteriesLast7Days.count, 1);
		assert.equal(v7.metrics.delayedReview.allTime.total, 1);
		assert.equal(v7.metrics.d7Return.flag, true);
		assert.equal(v7.metrics.costPerNewMastery.amount, 1);
		const { schemaVersion: v6Version, ...v6Learning } = v6.sources.learning;
		const { schemaVersion: v7Version, ...v7Learning } = v7.sources.learning;
		assert.equal(v6Version, 6);
		assert.equal(v7Version, 7);
		assert.deepEqual(v7Learning, v6Learning, "v7 仅新增内部索引，不改变旧版学习来源聚合口径");
		assert.deepEqual(v7.metrics, v6.metrics, "v7 与 v6 指标口径保持完全一致");
	});

	it("v7 缺暂停表、坏表或坏行仍失败关闭；未知 v8 拒绝且数据目录不变", () => {
		for (const [pausedTable, issueCode] of [
			["missing", "missing_paused_questions_table"],
			["missing-columns", "invalid_paused_questions_table"],
			["wrong-types", "invalid_paused_questions_table"],
			["bad-row", "invalid_paused_questions_rows"],
		] as const) {
			const data = tempDir();
			createLearningDb(data, {
				version: 7,
				pausedTable,
				attempts: [
					{ id: "m1", topicId: "topic-m", questionId: "q_m", at: INSIDE_DEC27, mastered: true },
					{ id: "r1", topicId: "topic-m", questionId: "q_m", at: TARGET_RETURN, mastered: true },
				],
			});
			createChatsDir(data);
			const before = treeSnapshot(data);
			const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
			assert.equal(report.sources.learning.status, "corrupt", pausedTable);
			assert.equal(report.sources.learning.schemaVersion, 7);
			assert.ok(report.sources.learning.issueCodes.includes(issueCode), `${pausedTable}: ${report.sources.learning.issueCodes}`);
			assert.equal(report.metrics.firstMasteriesLast7Days.count, null);
			assert.equal(report.metrics.delayedReview.allTime.total, null);
			assert.equal(report.metrics.d7Return.flag, null);
			assert.equal(report.metrics.d7Return.status, "incomplete");
			assert.equal(report.metrics.costPerNewMastery.amount, null);
			assert.deepEqual(treeSnapshot(data), before, "失败关闭不得改写数据");
		}

		const future = tempDir();
		const futureFile = createLearningDb(future, {
			version: 8,
			attempts: [{ id: "future-v8", topicId: "topic-future", at: INSIDE_DEC27, mastered: true }],
		});
		createChatsDir(future);
		const beforeBytes = fs.readFileSync(futureFile);
		const beforeTree = treeSnapshot(future);
		const futureReport = okJson(["--data", future, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(futureReport.sources.learning.status, "unsupported-version");
		assert.equal(futureReport.sources.learning.schemaVersion, 8);
		assert.equal(futureReport.metrics.firstMasteriesLast7Days.count, null);
		assert.equal(futureReport.metrics.delayedReview.allTime.total, null);
		assert.equal(futureReport.metrics.costPerNewMastery.amount, null);
		assert.deepEqual(fs.readFileSync(futureFile), beforeBytes, "未知未来版本不得改写档案");
		assert.deepEqual(treeSnapshot(future), beforeTree);
	});
});

describe("D7 单用户回访与真实活跃口径", () => {
	it("只认真实学习者消息/作答；模型自动消息、marker 与提示不算活跃", () => {
		const data = tempDir();
		writeChat(data, "chat-main", {
			messages: [
				assistantMessage(FIRST_ACTIVE - 10_000),
				{ id: "marker", role: "custom", customType: "practice-thinking", display: true, content: "SECRET", timestamp: FIRST_ACTIVE - 9000 },
				{ id: "fake-user", role: "user", content: "SECRET", customType: "marker", display: true, timestamp: FIRST_ACTIVE - 8000 },
				{ id: "tool", role: "user", content: [{ type: "text", text: "SECRET" }], toolCallId: "call", timestamp: FIRST_ACTIVE - 7000 },
				{ id: "empty", role: "user", content: "   ", timestamp: FIRST_ACTIVE - 6000 },
				learnerMessage(FIRST_ACTIVE, "u-first"),
				learnerMessage(TARGET_RETURN, "u-return"),
			],
		});
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(report.metrics.d7Return.flag, true);
		assert.equal(report.metrics.d7Return.mature, true);
		assert.equal(report.metrics.d7Return.status, "ok");
		assert.equal(report.metrics.d7Return.cohort, "single_user");
		assert.equal(report.metrics.d7Return.firstActiveDay, "2026-12-20");
		assert.equal(report.metrics.d7Return.targetDay, "2026-12-27");
		assert.equal(report.sources.chats.learnerMessages, 2);

		// 只有模型消息/marker 时没有真实活跃，不能形成 cohort。
		const bots = tempDir();
		writeChat(bots, "chat-bots", {
			messages: [
				assistantMessage(FIRST_ACTIVE),
				{ id: "marker", role: "custom", customType: "practice-thinking", display: true, content: "SECRET", timestamp: TARGET_RETURN },
				{ id: "tool", role: "toolResult", toolCallId: "call", toolName: "quiz", content: [{ type: "text", text: "SECRET" }], timestamp: TARGET_RETURN },
			],
		});
		const botsReport = okJson(["--data", bots, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(botsReport.metrics.d7Return.flag, null);
		assert.equal(botsReport.metrics.d7Return.status, "no_cohort");
	});

	it("目标日未结束窗口未成熟返回 null；成熟后回访与未回访分别为 true/false", () => {
		const data = tempDir();
		createLearningDb(data, {
			attempts: [
				// 北京 12-20 00:30 首次真实作答；北京 12-27 00:30 目标日回访。
				{ id: "act1", topicId: "t1", at: FIRST_ACTIVE, correct: false, kind: "practice" },
				{ id: "act2", topicId: "t1", at: TARGET_RETURN, correct: true, kind: "review" },
			],
		});
		const immature = okJson(["--data", data, "--time-zone", TZ, "--as-of", "2026-12-27T04:00:00.000Z"]);
		assert.equal(immature.metrics.d7Return.flag, null);
		assert.equal(immature.metrics.d7Return.mature, false);
		assert.equal(immature.metrics.d7Return.status, "immature");
		assert.equal(immature.metrics.d7Return.targetDay, "2026-12-27");

		const matured = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(matured.metrics.d7Return.flag, true);
		assert.equal(matured.metrics.d7Return.mature, true);

		const noReturn = tempDir();
		createLearningDb(noReturn, {
			attempts: [{ id: "only-first", topicId: "t1", at: FIRST_ACTIVE, correct: false, kind: "practice" }],
		});
		const noReturnReport = okJson(["--data", noReturn, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(noReturnReport.metrics.d7Return.flag, false);
		assert.equal(noReturnReport.metrics.d7Return.mature, true);
		assert.equal(noReturnReport.metrics.d7Return.status, "ok");
	});

	it("学习档案与聊天记录可独立提供活跃证据，不要求两边同时存在", () => {
		const chatOnly = tempDir();
		writeChat(chatOnly, "chat-only", {
			messages: [learnerMessage(FIRST_ACTIVE), learnerMessage(TARGET_RETURN)],
		});
		const chatReport = okJson(["--data", chatOnly, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(chatReport.metrics.d7Return.flag, true);
		assert.equal(chatReport.sources.learning.status, "missing");

		const learningOnly = tempDir();
		createLearningDb(learningOnly, {
			attempts: [
				{ id: "l1", topicId: "t1", at: FIRST_ACTIVE, correct: false, kind: "practice" },
				{ id: "l2", topicId: "t1", at: TARGET_RETURN, correct: true, kind: "review" },
			],
		});
		const learningReport = okJson(["--data", learningOnly, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(learningReport.metrics.d7Return.flag, true);
		assert.equal(learningReport.sources.chats.status, "missing");
	});
});

describe("模型花费与每个新掌握知识点花费", () => {
	it("按当地时间窗口汇总可靠 usage，去重幂等，排除订阅并在未知时间/窗口外单独计数", () => {
		const data = tempDir();
		createLearningDb(data, {
			attempts: [
				{ id: "m1", topicId: "master-1", at: INSIDE_DEC23, mastered: true },
				{ id: "m2", topicId: "master-2", at: INSIDE_DEC27, mastered: true },
			],
		});
		writeChat(data, "cost", {
			messages: [learnerMessage(INSIDE_DEC23)],
			turns: [
				{ id: "turn-priced", messageId: "msg1", at: "2026-12-27T00:10:00.000Z", model: PRICED_MODEL, steps: [pricedStep()] },
				{ id: "turn-priced", messageId: "msg1", at: "2026-12-27T00:10:00.000Z", model: PRICED_MODEL, steps: [pricedStep()] },
				{ id: "turn-outside", messageId: "msg2", at: new Date(OUTSIDE_BEFORE).toISOString(), model: PRICED_MODEL, steps: [pricedStep()] },
				{ id: "turn-after", messageId: "msg3", at: new Date(AFTER_AS_OF).toISOString(), model: PRICED_MODEL, steps: [pricedStep()] },
				{ id: "turn-sub", messageId: "msg4", at: "2026-12-27T01:00:00.000Z", model: "chatgpt:fixture", steps: [pricedStep()] },
			],
			extractions: [
				{
					startedAt: INSIDE_DEC27,
					at: "2026-12-27T02:00:00.000Z",
					durationMs: 1000,
					stages: {
						extractor: { model: PRICED_MODEL, steps: [pricedStep()] },
						auditor: { model: PRICED_MODEL, steps: [] },
					},
				},
				{
					startedAt: INSIDE_DEC27,
					at: "2026-12-27T02:00:00.000Z",
					durationMs: 1000,
					stages: {
						extractor: { model: PRICED_MODEL, steps: [pricedStep()] },
						auditor: { model: PRICED_MODEL, steps: [] },
					},
				},
			],
		});
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(report.metrics.firstMasteriesLast7Days.count, 2);
		assert.equal(report.metrics.weeklyModelCost.currency, "USD");
		assert.equal(report.metrics.weeklyModelCost.amount, 2);
		assert.equal(report.metrics.weeklyModelCost.status, "complete");
		assert.equal(report.metrics.weeklyModelCost.complete, true);
		assert.equal(report.metrics.weeklyModelCost.usage.inWindowEntries, 3);
		assert.equal(report.metrics.weeklyModelCost.usage.pricedEntries, 2);
		assert.equal(report.metrics.weeklyModelCost.usage.unpricedEntries, 0);
		assert.equal(report.metrics.weeklyModelCost.usage.subscriptionEntries, 1);
		assert.equal(report.metrics.weeklyModelCost.usage.outsideWindowEntries, 2);
		assert.equal(report.metrics.weeklyModelCost.usage.missingTimeEntries, 0);
		assert.equal(report.metrics.weeklyModelCost.usage.duplicatesSkipped, 2);
		assert.equal(report.metrics.costPerNewMastery.amount, 1);
		assert.equal(report.metrics.costPerNewMastery.complete, true);
		assert.equal(report.metrics.costPerNewMastery.denominatorMasteredTopics, 2);
		assert.equal(report.metrics.costPerNewMastery.numeratorUsd, 2);
	});

	it("无报价/缺字段/缺时间不伪装成 0，混合时为 partial；有分母才计算单掌握成本", () => {
		const unpricedDir = tempDir();
		createLearningDb(unpricedDir, { attempts: [{ id: "m1", topicId: "t1", at: INSIDE_DEC27, mastered: true }] });
		writeChat(unpricedDir, "unpriced", {
			turns: [{ id: "u1", messageId: "m", at: "2026-12-27T00:10:00.000Z", model: "missing:model", steps: [pricedStep()] }],
		});
		const unpriced = okJson(["--data", unpricedDir, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(unpriced.metrics.weeklyModelCost.amount, null);
		assert.equal(unpriced.metrics.weeklyModelCost.status, "unavailable");
		assert.equal(unpriced.metrics.weeklyModelCost.reason, "no_priced_usage");
		assert.equal(unpriced.metrics.weeklyModelCost.usage.unpricedEntries, 1);
		assert.equal(unpriced.metrics.weeklyModelCost.usage.unpricedReasons.unknownModel, 1);
		assert.equal(unpriced.metrics.costPerNewMastery.amount, null);
		assert.equal(unpriced.metrics.costPerNewMastery.reason, "no_priced_usage");

		const missingTokensDir = tempDir();
		createLearningDb(missingTokensDir, { attempts: [] });
		writeChat(missingTokensDir, "missing-tokens", {
			turns: [{ id: "u1", messageId: "m", at: "2026-12-27T00:10:00.000Z", model: PRICED_MODEL, steps: [{ inputTokens: 100 }] }],
		});
		const missingTokens = okJson(["--data", missingTokensDir, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(missingTokens.metrics.weeklyModelCost.amount, null);
		assert.equal(missingTokens.metrics.weeklyModelCost.usage.unpricedReasons.missingTokens, 1);
		assert.equal(missingTokens.metrics.costPerNewMastery.reason, "zero_denominator");

		const missingTimeDir = tempDir();
		createLearningDb(missingTimeDir, { attempts: [] });
		writeChat(missingTimeDir, "missing-time", {
			turns: [{ id: "u1", messageId: "m", at: "not-iso", model: PRICED_MODEL, steps: [pricedStep()] }],
		});
		const missingTime = okJson(["--data", missingTimeDir, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(missingTime.metrics.weeklyModelCost.amount, null);
		assert.equal(missingTime.metrics.weeklyModelCost.status, "unavailable");
		assert.equal(missingTime.metrics.weeklyModelCost.reason, "usage_time_missing");
		assert.equal(missingTime.metrics.weeklyModelCost.usage.missingTimeEntries, 1);

		const mixedDir = tempDir();
		createLearningDb(mixedDir, { attempts: [{ id: "m1", topicId: "t1", at: INSIDE_DEC27, mastered: true }] });
		writeChat(mixedDir, "mixed", {
			turns: [
				{ id: "p1", messageId: "m", at: "2026-12-27T00:10:00.000Z", model: PRICED_MODEL, steps: [pricedStep()] },
				{ id: "u1", messageId: "m", at: "2026-12-27T00:20:00.000Z", model: "missing:model", steps: [pricedStep()] },
			],
		});
		const mixed = okJson(["--data", mixedDir, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(mixed.metrics.weeklyModelCost.amount, 1);
		assert.equal(mixed.metrics.weeklyModelCost.status, "partial");
		assert.equal(mixed.metrics.weeklyModelCost.complete, false);
		assert.equal(mixed.metrics.weeklyModelCost.usage.pricedEntries, 1);
		assert.equal(mixed.metrics.weeklyModelCost.usage.unpricedEntries, 1);
		assert.equal(mixed.metrics.costPerNewMastery.amount, 1);
		assert.equal(mixed.metrics.costPerNewMastery.status, "partial");
		assert.equal(mixed.metrics.costPerNewMastery.complete, false);
	});

	it("抽取阶段部分无报价仍累计可计价部分，但明确标为不完整", () => {
		const data = tempDir();
		createLearningDb(data, { attempts: [] });
		writeChat(data, "partial-extraction", {
			extractions: [{
				startedAt: INSIDE_DEC27,
				at: "2026-12-27T02:00:00.000Z",
				durationMs: 1000,
				stages: {
					extractor: { model: PRICED_MODEL, steps: [pricedStep()] },
					auditor: { model: "missing:model", steps: [pricedStep()] },
				},
			}],
		});
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(report.metrics.weeklyModelCost.amount, 1);
		assert.equal(report.metrics.weeklyModelCost.status, "partial");
		assert.equal(report.metrics.weeklyModelCost.usage.pricedEntries, 1);
		assert.equal(report.metrics.weeklyModelCost.usage.unpricedEntries, 1);
		assert.equal(report.metrics.weeklyModelCost.usage.unpricedReasons.unknownModel, 1);
	});

	it("只有订阅 usage 时 API 美元为可证实 0，并保留订阅计数", () => {
		const data = tempDir();
		createLearningDb(data, { attempts: [] });
		writeChat(data, "subscription", {
			turns: [{ id: "sub1", messageId: "m", at: "2026-12-27T00:10:00.000Z", model: "chatgpt:fixture", steps: [pricedStep()] }],
		});
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(report.metrics.weeklyModelCost.amount, 0);
		assert.equal(report.metrics.weeklyModelCost.status, "complete");
		assert.equal(report.metrics.weeklyModelCost.usage.subscriptionEntries, 1);
		assert.equal(report.metrics.weeklyModelCost.usage.unpricedEntries, 0);
	});
});

describe("历史版本、档案异常、隐私与只读边界", () => {
	it("聊天记录版本过新/损坏被隔离且不泄露内容，合法 usage 仍按 partial 报告", () => {
		const data = tempDir();
		createLearningDb(data, { attempts: [] });
		writeChat(data, "future-chat", {
			version: 3,
			title: "SECRET_FUTURE_TITLE",
			messages: [learnerMessage(FIRST_ACTIVE, "uf", "SECRET_FUTURE_CHAT")],
		});
		fs.writeFileSync(path.join(data, "chats", "broken.json"), "{ SECRET_BROKEN_JSON");
		writeChat(data, "valid-chat", {
			messages: [learnerMessage(INSIDE_DEC23)],
			turns: [{ id: "good", messageId: "m", at: "2026-12-27T00:10:00.000Z", model: PRICED_MODEL, steps: [pricedStep()] }],
		});
		fs.writeFileSync(path.join(data, "auth.json"), JSON.stringify({ ANTHROPIC_API_KEY: "SECRET_API_KEY_VALUE" }));
		fs.writeFileSync(path.join(data, ".env"), "SECRET_ENV_VALUE=1\n");
		const result = run(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		const stdout = okStdout(result);
		const report = JSON.parse(stdout);
		assert.equal(report.sources.chats.status, "partial");
		assert.equal(report.sources.chats.records, 3);
		assert.equal(report.sources.chats.readableRecords, 1);
		assert.equal(report.sources.chats.unreadableRecords, 1);
		assert.equal(report.sources.chats.unsupportedVersionRecords, 1);
		assert.equal(report.sources.chats.version2Records, 1);
		assert.equal(report.metrics.weeklyModelCost.amount, 1);
		assert.equal(report.metrics.weeklyModelCost.status, "partial");
		assert.equal(report.metrics.weeklyModelCost.complete, false);
		assert.equal(report.metrics.d7Return.flag, null);
		assert.equal(report.metrics.d7Return.status, "incomplete");
		for (const secret of ["SECRET_FUTURE_TITLE", "SECRET_FUTURE_CHAT", "SECRET_BROKEN_JSON", "SECRET_API_KEY_VALUE", "SECRET_ENV_VALUE", "SECRET_COURSE", "SECRET_CHAT_TEXT", "valid-chat", "future-chat"]) {
			assert.equal(stdout.includes(secret), false, `output leaked ${secret}`);
		}
	});

	it("符号链接、路径穿越与越界目标一律拒绝；数据目录保持逐字节不变", () => {
		const outside = tempDir();
		writeChat(outside, "outside", { messages: [learnerMessage(INSIDE_DEC23, "u", "SECRET_OUTSIDE")] });
		const linkRootParent = tempDir();
		const realRoot = path.join(linkRootParent, "real");
		fs.mkdirSync(realRoot);
		const rootLink = path.join(linkRootParent, "link");
		fs.symlinkSync(realRoot, rootLink);
		failed(run(["--data", rootLink, "--time-zone", TZ, "--as-of", AS_OF]), /symbolic link/);

		const data = tempDir();
		createLearningDb(data, { attempts: [] });
		createChatsDir(data);
		fs.rmdirSync(path.join(data, "chats"));
		fs.symlinkSync(path.join(outside, "chats"), path.join(data, "chats"));
		failed(run(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]), /symbolic link/);

		const chatLinkDir = tempDir();
		createLearningDb(chatLinkDir, { attempts: [] });
		createChatsDir(chatLinkDir);
		fs.symlinkSync(path.join(outside, "chats", "outside.json"), path.join(chatLinkDir, "chats", "linked.json"));
		failed(run(["--data", chatLinkDir, "--time-zone", TZ, "--as-of", AS_OF]), /symbolic link/);

		const learningLinkDir = tempDir();
		fs.mkdirSync(path.join(learningLinkDir, "huoran"), { recursive: true });
		fs.writeFileSync(path.join(outside, "learning.sqlite"), "secret");
		fs.symlinkSync(path.join(outside, "learning.sqlite"), path.join(learningLinkDir, "huoran", "learning.sqlite"));
		failed(run(["--data", learningLinkDir, "--time-zone", TZ, "--as-of", AS_OF]), /symbolic link/);
	});

	it("读取不写文件：普通库与已关闭 WAL 库均不生成/修改 sidecar 或数据文件", () => {
		const data = tempDir();
		createLearningDb(data, {
			attempts: [{ id: "m1", topicId: "t1", at: INSIDE_DEC27, mastered: true }],
		});
		writeChat(data, "c", {
			messages: [learnerMessage(INSIDE_DEC23)],
			turns: [{ id: "t", messageId: "m", at: "2026-12-27T00:10:00.000Z", model: PRICED_MODEL, steps: [pricedStep()] }],
		});
		const before = treeSnapshot(data);
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(report.metrics.firstMasteriesLast7Days.count, 1);
		assert.deepEqual(treeSnapshot(data), before, "只读聚合不得新增或修改任何文件");

		const walData = tempDir();
		const walFile = createLearningDb(walData, { attempts: [] });
		const db = new DatabaseSync(walFile);
		db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
		const at = INSIDE_DEC27;
		db.prepare("INSERT INTO attempts(id,topic_id,question_id,at,mastered,body) VALUES (?,?,?,?,?,?)")
			.run("wal1", "topic-wal", "q_wal", at, 1, JSON.stringify({ correct: true, assistance: "none", kind: "review" }));
		db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
		db.close();
		// SQLite 关闭干净后可能保留 WAL 头但没有 sidecar；CLI 仍不得创建它们。
		for (const suffix of ["-wal", "-shm"]) {
			if (fs.existsSync(`${walFile}${suffix}`)) fs.rmSync(`${walFile}${suffix}`);
		}
		const walBefore = treeSnapshot(walData);
		const walReport = okJson(["--data", walData, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(walReport.metrics.firstMasteriesLast7Days.count, 1);
		assert.deepEqual(treeSnapshot(walData), walBefore, "WAL 无 sidecar 时也不得创建 -wal/-shm");
	});

	it("--data 优先于 LH_DATA_DIR；时区与 as-of 影响窗口与默认值", () => {
		const envDir = tempDir();
		createLearningDb(envDir, {
			attempts: [{ id: "e1", topicId: "env-topic", at: INSIDE_DEC27, mastered: true }],
		});
		createChatsDir(envDir);
		const argDir = tempDir();
		createLearningDb(argDir, {
			attempts: [
				{ id: "a1", topicId: "arg-topic-1", at: INSIDE_DEC27, mastered: true },
				{ id: "a2", topicId: "arg-topic-2", at: INSIDE_DEC23, mastered: true },
			],
		});
		createChatsDir(argDir);

		const fromEnv = okJson(["--time-zone", TZ, "--as-of", AS_OF], { envData: envDir });
		assert.equal(fromEnv.metrics.firstMasteriesLast7Days.count, 1);
		const fromArg = okJson(["--data", argDir, "--time-zone", TZ, "--as-of", AS_OF], { envData: envDir });
		assert.equal(fromArg.metrics.firstMasteriesLast7Days.count, 2);
	});
});
