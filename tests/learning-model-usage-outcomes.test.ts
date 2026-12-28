/**
 * 独立模型调用日志（data/huoran/model-usage.jsonl）的只读聚合契约。
 * 全部夹具位于系统临时目录，不读取仓库 data/ 或真实用户文件。
 */
import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const SCRIPT = path.join(REPO_ROOT, "scripts", "learning-outcomes.mjs");
const roots: string[] = [];
after(() => {
	for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

function tempDir(prefix = "huoran-model-usage-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	roots.push(dir);
	return dir;
}

function run(args: string[]): SpawnSyncReturns<string> {
	const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test", NODE_NO_WARNINGS: "1" };
	delete env.LH_DATA_DIR;
	return spawnSync(process.execPath, [SCRIPT, ...args], {
		cwd: REPO_ROOT,
		encoding: "utf8",
		timeout: 30_000,
		maxBuffer: 16 * 1024 * 1024,
		env,
	});
}

function okJson(args: string[]): any {
	const result = run(args);
	assert.equal(result.status, 0, `expected success, stderr=${String(result.stderr)}\nstdout=${String(result.stdout)}`);
	return JSON.parse(String(result.stdout));
}

function failed(result: SpawnSyncReturns<string>, pattern: RegExp): void {
	assert.notEqual(result.status, 0, `expected failure, stdout=${String(result.stdout)}`);
	assert.match(String(result.stderr), pattern);
}

const AS_OF = "2026-12-28T02:00:00.000Z";
const TZ = "Asia/Shanghai";
const PRICED_MODEL = "anthropic:claude-haiku-4-5";
const INSIDE = "2026-12-27T00:10:00.000Z";
const OUTSIDE = "2026-12-01T00:10:00.000Z";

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

function usageLine(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: `call_${Math.random().toString(36).slice(2)}`,
		at: INSIDE,
		operation: "practice_question",
		model: PRICED_MODEL,
		usage: pricedStep(),
		...overrides,
	};
}

function writeLog(dataDir: string, content: string): string {
	const dir = path.join(dataDir, "huoran");
	fs.mkdirSync(dir, { recursive: true });
	const file = path.join(dir, "model-usage.jsonl");
	fs.writeFileSync(file, content);
	return file;
}

function writeLines(dataDir: string, values: unknown[]): string {
	return writeLog(dataDir, `${values.map((value) => typeof value === "string" ? value : JSON.stringify(value)).join("\n")}\n`);
}

function snapshot(root: string): Record<string, { hash: string; mtimeMs: number }> {
	const out: Record<string, { hash: string; mtimeMs: number }> = {};
	const walk = (dir: string, prefix: string): void => {
		for (const name of fs.readdirSync(dir).sort()) {
			const abs = path.join(dir, name);
			const stat = fs.lstatSync(abs);
			const rel = prefix ? `${prefix}/${name}` : name;
			if (stat.isDirectory()) walk(abs, rel);
			else out[rel] = {
				hash: createHash("sha256").update(fs.readFileSync(abs)).digest("hex"),
				mtimeMs: stat.mtimeMs,
			};
		}
	};
	walk(root, "");
	return out;
}

describe("独立模型调用日志：来源、覆盖与旧兼容", () => {
	it("只有该日志没有 chats 也计入 priced 调用，独立来源与 bySource 覆盖明确，重复 ID 不计", () => {
		const data = tempDir();
		writeLines(data, [
			usageLine({ id: "call_price", at: INSIDE }),
			usageLine({ id: "call_price", at: INSIDE }),
			usageLine({ id: "call_outside", at: OUTSIDE }),
		]);
		const before = snapshot(data);
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.deepEqual(snapshot(data), before, "只读 CLI 不得修改日志或创建文件");
		assert.equal(report.sources.data.status, "ok");
		assert.equal(report.sources.chats.status, "missing");
		assert.equal(report.sources.modelUsage.status, "ok");
		assert.equal(report.sources.modelUsage.linesRead, 3);
		assert.equal(report.sources.modelUsage.validCalls, 2);
		assert.equal(report.sources.modelUsage.invalidLines, 0);
		assert.equal(report.sources.modelUsage.duplicatesSkipped, 1);
		assert.deepEqual(report.sources.modelUsage.issueCodes, []);

		const weekly = report.metrics.weeklyModelCost;
		assert.equal(weekly.amount, 1);
		assert.equal(weekly.status, "complete");
		assert.equal(weekly.complete, true);
		assert.equal(weekly.usage.inWindowEntries, 1);
		assert.equal(weekly.usage.pricedEntries, 1);
		assert.equal(weekly.usage.unpricedEntries, 0);
		assert.equal(weekly.usage.outsideWindowEntries, 1);
		assert.equal(weekly.usage.duplicatesSkipped, 1);
		assert.equal(weekly.usage.bySource.chats.inWindowEntries, 0);
		assert.equal(weekly.usage.bySource.modelUsage.inWindowEntries, 1);
		assert.equal(weekly.usage.bySource.modelUsage.pricedEntries, 1);
		assert.match(weekly.definition, /model-usage\.jsonl/);
	});

	it("思路批阅 reasoning_review 调用按同一独立调用日志计价并计入统计", () => {
		const data = tempDir();
		writeLines(data, [usageLine({ id: "call_reasoning", operation: "reasoning_review", at: INSIDE })]);
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(report.sources.modelUsage.status, "ok");
		assert.equal(report.sources.modelUsage.validCalls, 1);
		const weekly = report.metrics.weeklyModelCost;
		assert.equal(weekly.amount, 1);
		assert.equal(weekly.status, "complete");
		assert.equal(weekly.complete, true);
		assert.equal(weekly.usage.pricedEntries, 1);
		assert.equal(weekly.usage.bySource.modelUsage.pricedEntries, 1);
		assert.match(weekly.definition, /reasoning reviews/);
	});

	it("无日志文件时保留旧 weeklyModelCost 字段与旧 missing 兼容", () => {
		const data = tempDir();
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(report.sources.modelUsage.status, "missing");
		assert.equal(report.sources.modelUsage.linesRead, 0);
		assert.equal(report.sources.modelUsage.validCalls, 0);
		const weekly = report.metrics.weeklyModelCost;
		assert.equal(weekly.amount, null);
		assert.equal(weekly.status, "missing");
		assert.equal(weekly.reason, "chats_data_missing");
		assert.equal(weekly.complete, false);
		assert.equal("bySource" in weekly.usage, false, "无日志时保留旧响应字段形状");
		assert.doesNotMatch(weekly.definition, /model-usage\.jsonl/);
		for (const key of [
			"inWindowEntries", "pricedEntries", "unpricedEntries", "subscriptionEntries",
			"missingTimeEntries", "invalidUsageEntries", "outsideWindowEntries", "duplicatesSkipped",
		]) assert.equal(weekly.usage[key], 0, key);
	});

	it("无日志但旧 chats 可读时结果与旧口径逐字段一致", () => {
		const data = tempDir();
		const chatsDir = path.join(data, "chats");
		fs.mkdirSync(chatsDir, { recursive: true });
		fs.writeFileSync(path.join(chatsDir, "chat-old.json"), JSON.stringify({
			id: "chat-old",
			version: 2,
			messages: [],
			turns: [{ id: "turn-old", messageId: "m1", at: INSIDE, model: PRICED_MODEL, steps: [pricedStep()] }],
		}));
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(report.sources.modelUsage.status, "missing");
		assert.equal(report.metrics.weeklyModelCost.amount, 1);
		assert.equal(report.metrics.weeklyModelCost.status, "complete");
		assert.equal("bySource" in report.metrics.weeklyModelCost.usage, false);
	});

	it("聊天与独立调用合并计价，各来源计数保留且不相加重复", () => {
		const data = tempDir();
		const chatsDir = path.join(data, "chats");
		fs.mkdirSync(chatsDir, { recursive: true });
		fs.writeFileSync(path.join(chatsDir, "chat-mix.json"), JSON.stringify({
			id: "chat-mix",
			version: 2,
			messages: [],
			turns: [{ id: "turn-mix", messageId: "m1", at: INSIDE, model: PRICED_MODEL, steps: [pricedStep()] }],
		}));
		writeLines(data, [
			usageLine({ id: "call_mix", at: INSIDE }),
			usageLine({ id: "call_mix", at: INSIDE }),
		]);
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(report.sources.chats.status, "ok");
		assert.equal(report.sources.modelUsage.status, "ok");
		const weekly = report.metrics.weeklyModelCost;
		assert.equal(weekly.amount, 2);
		assert.equal(weekly.status, "complete");
		assert.equal(weekly.complete, true);
		assert.equal(weekly.usage.pricedEntries, 2);
		assert.equal(weekly.usage.duplicatesSkipped, 1);
		assert.equal(weekly.usage.bySource.chats.pricedEntries, 1);
		assert.equal(weekly.usage.bySource.modelUsage.pricedEntries, 1);
		assert.equal(weekly.usage.bySource.modelUsage.duplicatesSkipped, 1);
	});
});

describe("独立模型调用日志：定价缺失、坏行与安全读取", () => {
	it("未知模型、订阅与缺失/无效 token 不武断定价，分别计数", () => {
		const data = tempDir();
		writeLines(data, [
			usageLine({ id: "call_unknown", model: "missing:model" }),
			usageLine({ id: "call_sub", model: "chatgpt:fixture" }),
			usageLine({ id: "call_missing", usage: {} }),
			usageLine({ id: "call_invalid", usage: pricedStep({ inputTokens: -1 }) }),
			usageLine({ id: "call_no_time", at: "not-a-time" }),
		]);
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(report.sources.modelUsage.status, "ok");
		assert.equal(report.sources.modelUsage.validCalls, 5);
		const weekly = report.metrics.weeklyModelCost;
		assert.equal(weekly.amount, null);
		assert.equal(weekly.status, "unavailable");
		assert.equal(weekly.reason, "no_priced_usage");
		assert.equal(weekly.complete, false);
		assert.equal(weekly.usage.inWindowEntries, 4);
		assert.equal(weekly.usage.subscriptionEntries, 1);
		assert.equal(weekly.usage.unpricedEntries, 3);
		assert.equal(weekly.usage.missingTimeEntries, 1);
		assert.equal(weekly.usage.unpricedReasons.unknownModel, 1);
		assert.equal(weekly.usage.unpricedReasons.missingTokens, 1);
		assert.equal(weekly.usage.unpricedReasons.invalidUsage, 1);
		assert.equal(weekly.usage.bySource.modelUsage.subscriptionEntries, 1);
		assert.equal(weekly.usage.bySource.modelUsage.missingTimeEntries, 1);
	});

	it("混合有效与缺失调用时为 partial，不把缺失伪装成 0", () => {
		const data = tempDir();
		writeLines(data, [
			usageLine({ id: "call_ok" }),
			usageLine({ id: "call_missing", usage: {} }),
		]);
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		const weekly = report.metrics.weeklyModelCost;
		assert.equal(weekly.amount, 1);
		assert.equal(weekly.status, "partial");
		assert.equal(weekly.complete, false);
		assert.equal(weekly.reason, "some_usage_unpriced_or_incomplete");
		assert.equal(weekly.usage.pricedEntries, 1);
		assert.equal(weekly.usage.unpricedEntries, 1);
		assert.equal(weekly.usage.unpricedReasons.missingTokens, 1);
	});

	it("坏行（非法 JSON/额外字段）标记部分覆盖、不泄露内容且仍计入有效调用", () => {
		const data = tempDir();
		const secret = "SECRET_MODEL_USAGE_BAD_LINE";
		writeLines(data, [
			usageLine({ id: "call_good" }),
			`{ ${secret}`,
			usageLine({ id: "call_extra", extra: secret }),
		]);
		const result = run(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(result.status, 0, String(result.stderr));
		assert.equal(String(result.stdout).includes(secret), false);
		const report = JSON.parse(String(result.stdout));
		assert.equal(report.sources.modelUsage.status, "partial");
		assert.equal(report.sources.modelUsage.linesRead, 3);
		assert.equal(report.sources.modelUsage.validCalls, 1);
		assert.equal(report.sources.modelUsage.invalidLines, 2);
		assert.ok(report.sources.modelUsage.issueCodes.includes("invalid_usage_lines"));
		const weekly = report.metrics.weeklyModelCost;
		assert.equal(weekly.amount, 1);
		assert.equal(weekly.status, "partial");
		assert.equal(weekly.complete, false);
		assert.equal(weekly.reason, "some_usage_unpriced_or_incomplete");
		assert.equal(weekly.usage.bySource.modelUsage.invalidUsageEntries, 0);
		assert.equal(weekly.usage.bySource.modelUsage.pricedEntries, 1);
	});

	it("符号链接被拒绝；超大有界文件不整份读入并显式标记不可读", () => {
		const outside = tempDir();
		const outsideFile = path.join(outside, "outside.jsonl");
		fs.writeFileSync(outsideFile, `${JSON.stringify(usageLine({ id: "outside" }))}\n`);
		const linked = tempDir();
		fs.mkdirSync(path.join(linked, "huoran"), { recursive: true });
		fs.symlinkSync(outsideFile, path.join(linked, "huoran", "model-usage.jsonl"));
		failed(run(["--data", linked, "--time-zone", TZ, "--as-of", AS_OF]), /symbolic link/);
		assert.equal(fs.readFileSync(outsideFile, "utf8"), `${JSON.stringify(usageLine({ id: "outside" }))}\n`);

		const huge = tempDir();
		const hugeFile = writeLog(huge, "");
		const fd = fs.openSync(hugeFile, "w");
		try { fs.ftruncateSync(fd, 8 * 1024 * 1024 + 1); } finally { fs.closeSync(fd); }
		const report = okJson(["--data", huge, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(report.sources.modelUsage.status, "corrupt");
		assert.ok(report.sources.modelUsage.issueCodes.includes("model_usage_file_too_large"));
		assert.equal(report.metrics.weeklyModelCost.amount, null);
		assert.equal(report.metrics.weeklyModelCost.status, "unavailable");
		assert.equal(report.metrics.weeklyModelCost.reason, "model_usage_unreadable");
	});

	it("超过旧 8MiB 上限的 64MiB 小行历史仍读取当周、去重并恢复坏行后的有效记录", () => {
		const data = tempDir();
		const dir = path.join(data, "huoran");
		fs.mkdirSync(dir, { recursive: true });
		const file = path.join(dir, "model-usage.jsonl");
		const usageJson = JSON.stringify(pricedStep());
		const lineFor = (id: string, at = OUTSIDE) => `{"id":"${id}","at":"${at}","operation":"practice_question","model":"${PRICED_MODEL}","usage":${usageJson}}\n`;
		const secret = "SECRET_MODEL_USAGE_LARGE_LINE";
		const fd = fs.openSync(file, "w");
		let historyCount = 0;
		let bytes = 0;
		try {
			while (bytes < 64 * 1024 * 1024 + 1024) {
				let batch = "";
				for (let index = 0; index < 2048; index += 1) {
					batch += lineFor(`call_history_${historyCount}`);
					historyCount += 1;
				}
				fs.writeSync(fd, batch);
				bytes += Buffer.byteLength(batch);
			}
			fs.writeSync(fd, `{ ${secret}\n`);
			fs.writeSync(fd, lineFor("call_after_bad", INSIDE));
			fs.writeSync(fd, lineFor("call_history_0", OUTSIDE));
			fs.writeSync(fd, lineFor("call_after_bad", INSIDE));
			fs.writeSync(fd, lineFor("call_week_2", INSIDE));
		} finally {
			fs.closeSync(fd);
		}
		assert.ok(fs.statSync(file).size > 64 * 1024 * 1024);
		const result = run(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(result.status, 0, String(result.stderr));
		assert.equal(String(result.stdout).includes(secret), false);
		const report = JSON.parse(String(result.stdout));
		assert.equal(report.sources.modelUsage.status, "partial");
		assert.equal(report.sources.modelUsage.linesRead, historyCount + 5);
		assert.equal(report.sources.modelUsage.validCalls, historyCount + 2);
		assert.equal(report.sources.modelUsage.invalidLines, 1);
		assert.equal(report.sources.modelUsage.duplicatesSkipped, 2);
		assert.deepEqual(report.sources.modelUsage.issueCodes, ["invalid_usage_lines"]);
		const weekly = report.metrics.weeklyModelCost;
		assert.equal(weekly.amount, 2);
		assert.equal(weekly.status, "partial");
		assert.equal(weekly.complete, false);
		assert.equal(weekly.usage.inWindowEntries, 2);
		assert.equal(weekly.usage.pricedEntries, 2);
		assert.equal(weekly.usage.outsideWindowEntries, historyCount);
		assert.equal(weekly.usage.duplicatesSkipped, 2);
	});

	it("末块未读满且最后一行没有换行符时，不拼接上一块残留内容", () => {
		const data = tempDir();
		const record = JSON.stringify(usageLine({ id: "last-record" }));
		// 第一块在末行长度之后刻意留下一个非空行，模拟复用读取缓冲区。
		const padding = " ".repeat(900) + JSON.stringify(usageLine({ id: "older", at: OUTSIDE })) + "\n";
		assert.ok(Buffer.byteLength(record) < 900);
		const first = padding + "\n".repeat(64 * 1024 - Buffer.byteLength(padding));
		writeLog(data, first + record);
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(report.sources.modelUsage.status, "ok");
		assert.equal(report.sources.modelUsage.validCalls, 2);
		assert.equal(report.sources.modelUsage.invalidLines, 0);
		assert.equal(report.metrics.weeklyModelCost.amount, 1);
	});

	it("超大单行按块跳过不缓存，后续坏行与有效行仍可恢复", () => {
		const data = tempDir();
		const file = writeLog(data, "");
		const fd = fs.openSync(file, "w");
		try {
			fs.writeSync(fd, Buffer.alloc(8 * 1024 * 1024 + 1, 0x7b));
			fs.writeSync(fd, "\n{ broken\n");
			fs.writeSync(fd, `${JSON.stringify(usageLine({ id: "call_recovered" }))}\n`);
		} finally {
			fs.closeSync(fd);
		}
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(report.sources.modelUsage.status, "partial");
		assert.equal(report.sources.modelUsage.linesRead, 3);
		assert.equal(report.sources.modelUsage.validCalls, 1);
		assert.equal(report.sources.modelUsage.invalidLines, 2);
		assert.ok(report.sources.modelUsage.issueCodes.includes("model_usage_file_too_large"));
		assert.ok(report.sources.modelUsage.issueCodes.includes("invalid_usage_lines"));
		const weekly = report.metrics.weeklyModelCost;
		assert.equal(weekly.amount, 1);
		assert.equal(weekly.status, "partial");
		assert.equal(weekly.complete, false);
	});
});
