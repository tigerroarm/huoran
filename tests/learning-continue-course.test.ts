import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

const root = mkdtempSync(join(tmpdir(), "huoran-continue-course-"));
const dataDir = join(root, "data");
const previousEnv = new Map<string, string | undefined>();
for (const key of ["LH_DATA_DIR", "LH_AUTH_FILE", "LH_IGNORE_ENV_KEYS", "LH_PUBLIC_DEMO", "VERCEL", "VERCEL_ENV"]) {
	previousEnv.set(key, process.env[key]);
}
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
delete process.env.VERCEL;
delete process.env.VERCEL_ENV;

after(() => {
	for (const [key, value] of previousEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(root, { recursive: true, force: true });
});

const { calculusCourse } = await import("../src/core/course-pack.ts");
const { LearningLedger, learningFile } = await import("../src/store/learning.ts");
const { addPracticeQuestion, createLearningCourse, exportCourse } = await import("../src/server/learning-courses.ts");
const { runLocalCommand } = await import("../src/server/learning-service.ts");
const { learningPost } = await import("../src/server/learning-http.ts");

const T0 = Date.parse("2026-12-27T00:00:00.000Z");

function bench(t: { after(fn: () => void): void }) {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = (command: Parameters<typeof runLocalCommand>[1], at = T0) =>
		store.transaction(() => runLocalCommand(store, command, at));
	return { store, run };
}

function courseCount(): number {
	const store = new LearningLedger(learningFile());
	try { return store.courses().length; } finally { store.close(); }
}

test("继续内置导数课首次新建，重复、改名、归档与恢复都接续同一门课且不写示范作答", t => {
	const { store, run } = bench(t);
	const first = run({ action: "continue-course", pack: "calculus" }, T0);
	assert.deepEqual(Object.keys(first).sort(), ["courseId", "courseState"]);
	assert.equal(first.courseState, "created");
	const courseId = first.courseId!;
	const course = store.course(courseId)!;
	assert.equal(course.builtinPack, "calculus");
	assert.equal(course.archivedAt, undefined);
	assert.equal(store.courses().length, 1);
	assert.deepEqual(store.topics(courseId).map(topic => topic.title), calculusCourse.topics.map(topic => topic.title));
	const questions = store.questions(courseId);
	assert.equal(questions.length, 12);
	assert.ok(questions.every(question => question.source === "course"));
	assert.equal(store.attempts().length, 0);
	const exported = exportCourse(store, courseId);
	assert.equal(exported.title, calculusCourse.title);
	assert.equal(exported.goal, calculusCourse.goal);
	assert.deepEqual(exported.topics.map(topic => topic.title), calculusCourse.topics.map(topic => topic.title));
	assert.equal(exported.topics.reduce((total, topic) => total + topic.questions.length, 0), 12);
	assert.equal("builtinPack" in exported, false);
	assert.equal(JSON.stringify(exported).includes("builtinPack"), false);

	assert.deepEqual(run({ action: "continue-course", pack: "calculus" }, T0 + 1000), { courseId, courseState: "active" });
	assert.equal(store.courses().length, 1);
	assert.equal(store.attempts().length, 0);

	assert.deepEqual(run({ action: "update", courseId, title: "我改名的导数课", goal: "新的目标", minutes: 35 }, T0 + 2000), { courseId });
	assert.deepEqual(run({ action: "continue-course", pack: "calculus" }, T0 + 3000), { courseId, courseState: "active" });
	assert.equal(store.course(courseId)!.title, "我改名的导数课");
	assert.equal(store.course(courseId)!.builtinPack, "calculus");

	const archivedAt = T0 + 4000;
	run({ action: "archive", courseId, archived: true }, archivedAt);
	const archived = run({ action: "continue-course", pack: "calculus" }, T0 + 5000);
	assert.deepEqual(archived, { courseId, courseState: "archived" });
	assert.equal(store.course(courseId)!.archivedAt, archivedAt);
	assert.equal(store.courses().length, 1);

	run({ action: "archive", courseId, archived: false }, T0 + 6000);
	assert.deepEqual(run({ action: "continue-course", pack: "calculus" }, T0 + 7000), { courseId, courseState: "active" });
	assert.equal("archivedAt" in store.course(courseId)!, false);
	assert.equal(store.attempts().length, 0);
});

test("普通 import 仍显式允许多份；多个副本优先在学且按最近学习时间接续", t => {
	const { store, run } = bench(t);
	const a = run({ action: "import", pack: "calculus" }, T0).courseId!;
	const b = run({ action: "import", pack: "calculus" }, T0 + 1).courseId!;
	assert.notEqual(a, b);
	assert.equal(store.course(a)!.builtinPack, "calculus");
	assert.equal(store.course(b)!.builtinPack, "calculus");
	assert.equal(store.courses().length, 2);

	// 都未学习时按创建时间和插入顺序稳定取最新副本。
	assert.deepEqual(run({ action: "continue-course", pack: "calculus" }, T0 + 2), { courseId: b, courseState: "active" });

	const topicA = store.topics(a)[0]!;
	const topicB = store.topics(b)[0]!;
	run({ action: "understood", topicId: topicA.id }, T0 + 10);
	assert.deepEqual(run({ action: "continue-course", pack: "calculus" }, T0 + 11), { courseId: a, courseState: "active" });
	run({ action: "understood", topicId: topicB.id }, T0 + 20);
	assert.deepEqual(run({ action: "continue-course", pack: "calculus" }, T0 + 21), { courseId: b, courseState: "active" });

	// 归档最近学习过的 b 后仍优先在学的 a；全部归档则只报告最近学习的归档副本且不恢复。
	run({ action: "archive", courseId: b, archived: true }, T0 + 30);
	assert.deepEqual(run({ action: "continue-course", pack: "calculus" }, T0 + 31), { courseId: a, courseState: "active" });
	run({ action: "archive", courseId: a, archived: true }, T0 + 32);
	assert.deepEqual(run({ action: "continue-course", pack: "calculus" }, T0 + 33), { courseId: b, courseState: "archived" });
	assert.equal(store.course(b)!.archivedAt, T0 + 30);
	assert.equal(store.course(a)!.archivedAt, T0 + 32);
	assert.equal(store.courses().length, 2);
});

test("同名自建与改动内容的普通导入不被误认，且不会扫描无关课程的题目", t => {
	const { store, run } = bench(t);
	const selfBuiltId = run({
		action: "create",
		course: { title: calculusCourse.title, goal: calculusCourse.goal, topics: calculusCourse.topics.map(topic => topic.title) },
	}, T0).courseId!;
	assert.equal(store.course(selfBuiltId)!.builtinPack, undefined);

	const tampered = structuredClone(calculusCourse);
	const changedQuestion = tampered.topics[0]!.questions[0]!;
	changedQuestion.answer = (changedQuestion.answer + 1) % changedQuestion.options.length;
	changedQuestion.errorPatterns = changedQuestion.options.map(() => "");
	const tamperedId = run({ action: "import", pack: tampered }, T0 + 1).courseId!;
	assert.equal(store.course(tamperedId)!.builtinPack, undefined);

	const readCourseIds: Array<string | undefined> = [];
	const originalQuestions = store.questions;
	const boundQuestions = store.questions.bind(store);
	store.questions = ((courseId?: string) => {
		readCourseIds.push(courseId);
		return boundQuestions(courseId);
	}) as typeof store.questions;
	let createdId: string;
	try {
		const created = run({ action: "continue-course", pack: "calculus" }, T0 + 2);
		assert.equal(created.courseState, "created");
		createdId = created.courseId!;
	} finally {
		store.questions = originalQuestions;
	}
	assert.notEqual(createdId, selfBuiltId);
	assert.notEqual(createdId, tamperedId);
	assert.equal(store.course(createdId)!.builtinPack, "calculus");
	assert.equal(readCourseIds.includes(selfBuiltId), false, "同名自建课只核对知识点即排除，不读题目");
	assert.equal(readCourseIds.includes(undefined), false, "禁止全库扫描题目");
	assert.equal(store.courses().length, 3);
	assert.deepEqual(run({ action: "continue-course", pack: "calculus" }, T0 + 3), { courseId: createdId, courseState: "active" });
});

test("无身份字段的旧内置课靠完整内容证据识别，改名和已有生成题后仍接续原课", t => {
	const { store, run } = bench(t);
	const legacy = store.transaction(() => createLearningCourse(store, {
		title: "旧版本地导数课",
		goal: calculusCourse.goal,
		topics: calculusCourse.topics.map(topic => topic.title),
		minutes: 15,
	}, T0, calculusCourse));
	assert.equal(legacy.builtinPack, undefined);
	const legacyTopic = store.topics(legacy.id)[0]!;
	store.transaction(() => addPracticeQuestion(store, legacyTopic.id, {
		prompt: "旧课里模型后续生成的题",
		options: ["甲", "乙"],
		answer: 0,
		explanation: "生成题解析",
	}, "generated"));

	assert.deepEqual(run({ action: "continue-course", pack: "calculus" }, T0 + 1), { courseId: legacy.id, courseState: "active" });
	assert.equal(store.courses().length, 1);
	assert.equal(store.course(legacy.id)!.builtinPack, undefined);

	run({ action: "update", courseId: legacy.id, title: "旧课已经改名", goal: "目标也改了", minutes: 40 }, T0 + 2);
	assert.deepEqual(run({ action: "continue-course", pack: "calculus" }, T0 + 3), { courseId: legacy.id, courseState: "active" });
	run({ action: "archive", courseId: legacy.id, archived: true }, T0 + 4);
	assert.deepEqual(run({ action: "continue-course", pack: "calculus" }, T0 + 5), { courseId: legacy.id, courseState: "archived" });
	assert.equal(store.course(legacy.id)!.archivedAt, T0 + 4);
	run({ action: "archive", courseId: legacy.id, archived: false }, T0 + 6);
	assert.deepEqual(run({ action: "continue-course", pack: "calculus" }, T0 + 7), { courseId: legacy.id, courseState: "active" });
	assert.equal(store.courses().length, 1);
});

test("缺标签且保留旧错因文案的旧内置课仍能接续，未知文案改动仍不误认", t => {
	const { store, run } = bench(t);
	const legacyPack = structuredClone(calculusCourse);
	for (const topic of legacyPack.topics) {
		for (const item of topic.questions) delete item.errorPatterns;
	}
	const chainQuestion = legacyPack.topics.find(topic => topic.title === "链式法则")!.questions[0]!;
	chainQuestion.errors![2] = "在乘以内层导数 3 时误写成乘以内层函数本身 3x+1，多带了 x 因子。";
	const legacy = store.transaction(() => createLearningCourse(store, {
		title: "无标签旧版导数课",
		goal: calculusCourse.goal,
		topics: calculusCourse.topics.map(topic => topic.title),
	}, T0, legacyPack));
	assert.equal(legacy.builtinPack, undefined);
	assert.equal(store.questions(legacy.id).every(item => !("errorPatterns" in item)), true);
	assert.deepEqual(run({ action: "continue-course", pack: "calculus" }, T0 + 1), {
		courseId: legacy.id,
		courseState: "active",
	});

	const changedPack = structuredClone(legacyPack);
	changedPack.topics[0]!.questions[0]!.errors![0] = "改写后不再吻合的错因文案";
	const changed = store.transaction(() => createLearningCourse(store, {
		title: "文案被改动的导数课",
		goal: calculusCourse.goal,
		topics: calculusCourse.topics.map(topic => topic.title),
	}, T0 + 2, changedPack));
	assert.equal(changed.builtinPack, undefined);
	const continued = run({ action: "continue-course", pack: "calculus" }, T0 + 3);
	assert.deepEqual(continued, { courseId: legacy.id, courseState: "active" });
	assert.notEqual(continued.courseId, changed.id);
});

test("HTTP 严格校验 continue-course、拒绝公开站直调、完全不访问网络且不写入示范作答", async () => {
	const post = (body: unknown) => learningPost(new Request("http://localhost/api/huoran/learning", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	}));
	const originalFetch = globalThis.fetch;
	let fetchCalled = false;
	globalThis.fetch = (() => {
		fetchCalled = true;
		throw new Error("测试禁止联网");
	}) as typeof fetch;
	try {
		const response = await post({ action: "continue-course", pack: "calculus" });
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "private, no-store");
		const payload = await response.json() as Record<string, unknown>;
		assert.deepEqual(Object.keys(payload).sort(), ["courseId", "courseState"]);
		assert.equal(payload.courseState, "created");
		const courseId = payload.courseId as string;
		assert.equal(typeof courseId, "string");
		assert.equal(fetchCalled, false);

		const store = new LearningLedger(learningFile());
		try {
			assert.equal(store.course(courseId)!.builtinPack, "calculus");
			assert.equal(store.attempts().length, 0);
			assert.equal(store.topics(courseId).length, 4);
			assert.equal(store.questions(courseId).length, 12);
		} finally { store.close(); }

		const repeated = await post({ action: "continue-course", pack: "calculus" });
		assert.equal(repeated.status, 200);
		assert.deepEqual(await repeated.json(), { courseId, courseState: "active" });
		assert.equal(fetchCalled, false);

		const invalidBodies: unknown[] = [
			{ action: "continue-course" },
			{ action: "continue-course", pack: "linear-algebra" },
			{ action: "continue-course", pack: "calculus", courseState: "archived" },
			{ action: "continue-course", pack: "calculus", courseId: "other-course" },
			{ action: "continue-course", pack: "calculus", archived: true },
			{ action: "continue-course", pack: "calculus", title: "外部改名" },
			{ action: "continue-course", pack: "calculus", builtinPack: "calculus" },
			{ action: "continue-course", pack: "calculus", answers: [{ questionId: "q1", choice: 1, correct: true }] },
			{ action: "create", course: { title: "伪造内置", topics: ["导数"], builtinPack: "calculus" } },
			{ action: "import", pack: { ...calculusCourse, builtinPack: "calculus" } },
		];
		for (const body of invalidBodies) {
			const rejected = await post(body);
			assert.equal(rejected.status, 400, JSON.stringify(body));
			assert.equal(typeof ((await rejected.json()) as { error?: unknown }).error, "string");
		}
		const unchanged = new LearningLedger(learningFile());
		try {
			assert.equal(unchanged.courses().length, 1);
			assert.equal(unchanged.course(courseId)!.title, calculusCourse.title);
			assert.equal(unchanged.course(courseId)!.archivedAt, undefined);
			assert.equal(unchanged.attempts().length, 0);
		} finally { unchanged.close(); }

		process.env.LH_PUBLIC_DEMO = "1";
		try {
			const before = courseCount();
			const demo = await post({ action: "continue-course", pack: "calculus" });
			assert.equal(demo.status, 403);
			assert.match(((await demo.json()) as { error: string }).error, /公开示范/);
			assert.equal(courseCount(), before);
			assert.equal(fetchCalled, false);
		} finally {
			delete process.env.LH_PUBLIC_DEMO;
		}
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("并发 continue-course 在同一 SQLite 写事务内只新建一门内置课", async t => {
	const concurrentDir = join(root, "concurrent-data");
	const worker = join(root, "continue-worker.mjs");
	const serviceUrl = pathToFileURL(resolve("src/server/learning-service.ts")).href;
	writeFileSync(worker, `
import { existsSync, writeFileSync } from "node:fs";
const [id, goFile, serviceUrl] = process.argv.slice(2);
const { runLearningCommand } = await import(serviceUrl);
writeFileSync(goFile + "." + id + ".ready", "");
while (!existsSync(goFile)) await new Promise(resolve => setTimeout(resolve, 5));
try {
	const result = await runLearningCommand({ action: "continue-course", pack: "calculus" }, new AbortController().signal);
	console.log(JSON.stringify({ result }));
} catch (error) {
	console.log(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
}
`);
	const goFile = join(root, "continue.go");
	const childEnv: NodeJS.ProcessEnv = {
		...process.env,
		LH_DATA_DIR: concurrentDir,
		LH_AUTH_FILE: join(root, "concurrent-auth.json"),
		LH_IGNORE_ENV_KEYS: "1",
	};
	delete childEnv.LH_PUBLIC_DEMO;
	delete childEnv.VERCEL;
	delete childEnv.VERCEL_ENV;
	const tsxCli = resolve("node_modules/tsx/dist/cli.mjs");
	const children = ["a", "b"].map(id => spawn(process.execPath, [tsxCli, worker, id, goFile, serviceUrl], {
		cwd: process.cwd(),
		env: childEnv,
		stdio: ["ignore", "pipe", "pipe"],
	}));
	t.after(() => {
		for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
	});
	const collect = (child: (typeof children)[number]) => new Promise<string>((resolveOutput, reject) => {
		let stdout = "", stderr = "";
		child.stdout!.on("data", chunk => { stdout += String(chunk); });
		child.stderr!.on("data", chunk => { stderr += String(chunk); });
		child.on("error", reject);
		child.on("close", code => {
			if (code !== 0) reject(new Error(`worker exited ${code}: ${stderr}`));
			else resolveOutput(stdout);
		});
	});
	const outputs = Promise.all(children.map(collect));
	const deadline = Date.now() + 15_000;
	while (Date.now() < deadline && !children.every((_, index) => existsSync(`${goFile}.${index === 0 ? "a" : "b"}.ready`))) {
		await new Promise(resolveDelay => setTimeout(resolveDelay, 10));
	}
	assert.ok(children.every((_, index) => existsSync(`${goFile}.${index === 0 ? "a" : "b"}.ready`)), "并发 worker 未就绪");
	writeFileSync(goFile, "go");
	const parsed = (await outputs).map(stdout => {
		const line = stdout.trim().split(/\r?\n/).at(-1) ?? "";
		return JSON.parse(line) as { result?: { courseId?: string; courseState?: string }; error?: string };
	});
	for (const item of parsed) assert.equal(item.error, undefined);
	const courseIds = new Set(parsed.map(item => item.result?.courseId));
	assert.equal(courseIds.size, 1);
	assert.deepEqual(parsed.map(item => item.result?.courseState).sort(), ["active", "created"]);
	const store = new LearningLedger(join(concurrentDir, "huoran", "learning.sqlite"));
	try {
		assert.equal(store.courses().length, 1);
		const courseId = [...courseIds][0]!;
		assert.equal(store.course(courseId)!.builtinPack, "calculus");
		assert.equal(store.topics(courseId).length, 4);
		assert.equal(store.questions(courseId).length, 12);
		assert.equal(store.attempts().length, 0);
	} finally { store.close(); }
});
