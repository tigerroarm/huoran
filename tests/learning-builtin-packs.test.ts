import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { CoursePack } from "../src/core/course-pack.ts";
import type { LearningBuiltinPack, LearningCommand } from "../src/core/learning.ts";
import { DAY_MS } from "../src/core/study-stats.ts";

const root = mkdtempSync(join(tmpdir(), "huoran-builtin-packs-"));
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

const { LEARNING_BUILTIN_PACKS } = await import("../src/core/learning.ts");
const { calculusCourse } = await import("../src/core/course-pack.ts");
const { ohmsLawCourse, binarySearchCourse } = await import("../src/core/lab-courses.ts");
const { LearningLedger, learningFile } = await import("../src/store/learning.ts");
const { addPracticeQuestion, createLearningCourse, exportCourse } = await import("../src/server/learning-courses.ts");
const { runLocalCommand } = await import("../src/server/learning-service.ts");
const { learningGet, learningPost } = await import("../src/server/learning-http.ts");
const { homeLearningSnapshot, learningSnapshot, reviewLearningSnapshot } = await import("../src/server/learning-snapshot.ts");
const { LearningError } = await import("../src/server/learning-session.ts");

type LocalCommand = Exclude<LearningCommand, { action: "generate" }>;

const T0 = Date.parse("2026-12-27T00:00:00.000Z");
const NEW_PACKS: ReadonlyArray<{ id: LearningBuiltinPack; pack: CoursePack }> = [
	{ id: "ohms-law", pack: ohmsLawCourse },
	{ id: "binary-search", pack: binarySearchCourse },
];

function bench(t: { after(fn: () => void): void }) {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = (command: LocalCommand, at = T0) =>
		store.transaction(() => runLocalCommand(store, command, at));
	return { store, run };
}

function answerAt(store: InstanceType<typeof LearningLedger>, questionId: string, choice: number, at: number) {
	const sessionId = store.transaction(() => runLocalCommand(store, { action: "start", questionId }, at)).sessionId!;
	return store.transaction(() => runLocalCommand(store, {
		action: "answer", sessionId, choice,
	}, at)).attempt!;
}

test("三门内置课都能离线从错题走到延迟复习，独立订正和稳定掌握分开计数", t => {
	const { store, run } = bench(t);
	const timeZone = "Asia/Shanghai";
	const correctedAt = T0 + DAY_MS + 100;
	const reviewedAt = correctedAt + 1 + 7 * DAY_MS;
	for (const pack of LEARNING_BUILTIN_PACKS) {
		const courseId = run({ action: "continue-course", pack }).courseId!;
		const { id: topicId } = store.topics(courseId)[0]!;
		const [original, variant, later] = store.questions(courseId).filter(q => q.topicId === topicId);
		assert.ok(original && variant && later);
		answerAt(store, original.id, (original.answer + 1) % original.options.length, T0);
		const sid = run({ action: "start", questionId: original.id }, T0 + 1).sessionId!;
		run({ action: "hint", sessionId: sid }, T0 + 2);
		run({ action: "answer", sessionId: sid, choice: original.answer }, T0 + 3);
		assert.equal(store.topic(topicId)!.stage, "guided");
		assert.equal(store.topic(topicId)!.activeErrors, 1);
		answerAt(store, original.id, original.answer, correctedAt);
		const corrected = homeLearningSnapshot(store, { courseId, timeZone, now: correctedAt });
		assert.equal(corrected.topics[0]!.activeErrors, 0);
		assert.equal(corrected.topics[0]!.stage, "independent");
		assert.equal(corrected.stats.correctedToday, 1);
		assert.equal(corrected.stats.openErrors, 1);
		assert.equal(answerAt(store, variant.id, variant.answer, correctedAt + 1).kind, "variant");
		const early = homeLearningSnapshot(store, { courseId, timeZone, now: reviewedAt - 1 });
		assert.equal(early.stats.due, 0);
		assert.equal(early.stats.masteredWeek, 0);
		assert.equal(early.topics[0]!.stage, "transfer");
		const due = reviewLearningSnapshot(store, { courseId, timeZone, now: reviewedAt });
		assert.ok(due.plan.some(task => task.topicId === topicId && task.kind === "review"));
		assert.equal(answerAt(store, later.id, later.answer, reviewedAt).kind, "review");
		const verified = learningSnapshot(store, { courseId, timeZone, now: reviewedAt });
		assert.equal(verified.mistakes[0]!.resolvedAt, reviewedAt);
		assert.equal(verified.topics[0]!.stage, "mastered");
		assert.equal(verified.stats.openErrors, 0);
		assert.equal(verified.stats.masteredWeek, 1);
	}
	assert.equal(homeLearningSnapshot(store, { timeZone, now: reviewedAt }).stats.masteredWeek, 3);
});

test("内置 ID 元组稳定且私教接口复用；每门新内置课重复接续幂等、改名追加练习与归档恢复都保留同一门课", t => {
	assert.deepEqual([...LEARNING_BUILTIN_PACKS], ["calculus", "ohms-law", "binary-search"]);
	const { store, run } = bench(t);
	const created = new Map<LearningBuiltinPack, string>();
	for (const [index, { id, pack }] of NEW_PACKS.entries()) {
		const at = T0 + index * 1000;
		const first = run({ action: "continue-course", pack: id }, at);
		assert.deepEqual(Object.keys(first).sort(), ["courseId", "courseState"]);
		assert.equal(first.courseState, "created");
		const courseId = first.courseId!;
		created.set(id, courseId);
		const course = store.course(courseId)!;
		assert.equal(course.builtinPack, id);
		assert.equal(course.title, pack.title);
		assert.equal(course.goal, pack.goal ?? "");
		assert.equal(course.archivedAt, undefined);
		const topics = store.topics(courseId);
		assert.equal(topics.length, 4);
		assert.deepEqual(topics.map(topic => topic.title), pack.topics.map(topic => topic.title));
		const questions = store.questions(courseId);
		assert.equal(questions.length, 12);
		assert.ok(questions.every(question => question.source === "course"));
		assert.equal(topics.reduce((total, topic) => total + store.attempts(topic.id).length, 0), 0);

		assert.deepEqual(run({ action: "continue-course", pack: id }, at + 10), { courseId, courseState: "active" });
		assert.equal(store.courses().length, index + 1);
		assert.equal(store.course(courseId)!.builtinPack, id);

		// 追加练习和改名不会丢失内置身份，也不会被继续接口当成新课。
		const topic = store.topics(courseId)[0]!;
		const extra = store.transaction(() => addPracticeQuestion(store, topic.id, {
			prompt: `${id} 追加练习临时题干`,
			options: ["甲", "乙"],
			answer: 0,
			explanation: "追加练习题解析",
		}, "generated"));
		run({ action: "update", courseId, title: `改名的${pack.title}`, goal: "更新目标", minutes: 30 }, at + 20);
		assert.ok(store.question(extra.id));
		assert.equal(store.course(courseId)!.title, `改名的${pack.title}`);
		assert.equal(store.course(courseId)!.builtinPack, id);
		assert.deepEqual(run({ action: "continue-course", pack: id }, at + 30), { courseId, courseState: "active" });

		const archivedAt = at + 40;
		run({ action: "archive", courseId, archived: true }, archivedAt);
		assert.deepEqual(run({ action: "continue-course", pack: id }, at + 50), { courseId, courseState: "archived" });
		assert.equal(store.course(courseId)!.archivedAt, archivedAt);
		assert.equal(store.course(courseId)!.title, `改名的${pack.title}`);

		run({ action: "archive", courseId, archived: false }, at + 60);
		assert.deepEqual(run({ action: "continue-course", pack: id }, at + 70), { courseId, courseState: "active" });
		assert.equal("archivedAt" in store.course(courseId)!, false);
	}
	for (const { id } of NEW_PACKS) {
		assert.equal(run({ action: "continue-course", pack: id }, T0 + 60_000).courseId, created.get(id));
	}
	const calculus = run({ action: "continue-course", pack: "calculus" }, T0 + 70_000);
	assert.equal(calculus.courseState, "created");
	assert.equal(store.course(calculus.courseId!)!.builtinPack, "calculus");
	assert.equal(store.topics(calculus.courseId!).length, 4);
	assert.equal(store.questions(calculus.courseId!).length, 12);
	assert.ok(![...created.values()].includes(calculus.courseId!));
	assert.equal(store.courses().length, 3);
});

test("import 与 continue-course 共用稳定 ID：导入新副本保留进度、每门重复请求幂等且拒绝未知值与原型链键名", t => {
	const { store, run } = bench(t);
	for (const [index, { id, pack }] of NEW_PACKS.entries()) {
		const at = T0 + index * 10_000;
		const a = run({ action: "import", pack: id }, at).courseId!;
		const b = run({ action: "import", pack: id }, at + 1).courseId!;
		assert.notEqual(a, b);
		for (const courseId of [a, b]) {
			assert.equal(store.course(courseId)!.builtinPack, id);
			assert.equal(store.course(courseId)!.title, pack.title);
			assert.equal(store.topics(courseId).length, 4);
			assert.equal(store.questions(courseId).length, 12);
		}
		// 都未学习时选最新副本；已有进度的副本在继续时优先接续。
		assert.deepEqual(run({ action: "continue-course", pack: id }, at + 2), { courseId: b, courseState: "active" });
		const topicA = store.topics(a)[0]!;
		run({ action: "understood", topicId: topicA.id }, at + 3);
		assert.deepEqual(run({ action: "continue-course", pack: id }, at + 4), { courseId: a, courseState: "active" });
		const before = store.courses().length;
		assert.deepEqual(run({ action: "continue-course", pack: id }, at + 5), { courseId: a, courseState: "active" });
		assert.equal(store.courses().length, before);
		assert.equal(store.course(b)!.builtinPack, id);
	}
	const courseCount = store.courses().length;
	assert.equal(courseCount, 4);
	const prototypeKeys = Reflect.ownKeys(Object.prototype);
	for (const bad of ["__proto__", "constructor", "toString", "hasOwnProperty", "unknown-pack", "Calculus", " ohms-law", ""]) {
		assert.throws(
			() => run({ action: "continue-course", pack: bad as never }, T0 + 30_000),
			(error: unknown) => error instanceof LearningError && error.status === 400,
		);
		assert.throws(
			() => run({ action: "import", pack: bad }, T0 + 30_000),
			(error: unknown) => error instanceof LearningError && error.status === 400,
		);
	}
	assert.equal(store.courses().length, courseCount);
	assert.deepEqual(Reflect.ownKeys(Object.prototype), prototypeKeys);
	assert.equal(Object.hasOwn(Object.prototype, "ohms-law"), false);
	assert.equal(Object.hasOwn(Object.prototype, "binary-search"), false);
});

test("新内置包仅认可可信 builtinPack：同名手建、同内容导入、导出重导与无身份全量副本不被误认，旧指纹仅限 calculus", t => {
	const { store, run } = bench(t);
	for (const [index, { id, pack }] of NEW_PACKS.entries()) {
		const at = T0 + index * 1000;
		const selfBuilt = run({
			action: "create",
			course: { title: pack.title, goal: pack.goal, topics: pack.topics.map(topic => topic.title) },
		}, at).courseId!;
		assert.equal(store.course(selfBuilt)!.builtinPack, undefined);

		const imported = run({ action: "import", pack: structuredClone(pack) }, at + 1).courseId!;
		assert.equal(store.course(imported)!.builtinPack, undefined);

		// 模拟旧版完整内置内容但没有 builtinPack 字段：新包没有指纹兼容，不能被接续。
		const noIdentity = store.transaction(() => createLearningCourse(store, {
			title: pack.title,
			goal: pack.goal,
			topics: pack.topics.map(topic => topic.title),
		}, at + 2, pack)).id;
		assert.equal(store.course(noIdentity)!.builtinPack, undefined);

		const before = store.courses().length;
		const created = run({ action: "continue-course", pack: id }, at + 3);
		assert.equal(created.courseState, "created");
		const builtinId = created.courseId!;
		assert.notEqual(builtinId, selfBuilt);
		assert.notEqual(builtinId, imported);
		assert.notEqual(builtinId, noIdentity);
		assert.equal(store.course(builtinId)!.builtinPack, id);
		assert.equal(store.courses().length, before + 1);

		const exported = exportCourse(store, builtinId);
		assert.equal("builtinPack" in exported, false);
		assert.equal(JSON.stringify(exported).includes("builtinPack"), false);
		const reimported = run({ action: "import", pack: exported }, at + 4).courseId!;
		assert.equal(store.course(reimported)!.builtinPack, undefined);
		assert.deepEqual(run({ action: "continue-course", pack: id }, at + 5), { courseId: builtinId, courseState: "active" });
	}
	assert.throws(
		() => run({ action: "import", pack: { ...ohmsLawCourse, builtinPack: "ohms-law" } }, T0 + 20_000),
		(error: unknown) => error instanceof LearningError && error.status === 400,
	);
	assert.throws(
		() => run({ action: "import", pack: { ...binarySearchCourse, builtinPack: "binary-search" } }, T0 + 20_001),
		(error: unknown) => error instanceof LearningError && error.status === 400,
	);

	// 老版 calculus 仍可在没有身份字段时凭完整指纹接续，但不会被新包冒认。
	const legacy = store.transaction(() => createLearningCourse(store, {
		title: "旧版导数课",
		goal: calculusCourse.goal,
		topics: calculusCourse.topics.map(topic => topic.title),
	}, T0 + 30_000, calculusCourse));
	assert.equal(legacy.builtinPack, undefined);
	assert.deepEqual(run({ action: "continue-course", pack: "calculus" }, T0 + 30_001), {
		courseId: legacy.id,
		courseState: "active",
	});
	assert.equal(run({ action: "continue-course", pack: "ohms-law" }, T0 + 30_002).courseId, store.courses()
		.find(course => course.builtinPack === "ohms-law")!.id);
	assert.equal(run({ action: "continue-course", pack: "binary-search" }, T0 + 30_003).courseId, store.courses()
		.find(course => course.builtinPack === "binary-search")!.id);
});

test("内置新课程身份、进度与追加内容跨 SQLite 重启持久化，重复接续不新建", t => {
	const file = join(root, "persist", "learning.sqlite");
	let store = new LearningLedger(file);
	t.after(() => { store.close(); rmSync(join(root, "persist"), { recursive: true, force: true }); });
	const run = (command: LocalCommand, at = T0) => store.transaction(() => runLocalCommand(store, command, at));
	const ohms = run({ action: "continue-course", pack: "ohms-law" }, T0).courseId!;
	const binary = run({ action: "continue-course", pack: "binary-search" }, T0 + 1).courseId!;
	run({ action: "update", courseId: ohms, title: "持久化欧姆课", goal: "目标", minutes: 35 }, T0 + 2);
	const topic = store.topics(ohms)[0]!;
	store.transaction(() => addPracticeQuestion(store, topic.id, {
		prompt: "持久化追加题",
		options: ["对", "错"],
		answer: 0,
		explanation: "持久化解析",
	}, "generated"));
	const question = store.questions(ohms).find(item => item.topicId === topic.id)!;
	const wrongChoice = (question.answer + 1) % question.options.length;
	answerAt(store, question.id, wrongChoice, T0 + 3);
	store.close();

	store = new LearningLedger(file);
	assert.equal(store.course(ohms)!.builtinPack, "ohms-law");
	assert.equal(store.course(ohms)!.title, "持久化欧姆课");
	assert.equal(store.course(binary)!.builtinPack, "binary-search");
	assert.equal(store.topics(ohms).length, 4);
	assert.equal(store.questions(ohms).length, 13);
	assert.equal(store.attempts(topic.id).length, 1);
	assert.deepEqual(run({ action: "continue-course", pack: "ohms-law" }, T0 + 10), { courseId: ohms, courseState: "active" });
	assert.deepEqual(run({ action: "continue-course", pack: "binary-search" }, T0 + 11), { courseId: binary, courseState: "active" });
	assert.deepEqual(run({ action: "continue-course", pack: "ohms-law" }, T0 + 12), { courseId: ohms, courseState: "active" });
	assert.equal(store.courses().length, 2);
});

test("HTTP 对三门内置 ID 严格校验、持久化并拒绝原型污染，公开站拒绝且不联网不泄露内容", async () => {
	const post = (body: unknown) => learningPost(new Request("http://localhost/api/huoran/learning", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	}));
	const get = (query = "") => learningGet(new Request(`http://localhost/api/huoran/learning${query}`));
	const originalFetch = globalThis.fetch;
	let fetchCalled = false;
	globalThis.fetch = (() => {
		fetchCalled = true;
		throw new Error("测试禁止联网");
	}) as typeof fetch;
	try {
		const courseIds = new Map<string, string>();
		// calculus 保持既有协议，新包使用同一 HTTP 入口。
		for (const id of LEARNING_BUILTIN_PACKS) {
			const response = await post({ action: "continue-course", pack: id });
			assert.equal(response.status, 200, id);
			assert.equal(response.headers.get("cache-control"), "private, no-store");
			const payload = await response.json() as Record<string, unknown>;
			assert.deepEqual(Object.keys(payload).sort(), ["courseId", "courseState"]);
			assert.equal(payload.courseState, "created");
			const courseId = payload.courseId as string;
			courseIds.set(id, courseId);
			const store = new LearningLedger(learningFile());
			try {
				assert.equal(store.course(courseId)!.builtinPack, id);
				assert.equal(store.topics(courseId).length, 4);
				assert.equal(store.questions(courseId).length, 12);
				assert.equal(store.attempts().length, 0);
			} finally { store.close(); }

			const repeated = await post({ action: "continue-course", pack: id });
			assert.equal(repeated.status, 200);
			assert.deepEqual(await repeated.json(), { courseId, courseState: "active" });

			const imported = await post({ action: "import", pack: id });
			assert.equal(imported.status, 200);
			const importPayload = await imported.json() as Record<string, unknown>;
			assert.deepEqual(Object.keys(importPayload).sort(), ["courseId"]);
			const copyId = importPayload.courseId as string;
			assert.notEqual(copyId, courseId);
			const reopened = new LearningLedger(learningFile());
			try {
				assert.equal(reopened.course(copyId)!.builtinPack, id);
				assert.equal(reopened.topics(copyId).length, 4);
				assert.equal(reopened.questions(copyId).length, 12);
				assert.equal(reopened.attempts().length, 0);
			} finally { reopened.close(); }
			// 原副本保留进度后优先接续原副本，新导入副本不串走进度。
			const originalTopic = new LearningLedger(learningFile());
			try {
				const topicId = originalTopic.topics(courseId)[0]!.id;
				const understood = await post({ action: "understood", topicId });
				assert.equal(understood.status, 200);
				assert.deepEqual(await understood.json(), { courseId });
			} finally { originalTopic.close(); }
			const resumed = await post({ action: "continue-course", pack: id });
			assert.deepEqual(await resumed.json(), { courseId, courseState: "active" });
		}
		// 任意一门课的读取都不提前带出答案、提示或解析。
		for (const id of LEARNING_BUILTIN_PACKS) {
			const courseId = courseIds.get(id)!;
			for (const query of [
				`?courseId=${encodeURIComponent(courseId)}`,
				`?view=review&courseId=${encodeURIComponent(courseId)}`,
				`?view=home&courseId=${encodeURIComponent(courseId)}`,
			]) {
				const response = await get(query);
				assert.equal(response.status, 200, query);
				const payload = await response.json() as Record<string, unknown>;
				if ("questions" in payload && Array.isArray(payload.questions)) {
					for (const question of payload.questions as Array<Record<string, unknown>>) {
						assert.deepEqual(Object.keys(question).sort(), ["hasHint", "id", "options", "prompt", "source", "topicId"]);
					}
				}
				const text = JSON.stringify(payload);
				for (const forbidden of ["\"answer\"", "\"explanation\"", "\"hint\"", "\"errors\"", "\"errorPatterns\""]) {
					assert.equal(text.includes(forbidden), false, `${forbidden} 不应提前出现在 ${query}`);
				}
			}
		}
		assert.equal(fetchCalled, false);

		const store = new LearningLedger(learningFile());
		let beforeCourses: string;
		let beforeAttempts: number;
		try {
			beforeCourses = JSON.stringify(store.courses());
			beforeAttempts = store.attempts().length;
		} finally { store.close(); }
		const prototypeKeys = Reflect.ownKeys(Object.prototype);
		const invalidBodies: unknown[] = [
			{ action: "continue-course" },
			{ action: "continue-course", pack: "linear-algebra" },
			{ action: "continue-course", pack: "__proto__" },
			{ action: "continue-course", pack: "constructor" },
			{ action: "continue-course", pack: "toString" },
			{ action: "continue-course", pack: "hasOwnProperty" },
			{ action: "continue-course", pack: "ohms-law " },
			{ action: "continue-course", pack: ["ohms-law"] },
			{ action: "continue-course", pack: "ohms-law", courseState: "archived" },
			{ action: "continue-course", pack: "binary-search", courseId: "other-course" },
			{ action: "continue-course", pack: "ohms-law", archived: true },
			{ action: "continue-course", pack: "binary-search", title: "外部改名" },
			{ action: "continue-course", pack: "ohms-law", builtinPack: "ohms-law" },
			{ action: "continue-course", pack: "binary-search", answers: [{ questionId: "q1", choice: 1, correct: true }] },
			{ action: "import", pack: "linear-algebra" },
			{ action: "import", pack: "__proto__" },
			{ action: "import", pack: "constructor" },
			{ action: "import", pack: "toString" },
			{ action: "import", pack: { ...ohmsLawCourse, builtinPack: "ohms-law" } },
			{ action: "import", pack: { ...binarySearchCourse, builtinPack: "binary-search" } },
			{ action: "create", course: { title: "伪造欧姆", topics: ["伪造知识点"], builtinPack: "ohms-law" } },
			{ action: "create", course: { title: "伪造二分", topics: ["伪造知识点"], builtinPack: "binary-search" } },
		];
		for (const body of invalidBodies) {
			const rejected = await post(body);
			assert.equal(rejected.status, 400, JSON.stringify(body));
			assert.equal(typeof ((await rejected.json()) as { error?: unknown }).error, "string");
		}
		assert.deepEqual(Reflect.ownKeys(Object.prototype), prototypeKeys);
		const unchanged = new LearningLedger(learningFile());
		try {
			assert.equal(JSON.stringify(unchanged.courses()), beforeCourses);
			assert.equal(unchanged.attempts().length, beforeAttempts);
		} finally { unchanged.close(); }

		process.env.LH_PUBLIC_DEMO = "1";
		try {
			for (const body of [
				{ action: "continue-course", pack: "ohms-law" },
				{ action: "continue-course", pack: "binary-search" },
				{ action: "import", pack: "ohms-law" },
			]) {
				const demo = await post(body);
				assert.equal(demo.status, 403);
				assert.match(((await demo.json()) as { error: string }).error, /公开示范/);
			}
			const afterDemo = new LearningLedger(learningFile());
			try { assert.equal(JSON.stringify(afterDemo.courses()), beforeCourses); } finally { afterDemo.close(); }
			assert.equal(fetchCalled, false);
		} finally {
			delete process.env.LH_PUBLIC_DEMO;
		}
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("多门新内置课的错题、复习统计与帮助证据按课程隔离，作答前不泄露答案提示解析", t => {
	const { store, run } = bench(t);
	const ohms = run({ action: "continue-course", pack: "ohms-law" }, T0).courseId!;
	const binary = run({ action: "continue-course", pack: "binary-search" }, T0 + 1).courseId!;
	const calculus = run({ action: "continue-course", pack: "calculus" }, T0 + 2).courseId!;
	const ohmsTopics = store.topics(ohms);
	const binaryTopics = store.topics(binary);
	const calculusTopics = store.topics(calculus);
	const ohmsQuestions = store.questions(ohms);
	const binaryQuestions = store.questions(binary);
	const calculusQuestions = store.questions(calculus);
	const allQuestionIds = [...ohmsQuestions, ...binaryQuestions, ...calculusQuestions].map(question => question.id);
	assert.equal(new Set(allQuestionIds).size, allQuestionIds.length);

	// 作答前：所有投影都不含答案、提示、解析或错因字段。
	const now = T0 + 100;
	const beforeOptions = { now, timeZone: "Asia/Shanghai", minutes: 10 };
	const beforeFull = learningSnapshot(store, beforeOptions);
	const beforeHome = homeLearningSnapshot(store, beforeOptions);
	const beforeReview = reviewLearningSnapshot(store, beforeOptions);
	for (const view of [beforeFull, beforeReview, beforeHome]) {
		const text = JSON.stringify(view);
		for (const forbidden of ["\"answer\"", "\"explanation\"", "\"hint\"", "\"errors\"", "\"errorPatterns\""]) {
			assert.equal(text.includes(forbidden), false, `${forbidden} 不应提前出现在学习投影中`);
		}
	}
	for (const question of [...beforeFull.questions, ...beforeReview.questions]) {
		assert.deepEqual(Object.keys(question).sort(), ["hasHint", "id", "options", "prompt", "source", "topicId"]);
	}
	assert.equal(beforeFull.mistakes.length, 0);
	assert.equal(beforeHome.plan.some(task => task.topicId && !ohmsTopics.concat(binaryTopics, calculusTopics).some(topic => topic.id === task.topicId)), false);

	// ohms 答错一题并产生错题；binary 独立答对一题，不应继承 ohms 的证据。
	const ohmsWrongQuestion = store.question(ohmsQuestions[0]!.id)!;
	const wrongAttempt = answerAt(store, ohmsWrongQuestion.id,
		(ohmsWrongQuestion.answer + 1) % ohmsWrongQuestion.options.length, T0 + 200);
	assert.equal(wrongAttempt.correct, false);
	assert.equal(wrongAttempt.questionId, ohmsWrongQuestion.id);

	const binaryQuestion = store.question(binaryQuestions[0]!.id)!;
	const binaryAttempt = answerAt(store, binaryQuestion.id, binaryQuestion.answer, T0 + 300);
	assert.equal(binaryAttempt.correct, true);
	assert.equal(binaryAttempt.assistance, "none");

	// 同一内置包的另一个副本共享题干，但帮助/错题证据不能跨课程（跨知识点）继承。
	const ohmsCopy = run({ action: "import", pack: "ohms-law" }, T0 + 310).courseId!;
	const copyQuestions = store.questions(ohmsCopy);
	const copyQuestion = store.question(copyQuestions[0]!.id)!;
	assert.equal(copyQuestion.prompt, ohmsWrongQuestion.prompt);
	const sourceQuestion = store.question(ohmsQuestions[1]?.id ?? ohmsQuestions[0]!.id)!;
	const sourceSession = run({ action: "start", questionId: sourceQuestion.id }, T0 + 320).sessionId!;
	assert.ok(run({ action: "solution", sessionId: sourceSession }, T0 + 320).solution);
	const copySession = run({ action: "start", questionId: copyQuestion.id }, T0 + 330).sessionId!;
	const copyAttempt = run({ action: "answer", sessionId: copySession, choice: copyQuestion.answer }, T0 + 330).attempt!;
	assert.equal(copyAttempt.correct, true);
	assert.equal(copyAttempt.assistance, "none", "另一副本看解法不应污染本副本的独立作答证据");

	const afterOptions = { now: T0 + 400, timeZone: "Asia/Shanghai", minutes: 10 };
	const ohmsSnapshot = learningSnapshot(store, { ...afterOptions, courseId: ohms });
	const binarySnapshot = learningSnapshot(store, { ...afterOptions, courseId: binary });
	const calculusSnapshot = learningSnapshot(store, { ...afterOptions, courseId: calculus });
	const copySnapshot = learningSnapshot(store, { ...afterOptions, courseId: ohmsCopy });
	const ohmsTopicIds = new Set(ohmsTopics.map(topic => topic.id));
	const binaryTopicIds = new Set(binaryTopics.map(topic => topic.id));
	const calculusTopicIds = new Set(calculusTopics.map(topic => topic.id));
	assert.ok(ohmsSnapshot.questions.every(question => ohmsTopicIds.has(question.topicId)));
	assert.ok(binarySnapshot.questions.every(question => binaryTopicIds.has(question.topicId)));
	assert.ok(calculusSnapshot.questions.every(question => calculusTopicIds.has(question.topicId)));
	assert.equal(ohmsSnapshot.mistakes.length, 1);
	assert.equal(ohmsSnapshot.mistakes[0]!.question.id, ohmsWrongQuestion.id);
	assert.equal(binarySnapshot.mistakes.length, 0);
	assert.equal(calculusSnapshot.mistakes.length, 0);
	assert.equal(copySnapshot.mistakes.length, 0, "另一副本的错题与查看证据不能带入本副本");

	const activeSnapshot = learningSnapshot(store, afterOptions);
	assert.equal(activeSnapshot.mistakes.length, 1);
	assert.equal(activeSnapshot.mistakes[0]!.question.topicId, ohmsWrongQuestion.topicId);
	const home = homeLearningSnapshot(store, afterOptions);
	assert.deepEqual(home.openErrorsByCourse, { [ohms]: 1 });
	assert.equal(ohmsSnapshot.stats.openErrors, 1);
	assert.equal(binarySnapshot.stats.openErrors, 0);
	assert.equal(calculusSnapshot.stats.openErrors, 0);
	const reviewOhms = reviewLearningSnapshot(store, { ...afterOptions, courseId: ohms });
	const reviewBinary = reviewLearningSnapshot(store, { ...afterOptions, courseId: binary });
	assert.ok(reviewOhms.questions.every(question => ohmsTopicIds.has(question.topicId)));
	assert.ok(reviewBinary.questions.every(question => binaryTopicIds.has(question.topicId)));
	assert.equal(JSON.stringify(reviewOhms).includes("\"mistakes\""), false);
	assert.equal(JSON.stringify(reviewBinary).includes(ohmsWrongQuestion.prompt), false);
});
