/**
 * --first-lesson 本机示范课导出 JSON 的独立契约测试。
 * 所有夹具都落在系统临时目录；不读取仓库 data/ 或任何真实用户文件。
 */
import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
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

function tempDir(prefix = "huoran-first-lesson-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	roots.push(dir);
	return dir;
}

type RunResult = SpawnSyncReturns<string>;

function run(args: string[]): RunResult {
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

function failed(result: RunResult, pattern: RegExp): void {
	assert.notEqual(result.status, 0, `expected failure, stdout=${String(result.stdout)}`);
	assert.equal(result.stdout, "", "失败时不得输出报告");
	assert.match(String(result.stderr), pattern);
}

const AS_OF = "2026-12-28T02:00:00.000Z";
const AS_OF_MS = Date.parse(AS_OF);
const TZ = "Asia/Shanghai";

const OLD_FIRST_OPEN = {
	value: null,
	status: "unsupported",
	reason: "no_reliable_first_open_or_first_lesson_timestamp",
	definition: "Not derivable from local records: there is no first-open event and no explicit lesson-start timestamp; chat createdAt/updatedAt are not opens and the transcript teaching boundary is not a lesson start",
};
const OLD_COMPLETION_RATE = {
	value: null,
	status: "unsupported",
	reason: "no_reliable_completion_signal",
	definition: "Not derivable from local records: no course or session completion record exists; asking questions is not mastery and topic mastery is not course completion",
};

function writeExport(dir: string, value: unknown, name = "first-lesson.json"): string {
	const file = path.join(dir, name);
	fs.writeFileSync(file, JSON.stringify(value));
	return file;
}

function writeRaw(dir: string, text: string, name = "first-lesson.json"): string {
	const file = path.join(dir, name);
	fs.writeFileSync(file, text);
	return file;
}

function validExport(overrides: Record<string, unknown> = {}) {
	return {
		format: "huoran-first-lesson",
		version: 1,
		openedAt: AS_OF_MS - 120_000,
		startedAt: AS_OF_MS - 105_000,
		completedAt: AS_OF_MS,
		...overrides,
	};
}

describe("--first-lesson 参数、帮助与未指定兼容", () => {
	it("--help 列出 --first-lesson；未指定时旧 unsupported 结果逐字段不变", () => {
		const help = run(["--help"]);
		assert.equal(help.status, 0);
		assert.match(help.stdout, /--first-lesson/);
		assert.match(help.stdout, /read-only/i);

		const data = path.join(tempDir(), "missing-data");
		const report = okJson(["--data", data, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.deepEqual(report.metrics.firstOpenToFirstLesson, OLD_FIRST_OPEN);
		assert.deepEqual(report.metrics.completionRate, OLD_COMPLETION_RATE);
	});

	it("缺值、空值、重复参数与路径穿越均失败且不回显输入路径", () => {
		failed(run(["--first-lesson"]), /--first-lesson requires a value/);
		failed(run(["--first-lesson="]), /--first-lesson requires a value/);
		failed(run(["--first-lesson", "a.json", "--first-lesson", "b.json"]), /Duplicate option: --first-lesson/);
		failed(run(["--first-lesson=a.json", "--first-lesson", "b.json"]), /Duplicate option: --first-lesson/);

		const traversal = "../PRIVATE-FIRST-LESSON.json";
		const result = run(["--first-lesson", traversal, "--as-of", AS_OF]);
		failed(result, /path traversal/);
		assert.equal(String(result.stderr).includes("PRIVATE-FIRST-LESSON"), false);
	});
});

describe("--first-lesson 成功指标与隐私边界", () => {
	it("完成导出：秒数、到开始耗时、作答耗时与单样本完成率，且不输出内容/时间戳/路径", () => {
		const dir = tempDir();
		const file = writeExport(dir, validExport(), "PRIVATE-EXPORT-NAME.json");
		const missingData = path.join(dir, "no-data-here");
		const result = run(["--first-lesson", file, "--data", missingData, "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(result.status, 0, String(result.stderr));
		const stdout = String(result.stdout);
		const report = JSON.parse(stdout);

		assert.deepEqual(
			{
				value: report.metrics.firstOpenToFirstLesson.value,
				unit: report.metrics.firstOpenToFirstLesson.unit,
				status: report.metrics.firstOpenToFirstLesson.status,
				reason: report.metrics.firstOpenToFirstLesson.reason,
				timeToStartSeconds: report.metrics.firstOpenToFirstLesson.timeToStartSeconds,
				answeringSeconds: report.metrics.firstOpenToFirstLesson.answeringSeconds,
			},
			{ value: 120, unit: "seconds", status: "ok", reason: null, timeToStartSeconds: 15, answeringSeconds: 105 },
		);
		assert.match(report.metrics.firstOpenToFirstLesson.definition, /seconds/);
		assert.match(report.metrics.firstOpenToFirstLesson.definition, /first visible demo lesson open to completion of the three-question practice submission/i);
		assert.match(report.metrics.firstOpenToFirstLesson.definition, /timeToStartSeconds/);
		assert.match(report.metrics.firstOpenToFirstLesson.definition, /answeringSeconds/);

		assert.equal(report.metrics.completionRate.value, 1);
		assert.equal(report.metrics.completionRate.status, "ok");
		assert.equal(report.metrics.completionRate.reason, null);
		assert.match(report.metrics.completionRate.definition, /single started local first-lesson sample/);
		assert.match(report.metrics.completionRate.definition, /not a score, mastery, or population completion rate/);

		assert.equal(stdout.includes(file), false, "不得输出文件路径");
		assert.equal(stdout.includes("PRIVATE-EXPORT-NAME"), false, "不得输出文件名");
		for (const timestamp of [AS_OF_MS - 120_000, AS_OF_MS - 105_000, AS_OF_MS].map(String)) {
			assert.equal(stdout.includes(timestamp), false, "不得输出时间戳");
		}
		for (const field of ["openedAt", "startedAt", "completedAt"]) {
			assert.equal(stdout.includes(field), false, `不得输出导出字段 ${field}`);
		}
		assert.equal(stdout.includes(new Date(AS_OF_MS - 120_000).toISOString()), false, "不得输出 ISO 时间戳");
		assert.equal("openedAt" in report.metrics.firstOpenToFirstLesson, false);
		assert.equal("startedAt" in report.metrics.firstOpenToFirstLesson, false);
		assert.equal("completedAt" in report.metrics.firstOpenToFirstLesson, false);
		assert.equal(fs.existsSync(missingData), false, "只读 CLI 不得创建数据目录");
	});

	it("completedAt 为 null：value 与作答耗时 null、诚实 incomplete 状态，完成率为 0", () => {
		const dir = tempDir();
		const file = writeExport(dir, validExport({ startedAt: AS_OF_MS - 101_000, completedAt: null }));
		const report = okJson([`--first-lesson=${file}`, "--data", path.join(dir, "missing"), "--time-zone", TZ, "--as-of", AS_OF]);

		assert.equal(report.metrics.firstOpenToFirstLesson.value, null);
		assert.equal(report.metrics.firstOpenToFirstLesson.unit, "seconds");
		assert.equal(report.metrics.firstOpenToFirstLesson.status, "incomplete");
		assert.equal(report.metrics.firstOpenToFirstLesson.reason, "first_lesson_not_completed");
		assert.equal(report.metrics.firstOpenToFirstLesson.timeToStartSeconds, 19);
		assert.equal(report.metrics.firstOpenToFirstLesson.answeringSeconds, null);

		assert.equal(report.metrics.completionRate.value, 0);
		assert.equal(report.metrics.completionRate.status, "ok");
	});

	it("等于 --as-of 的时间戳合法，零耗时给出真实 0 而非缺失", () => {
		const dir = tempDir();
		const file = writeExport(dir, {
			format: "huoran-first-lesson",
			version: 1,
			openedAt: AS_OF_MS,
			startedAt: AS_OF_MS,
			completedAt: AS_OF_MS,
		});
		const report = okJson(["--first-lesson", file, "--data", path.join(dir, "missing"), "--time-zone", TZ, "--as-of", AS_OF]);
		assert.equal(report.metrics.firstOpenToFirstLesson.value, 0);
		assert.equal(report.metrics.firstOpenToFirstLesson.status, "ok");
		assert.equal(report.metrics.firstOpenToFirstLesson.timeToStartSeconds, 0);
		assert.equal(report.metrics.firstOpenToFirstLesson.answeringSeconds, 0);
		assert.equal(report.metrics.completionRate.value, 1);
	});
});

describe("--first-lesson 严格校验与拒绝语义", () => {
	it("非普通文件、符号链接、过大、非法 JSON、额外键、错误字段/时间戳/顺序/未来全部失败且不泄露数据", () => {
		const dir = tempDir();
		const missing = path.join(dir, "NO-SUCH-EXPORT.json");
		failed(run(["--first-lesson", missing, "--as-of", AS_OF]), /--first-lesson file cannot be inspected/);
		assert.equal(String(run(["--first-lesson", missing, "--as-of", AS_OF]).stderr).includes("NO-SUCH-EXPORT"), false);

		const directory = path.join(dir, "export-dir");
		fs.mkdirSync(directory);
		failed(run(["--first-lesson", directory, "--as-of", AS_OF]), /regular file/);

		const real = writeExport(dir, validExport(), "real.json");
		const link = path.join(dir, "link.json");
		fs.symlinkSync(real, link);
		failed(run(["--first-lesson", link, "--as-of", AS_OF]), /symbolic link/);

		const oversized = path.join(dir, "oversized.json");
		fs.writeFileSync(oversized, `${JSON.stringify(validExport())}${" ".repeat(4200)}`);
		failed(run(["--first-lesson", oversized, "--as-of", AS_OF]), /4 KiB/);

		const broken = writeRaw(dir, "{SECRET_BROKEN_JSON", "broken.json");
		const brokenResult = run(["--first-lesson", broken, "--as-of", AS_OF]);
		failed(brokenResult, /valid JSON/);
		assert.equal(String(brokenResult.stderr).includes("SECRET_BROKEN_JSON"), false);

		const arrayFile = writeRaw(dir, "[]", "array.json");
		failed(run(["--first-lesson", arrayFile, "--as-of", AS_OF]), /must be an object/);

		const extra = writeExport(dir, validExport({ browser: "SECRET_BROWSER_UA" }), "extra.json");
		const extraResult = run(["--first-lesson", extra, "--as-of", AS_OF]);
		failed(extraResult, /exactly format, version, openedAt, startedAt and completedAt/);
		assert.equal(String(extraResult.stderr).includes("SECRET_BROWSER_UA"), false);

		const missingKey = validExport();
		delete (missingKey as Record<string, unknown>).completedAt;
		const missingKeyFile = writeExport(dir, missingKey, "missing-key.json");
		failed(run(["--first-lesson", missingKeyFile, "--as-of", AS_OF]), /exactly format/);

		const wrongFormat = writeExport(dir, validExport({ format: "other" }), "wrong-format.json");
		failed(run(["--first-lesson", wrongFormat, "--as-of", AS_OF]), /format/);

		const wrongVersion = writeExport(dir, validExport({ version: 2 }), "wrong-version.json");
		failed(run(["--first-lesson", wrongVersion, "--as-of", AS_OF]), /version must be 1/);

		const invalidTimestamps: Record<string, unknown>[] = [
			validExport({ openedAt: String(AS_OF_MS - 120_000) }),
			validExport({ startedAt: 0 }),
			validExport({ openedAt: 1000.5, startedAt: 2000 }),
			validExport({ completedAt: "2026-12-28T02:00:00.000Z" }),
			validExport({ openedAt: Number.MAX_SAFE_INTEGER + 1, startedAt: Number.MAX_SAFE_INTEGER + 1, completedAt: null }),
		];
		for (const [index, value] of invalidTimestamps.entries()) {
			const file = writeExport(dir, value, `bad-time-${index}.json`);
			failed(run(["--first-lesson", file, "--as-of", AS_OF]), /positive safe-integer UTC milliseconds/);
		}

		const badOrderAfter = writeExport(dir, validExport({ openedAt: AS_OF_MS - 10_000, startedAt: AS_OF_MS - 20_000 }), "order-after.json");
		failed(run(["--first-lesson", badOrderAfter, "--as-of", AS_OF]), /openedAt must not be after startedAt/);

		const badOrderBefore = writeExport(dir, validExport({ completedAt: AS_OF_MS - 110_000 }), "order-before.json");
		failed(run(["--first-lesson", badOrderBefore, "--as-of", AS_OF]), /completedAt must not be before startedAt/);

		const futureCompleted = writeExport(dir, validExport({ completedAt: AS_OF_MS + 1 }), "future-completed.json");
		failed(run(["--first-lesson", futureCompleted, "--as-of", AS_OF]), /future|later than --as-of/);

		const futureOpened = writeExport(dir, validExport({ openedAt: AS_OF_MS + 1, startedAt: AS_OF_MS + 1, completedAt: null }), "future-opened.json");
		failed(run(["--first-lesson", futureOpened, "--as-of", AS_OF]), /future/);
	});
});
