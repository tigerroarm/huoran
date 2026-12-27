import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import type { LearningStage } from "../src/core/learning.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-learning-mastery-"));
process.env.LH_DATA_DIR = path.join(root, "data");
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
delete process.env.VERCEL;
delete process.env.VERCEL_ENV;

const { GET } = await import("../app/api/huoran/learning/mastery/route.ts");
const { LearningLedger, learningFile } = await import("../src/store/learning.ts");
const { runLocalCommand } = await import("../src/server/learning-service.ts");
const { createDayKeyer } = await import("../src/core/study-stats.ts");

after(() => fs.rmSync(root, { recursive: true, force: true }));

const DAY = 86_400_000;
const NOW = Date.parse("2027-01-04T04:00:00.000Z"); // 上海 2027-01-04 12:00
const TZ = "Asia/Shanghai";
const EARLY_INSIDE = Date.parse("2026-12-28T16:30:00.000Z"); // 上海 12-29 00:30，UTC 仍是 12-28
const BEFORE_WINDOW = Date.parse("2026-12-28T15:30:00.000Z"); // 上海 12-28 23:30
const TODAY_INSIDE = Date.parse("2027-01-04T01:00:00.000Z"); // 上海 1-4 09:00

function resetLearning() {
	const file = learningFile();
	if (!existsSync(file)) new LearningLedger(file).close();
	const db = new DatabaseSync(file);
	for (const table of ["attempts", "sessions", "questions", "paused_questions", "topics", "courses", "exams", "question_views", "planning_policy"]) {
		db.exec(`DELETE FROM ${table}`);
	}
	db.close();
}

function seed(work: (store: InstanceType<typeof LearningLedger>) => void) {
	const store = new LearningLedger(learningFile());
	try {
		store.transaction(() => work(store));
	} finally {
		store.close();
	}
}

function addCourse(store: InstanceType<typeof LearningLedger>, id: string, title: string, archivedAt?: number) {
	store.saveCourse({ id, title, goal: "核对掌握依据", minutes: 25, createdAt: 0, ...(archivedAt !== undefined ? { archivedAt } : {}) });
}

function addTopic(store: InstanceType<typeof LearningLedger>, input: {
	id: string;
	courseId: string;
	title?: string;
	stage?: LearningStage;
	activeErrors?: number;
	dueAt?: number;
}) {
	store.saveTopic({
		id: input.id,
		courseId: input.courseId,
		title: input.title ?? input.id,
		stage: input.stage ?? "mastered",
		...(input.dueAt !== undefined ? { dueAt: input.dueAt } : {}),
		attempts: 0,
		independentCorrect: 0,
		activeErrors: input.activeErrors ?? 0,
		reason: "",
		prerequisites: [],
	});
}

function addAttempt(store: InstanceType<typeof LearningLedger>, input: {
	id: string;
	topicId: string;
	questionId: string;
	at: number;
	correct?: boolean;
	assistance?: "none" | "hint" | "solution" | "repeat";
	kind?: "practice" | "variant" | "review";
	mastered?: boolean;
}) {
	if (!store.question(input.questionId)) {
		store.addQuestion({
			id: input.questionId, topicId: input.topicId, prompt: `秘密题干${input.questionId}`,
			options: ["甲", "乙"], answer: 0, explanation: `秘密解析${input.questionId}`,
			source: "course", hasHint: true,
		});
	}
	store.saveClosedSession({ id: input.id, questionId: input.questionId, assistance: input.assistance ?? "none", started: input.at });
	store.submit({
		id: input.id,
		at: input.at,
		questionId: input.questionId,
		topicId: input.topicId,
		choice: input.correct === false ? 1 : 0,
		answer: 0,
		correct: input.correct ?? true,
		assistance: input.assistance ?? "none",
		kind: input.kind ?? "practice",
		reasoning: `秘密思路${input.id}`,
		explanation: `秘密解析${input.id}`,
	}, input.mastered ?? false);
}

function insertLegacyAttempt(input: {
	id: string;
	topicId: string;
	questionId: string;
	at: number;
	mastered?: boolean;
	correct?: boolean;
	assistance?: string;
	kind?: string;
}) {
	const db = new DatabaseSync(learningFile());
	try {
		db.exec("PRAGMA foreign_keys=OFF;");
		const body: Record<string, unknown> = {
			id: input.id, topicId: input.topicId, questionId: input.questionId, at: input.at,
		};
		if (input.correct !== undefined) body.correct = input.correct;
		if (input.assistance !== undefined) body.assistance = input.assistance;
		if (input.kind !== undefined) body.kind = input.kind;
		db.prepare("INSERT INTO attempts(id,topic_id,question_id,at,mastered,body) VALUES (?,?,?,?,?,?)")
			.run(input.id, input.topicId, input.questionId, input.at, input.mastered ? 1 : 0, JSON.stringify(body));
	} finally {
		db.close();
	}
}

function atTime<T>(now: number, work: () => T): T {
	const original = Date.now;
	Date.now = () => now;
	try { return work(); } finally { Date.now = original; }
}

function get(query: string) {
	const response = atTime(NOW, () => GET(new Request(`http://localhost/api/huoran/learning/mastery${query}`)));
	assert.equal(response.headers.get("cache-control"), "private, no-store");
	return response;
}

test("周掌握明细按当地自然日与首次掌握倒序稳定分页，含归档课程且只读不泄漏隐私", async () => {
	resetLearning();
	const master = NOW - 3_600_000;
	const tie = NOW - 2 * 3_600_000;
	const archivedMaster = NOW - 3 * 3_600_000;
	seed((store) => {
		addCourse(store, "active", "在学课程");
		addCourse(store, "archived", "归档课程", NOW - DAY);
		addTopic(store, { id: "a1", courseId: "active", title: "当前变式", stage: "transfer", dueAt: NOW + 5 * DAY });
		addTopic(store, { id: "a2", courseId: "active", title: "已掌握甲", stage: "mastered", dueAt: NOW + 3_600_000 });
		addTopic(store, { id: "a3", courseId: "active", title: "独立答对", stage: "independent", dueAt: NOW });
		addTopic(store, { id: "a4", courseId: "active", title: "跨日边界", stage: "mastered", dueAt: NOW + 7 * DAY });
		addTopic(store, { id: "a-old", courseId: "active", title: "窗口外", stage: "mastered" });
		addTopic(store, { id: "ar1", courseId: "archived", title: "归档主题", stage: "guided", activeErrors: 2, dueAt: NOW + DAY });

		addAttempt(store, { id: "a4-m", topicId: "a4", questionId: "q-a4", at: EARLY_INSIDE, kind: "review", mastered: true });
		addAttempt(store, { id: "a-old-m", topicId: "a-old", questionId: "q-old", at: BEFORE_WINDOW, kind: "review", mastered: true });
		addAttempt(store, { id: "ar1-var", topicId: "ar1", questionId: "q-ar1-1", at: archivedMaster - 7 * DAY, kind: "variant" });
		addAttempt(store, { id: "ar1-ind", topicId: "ar1", questionId: "q-ar1-2", at: archivedMaster - 8 * DAY });
		addAttempt(store, { id: "ar1-m", topicId: "ar1", questionId: "q-ar1-1", at: archivedMaster, kind: "review", mastered: true });
		addAttempt(store, { id: "a2-m", topicId: "a2", questionId: "q-a2", at: tie, kind: "review", mastered: true });
		addAttempt(store, { id: "a3-m", topicId: "a3", questionId: "q-a3", at: tie, kind: "review", mastered: true });
		addAttempt(store, { id: "a1-ind", topicId: "a1", questionId: "q-a1-1", at: master - 8 * DAY });
		addAttempt(store, { id: "a1-var", topicId: "a1", questionId: "q-a1-2", at: master - 7 * DAY, kind: "variant" });
		addAttempt(store, { id: "a1-m", topicId: "a1", questionId: "q-a1-1", at: master, kind: "review", mastered: true });
	});

	const file = learningFile();
	const beforeBytes = fs.readFileSync(file);
	const beforeFiles = fs.readdirSync(path.dirname(file)).sort();

	const first = get(`?timeZone=${encodeURIComponent(TZ)}&limit=2`);
	assert.equal(first.status, 200);
	const firstText = await first.clone().text();
	const firstBody = JSON.parse(firstText) as {
		date: string; from: string; total: number; nextOffset: number | null;
		items: Array<Record<string, unknown>>;
	};
	assert.equal(firstBody.date, "2027-01-04");
	assert.equal(firstBody.from, "2026-12-29");
	assert.equal(firstBody.total, 5);
	assert.equal(firstBody.nextOffset, 2);
	assert.deepEqual(firstBody.items.map(item => item.topicId), ["a1", "a3"]);
	assert.deepEqual(firstBody.items[0], {
		topicId: "a1", topicTitle: "当前变式", courseId: "active", courseTitle: "在学课程",
		archived: false, stage: "transfer", activeErrors: 0, firstMasteredAt: master,
		independentAt: master - 8 * DAY, variantAt: master - 7 * DAY,
		dueAt: NOW + 5 * DAY,
	});
	assert.deepEqual(Object.keys(firstBody.items[1]!).sort(), [
		"activeErrors", "archived", "courseId", "courseTitle", "firstMasteredAt",
		"stage", "topicId", "topicTitle",
	], "初学阶段的 FSRS 短时提醒不能冒充复习到期");
	for (const secret of ["秘密题干", "秘密解析", "秘密思路", "questionId", "prompt", "explanation", "reasoning", "choice", "answer"]) {
		assert.equal(firstText.includes(secret), false, `不应泄漏 ${secret}`);
	}

	const second = get(`?timeZone=${encodeURIComponent(TZ)}&offset=2&limit=2`);
	const secondBody = await second.json() as typeof firstBody;
	assert.deepEqual(secondBody.items.map(item => item.topicId), ["a2", "ar1"]);
	assert.equal(secondBody.items[1]!.archived, true);
	assert.equal(secondBody.items[1]!.stage, "guided");
	assert.equal(secondBody.items[1]!.activeErrors, 2);
	assert.equal("dueAt" in secondBody.items[1]!, false);
	assert.deepEqual(
		{ independentAt: secondBody.items[1]!.independentAt, variantAt: secondBody.items[1]!.variantAt },
		{ independentAt: archivedMaster - 8 * DAY, variantAt: archivedMaster - 7 * DAY },
	);
	assert.equal(secondBody.total, 5);
	assert.equal(secondBody.nextOffset, 4);

	const third = get(`?timeZone=${encodeURIComponent(TZ)}&offset=4&limit=2`);
	const thirdBody = await third.json() as typeof firstBody;
	assert.deepEqual(thirdBody.items.map(item => item.topicId), ["a4"]);
	assert.equal(thirdBody.items[0]!.firstMasteredAt, EARLY_INSIDE);
	assert.equal(thirdBody.nextOffset, null);

	const beyond = get(`?timeZone=${encodeURIComponent(TZ)}&offset=10&limit=2`);
	assert.deepEqual(await beyond.json(), { date: "2027-01-04", from: "2026-12-29", total: 5, nextOffset: null, items: [] });

	const activeOnly = get(`?timeZone=${encodeURIComponent(TZ)}&courseId=active`);
	const activeBody = await activeOnly.json() as typeof firstBody;
	assert.equal(activeBody.total, 4);
	assert.equal(activeBody.items.some(item => item.courseId === "archived"), false);

	const utc = get("?timeZone=UTC");
	const utcBody = await utc.json() as typeof firstBody;
	assert.equal(utcBody.total, 4, "当地 12-29 00:30 在 UTC 仍是 12-28，不能计入");
	assert.equal(utcBody.items.some(item => item.topicId === "a4"), false);

	assert.equal(get("?timeZone=Asia%2FShanghai&courseId=archived").status, 404);
	assert.equal(get("?timeZone=Asia%2FShanghai&courseId=missing").status, 404);

	assert.equal(Buffer.compare(beforeBytes, fs.readFileSync(file)), 0, "GET 不得改写学习库");
	assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), beforeFiles, "GET 不得留下写入产物");
});

test("跨年跨日按当地日期计算 date/from 并过滤窗口边界", async () => {
	resetLearning();
	const boundaryNow = Date.parse("2026-12-31T23:30:00.000Z"); // 上海 2027-01-01 07:30
	const earliestInside = Date.parse("2026-12-25T16:30:00.000Z"); // 上海 12-26 00:30
	const earliestOutside = Date.parse("2026-12-25T15:30:00.000Z"); // 上海 12-25 23:30
	const latestInside = Date.parse("2026-12-31T16:30:00.000Z"); // 上海 2027-01-01 00:30
	seed((store) => {
		addCourse(store, "c", "跨年课程");
		addTopic(store, { id: "in-early", courseId: "c" });
		addTopic(store, { id: "out-early", courseId: "c" });
		addTopic(store, { id: "in-late", courseId: "c" });
		addAttempt(store, { id: "ie", topicId: "in-early", questionId: "q-ie", at: earliestInside, kind: "review", mastered: true });
		addAttempt(store, { id: "oe", topicId: "out-early", questionId: "q-oe", at: earliestOutside, kind: "review", mastered: true });
		addAttempt(store, { id: "il", topicId: "in-late", questionId: "q-il", at: latestInside, kind: "review", mastered: true });
	});
	const response = atTime(boundaryNow, () => GET(new Request(
		"http://localhost/api/huoran/learning/mastery?timeZone=Asia%2FShanghai",
	)));
	assert.equal(response.status, 200);
	const body = await response.json() as { date: string; from: string; total: number; items: Array<{ topicId: string; dueAt?: number }> };
	assert.equal(body.date, "2027-01-01");
	assert.equal(body.from, "2026-12-26");
	assert.equal(body.total, 2);
	assert.deepEqual(body.items.map(item => item.topicId), ["in-late", "in-early"]);
});

test("掌握证据从该次掌握前最后一次错误后重算，忽略提示与旧日期且变式必须不同题提前七天", async () => {
	resetLearning();
	const master = NOW - DAY;
	const ind = master - 10 * DAY;
	const variant = master - 7 * DAY;
	seed((store) => {
		addCourse(store, "c", "证据课程");
		addTopic(store, { id: "evidence", courseId: "c", stage: "guided", activeErrors: 1, dueAt: NOW + 3_600_000 });
		// 旧错前的独立/变式过期作废；提示答对不算独立；后续错误与再次掌握不能覆盖旧日期。
		addAttempt(store, { id: "e-pre-ind", topicId: "evidence", questionId: "eq1", at: master - 20 * DAY });
		addAttempt(store, { id: "e-pre-var", topicId: "evidence", questionId: "eq2", at: master - 18 * DAY, kind: "variant" });
		addAttempt(store, { id: "e-old-err", topicId: "evidence", questionId: "eq2", at: master - 15 * DAY, correct: false });
		addAttempt(store, { id: "e-hint", topicId: "evidence", questionId: "eq1", at: master - 12 * DAY, assistance: "hint" });
		addAttempt(store, { id: "e-ind", topicId: "evidence", questionId: "eq1", at: ind });
		addAttempt(store, { id: "e-hint2", topicId: "evidence", questionId: "eq2", at: master - 9 * DAY, assistance: "solution" });
		addAttempt(store, { id: "e-var", topicId: "evidence", questionId: "eq2", at: variant, kind: "variant" });
		addAttempt(store, { id: "e-master", topicId: "evidence", questionId: "eq1", at: master, kind: "review", mastered: true });
		addAttempt(store, { id: "e-late-err", topicId: "evidence", questionId: "eq1", at: master + 3_600_000, correct: false });
		addAttempt(store, { id: "e-new-ind", topicId: "evidence", questionId: "eq1", at: master + 2 * 3_600_000 });
		addAttempt(store, { id: "e-new-var", topicId: "evidence", questionId: "eq2", at: master + 3 * 3_600_000, kind: "variant" });
		addAttempt(store, { id: "e-new-master", topicId: "evidence", questionId: "eq1", at: master + 4 * 3_600_000, kind: "review", mastered: true });

		addTopic(store, { id: "hint-only", courseId: "c" });
		addAttempt(store, { id: "h1", topicId: "hint-only", questionId: "hq1", at: master - 10 * DAY, assistance: "hint" });
		addAttempt(store, { id: "h2", topicId: "hint-only", questionId: "hq2", at: master - 7 * DAY, assistance: "hint" });
		addAttempt(store, { id: "hm", topicId: "hint-only", questionId: "hq1", at: master, kind: "review", mastered: true });

		addTopic(store, { id: "same-question", courseId: "c" });
		addAttempt(store, { id: "s1", topicId: "same-question", questionId: "sq1", at: master - 10 * DAY });
		addAttempt(store, { id: "s2", topicId: "same-question", questionId: "sq1", at: master - 7 * DAY });
		addAttempt(store, { id: "sm", topicId: "same-question", questionId: "sq1", at: master, kind: "review", mastered: true });

		addTopic(store, { id: "too-close", courseId: "c", stage: "mastered", activeErrors: 1, dueAt: NOW + DAY });
		addAttempt(store, { id: "t1", topicId: "too-close", questionId: "tq1", at: master - 10 * DAY });
		addAttempt(store, { id: "t2", topicId: "too-close", questionId: "tq2", at: master - 6 * DAY, kind: "variant" });
		addAttempt(store, { id: "tm", topicId: "too-close", questionId: "tq1", at: master, kind: "review", mastered: true });
	});
	seed((store) => {
		addCourse(store, "checked", "核对课程");
		addTopic(store, { id: "hinted-variant", courseId: "checked", stage: "transfer", dueAt: TODAY_INSIDE + 5 * DAY });
		addAttempt(store, { id: "hv1", topicId: "hinted-variant", questionId: "hvq1", at: master - 10 * DAY });
		addAttempt(store, { id: "hv2", topicId: "hinted-variant", questionId: "hvq2", at: master - 8 * DAY, assistance: "solution" });
		addAttempt(store, { id: "hvm", topicId: "hinted-variant", questionId: "hvq1", at: master, kind: "review", mastered: true });
	});
	seed((store) => {
		addTopic(store, { id: "true-due", courseId: "checked", stage: "transfer", dueAt: TODAY_INSIDE });
		addAttempt(store, { id: "td1", topicId: "true-due", questionId: "tdq1", at: master - 10 * DAY });
		addAttempt(store, { id: "td2", topicId: "true-due", questionId: "tdq2", at: master - 7 * DAY, kind: "variant" });
		addAttempt(store, { id: "tdm", topicId: "true-due", questionId: "tdq1", at: master, kind: "review", mastered: true });
	});

	const response = get(`?timeZone=${encodeURIComponent(TZ)}&courseId=c&limit=50`);
	const body = await response.json() as {
		items: Array<{
			topicId: string; stage: string; activeErrors: number; firstMasteredAt: number;
			independentAt?: number; variantAt?: number; dueAt?: number;
		}>;
	};
	const byTopic = new Map(body.items.map(item => [item.topicId, item]));
	const evidence = byTopic.get("evidence")!;
	assert.equal(evidence.firstMasteredAt, master);
	assert.equal(evidence.independentAt, ind);
	assert.equal(evidence.variantAt, variant);
	assert.equal(evidence.stage, "guided");
	assert.equal(evidence.activeErrors, 1);
	assert.equal("dueAt" in evidence, false, "有错题时不能把 FSRS 提醒当复习到期");

	const hintOnly = byTopic.get("hint-only")!;
	assert.equal(hintOnly.firstMasteredAt, master);
	assert.equal("independentAt" in hintOnly, false);
	assert.equal("variantAt" in hintOnly, false);
	const sameQuestion = byTopic.get("same-question")!;
	assert.equal(sameQuestion.firstMasteredAt, master);
	assert.equal(sameQuestion.independentAt, master - 10 * DAY);
	assert.equal("variantAt" in sameQuestion, false);
	const close = byTopic.get("too-close")!;
	assert.equal(close.independentAt, master - 10 * DAY);
	assert.equal("variantAt" in close, false, "变式必须早于首次掌握至少 7 天");
	assert.equal("dueAt" in close, false);

	const checked = get(`?timeZone=${encodeURIComponent(TZ)}&courseId=checked&limit=50`);
	const checkedBody = await checked.json() as typeof body;
	const checkedMap = new Map(checkedBody.items.map(item => [item.topicId, item]));
	const hinted = checkedMap.get("hinted-variant")!;
	assert.equal(hinted.independentAt, master - 10 * DAY);
	assert.equal("variantAt" in hinted, false, "提示/看答案的正确不算变式证据");
	assert.equal(hinted.dueAt, TODAY_INSIDE + 5 * DAY);
	const trueDue = checkedMap.get("true-due")!;
	assert.equal(trueDue.dueAt, TODAY_INSIDE);
});

test("暂停与恢复改变掌握和证据口径，同毫秒按 rowid，旧档案缺少可靠记录就省略日期", async () => {
	resetLearning();
	const master = NOW - 2 * 3_600_000;
	const ind = master - 9 * DAY;
	const variant = master - 7 * DAY;
	seed((store) => {
		addCourse(store, "c", "暂停课程");
		addTopic(store, { id: "paused", courseId: "c", stage: "transfer", dueAt: NOW + 3 * DAY });
		addAttempt(store, { id: "p-ind", topicId: "paused", questionId: "pq1", at: ind });
		addAttempt(store, { id: "p-var", topicId: "paused", questionId: "pq2", at: variant, kind: "variant" });
		addAttempt(store, { id: "p-master", topicId: "paused", questionId: "pq1", at: master, kind: "review", mastered: true });

		addTopic(store, { id: "same-ms", courseId: "c" });
		addAttempt(store, { id: "sm-err", topicId: "same-ms", questionId: "smq1", at: master - 7 * DAY, correct: false });
		addAttempt(store, { id: "sm-ind", topicId: "same-ms", questionId: "smq1", at: master - 7 * DAY });
		addAttempt(store, { id: "sm-var", topicId: "same-ms", questionId: "smq2", at: master - 7 * DAY, kind: "variant" });
		addAttempt(store, { id: "sm-master", topicId: "same-ms", questionId: "smq1", at: master, kind: "review", mastered: true });

		addTopic(store, { id: "legacy", courseId: "c" });
		addTopic(store, { id: "legacy-partial", courseId: "c" });
	});
	// 旧档案仅有最早可判定掌握的时间，缺少可靠辅助/正误字段。
	insertLegacyAttempt({ id: "l1", topicId: "legacy", questionId: "lq1", at: master - 8 * DAY, correct: true, assistance: "none" });
	insertLegacyAttempt({ id: "lm", topicId: "legacy", questionId: "lq1", at: master, mastered: true, correct: true });
	insertLegacyAttempt({ id: "lp1", topicId: "legacy-partial", questionId: "lpq1", at: master - 10 * DAY, correct: true, assistance: "none" });
	insertLegacyAttempt({ id: "lp2", topicId: "legacy-partial", questionId: "lpq2", at: master - 7 * DAY, correct: true, assistance: "none" });
	insertLegacyAttempt({ id: "lpm", topicId: "legacy-partial", questionId: "lpq1", at: master, mastered: true, correct: true });

	const read = async () => {
		const response = get(`?timeZone=${encodeURIComponent(TZ)}&courseId=c&limit=50`);
		assert.equal(response.status, 200);
		const body = await response.json() as {
			total: number;
			items: Array<{ topicId: string; firstMasteredAt: number; independentAt?: number; variantAt?: number }>;
		};
		return new Map(body.items.map(item => [item.topicId, item]));
	};

	const initial = await read();
	assert.equal(initial.get("paused")!.independentAt, ind);
	assert.equal(initial.get("paused")!.variantAt, variant);
	const sameMs = initial.get("same-ms")!;
	assert.equal(sameMs.independentAt, master - 7 * DAY);
	assert.equal(sameMs.variantAt, master - 7 * DAY);
	const legacy = initial.get("legacy")!;
	assert.equal(legacy.firstMasteredAt, master);
	assert.equal("independentAt" in legacy, false);
	assert.equal("variantAt" in legacy, false);
	const legacyPartial = initial.get("legacy-partial")!;
	assert.equal(legacyPartial.firstMasteredAt, master);
	assert.equal("independentAt" in legacyPartial, false);
	assert.equal("variantAt" in legacyPartial, false);

	seed(store => { store.pauseQuestion("pq2", NOW - 3_600_000); });
	const pausedVariant = await read();
	assert.equal(pausedVariant.get("paused")!.independentAt, ind);
	assert.equal("variantAt" in pausedVariant.get("paused")!, false, "暂停题不参与证据");

	seed(store => { store.resumeQuestion("pq2"); store.pauseQuestion("pq1", NOW - 3_600_000); });
	const pausedMastery = await read();
	assert.equal(pausedMastery.has("paused"), false, "首次掌握作答所在题暂停后掌握证据排除");

	seed(store => { store.resumeQuestion("pq1"); });
	const restored = await read();
	assert.equal(restored.get("paused")!.independentAt, ind);
	assert.equal(restored.get("paused")!.variantAt, variant);
});

test("真实作答的首次掌握依据跳过换序复现的旧题，保留真正的变式日期与当前到期", async () => {
	resetLearning();
	const master = NOW - DAY;
	const variant = master - 7 * DAY;
	const independent = variant - 2 * DAY - 3_600_000;
	const wrongAt = independent - DAY - 3_600_000;
	const pack = {
		version: 1,
		title: "真实流程课程",
		topics: [{
			title: "真实主题",
			questions: [
				{ prompt: "真实题干一？", options: ["甲", "乙"], answer: 0, explanation: "真实解析一" },
				{ prompt: "真实题干二", options: ["甲", "乙"], answer: 1, explanation: "真实解析二" },
				{ prompt: "真实题干一?", options: ["乙", "甲"], answer: 1, explanation: "换序解析" },
			],
		}],
	};
	let courseId = "";
	const store = new LearningLedger(learningFile());
	try {
		const run = (command: Parameters<typeof runLocalCommand>[1], at: number) =>
			store.transaction(() => runLocalCommand(store, command, at));
		courseId = run({ action: "import", pack }, wrongAt).courseId!;
		const [q1, q2, copy] = store.questions(courseId);
		const answer = (question: NonNullable<typeof q1>, at: number, correct: boolean) => {
			const sessionId = run({ action: "start", questionId: question.id }, at).sessionId!;
			return run({ action: "answer", sessionId, choice: correct ? question.answer : (question.answer + 1) % question.options.length, reasoning: "私人思路" }, at).attempt!;
		};
		answer(q1!, wrongAt, false);
		assert.equal(answer(q1!, independent, true).assistance, "none");
		const repeated = answer(copy!, independent + DAY, true);
		assert.equal(repeated.assistance, "none");
		assert.equal(repeated.kind, "practice");
		assert.equal(answer(q2!, variant, true).kind, "variant");
		assert.equal(answer(q1!, master, true).kind, "review");
		assert.equal(store.topics(courseId)[0]!.stage, "mastered");
	} finally {
		store.close();
	}

	const response = get(`?timeZone=${encodeURIComponent(TZ)}&courseId=${courseId}`);
	const body = await response.json() as {
		items: Array<{
			topicId: string; stage: string; activeErrors: number; firstMasteredAt: number;
			independentAt?: number; variantAt?: number; dueAt?: number;
		}>;
	};
	assert.equal(body.items.length, 1);
	const item = body.items[0]!;
	assert.equal(item.stage, "mastered");
	assert.equal(item.activeErrors, 0);
	assert.equal(item.firstMasteredAt, master);
	assert.equal(item.independentAt, independent);
	assert.equal(item.variantAt, variant);
	assert.equal(typeof item.dueAt, "number");
});

test("明细只读请求区分旧档和过新的档案，均不写库", async () => {
	resetLearning();
	const file = learningFile();
	try {
		for (const [version, code, message] of [[6, "upgrade_ledger", /课程页/], [8, "upgrade_app", /升级豁然/]] as const) {
			const db = new DatabaseSync(file);
			db.exec(`PRAGMA user_version=${version}`);
			db.close();
			const before = fs.readFileSync(file);
			const response = get("");
			assert.equal(response.status, 409);
			const body = await response.json();
			assert.equal(body.code, code);
			assert.match(body.error, message);
			assert.deepEqual(fs.readFileSync(file), before);
		}
	} finally {
		const db = new DatabaseSync(file);
		db.exec("PRAGMA user_version=7");
		db.close();
	}
});

test("严格校验参数、公开示范拒绝访问且无档案时不创建文件", async () => {
	resetLearning();
	seed((store) => {
		addCourse(store, "c", "参数课程");
		addCourse(store, "archived", "归档课程", NOW - DAY);
		addTopic(store, { id: "t", courseId: "c" });
		addAttempt(store, { id: "tm", topicId: "t", questionId: "tq", at: NOW - 3_600_000, kind: "review", mastered: true });
	});
	const invalid = [
		"?timeZone=Mars%2FOlympus",
		"?timeZone=",
		"?timeZone=%2B08%3A00",
		"?courseId=",
		`?courseId=${"x".repeat(257)}`,
		`?timeZone=${encodeURIComponent(TZ)}&offset=-1`,
		`?timeZone=${encodeURIComponent(TZ)}&offset=1.5`,
		`?timeZone=${encodeURIComponent(TZ)}&offset=abc`,
		`?timeZone=${encodeURIComponent(TZ)}&offset=`,
		`?timeZone=${encodeURIComponent(TZ)}&offset=9007199254740992`,
		`?timeZone=${encodeURIComponent(TZ)}&limit=0`,
		`?timeZone=${encodeURIComponent(TZ)}&limit=51`,
		`?timeZone=${encodeURIComponent(TZ)}&limit=1.5`,
		`?timeZone=${encodeURIComponent(TZ)}&limit=abc`,
		`?timeZone=${encodeURIComponent(TZ)}&limit=`,
	];
	for (const query of invalid) {
		const response = get(query);
		assert.equal(response.status, 400, query);
		const body = await response.json() as { error?: string; items?: unknown };
		assert.equal(typeof body.error, "string", query);
		assert.equal(body.items, undefined, query);
	}

	const missing = get(`?timeZone=${encodeURIComponent(TZ)}&courseId=missing`);
	assert.equal(missing.status, 404);
	assert.match((await missing.json() as { error: string }).error, /找不到这门课程/);
	assert.equal(get(`?timeZone=${encodeURIComponent(TZ)}&courseId=archived`).status, 404);

	process.env.LH_PUBLIC_DEMO = "1";
	try {
		const denied = get(`?timeZone=${encodeURIComponent(TZ)}&courseId=c`);
		assert.equal(denied.status, 403);
		const body = await denied.json() as { error?: string; items?: unknown; total?: unknown };
		assert.equal(typeof body.error, "string");
		assert.equal(body.items, undefined);
		assert.equal(body.total, undefined);
	} finally {
		delete process.env.LH_PUBLIC_DEMO;
	}

	const file = learningFile();
	fs.rmSync(file);
	assert.equal(existsSync(file), false);
	const empty = atTime(NOW, () => GET(new Request(
		`http://localhost/api/huoran/learning/mastery?timeZone=${encodeURIComponent(TZ)}`,
	)));
	assert.equal(empty.status, 200);
	assert.equal(empty.headers.get("cache-control"), "private, no-store");
	assert.deepEqual(await empty.json(), {
		date: createDayKeyer(TZ)(NOW), from: "2026-12-29", total: 0, nextOffset: null, items: [],
	});
	assert.equal(existsSync(file), false, "只读查询不得创建学习档案");
	const noFileCourse = get(`?timeZone=${encodeURIComponent(TZ)}&courseId=c`);
	assert.equal(noFileCourse.status, 404);
	assert.equal(existsSync(file), false);
});
