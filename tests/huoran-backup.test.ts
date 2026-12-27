/**
 * 本机备份 CLI 的安全边界与 SQLite WAL 快照回归。
 * 所有夹具都在系统临时目录里合成，绝不读取仓库 data/、真实 auth.json 或用户文件。
 */
import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const SCRIPT = path.join(REPO_ROOT, "scripts", "huoran-backup.mjs");

type RunResult = SpawnSyncReturns<string>;

function run(args: string[], env: Record<string, string | undefined> = {}): RunResult {
	return spawnSync(process.execPath, [SCRIPT, ...args], {
		cwd: REPO_ROOT,
		encoding: "utf8",
		timeout: 30_000,
		maxBuffer: 64 * 1024 * 1024,
		env: { ...process.env, NODE_ENV: "test", ...env },
	});
}

function ok(result: RunResult): string {
	assert.equal(result.status, 0, `expected success, stderr=${String(result.stderr)}\nstdout=${String(result.stdout)}`);
	return String(result.stdout);
}

function failed(result: RunResult, pattern: RegExp): void {
	assert.notEqual(result.status, 0, `expected failure, stdout=${String(result.stdout)}`);
	assert.match(String(result.stderr), pattern);
}

function write(root: string, rel: string, content: string | Buffer): void {
	const abs = path.join(root, ...rel.split("/"));
	fs.mkdirSync(path.dirname(abs), { recursive: true });
	fs.writeFileSync(abs, content);
}

function sha256(content: string | Buffer): string {
	return createHash("sha256").update(content).digest("hex");
}

interface LearningWriter {
	db: DatabaseSync;
	file: string;
}

/** 保持连接打开，让数据只存在于 WAL 和共享内存里，模拟服务端运行中备份。 */
function openLearningDb(root: string): LearningWriter {
	const file = path.join(root, "huoran", "learning.sqlite");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const db = new DatabaseSync(file);
	db.exec(`
		PRAGMA journal_mode=WAL;
		PRAGMA wal_autocheckpoint=0;
		PRAGMA user_version=1;
		CREATE TABLE courses(id TEXT PRIMARY KEY, body TEXT NOT NULL);
		CREATE TABLE topics(id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), body TEXT NOT NULL, schedule TEXT);
	`);
	db.prepare("INSERT INTO courses(id, body) VALUES (?, ?)").run(
		"course_demo",
		JSON.stringify({ id: "course_demo", title: "统计入门" }),
	);
	db.prepare("INSERT INTO topics(id, course_id, body, schedule) VALUES (?, ?, ?, ?)").run(
		"topic_demo",
		"course_demo",
		JSON.stringify({ id: "topic_demo", courseId: "course_demo", title: "方差" }),
		JSON.stringify({ due: 1767225600000, stability: 3 }),
	);
	return { db, file };
}

function createSyntheticData(root: string): void {
	write(root, "chats/chat_legacy.json", JSON.stringify({
		id: "chat_legacy",
		title: "旧版未标版本记录",
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-02T00:00:00.000Z",
		messages: [{ role: "user", content: "旧版问题" }],
	}, null, "\t"));
	write(root, "chats/chat_stamped.json", JSON.stringify({
		id: "chat_stamped",
		version: 2,
		title: "已标版本记录",
		createdAt: "2026-01-03T00:00:00.000Z",
		updatedAt: "2026-01-04T00:00:00.000Z",
		messages: [{ role: "user", content: "新问题" }],
	}, null, "\t"));
	write(root, "graph/format.json", JSON.stringify({ version: 1 }, null, "\t"));
	write(root, "graph/nodes.jsonl", [
		JSON.stringify({
			id: "n_demo",
			name: "方差",
			statement: "方差衡量离散程度",
			aliases: ["variance"],
			createdAt: "2026-01-05T00:00:00.000Z",
			provenance: [{ chatId: "chat_legacy", messageId: "m1" }],
		}),
		"",
	].join("\n"));
	write(root, "graph/chains.jsonl", `${JSON.stringify({
		id: "arg_demo",
		premises: ["n_demo"],
		conclusion: "n_demo",
		provenance: [{ chatId: "chat_legacy", messageId: "m1" }],
		createdAt: "2026-01-05T00:00:00.000Z",
	})}\n`);
	write(root, "graph/sessions.jsonl", `${JSON.stringify({ chatId: "chat_legacy", foldedAt: "2026-01-05T00:00:00.000Z" })}\n`);
	write(root, "graph/coverage.jsonl", `${JSON.stringify({ chatId: "chat_legacy", fp: "abc", tokens: 12, foldedAt: "2026-01-05T00:00:00.000Z" })}\n`);
	write(root, "graph/sources.json", JSON.stringify({
		src_demo: { id: "src_demo", filePath: "课堂笔记.md", importedAt: "2026-01-06T00:00:00.000Z" },
	}, null, "\t"));
	write(root, "graph/positions.json", JSON.stringify({ n_demo: { x: 1, y: 2 } }, null, "\t"));
	write(root, "graph/render-settings.json", JSON.stringify({ version: 1, theme: "light" }, null, "\t"));
	write(root, "graph/source-organization.json", JSON.stringify({ version: 1, sources: {} }, null, "\t"));
	write(root, "huoran/model-usage.jsonl", JSON.stringify({
		id: "624d10d4-aed0-42ad-8dd9-031a69f72669", at: 1767225600000, operation: "practice_question",
		model: "example:test", usage: { inputTokens: 80, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0 },
	}) + "\n");
	write(root, "huoran/memory.json", JSON.stringify({
		version: 1,
		profile: { goal: "期末复习" },
		entries: [{ id: "mem_1", kind: "strength", title: "方差", detail: "已掌握", updatedAt: "2026-01-07T00:00:00.000Z" }],
	}, null, "\t"));
	write(root, "huoran/handbooks/hb_1234abcd.json", JSON.stringify({
		version: 1,
		id: "hb_1234abcd",
		title: "统计讲义",
		status: "ready",
		updatedAt: "2026-01-08T00:00:00.000Z",
	}, null, "\t"));
	write(root, "huoran/materials/mat_0123456789abcdef01234567/meta.json", JSON.stringify({
		version: 1,
		id: "mat_0123456789abcdef01234567",
		title: "课堂讲义",
		fileName: "讲义.pdf",
		kind: "pdf",
		size: 5,
		createdAt: "2026-01-09T00:00:00.000Z",
		sections: [{ title: "第一章", line: 1 }],
	}, null, "\t"));
	write(root, "huoran/materials/mat_0123456789abcdef01234567/text.md", "# 第一章\n\n方差公式。\n");
	write(root, "huoran/materials/mat_0123456789abcdef01234567/original", Buffer.from([0, 1, 2, 0xff, 0x7f]));
	write(root, "huoran/materials/mat_0123456789abcdef01234567/proofreading.json", JSON.stringify({
		version: 1,
		revision: "rev_0123456789abcdef01234567",
		text: "# 第一章\n\n核对后的方差公式。\n",
	}, null, "\t"));
	write(root, "huoran/note-text/src_demo.txt", "导入笔记的原文正文。\n");
	write(root, "huoran/wiki/index.md", "# Wiki 首页\n");
	write(root, "huoran/wiki/manifest.json", JSON.stringify({ version: 1, sources: [], concepts: [] }, null, "\t"));
	write(root, `huoran/coaching/${"c".repeat(64)}.json`, JSON.stringify({
		kind: "huoran.feedback", version: 1, courseRef: "a".repeat(64), createdAt: 1767225600000,
		comments: [{ topicRef: "b".repeat(64), text: "先复习方差定义。" }],
	}, null, "\t"));
	write(root, "settings.json", JSON.stringify({
		version: 1,
		appearance: { theme: "system" },
	}, null, "\t"));
	write(root, "prompts/system-prompt.md", "自定义系统提示词\n");
	write(root, "themes/ocean.json", JSON.stringify({ name: "海洋", mode: "dark", colors: { accent: "#08f" } }, null, "\t"));
	write(root, "jobs/job_demo.json", JSON.stringify({ id: "job_demo", kind: "demo", status: "done", createdAt: "2026-01-10T00:00:00.000Z" }, null, "\t"));
	write(root, "model-catalog.json", JSON.stringify({ version: 1, models: [] }, null, "\t"));
	write(root, "plugins/demo/data/state.json", JSON.stringify({ version: 1, enabled: false }, null, "\t"));
	write(root, "plugins/demo/manifest.json", JSON.stringify({
		apiVersion: 1, id: "demo", name: "Demo", version: "0.1.0", minAppVersion: "0.4.1",
	}, null, "\t"));
	write(root, "core-plugin-data/demo/state.json", JSON.stringify({ counter: 2 }, null, "\t"));
}

function addExcludedFiles(root: string): void {
	write(root, "auth.json", JSON.stringify({ FAKE_PROVIDER_KEY: "not-a-real-key" }));
	write(root, "chatgpt-credentials.json", JSON.stringify({ token: "fake-oauth" }));
	write(root, "xai-credentials.json", JSON.stringify({ token: "fake-oauth" }));
	write(root, ".env", "FAKE_SECRET=1\n");
	write(root, ".env.local", "FAKE_SECRET=2\n");
	write(root, "debug/provider-events.jsonl", "{\"private\":true}\n");
	write(root, "chats/chat_legacy.json.tmp-deadbeef", "temp");
	write(root, "huoran/memory.json.tmp-deadbeef", "temp");
}


function readManifest(backupDir: string): {
	format: string;
	version: number;
	createdAt: string;
	producer: { name: string; appVersion: string };
	source: { root: string; entryCount: number; totalBytes: number };
	schemaVersions: Record<string, number[]>;
	exclusions: Record<string, number>;
	entries: Array<{ path: string; kind: string; encoding: string; schemaVersion: number | null; size: number; sha256: string }>;
} {
	return JSON.parse(fs.readFileSync(path.join(backupDir, "manifest.json"), "utf8"));
}

function treeHashes(root: string): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (dir: string, prefix: string): void => {
		for (const name of fs.readdirSync(dir).sort()) {
			const abs = path.join(dir, name);
			const rel = prefix ? `${prefix}/${name}` : name;
			const stat = fs.lstatSync(abs);
			if (stat.isSymbolicLink()) throw new Error(`unexpected symlink in fixture: ${rel}`);
			if (stat.isDirectory()) walk(abs, rel);
			else out[rel] = sha256(fs.readFileSync(abs));
		}
	};
	walk(root, "");
	return out;
}

describe("huoran-backup CLI", () => {
	it("备份包含原始 JSON、图谱、记忆、讲义、资料和运行中 WAL SQLite，并可校验/恢复/导出", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-backup-roundtrip-"));
		const data = path.join(root, "data");
		const backup = path.join(root, "backup");
		const target = path.join(root, "restored");
		const exported = path.join(root, "exported.json");
		let writer: LearningWriter | undefined;
		try {
			fs.mkdirSync(data, { recursive: true });
			createSyntheticData(data);
			addExcludedFiles(data);
			writer = openLearningDb(data);
			assert.equal(fs.existsSync(`${writer.file}-wal`), true, "fixture keeps committed rows in WAL");

			const backupResult = JSON.parse(ok(run(["backup", "--out", backup], { LH_DATA_DIR: data })));
			assert.equal(backupResult.command, "backup");
			assert.equal(backupResult.version, 1);
			const manifest = readManifest(backup);
			assert.equal(manifest.format, "huoran-backup");
			assert.equal(manifest.version, 1);
			assert.equal(manifest.source.root, "LH_DATA_DIR");
			assert.equal(manifest.source.entryCount, manifest.entries.length);
			assert.equal(manifest.source.totalBytes, manifest.entries.reduce((sum, entry) => sum + entry.size, 0));
			assert.deepEqual(manifest.schemaVersions.chat, [1, 2]);
			assert.deepEqual(manifest.schemaVersions.graph, [1]);
			assert.deepEqual(manifest.schemaVersions.sqlite, [1]);
			assert.deepEqual(manifest.schemaVersions.coaching, [1]);
			const byPath = new Map(manifest.entries.map((entry) => [entry.path, entry]));
			for (const required of [
				"chats/chat_legacy.json",
				"graph/nodes.jsonl",
				"huoran/memory.json",
				"huoran/model-usage.jsonl",
				"huoran/handbooks/hb_1234abcd.json",
				"huoran/materials/mat_0123456789abcdef01234567/original",
				"huoran/materials/mat_0123456789abcdef01234567/proofreading.json",
				"settings.json",
				`huoran/coaching/${"c".repeat(64)}.json`,
				"huoran/learning.sqlite",
			]) {
				assert.equal(byPath.has(required), true, `missing backup entry ${required}`);
			}
			assert.equal(byPath.get("chats/chat_legacy.json")?.schemaVersion, 1);
			assert.equal(byPath.get("chats/chat_stamped.json")?.schemaVersion, 2);
			assert.equal(byPath.get("huoran/learning.sqlite")?.encoding, "sqlite-snapshot");
			assert.equal(byPath.get(`huoran/coaching/${"c".repeat(64)}.json`)?.kind, "coaching");
			assert.equal(byPath.get(`huoran/coaching/${"c".repeat(64)}.json`)?.schemaVersion, 1);
			for (const entry of manifest.entries) {
				assert.match(entry.sha256, /^[0-9a-f]{64}$/);
				assert.equal(entry.path.includes("tmp-"), false);
			}
			for (const forbidden of [
				"auth.json", "chatgpt-credentials.json", "xai-credentials.json", ".env", ".env.local",
				"debug/provider-events.jsonl", "huoran/learning.sqlite-wal", "huoran/learning.sqlite-shm",
			]) {
				assert.equal(byPath.has(forbidden), false, `excluded file leaked into manifest: ${forbidden}`);
				assert.equal(fs.existsSync(path.join(backup, "payload", ...forbidden.split("/"))), false);
			}

			const verify = JSON.parse(ok(run(["verify", backup])));
			assert.equal(verify.ok, true);
			assert.equal(verify.entries, manifest.entries.length);

			fs.mkdirSync(target);
			const restore = JSON.parse(ok(run(["restore", backup, target])));
			assert.equal(restore.command, "restore");
			assert.equal(restore.entries, manifest.entries.length);
			for (const entry of manifest.entries) {
				const restoredPath = path.join(target, ...entry.path.split("/"));
				assert.equal(fs.existsSync(restoredPath), true);
				if (entry.encoding === "raw") {
					assert.deepEqual(fs.readFileSync(restoredPath), fs.readFileSync(path.join(data, ...entry.path.split("/"))));
				}
			}
			for (const forbidden of ["auth.json", ".env", "debug", "huoran/learning.sqlite-wal", "huoran/learning.sqlite-shm"]) {
				assert.equal(fs.existsSync(path.join(target, ...forbidden.split("/"))), false);
			}
			const restoredDb = new DatabaseSync(path.join(target, "huoran", "learning.sqlite"), { readOnly: true });
			try {
				const courses = restoredDb.prepare("SELECT id, body FROM courses").all() as Array<{ id: string; body: string }>;
				assert.deepEqual(courses.map((row) => row.id), ["course_demo"]);
				assert.deepEqual(JSON.parse(courses[0]!.body), { id: "course_demo", title: "统计入门" });
				const topics = restoredDb.prepare("SELECT id, schedule FROM topics").all() as Array<{ id: string; schedule: string }>;
				assert.equal(topics[0]?.id, "topic_demo");
				assert.equal(JSON.parse(topics[0]!.schedule).stability, 3);
			} finally {
				restoredDb.close();
			}

			const exportResult = JSON.parse(ok(run(["export", backup, "--out", exported])));
			assert.equal(exportResult.command, "export");
			const exportedJson = JSON.parse(fs.readFileSync(exported, "utf8"));
			assert.equal(exportedJson.format, "huoran-backup-export");
			assert.equal(exportedJson.version, 1);
			const exportedByPath = new Map(
				(exportedJson.entries as Array<{ path: string; contentType: string; content: unknown }>).map((entry) => [entry.path, entry]),
			);
			assert.deepEqual(exportedByPath.get("chats/chat_legacy.json")?.content, JSON.parse(fs.readFileSync(path.join(data, "chats", "chat_legacy.json"), "utf8")));
			assert.deepEqual(exportedByPath.get("huoran/memory.json")?.content, JSON.parse(fs.readFileSync(path.join(data, "huoran", "memory.json"), "utf8")));
			assert.equal(exportedByPath.get("graph/nodes.jsonl")?.contentType, "jsonl");
			assert.equal(exportedByPath.get("huoran/model-usage.jsonl")?.contentType, "jsonl");
			assert.deepEqual(exportedByPath.get("huoran/model-usage.jsonl")?.content,
				[JSON.parse(fs.readFileSync(path.join(target, "huoran", "model-usage.jsonl"), "utf8"))]);
			assert.equal((exportedByPath.get("graph/nodes.jsonl")?.content as unknown[]).length, 1);
			const original = exportedByPath.get("huoran/materials/mat_0123456789abcdef01234567/original");
			assert.equal(original?.contentType, "base64");
			assert.deepEqual(
				Buffer.from((original?.content as { data: string }).data, "base64"),
				fs.readFileSync(path.join(data, "huoran", "materials", "mat_0123456789abcdef01234567", "original")),
			);
			const learning = exportedByPath.get("huoran/learning.sqlite");
			assert.equal(learning?.contentType, "sqlite");
			const tables = (learning?.content as { tables: { courses: { rows: Array<{ id: string; body: unknown }> } } }).tables;
			assert.equal(tables.courses.rows[0]?.id, "course_demo");
			assert.deepEqual(tables.courses.rows[0]?.body, { id: "course_demo", title: "统计入门" });

			const existingExport = path.join(root, "already.json");
			fs.writeFileSync(existingExport, "keep me");
			failed(run(["export", backup, "--out", existingExport]), /already exists/);
			assert.equal(fs.readFileSync(existingExport, "utf8"), "keep me");
		} finally {
			writer?.db.close();
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("拒绝符号链接源文件、CLI 路径穿越，且失败时不留下暂存或目标目录", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-backup-links-"));
		const data = path.join(root, "data");
		const outside = path.join(root, "outside-secret.txt");
		const out = path.join(root, "backup");
		try {
			fs.writeFileSync(outside, "outside data must never be copied");
			write(data, "chats/chat_ok.json", JSON.stringify({ id: "chat_ok", messages: [] }));
			fs.mkdirSync(path.join(data, "chats", "linkdir"), { recursive: true });
			if (process.platform === "win32") {
				fs.symlinkSync(outside, path.join(data, "chats", "linked.json"), "file");
			} else {
				fs.symlinkSync(outside, path.join(data, "chats", "linked.json"));
			}
			failed(run(["backup", "--data", data, "--out", out]), /symbolic link/i);
			assert.equal(fs.existsSync(out), false);
			assert.deepEqual(fs.readdirSync(root).filter((name) => name.startsWith(".huoran-backup-stage-")), []);

			fs.unlinkSync(path.join(data, "chats", "linked.json"));
			const traversalOut = `${root}/sub/../escape-backup`;
			failed(run(["backup", "--data", data, "--out", traversalOut]), /path traversal/i);
			assert.equal(fs.existsSync(path.join(root, "escape-backup")), false);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("校验发现损坏、清单穿越、符号链接和较新版本，恢复失败不暴露部分结果", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-backup-tamper-"));
		const data = path.join(root, "data");
		const base = path.join(root, "base");
		try {
			createSyntheticData(data);
			ok(run(["backup", "--data", data, "--out", base]));

			const corrupt = path.join(root, "corrupt");
			fs.cpSync(base, corrupt, { recursive: true });
			const chatFile = path.join(corrupt, "payload", "chats", "chat_legacy.json");
			fs.writeFileSync(chatFile, fs.readFileSync(chatFile, "utf8").replace("旧版问题", "新版问题"));
			failed(run(["verify", corrupt]), /checksum mismatch/i);
			const corruptTarget = path.join(root, "corrupt-target");
			failed(run(["restore", corrupt, corruptTarget]), /checksum mismatch/i);
			assert.equal(fs.existsSync(corruptTarget), false);
			assert.deepEqual(fs.readdirSync(root).filter((name) => name.startsWith(".huoran-backup-stage-")), []);
			const corruptExistingEmpty = path.join(root, "corrupt-existing-empty");
			fs.mkdirSync(corruptExistingEmpty);
			failed(run(["restore", corrupt, corruptExistingEmpty]), /checksum mismatch/i);
			assert.deepEqual(fs.readdirSync(corruptExistingEmpty), []);
			assert.deepEqual(fs.readdirSync(root).filter((name) => name.startsWith(".huoran-backup-stage-")), []);

			const malicious = path.join(root, "malicious-path");
			fs.cpSync(base, malicious, { recursive: true });
			const maliciousManifest = JSON.parse(fs.readFileSync(path.join(malicious, "manifest.json"), "utf8"));
			maliciousManifest.entries[0].path = "../evil.json";
			fs.writeFileSync(path.join(malicious, "manifest.json"), JSON.stringify(maliciousManifest));
			failed(run(["verify", malicious]), /path traversal/i);
			const maliciousTarget = path.join(root, "malicious-target");
			failed(run(["restore", malicious, maliciousTarget]), /path traversal/i);
			assert.equal(fs.existsSync(maliciousTarget), false);
			assert.equal(fs.existsSync(path.join(root, "evil.json")), false);

			const symlinked = path.join(root, "symlinked-payload");
			fs.cpSync(base, symlinked, { recursive: true });
			const symlinkPayload = path.join(symlinked, "payload", "chats", "chat_stamped.json");
			fs.unlinkSync(symlinkPayload);
			const outside = path.join(root, "outside.txt");
			fs.writeFileSync(outside, "do not read");
			if (process.platform === "win32") fs.symlinkSync(outside, symlinkPayload, "file");
			else fs.symlinkSync(outside, symlinkPayload);
			failed(run(["verify", symlinked]), /symbolic link/i);
			const symlinkTarget = path.join(root, "symlink-target");
			failed(run(["restore", symlinked, symlinkTarget]), /symbolic link/i);
			assert.equal(fs.existsSync(symlinkTarget), false);

			const newer = path.join(root, "newer");
			fs.cpSync(base, newer, { recursive: true });
			const newerManifest = JSON.parse(fs.readFileSync(path.join(newer, "manifest.json"), "utf8"));
			newerManifest.version = 99;
			fs.writeFileSync(path.join(newer, "manifest.json"), JSON.stringify(newerManifest));
			failed(run(["verify", newer]), /newer than supported/i);

			const badVersions = path.join(root, "bad-versions");
			fs.cpSync(base, badVersions, { recursive: true });
			const badVersionsManifest = JSON.parse(fs.readFileSync(path.join(badVersions, "manifest.json"), "utf8"));
			badVersionsManifest.schemaVersions.chat = [9];
			fs.writeFileSync(path.join(badVersions, "manifest.json"), JSON.stringify(badVersionsManifest));
			failed(run(["verify", badVersions]), /schemaVersions/i);

			const nonEmptyTarget = path.join(root, "non-empty");
			fs.mkdirSync(nonEmptyTarget);
			fs.writeFileSync(path.join(nonEmptyTarget, "keep.txt"), "existing data");
			failed(run(["restore", base, nonEmptyTarget]), /must be empty/i);
			assert.equal(fs.readFileSync(path.join(nonEmptyTarget, "keep.txt"), "utf8"), "existing data");
			assert.deepEqual(fs.readdirSync(nonEmptyTarget), ["keep.txt"]);

			const realTarget = path.join(root, "real-target");
			fs.mkdirSync(realTarget);
			const linkTarget = path.join(root, "link-target");
			if (process.platform === "win32") fs.symlinkSync(realTarget, linkTarget, "junction");
			else fs.symlinkSync(realTarget, linkTarget);
			failed(run(["restore", base, linkTarget]), /symbolic link/i);
			assert.deepEqual(fs.readdirSync(realTarget), []);

			const badJsonData = path.join(root, "bad-json-data");
			write(badJsonData, "chats/chat_broken.json", "{\"id\":");
			const badJsonOut = path.join(root, "bad-json-out");
			failed(run(["backup", "--data", badJsonData, "--out", badJsonOut]), /Invalid JSON/i);
			assert.equal(fs.existsSync(badJsonOut), false);
			assert.deepEqual(fs.readdirSync(root).filter((name) => name.startsWith(".huoran-backup-stage-")), []);

			const badSqliteData = path.join(root, "bad-sqlite-data");
			write(badSqliteData, "huoran/learning.sqlite", Buffer.from("SQLite format 3\0not-really-a-database"));
			const badSqliteOut = path.join(root, "bad-sqlite-out");
			failed(run(["backup", "--data", badSqliteData, "--out", badSqliteOut]), /not a database|SQLite/i);
			assert.equal(fs.existsSync(badSqliteOut), false);
			assert.deepEqual(fs.readdirSync(root).filter((name) => name.startsWith(".huoran-backup-stage-")), []);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("迁移默认只预览且不写源目录；--apply 复制安全数据与 WAL 快照但不删除源数据", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-backup-migrate-"));
		const data = path.join(root, "old-data");
		const target = path.join(root, "new-data");
		let writer: LearningWriter | undefined;
		try {
			fs.mkdirSync(data, { recursive: true });
			createSyntheticData(data);
			addExcludedFiles(data);
			writer = openLearningDb(data);

			const beforePreview = treeHashes(data);
			const preview = JSON.parse(ok(run(["migrate", data, target])));
			assert.equal(preview.command, "migrate");
			assert.equal(preview.mode, "preview");
			assert.equal(preview.applied, false);
			assert.equal(fs.existsSync(target), false);
			const previewByPath = new Map(
				(preview.entries as Array<{ path: string; action: string }>).map((entry) => [entry.path, entry]),
			);
			assert.equal(previewByPath.get("huoran/learning.sqlite")?.action, "sqlite-snapshot");
			assert.equal(previewByPath.get("chats/chat_legacy.json")?.action, "copy");
			assert.equal(previewByPath.has("auth.json"), false);
			assert.equal(previewByPath.has("debug/provider-events.jsonl"), false);
			assert.equal(preview.excluded.secrets > 0, true);
			assert.equal(preview.excluded.debug > 0, true);
			assert.equal(preview.excluded.temp > 0, true);
			assert.deepEqual(treeHashes(data), beforePreview, "preview must be read-only");

			failed(run(["migrate", data, target, "--apply", "--dry-run"]), /only one of/i);
			assert.equal(fs.existsSync(target), false);

			const oldTextBefore = sha256(fs.readFileSync(path.join(data, "chats", "chat_legacy.json")));
			const oldSqliteBefore = sha256(fs.readFileSync(path.join(data, "huoran", "learning.sqlite")));
			const applied = JSON.parse(ok(run(["migrate", data, target, "--apply"])));
			assert.equal(applied.applied, true);
			assert.equal(applied.mode, "apply");
			assert.equal(fs.existsSync(path.join(target, "manifest.json")), false);
			assert.equal(fs.existsSync(path.join(target, "payload")), false);
			assert.deepEqual(fs.readFileSync(path.join(target, "chats", "chat_legacy.json")), fs.readFileSync(path.join(data, "chats", "chat_legacy.json")));
			assert.equal(fs.existsSync(path.join(target, "auth.json")), false);
			assert.equal(fs.existsSync(path.join(target, ".env")), false);
			assert.equal(fs.existsSync(path.join(target, "debug")), false);
			assert.equal(fs.existsSync(path.join(target, "huoran", "learning.sqlite-wal")), false);
			assert.equal(fs.existsSync(path.join(target, "huoran", "learning.sqlite-shm")), false);
			// 源目录仍完整保留，SQLite 的 WAL 也没有被删除或移动。
			assert.equal(sha256(fs.readFileSync(path.join(data, "chats", "chat_legacy.json"))), oldTextBefore);
			assert.equal(sha256(fs.readFileSync(path.join(data, "huoran", "learning.sqlite"))), oldSqliteBefore);
			assert.equal(fs.existsSync(path.join(data, "huoran", "learning.sqlite")), true);
			assert.equal(fs.existsSync(`${writer.file}-wal`), true);

			const migratedDb = new DatabaseSync(path.join(target, "huoran", "learning.sqlite"), { readOnly: true });
			try {
				const courses = migratedDb.prepare("SELECT id, body FROM courses").all() as Array<{ id: string; body: string }>;
				assert.deepEqual(courses.map((row) => row.id), ["course_demo"]);
				assert.equal(JSON.parse(courses[0]!.body).title, "统计入门");
			} finally {
				migratedDb.close();
			}

			const nonEmpty = path.join(root, "non-empty-target");
			fs.mkdirSync(nonEmpty);
			fs.writeFileSync(path.join(nonEmpty, "existing.json"), "{}");
			failed(run(["migrate", data, nonEmpty, "--apply"]), /must be empty/i);
			assert.equal(fs.existsSync(path.join(nonEmpty, "existing.json")), true);
			assert.deepEqual(fs.readdirSync(root).filter((name) => name.startsWith(".huoran-backup-stage-")), []);
		} finally {
			writer?.db.close();
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("备份失败时损坏源数据不会留下半成品，恢复也拒绝覆盖", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-backup-corrupt-source-"));
		const data = path.join(root, "data");
		const out = path.join(root, "backup");
		try {
			write(data, "chats/chat_ok.json", JSON.stringify({ id: "chat_ok", messages: [] }));
			write(data, "huoran/memory.json", "{not json");
			failed(run(["backup", "--data", data, "--out", out]), /Invalid JSON/i);
			assert.equal(fs.existsSync(out), false);
			assert.deepEqual(fs.readdirSync(root).filter((name) => name.startsWith(".huoran-backup-stage-")), []);

			const badMigrateTarget = path.join(root, "bad-migrate-target");
			failed(run(["migrate", data, badMigrateTarget, "--apply"]), /Invalid JSON/i);
			assert.equal(fs.existsSync(badMigrateTarget), false);
			assert.deepEqual(fs.readdirSync(root).filter((name) => name.startsWith(".huoran-backup-stage-")), []);

			fs.writeFileSync(path.join(data, "huoran", "memory.json"), JSON.stringify({ version: 1, entries: [] }));
			const goodOut = path.join(root, "backup-good");
			ok(run(["backup", "--data", data, "--out", goodOut]));
			assert.equal(fs.existsSync(out), false);

			const traversalTarget = `${root}/nested/../traversal-target`;
			failed(run(["restore", goodOut, traversalTarget]), /path traversal/i);
			assert.equal(fs.existsSync(path.join(root, "traversal-target")), false);
			assert.equal(fs.existsSync(path.join(root, "nested")), false);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});
