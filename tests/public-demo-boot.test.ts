/**
 * 公开演示 SSR 加载 server barrel（及其导入链）的启动隔离回归。
 *
 * 每个场景都在独立子进程中运行，并在动态导入任何应用模块前替换 fs 入口，
 * 记录对临时个人数据/凭据目录的全部访问；因此能捕获模块载入阶段的隐式读文件、
 * 删旧账本或回填 process.env。所有夹具都在临时目录，不触碰真实用户文件。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const CHILD_FLAG = "LH_PUBLIC_BOOT_CHILD";
const BINDING_ID = "a".repeat(32);
const BASE_URL = "http://fixture.invalid/v1";
const FILE_KEY = "sk-or-fixture-public-boot-0123456789";
const UNKNOWN_KEY = "fixture-unknown-private-value";
const SYSTEM_OVERRIDE = "PRIVATE SYSTEM OVERRIDE FIXTURE";
const TEACHER_OVERRIDE = "PRIVATE TEACHER OVERRIDE FIXTURE 7f3a";

type Fixture = {
	root: string;
	data: string;
	authFile: string;
	home: string;
};

function writeJson(file: string, value: unknown): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, `${JSON.stringify(value, null, "\t")}\n`);
}

function createFixture(root: string): Fixture {
	const data = path.join(root, "data");
	const authFile = path.join(root, "auth", "auth.json");
	const home = path.join(root, "home");
	fs.mkdirSync(data, { recursive: true });
	fs.mkdirSync(path.dirname(authFile), { recursive: true });
	fs.mkdirSync(home, { recursive: true });

	writeJson(path.join(data, "settings.json"), {
		version: 1,
		appearance: { theme: "catppuccin-mocha" },
		customProvider: {
			credentialBindingId: BINDING_ID,
			authMode: "keyless",
			baseUrl: BASE_URL,
			models: [{ id: "fixture-model" }],
		},
	});
	writeJson(authFile, {
		OPENROUTER_API_KEY: FILE_KEY,
		FUTURE_PRIVATE_KEY: UNKNOWN_KEY,
		__learnharness_custom_provider_binding: JSON.stringify({
			version: 1,
			id: BINDING_ID,
			baseUrl: BASE_URL,
			authMode: "keyless",
		}),
	});
	for (const dir of ["prompts", "prompts/teacher", "graph", "chats", "huoran", "themes"]) {
		fs.mkdirSync(path.join(data, dir), { recursive: true });
	}
	fs.writeFileSync(path.join(data, "prompts", "system-prompt.md"), SYSTEM_OVERRIDE);
	fs.writeFileSync(path.join(data, "prompts", "teacher", "20-teaching.md"), TEACHER_OVERRIDE);
	fs.writeFileSync(path.join(data, "graph", "edges.jsonl"), '{"legacy":true}\n');
	fs.writeFileSync(path.join(data, "graph", "events.jsonl"), '{"legacy":true}\n');
	writeJson(path.join(data, "graph", "format.json"), { version: 1 });
	writeJson(path.join(data, "chats", "chat_fixture.json"), { id: "chat_fixture", title: "private chat" });
	writeJson(path.join(data, "huoran", "memory.json"), { profile: { name: "private learner" }, entries: [] });
	fs.writeFileSync(path.join(data, "huoran", "learning.sqlite"), "private learning fixture");
	writeJson(path.join(data, "model-catalog.json"), { version: 1, providers: {} });
	writeJson(path.join(data, "themes", "private.json"), { id: "private", name: "Private", mode: "dark", colors: {} });
	for (const name of ["chatgpt-credentials.json", "github-copilot-credentials.json", "xai-credentials.json"]) {
		writeJson(path.join(path.dirname(authFile), name), { fixture: name });
	}
	writeJson(path.join(home, ".claude.json"), { fixture: "home" });
	writeJson(path.join(home, ".config", "fixture", "credentials.json"), { fixture: "xdg" });
	return { root, data, authFile, home };
}

function snapshotTree(root: string): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (dir: string) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else out[path.relative(root, full)] = fs.readFileSync(full).toString("base64");
		}
	};
	walk(root);
	return out;
}

function childEnv(fixture: Fixture, extra: Record<string, string>): NodeJS.ProcessEnv {
	return {
		PATH: process.env.PATH,
		HOME: fixture.home,
		USERPROFILE: fixture.home,
		XDG_CONFIG_HOME: path.join(fixture.home, ".config"),
		NODE_ENV: "test",
		NEXT_RUNTIME: "nodejs",
		LH_DATA_DIR: fixture.data,
		LH_AUTH_FILE: fixture.authFile,
		LH_IGNORE_ENV_KEYS: "0",
		[CHILD_FLAG]: "1",
		LH_PUBLIC_BOOT_FIXTURE_ROOT: fixture.root,
		...extra,
	};
}

type ChildResult = {
	mode: string;
	isPublicDemo: boolean;
	importAccesses: string[];
	totalAccesses: string[];
	backfilledKey: string | null;
	unknownBackfilled: string | null;
	customProviderRegistered: boolean;
	overriddenHasTeacherOverride?: boolean;
	defaultHasTeacherOverride?: boolean;
	defaultHasSourcePrompt?: boolean;
};

async function runChildProbe(): Promise<void> {
	const mode = process.env.LH_PUBLIC_BOOT_MODE === "private" ? "private" : "public";
	const fixtureRoot = path.resolve(process.env.LH_PUBLIC_BOOT_FIXTURE_ROOT!);
	const accesses: string[] = [];
	let recording = false;

	const pathOf = (value: unknown): string | undefined => {
		if (typeof value === "string") return path.resolve(value);
		if (Buffer.isBuffer(value)) return path.resolve(value.toString());
		if (value instanceof URL && value.protocol === "file:") return path.resolve(fileURLToPath(value));
		return undefined;
	};
	const twoPathOps = new Set(["rename", "renameSync", "copyFile", "copyFileSync", "cp", "cpSync"]);
	const record = (op: string, args: unknown[]) => {
		if (!recording) return;
		const candidates = twoPathOps.has(op) ? args.slice(0, 2) : args.slice(0, 1);
		for (const arg of candidates) {
			const target = pathOf(arg);
			if (!target) continue;
			if (target === fixtureRoot || target.startsWith(fixtureRoot + path.sep)) {
				accesses.push(`${op}:${target}`);
			}
		}
	};
	const wrap = (owner: Record<string, unknown>, name: string, label: string) => {
		const original = owner[name];
		if (typeof original !== "function") return;
		owner[name] = function (this: unknown, ...args: unknown[]) {
			record(label, args);
			return Reflect.apply(original, this, args);
		};
	};

	const syncNames = [
		"readFileSync", "readFile", "readdirSync", "readdir", "existsSync", "statSync", "stat", "lstatSync", "lstat",
		"accessSync", "access", "openSync", "open", "opendirSync", "opendir", "realpathSync", "realpath",
		"createReadStream", "createWriteStream", "writeFileSync", "writeFile", "appendFileSync", "appendFile",
		"mkdirSync", "mkdir", "rmSync", "rm", "rmdirSync", "rmdir", "unlinkSync", "unlink", "renameSync", "rename",
		"copyFileSync", "copyFile", "cpSync", "cp", "chmodSync", "chmod", "watch", "watchFile",
	];
	for (const name of syncNames) wrap(fs as unknown as Record<string, unknown>, name, name);
	const promises = fs.promises as unknown as Record<string, unknown>;
	for (const name of [
		"readFile", "readdir", "stat", "lstat", "access", "open", "opendir", "realpath", "writeFile", "appendFile",
		"mkdir", "rm", "rmdir", "unlink", "rename", "copyFile", "cp", "chmod",
	]) wrap(promises, `promises.${name}`, `promises.${name}`);
	syncBuiltinESMExports();

	recording = true;
	const server = await import("../src/server/index.ts");
	const importAccesses = [...accesses];
	const result: ChildResult = {
		mode,
		isPublicDemo: server.isPublicDemo(),
		importAccesses,
		totalAccesses: [],
		backfilledKey: process.env.OPENROUTER_API_KEY ?? null,
		unknownBackfilled: process.env.FUTURE_PRIVATE_KEY ?? null,
		customProviderRegistered: false,
	};

	if (mode === "public") {
		// 额外验证公开入口的防御性 no-op 与启动钩子；两者同样不得触碰个人文件。
		server.initAuthEnv();
		server.syncCustomProvider();
		const instrumentation = await import("../instrumentation.ts");
		await instrumentation.register();
		const { piModels } = await import("../src/agent/models.ts");
		result.customProviderRegistered = Boolean(piModels().getProvider("custom"));
		result.backfilledKey = process.env.OPENROUTER_API_KEY ?? null;
		result.unknownBackfilled = process.env.FUTURE_PRIVATE_KEY ?? null;
	} else {
		const { piModels } = await import("../src/agent/models.ts");
		result.customProviderRegistered = Boolean(piModels().getProvider("custom"));
		const { composeInstructions } = await import("../src/agent/teacher-agent.ts");
		const overridden = composeInstructions("teacher", { "teacher/20-teaching.md": true });
		const defaults = composeInstructions("teacher");
		result.overriddenHasTeacherOverride = overridden.includes(TEACHER_OVERRIDE);
		result.defaultHasTeacherOverride = defaults.includes(TEACHER_OVERRIDE);
		result.defaultHasSourcePrompt = defaults.includes("one step at a time");
	}

	result.totalAccesses = [...accesses];
	process.stdout.write(`${JSON.stringify(result)}\n`);
}

function runChild(fixture: Fixture, mode: "public" | "private", extraEnv: Record<string, string> = {}): ChildResult {
	const result = spawnSync(
		process.execPath,
		["--import", "tsx", fileURLToPath(import.meta.url)],
		{
			cwd: process.cwd(),
			env: childEnv(fixture, { LH_PUBLIC_BOOT_MODE: mode, ...extraEnv }),
			encoding: "utf8",
			timeout: 45_000,
		},
	);
	assert.ifError(result.error);
	assert.equal(result.status, 0, `child failed (${result.status}): ${result.stderr}\n${result.stdout}`);
	const lastLine = result.stdout.trim().split("\n").at(-1);
	assert.ok(lastLine, `child produced no JSON output: ${result.stderr}`);
	return JSON.parse(lastLine) as ChildResult;
}

if (process.env[CHILD_FLAG] === "1") {
	await runChildProbe();
} else {
	const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-public-boot-"));
	let seq = 0;
	const freshFixture = (): Fixture => createFixture(path.join(TMP, `case-${++seq}`));
	after(() => fs.rmSync(TMP, { recursive: true, force: true }));

	for (const [label, publicEnv] of [
		["LH_PUBLIC_DEMO=1", { LH_PUBLIC_DEMO: "1" }],
		["VERCEL=1", { VERCEL: "1" }],
		["VERCEL_ENV=preview", { VERCEL_ENV: "preview" }],
	] as const) {
		test(`公开模式（${label}）：导入 server barrel 不访问个人凭据、设置、学习文件也不回填 env`, () => {
			const fixture = freshFixture();
			const before = snapshotTree(fixture.root);
			const result = runChild(fixture, "public", publicEnv);

			assert.equal(result.isPublicDemo, true);
			assert.deepEqual(result.importAccesses, [], "模块载入阶段不得访问个人目录");
			assert.deepEqual(result.totalAccesses, [], "公开入口与启动钩子也不得访问个人目录");
			assert.equal(result.backfilledKey, null, "不得把 auth.json 密钥回填到 env");
			assert.equal(result.unknownBackfilled, null, "不得把未知文件密钥回填到 env");
			assert.equal(result.customProviderRegistered, false, "公开模式不得注册读取个人设置的模型源");
			assert.deepEqual(snapshotTree(fixture.root), before, "公开加载不得改写或删除个人文件");
		});
	}

	test("私有模式：保持密钥回填、自定义模型、提示词覆盖与旧账本清理", () => {
		const fixture = freshFixture();
		const expectedAuth = fs.readFileSync(fixture.authFile, "utf8");
		const expectedSettings = fs.readFileSync(path.join(fixture.data, "settings.json"), "utf8");
		const result = runChild(fixture, "private");

		assert.equal(result.isPublicDemo, false);
		assert.equal(result.backfilledKey, FILE_KEY, "启动仍回填 env");
		assert.equal(result.unknownBackfilled, UNKNOWN_KEY);
		assert.equal(result.customProviderRegistered, true, "自定义模型源仍完成启动同步");
		assert.equal(result.overriddenHasTeacherOverride, true, "提示词覆盖仍生效");
		assert.equal(result.defaultHasTeacherOverride, false);
		assert.equal(result.defaultHasSourcePrompt, true, "默认提示词仍来自源文件");
		assert.ok(result.importAccesses.some((entry) => entry.includes("auth.json")), "监测器应捕获私有启动读取 auth.json");
		assert.ok(result.importAccesses.some((entry) => entry.includes("settings.json")), "监测器应捕获私有启动读取 settings.json");
		assert.ok(result.importAccesses.some((entry) => entry.includes("edges.jsonl")), "监测器应捕获旧账本探测");
		assert.equal(fs.existsSync(path.join(fixture.data, "graph", "edges.jsonl")), false, "私有启动仍清理旧账本");
		assert.equal(fs.existsSync(path.join(fixture.data, "graph", "events.jsonl")), false);
		assert.equal(fs.readFileSync(fixture.authFile, "utf8"), expectedAuth);
		assert.equal(fs.readFileSync(path.join(fixture.data, "settings.json"), "utf8"), expectedSettings);
		assert.equal(fs.readFileSync(path.join(fixture.data, "prompts", "teacher", "20-teaching.md"), "utf8"), TEACHER_OVERRIDE);
	});
}
