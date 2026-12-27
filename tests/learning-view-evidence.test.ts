import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import type { LearningCommand } from "../src/core/learning.ts";

const root = mkdtempSync(join(tmpdir(), "huoran-view-evidence-http-"));
process.env.LH_DATA_DIR = join(root, "data");
process.env.LH_AUTH_FILE = join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
delete process.env.LH_DESKTOP_SERVER;
delete process.env.LH_DESKTOP_API_SECRET;

after(() => rmSync(root, { recursive: true, force: true }));

const { learningPost } = await import("../src/server/learning-http.ts");
const { LearningLedger, learningFile } = await import("../src/store/learning.ts");
const { runLocalCommand } = await import("../src/server/learning-service.ts");
const { LearningError } = await import("../src/server/learning-session.ts");
const { learningSnapshot } = await import("../src/server/learning-snapshot.ts");
const { subscribe } = await import("../src/core/events.ts");
const { DAY_MS } = await import("../src/core/study-stats.ts");

const start = Date.parse("2026-12-25T23:30:00.000Z");
const HOUR_MS = 3_600_000;

function coursePack(title: string, prompts: string[]) {
	return {
		version: 1,
		title,
		topics: [{
			title: `${title}主题`,
			questions: prompts.map(prompt => ({
				prompt,
				options: ["甲", "乙", "丙"],
				answer: 0,
				explanation: `${prompt}的解析`,
				hint: `${prompt}的提示`,
			})),
		}],
	};
}

function withStore(work: (store: InstanceType<typeof LearningLedger>) => void) {
	const store = new LearningLedger(learningFile());
	try { work(store); } finally { store.close(); }
}

function runner(store: InstanceType<typeof LearningLedger>) {
	return (command: Exclude<LearningCommand, { action: "generate" }>, at: number) =>
		store.transaction(() => runLocalCommand(store, command, at));
}

function rawTableSnapshot(file: string, tables: readonly string[]): Record<string, unknown[]> {
	const db = new DatabaseSync(file, { readOnly: true });
	try {
		return Object.fromEntries(tables.map((table) => [table, db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all()]));
	} finally { db.close(); }
}

function assertQuestionEvidenceSchema(file: string): void {
	const db = new DatabaseSync(file, { readOnly: true });
	try {
		const columns = db.prepare("PRAGMA table_info(question_evidence)").all() as Array<{ name?: unknown; type?: unknown; pk?: unknown }>;
		assert.deepEqual(Object.fromEntries(columns.map((column) => [String(column.name), String(column.type).toUpperCase()])), {
			question_id: "TEXT", topic_id: "TEXT", digest: "TEXT",
		});
		assert.equal(Number(columns.find((column) => column.name === "question_id")?.pk), 1);
	} finally { db.close(); }
}

async function post(body: unknown) {
	const response = await learningPost(new Request("http://127.0.0.1:4310/api/huoran/learning", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	}));
	return {
		status: response.status,
		cacheControl: response.headers.get("cache-control"),
		body: await response.json() as Record<string, unknown>,
	};
}

test("HTTP 严格校验 view-mistake 与 exam-get openReport，拒绝伪造时间、强度与非法字段", async () => {
	const imported = await post({ action: "import", pack: coursePack("严格接口", ["错题", "未错题"]) });
	const courseId = imported.body.courseId as string;
	let questionId = "";
	withStore(store => {
		const question = store.question(store.questions(courseId)[0]!.id)!;
		questionId = question.id;
	});
	const started = await post({ action: "start", questionId });
	const wrong = await post({
		action: "answer",
		sessionId: started.body.sessionId as string,
		choice: 1,
	});
	assert.equal(wrong.status, 200);
	assert.equal(wrong.body.attempt && (wrong.body.attempt as { correct?: boolean }).correct, false);

	for (const invalid of [
		{ action: "view-mistake" },
		{ action: "view-mistake", questionId: "", section: "solution" },
		{ action: "view-mistake", questionId: "   ", section: "history" },
		{ action: "view-mistake", questionId, section: "explanation" },
		{ action: "view-mistake", questionId, section: "solution", at: 123 },
		{ action: "view-mistake", questionId, section: "history", assistance: "solution" },
		{ action: "view-mistake", questionId, section: "solution", strength: "hint" },
	]) {
		const rejected = await post(invalid);
		assert.equal(rejected.status, 400, JSON.stringify(invalid));
		assert.equal(typeof rejected.body.error, "string");
	}
	withStore(store => {
		assert.equal(store.recentQuestionViews(Date.now() + 1000, DAY_MS).size, 0, "非法请求不得写入查看证据");
	});

	const valid = await post({ action: "view-mistake", questionId, section: "solution" });
	assert.equal(valid.status, 200);
	assert.equal(valid.cacheControl, "private, no-store");
	assert.deepEqual(valid.body, { viewed: true });

	for (const invalid of [
		{ action: "exam-get" },
		{ action: "exam-get", examId: "" },
		{ action: "exam-get", examId: "e1", openReport: false },
		{ action: "exam-get", examId: "e1", openReport: "true" },
		{ action: "exam-get", examId: "e1", openReport: 1 },
		{ action: "exam-get", examId: "e1", openReport: null },
		{ action: "exam-get", examId: "e1", openReport: true, at: 123 },
	]) {
		const rejected = await post(invalid);
		assert.equal(rejected.status, 400, JSON.stringify(invalid));
		assert.equal(typeof rejected.body.error, "string");
	}
	assert.equal((await post({ action: "exam-get", examId: "missing", openReport: true })).status, 404);
});

test("view-mistake 只允许服务端确认曾答错的题，解法/历史强度按内容判定且保留更强证据", t => {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = runner(store);
	const courseId = run({
		action: "import",
		pack: coursePack("错题证据", ["只错题", "先错后对题", "只对题", "空历史题", "旧缺错因题"]),
	}, start).courseId!;
	const [qHint, qSolution, qNeverWrong, qEmpty, qLegacy] = store.questions(courseId)
		.map(question => store.question(question.id)!);
	const wrong = (question: typeof qNeverWrong) => (question!.answer + 1) % question!.options.length;

	let sessionId = run({ action: "start", questionId: qHint!.id }, start).sessionId!;
	run({ action: "answer", sessionId, choice: wrong(qHint) }, start);
	sessionId = run({ action: "start", questionId: qSolution!.id }, start + 1000).sessionId!;
	run({ action: "answer", sessionId, choice: wrong(qSolution) }, start + 1000);
	sessionId = run({ action: "start", questionId: qSolution!.id }, start + 2000).sessionId!;
	run({ action: "answer", sessionId, choice: qSolution!.answer }, start + 2000);
	sessionId = run({ action: "start", questionId: qNeverWrong!.id }, start + 3000).sessionId!;
	run({ action: "answer", sessionId, choice: qNeverWrong!.answer }, start + 3000);
	sessionId = run({ action: "start", questionId: qLegacy!.id }, start + 4000).sessionId!;
	const legacyAttempt = run({ action: "answer", sessionId, choice: wrong(qLegacy) }, start + 4000).attempt!;
	store.transaction(() => store.updateAttempt({ ...legacyAttempt, error: undefined }));

	const events: string[] = [];
	const off = subscribe(event => { if (event.type === "learning-changed") events.push(event.type); });
	t.after(off);
	const snapshotBefore = learningSnapshot(store, { now: start + 10_000, minutes: 10 });
	const attemptsBefore = store.attempts();
	const topicsBefore = store.topics(courseId);
	const scheduleBefore = store.schedule(qHint!.topicId);
	const activityBefore = store.activitySince(0);
	const eventsBefore = events.length;

	const rejected = (questionId: string, section: "solution" | "history", status: number) =>
		assert.throws(
			() => run({ action: "view-mistake", questionId, section }, start + 10_000),
			(error: unknown) => error instanceof LearningError && error.status === status,
		);
	rejected("missing", "solution", 404);
	rejected(qNeverWrong!.id, "history", 409);
	rejected(qEmpty!.id, "solution", 409);

	const historyAt = start + 20_000;
	assert.deepEqual(run({ action: "view-mistake", questionId: qHint!.id, section: "history" }, historyAt), { viewed: true });
	assert.deepEqual(store.recentQuestionView(qHint!.id, historyAt, DAY_MS), { assistance: "hint", at: historyAt });

	const solutionHistoryAt = start + 30_000;
	assert.deepEqual(run({ action: "view-mistake", questionId: qSolution!.id, section: "history" }, solutionHistoryAt), { viewed: true });
	assert.deepEqual(store.recentQuestionView(qSolution!.id, solutionHistoryAt, DAY_MS), { assistance: "solution", at: solutionHistoryAt });

	const solutionAt = start + 40_000;
	assert.deepEqual(run({ action: "view-mistake", questionId: qHint!.id, section: "solution" }, solutionAt), { viewed: true });
	assert.deepEqual(store.recentQuestionView(qHint!.id, solutionAt, DAY_MS), { assistance: "solution", at: solutionAt });
	const laterHistoryAt = start + 50_000;
	run({ action: "view-mistake", questionId: qHint!.id, section: "history" }, laterHistoryAt);
	assert.deepEqual(store.recentQuestionView(qHint!.id, laterHistoryAt, DAY_MS), { assistance: "solution", at: solutionAt }, "后看历史不得把看答案降级为提示");
	assert.deepEqual(store.recentQuestionViews(laterHistoryAt, DAY_MS).get(qHint!.id), { assistance: "solution", at: solutionAt });

	const legacyAt = start + 60_000;
	assert.deepEqual(run({ action: "view-mistake", questionId: qLegacy!.id, section: "history" }, legacyAt), { viewed: true });
	assert.deepEqual(store.recentQuestionView(qLegacy!.id, legacyAt, DAY_MS), { assistance: "hint", at: legacyAt },
		"旧作答缺少错因文字，历史中的错误选项仍提供排除提示");

	assert.equal(events.length, eventsBefore, "错题查看不触发学习变化通知");
	assert.equal(store.openSession(qHint!.id), undefined, "错题查看不创建练习会话");
	assert.deepEqual(store.attempts(), attemptsBefore, "错题查看不新增或修改作答");
	assert.deepEqual(store.topics(courseId), topicsBefore, "错题查看不改变掌握证据");
	assert.deepEqual(store.schedule(qHint!.topicId), scheduleBefore, "错题查看不改变 FSRS 排期");
	assert.deepEqual(store.activitySince(0), activityBefore, "错题查看不参与活跃天数");
	assert.deepEqual(learningSnapshot(store, { now: start + 10_000, minutes: 10 }), snapshotBefore, "错题查看不改变学习快照");
});

test("question_views 跨连接可见、过滤未来、严格 24h 过期且不覆盖较强证据", t => {
	const dir = mkdtempSync(join(tmpdir(), "huoran-view-window-"));
	const file = join(dir, "learning.sqlite");
	const first = new LearningLedger(file);
	const second = new LearningLedger(file);
	t.after(() => {
		try { first.close(); } catch { /* 已关闭 */ }
		try { second.close(); } catch { /* 已关闭 */ }
		rmSync(dir, { recursive: true, force: true });
	});
	const runFirst = runner(first);
	const runSecond = runner(second);
	const courseId = runFirst({ action: "import", pack: coursePack("跨窗口", ["查看题"]) }, start).courseId!;
	const question = first.question(first.questions(courseId)[0]!.id)!;
	const sessionId = runFirst({ action: "start", questionId: question.id }, start).sessionId!;
	runFirst({ action: "answer", sessionId, choice: (question.answer + 1) % question.options.length }, start);

	const viewedAt = start + HOUR_MS;
	runFirst({ action: "view-mistake", questionId: question.id, section: "history" }, viewedAt);
	assert.deepEqual(second.recentQuestionView(question.id, viewedAt, DAY_MS), { assistance: "hint", at: viewedAt });
	assert.deepEqual(second.recentQuestionViews(viewedAt, DAY_MS).get(question.id), { assistance: "hint", at: viewedAt });
	assert.equal(second.recentQuestionView(question.id, viewedAt - 1, DAY_MS), undefined, "查询过滤未来记录");
	assert.equal(second.recentQuestionViews(viewedAt - 1, DAY_MS).has(question.id), false);
	assert.deepEqual(second.recentQuestionView(question.id, viewedAt + DAY_MS - 1, DAY_MS), { assistance: "hint", at: viewedAt });
	assert.equal(second.recentQuestionView(question.id, viewedAt + DAY_MS, DAY_MS), undefined, "满 24h 后证据过期");

	const solutionAt = viewedAt + HOUR_MS;
	runSecond({ action: "view-mistake", questionId: question.id, section: "solution" }, solutionAt);
	const third = new LearningLedger(file);
	try {
		assert.deepEqual(third.recentQuestionViews(solutionAt, DAY_MS).get(question.id), { assistance: "solution", at: solutionAt }, "跨进程重开仍可见");
	} finally { third.close(); }
	const hintAfterAt = solutionAt + HOUR_MS;
	runFirst({ action: "view-mistake", questionId: question.id, section: "history" }, hintAfterAt);
	assert.deepEqual(second.recentQuestionViews(hintAfterAt, DAY_MS).get(question.id),
		{ assistance: "solution", at: solutionAt }, "较弱的提示不得覆盖已记录的看答案证据");

	const readOnly = new LearningLedger(file, { readOnly: true });
	try {
		assert.deepEqual(readOnly.recentQuestionViews(hintAfterAt, DAY_MS).get(question.id),
			{ assistance: "solution", at: solutionAt });
	} finally { readOnly.close(); }
});

test("v1-v5 原地迁移到 v7 保留旧证据并拒绝未知未来版本", t => {
	const base = mkdtempSync(join(tmpdir(), "huoran-view-migrate-"));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	for (const version of [1, 2, 3, 4, 5]) {
		const dir = join(base, `v${version}`);
		mkdirSync(dir, { recursive: true });
		const file = join(dir, "learning.sqlite");
		const old = new DatabaseSync(file);
		old.exec(`
			PRAGMA foreign_keys=ON;
			CREATE TABLE courses(id TEXT PRIMARY KEY, body TEXT NOT NULL);
			CREATE TABLE topics(id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), body TEXT NOT NULL, schedule TEXT);
			CREATE TABLE questions(id TEXT PRIMARY KEY, topic_id TEXT NOT NULL REFERENCES topics(id), body TEXT NOT NULL);
			CREATE TABLE sessions(id TEXT PRIMARY KEY, question_id TEXT NOT NULL REFERENCES questions(id), body TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0);
			CREATE TABLE attempts(id TEXT PRIMARY KEY REFERENCES sessions(id), topic_id TEXT NOT NULL REFERENCES topics(id), question_id TEXT NOT NULL REFERENCES questions(id), at INTEGER NOT NULL, mastered INTEGER NOT NULL, body TEXT NOT NULL);
			PRAGMA user_version=${version};
		`);
		const course = { id: `c_v${version}`, title: `旧课程${version}`, goal: "", minutes: 25, createdAt: start };
		const topic = { id: `t_v${version}`, courseId: course.id, title: "旧知识点", stage: "guided", attempts: 1,
			independentCorrect: 0, activeErrors: 1, reason: "", prerequisites: [] };
		const question = { id: `q_v${version}`, topicId: topic.id, prompt: "旧错题", options: ["甲", "乙"],
			answer: 0, explanation: "旧解析", source: "course", hasHint: false };
		const session = { id: `s_v${version}`, questionId: question.id, assistance: "none", started: start };
		const attempt = { id: session.id, at: start, topicId: topic.id, questionId: question.id, choice: 1, answer: 0,
			correct: false, assistance: "none", kind: "practice", explanation: "旧解析", error: "旧错因" };
		old.prepare("INSERT INTO courses(id,body) VALUES (?,?)").run(course.id, JSON.stringify(course));
		old.prepare("INSERT INTO topics(id,course_id,body) VALUES (?,?,?)").run(topic.id, course.id, JSON.stringify(topic));
		old.prepare("INSERT INTO questions(id,topic_id,body) VALUES (?,?,?)").run(question.id, topic.id, JSON.stringify(question));
		old.prepare("INSERT INTO sessions(id,question_id,body,closed) VALUES (?,?,?,1)").run(session.id, question.id, JSON.stringify(session));
		old.prepare("INSERT INTO attempts(id,topic_id,question_id,at,mastered,body) VALUES (?,?,?,?,?,?)")
			.run(attempt.id, topic.id, question.id, attempt.at, 0, JSON.stringify(attempt));
		old.close();
		const originalRows = rawTableSnapshot(file, ["courses", "topics", "questions", "sessions", "attempts"]);

		assert.throws(() => new LearningLedger(file, { readOnly: true }), /请先在课程页/);
		const migrated = new LearningLedger(file);
		try {
			assert.equal(migrated.course(course.id)?.title, course.title);
			assert.equal(migrated.attempts(topic.id)[0]?.id, attempt.id);
			const run = runner(migrated);
			assert.deepEqual(run({ action: "view-mistake", questionId: question.id, section: "solution" }, start + 1000), { viewed: true });
			assert.deepEqual(migrated.recentQuestionView(question.id, start + 1000, DAY_MS), { assistance: "solution", at: start + 1000 });
		} finally { migrated.close(); }
		const inspector = new DatabaseSync(file, { readOnly: true });
		try {
			assert.equal(Number(inspector.prepare("PRAGMA user_version").get()?.user_version), 7);
			const pausedTable = inspector.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='paused_questions'").get() as { name?: string } | undefined;
			assert.equal(pausedTable?.name, "paused_questions");
			const view = inspector.prepare("SELECT solution_at FROM question_views WHERE question_id=?").get(question.id) as { solution_at?: number } | undefined;
			assert.equal(view?.solution_at, start + 1000);
		} finally { inspector.close(); }
		assertQuestionEvidenceSchema(file);
		assert.deepEqual(rawTableSnapshot(file, ["courses", "topics", "questions", "sessions", "attempts"]), originalRows, "迁移与查看记录不得改写旧数据");
	}

	const futureFile = join(base, "future.sqlite");
	const future = new DatabaseSync(futureFile);
	future.exec("CREATE TABLE attempts(id TEXT PRIMARY KEY); PRAGMA user_version=8;");
	future.close();
	const futureBefore = readFileSync(futureFile);
	assert.throws(() => new LearningLedger(futureFile), /较新的版本/);
	assert.throws(() => new LearningLedger(futureFile, { readOnly: true }), /较新的版本.*升级豁然/);
	const inspector = new DatabaseSync(futureFile, { readOnly: true });
	try {
		assert.equal(Number(inspector.prepare("PRAGMA user_version").get()?.user_version), 8);
	} finally { inspector.close(); }
	assert.deepEqual(readFileSync(futureFile), futureBefore, "未知未来版本不得改动文件");
});

test("v6 档案原地迁移到 v7 保留查看证据与原始数据", t => {
	const base = mkdtempSync(join(tmpdir(), "huoran-view-migrate-v6-"));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const file = join(base, "learning.sqlite");
	const old = new DatabaseSync(file);
	const course = { id: "c_v6", title: "旧版课程", goal: "", minutes: 25, createdAt: start };
	const topic = { id: "t_v6", courseId: course.id, title: "旧知识点", stage: "guided", attempts: 1,
		independentCorrect: 0, activeErrors: 1, reason: "旧理由", prerequisites: [] };
	const question = { id: "q_v6", topicId: topic.id, prompt: "旧题", options: ["甲", "乙"], answer: 0,
		explanation: "旧解析", source: "course", hasHint: false };
	const session = { id: "s_v6", questionId: question.id, assistance: "none", started: start };
	const attempt = { id: session.id, at: start, topicId: topic.id, questionId: question.id, choice: 1, answer: 0,
		correct: false, assistance: "none", kind: "practice", explanation: "旧解析", error: "旧错因" };
	old.exec(`
		PRAGMA foreign_keys=ON;
		CREATE TABLE courses(id TEXT PRIMARY KEY, body TEXT NOT NULL);
		CREATE TABLE topics(id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), body TEXT NOT NULL, schedule TEXT);
		CREATE TABLE questions(id TEXT PRIMARY KEY, topic_id TEXT NOT NULL REFERENCES topics(id), body TEXT NOT NULL);
		CREATE TABLE sessions(id TEXT PRIMARY KEY, question_id TEXT NOT NULL REFERENCES questions(id), body TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0);
		CREATE TABLE attempts(id TEXT PRIMARY KEY REFERENCES sessions(id), topic_id TEXT NOT NULL REFERENCES topics(id), question_id TEXT NOT NULL REFERENCES questions(id), at INTEGER NOT NULL, mastered INTEGER NOT NULL, body TEXT NOT NULL);
		CREATE TABLE planning_policy(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
		CREATE TABLE question_views(question_id TEXT PRIMARY KEY REFERENCES questions(id), hint_at INTEGER, solution_at INTEGER);
		CREATE TABLE paused_questions(question_id TEXT PRIMARY KEY REFERENCES questions(id), paused_at INTEGER NOT NULL);
		PRAGMA user_version=6;
	`);
	old.prepare("INSERT INTO courses(id,body) VALUES (?,?)").run(course.id, JSON.stringify(course));
	old.prepare("INSERT INTO topics(id,course_id,body) VALUES (?,?,?)").run(topic.id, course.id, JSON.stringify(topic));
	old.prepare("INSERT INTO questions(id,topic_id,body) VALUES (?,?,?)").run(question.id, topic.id, JSON.stringify(question));
	old.prepare("INSERT INTO sessions(id,question_id,body,closed) VALUES (?,?,?,1)").run(session.id, question.id, JSON.stringify(session));
	old.prepare("INSERT INTO attempts(id,topic_id,question_id,at,mastered,body) VALUES (?,?,?,?,?,?)")
		.run(attempt.id, topic.id, question.id, attempt.at, 0, JSON.stringify(attempt));
	old.prepare("INSERT INTO planning_policy(id,body) VALUES (1,?)").run("{}");
	old.prepare("INSERT INTO question_views(question_id,hint_at,solution_at) VALUES (?,?,?)")
		.run(question.id, start + 300, start + 500);
	old.prepare("INSERT INTO paused_questions(question_id,paused_at) VALUES (?,?)").run(question.id, start + 400);
	old.close();

	const originalTables = ["courses", "topics", "questions", "sessions", "attempts", "planning_policy", "question_views", "paused_questions"];
	const originalRows = rawTableSnapshot(file, originalTables);
	assert.throws(() => new LearningLedger(file, { readOnly: true }), /请先在课程页/);
	const migrated = new LearningLedger(file);
	try {
		assert.equal(migrated.course(course.id)?.title, course.title);
		assert.deepEqual(migrated.attempts(topic.id), [attempt]);
		assert.deepEqual(migrated.recentQuestionView(question.id, start + HOUR_MS, DAY_MS), { assistance: "solution", at: start + 500 });
	} finally { migrated.close(); }
	const inspector = new DatabaseSync(file, { readOnly: true });
	try {
		assert.equal(Number(inspector.prepare("PRAGMA user_version").get()?.user_version), 7);
	} finally { inspector.close(); }
	assertQuestionEvidenceSchema(file);
	assert.deepEqual(rawTableSnapshot(file, originalTables), originalRows, "v6 升级只追加索引表，旧记录必须原样保留");
	const readOnly = new LearningLedger(file, { readOnly: true });
	try {
		assert.deepEqual(readOnly.recentQuestionView(question.id, start + HOUR_MS, DAY_MS), { assistance: "solution", at: start + 500 });
	} finally { readOnly.close(); }
});

test("查看证据在 24h 内参与判题并继承到考试锁题，锁定后查看不反向修改", t => {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = runner(store);
	const courseId = run({
		action: "import",
		pack: coursePack("判题证据", ["期满独立题", "历史提示题", "解法题"]),
	}, start).courseId!;
	const [qExpire, qHint, qSolution] = store.questions(courseId).map(question => store.question(question.id)!);
	const wrong = (question: typeof qExpire) => (question!.answer + 1) % question!.options.length;
	const answerWrong = (question: typeof qExpire, at: number) => {
		const sessionId = run({ action: "start", questionId: question!.id }, at).sessionId!;
		return run({ action: "answer", sessionId, choice: wrong(question) }, at).attempt!;
	};
	for (const question of [qExpire!, qHint!, qSolution!]) answerWrong(question, start);

	const later = start + 25 * HOUR_MS;
	const hintSession = run({ action: "start", questionId: qHint!.id }, later - HOUR_MS).sessionId!;
	run({ action: "view-mistake", questionId: qSolution!.id, section: "solution" }, later);
	run({ action: "view-mistake", questionId: qHint!.id, section: "history" }, later);
	run({ action: "view-mistake", questionId: qExpire!.id, section: "solution" }, later);

	const solutionAttempt = (() => {
		const sessionId = run({ action: "start", questionId: qSolution!.id }, later + HOUR_MS).sessionId!;
		return run({ action: "answer", sessionId, choice: qSolution!.answer }, later + HOUR_MS).attempt!;
	})();
	assert.equal(solutionAttempt.assistance, "solution");
	const hintAttempt = run({ action: "answer", sessionId: hintSession, choice: qHint!.answer }, later + HOUR_MS).attempt!;
	assert.equal(hintAttempt.assistance, "hint", "已打开会话在查看后作答也继承提示");
	const expireAt = later + DAY_MS;
	const expireSession = run({ action: "start", questionId: qExpire!.id }, expireAt).sessionId!;
	const expireAttempt = run({ action: "answer", sessionId: expireSession, choice: qExpire!.answer }, expireAt).attempt!;
	assert.equal(expireAttempt.assistance, "none", "查看满 24h 后可独立作答");

	// 考前查看解法：锁题时继承；锁定之后才查看不能反向写入已锁定答案。
	const examCourse = run({
		action: "import",
		pack: coursePack("考试证据", ["锁定前看", "锁定后看"]),
	}, start).courseId!;
	const [qBefore, qAfter] = store.questions(examCourse).map(question => store.question(question.id)!);
	const examWrong = (question: typeof qBefore) => (question!.answer + 1) % question!.options.length;
	for (const question of [qBefore!, qAfter!]) {
		const sessionId = run({ action: "start", questionId: question.id }, start).sessionId!;
		run({ action: "answer", sessionId, choice: examWrong(question) }, start);
	}
	const examLater = start + 25 * HOUR_MS;
	const exam = run({ action: "exam-start", courseId: examCourse }, examLater).exam!;
	run({ action: "view-mistake", questionId: qBefore!.id, section: "solution" }, examLater);
	const lockAt = examLater + HOUR_MS;
	run({ action: "exam-save", examId: exam.id, questionId: qBefore!.id, choice: qBefore!.answer }, lockAt);
	run({ action: "exam-save", examId: exam.id, questionId: qAfter!.id, choice: qAfter!.answer }, lockAt);
	assert.equal(store.exam(exam.id)!.answers.find(a => a.questionId === qBefore!.id)?.assistance, "solution");
	assert.equal(store.exam(exam.id)!.answers.find(a => a.questionId === qAfter!.id)?.assistance, "none");
	run({ action: "view-mistake", questionId: qAfter!.id, section: "solution" }, lockAt + HOUR_MS);
	const submitted = run({ action: "exam-submit", examId: exam.id }, lockAt + 2 * HOUR_MS).exam!;
	const byQuestion = new Map(submitted.attempts?.map(attempt => [attempt.questionId, attempt]));
	assert.equal(byQuestion.get(qBefore!.id)?.assistance, "solution");
	assert.equal(byQuestion.get(qAfter!.id)?.assistance, "none", "卷面锁定后的查看不能反向改写已锁定证据");

	// 缺少锁定辅助快照的旧试卷，补判也只按锁定时点查此前查看，不受锁定后记录影响。
	const legacyCourse = run({
		action: "import",
		pack: coursePack("旧锁定快照", ["旧卷题"]),
	}, start).courseId!;
	const legacyQuestion = store.question(store.questions(legacyCourse)[0]!.id)!;
	const legacySession = run({ action: "start", questionId: legacyQuestion.id }, start).sessionId!;
	run({ action: "answer", sessionId: legacySession, choice: (legacyQuestion.answer + 1) % legacyQuestion.options.length }, start);
	const legacyExam = run({ action: "exam-start", courseId: legacyCourse }, examLater).exam!;
	run({ action: "exam-save", examId: legacyExam.id, questionId: legacyQuestion.id, choice: legacyQuestion.answer }, examLater);
	const storedLegacy = store.exam(legacyExam.id)!;
	store.transaction(() => store.saveExam({
		...storedLegacy,
		answers: storedLegacy.answers.map(({ assistance: _assistance, lockedAt: _lockedAt, ...answer }) => answer),
	}));
	run({ action: "view-mistake", questionId: legacyQuestion.id, section: "solution" }, examLater + HOUR_MS);
	const legacyReport = run({ action: "exam-submit", examId: legacyExam.id }, examLater + 2 * HOUR_MS).exam!;
	assert.equal(legacyReport.attempts?.[0]?.assistance, "none");
});

test("exam-get 仅 openReport 且已提交时记录列表内已作答题，未提交恢复与默认查询无副作用", t => {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = runner(store);
	const events: string[] = [];
	const off = subscribe(event => { if (event.type === "learning-changed") events.push(event.type); });
	t.after(off);

	const courseId = run({
		action: "import",
		pack: coursePack("报告证据", ["已答对", "已答错", "未回答"]),
	}, start).courseId!;
	const questions = store.questions(courseId).map(question => store.question(question.id)!);
	const [answeredCorrect, answeredWrong, unanswered] = questions;
	const exam = run({ action: "exam-start", courseId }, start).exam!;
	run({ action: "exam-save", examId: exam.id, questionId: answeredCorrect!.id, choice: answeredCorrect!.answer }, start + 1000);
	run({ action: "exam-save", examId: exam.id, questionId: answeredWrong!.id, choice: (answeredWrong!.answer + 1) % answeredWrong!.options.length }, start + 2000);

	const snapshotBeforeOpen = learningSnapshot(store, { now: start + 3000, minutes: 10 });
	const attemptsBeforeOpen = store.attempts();
	const topicsBeforeOpen = store.topics(courseId);
	const scheduleBeforeOpen = store.schedule(answeredCorrect!.topicId);
	const activityBeforeOpen = store.activitySince(0);
	const eventCountBeforeOpen = events.length;
	const resumed = run({ action: "exam-get", examId: exam.id, openReport: true }, start + 3000).exam!;
	assert.equal(resumed.id, exam.id);
	assert.equal(resumed.submittedAt, undefined);
	assert.deepEqual(resumed.answers.map(answer => answer.questionId), [answeredCorrect!.id, answeredWrong!.id]);
	assert.equal(store.recentQuestionViews(start + 3000, DAY_MS).size, 0, "未交卷时 openReport 不写查看证据");
	assert.equal(run({ action: "exam-start", courseId }, start + 3000).exam?.id, exam.id, "未交卷仍按正常恢复同一试卷");
	const defaultOpen = run({ action: "exam-get", examId: exam.id }, start + 3000).exam!;
	assert.deepEqual(defaultOpen, resumed);
	assert.equal(events.length, eventCountBeforeOpen, "未交卷恢复不触发学习变化通知");
	assert.equal(store.attempts().length, 0);
	assert.equal(store.openSession(answeredCorrect!.id), undefined);
	assert.deepEqual(store.attempts(), attemptsBeforeOpen);
	assert.deepEqual(store.topics(courseId), topicsBeforeOpen);
	assert.deepEqual(store.schedule(answeredCorrect!.topicId), scheduleBeforeOpen);
	assert.deepEqual(store.activitySince(0), activityBeforeOpen);
	assert.deepEqual(learningSnapshot(store, { now: start + 3000, minutes: 10 }), snapshotBeforeOpen);

	const submitted = run({ action: "exam-submit", examId: exam.id }, start + 10_000).exam!;
	assert.equal(submitted.attempts?.length, 2);
	const snapshotBeforeReport = learningSnapshot(store, { now: start + HOUR_MS, minutes: 10 });
	const attemptsBefore = store.attempts();
	const topicsBefore = store.topics(courseId);
	const scheduleBefore = store.schedule(answeredCorrect!.topicId);
	const activityBefore = store.activitySince(0);
	const eventCountBeforeDefault = events.length;
	const defaultReport = run({ action: "exam-get", examId: exam.id }, start + HOUR_MS).exam!;
	assert.equal(defaultReport.submittedAt, submitted.submittedAt);
	assert.equal(store.recentQuestionViews(start + HOUR_MS, DAY_MS).size, 0, "默认 exam-get 不记录查看证据");
	assert.equal(events.length, eventCountBeforeDefault);

	const reportAt = start + 2 * HOUR_MS;
	const report = run({ action: "exam-get", examId: exam.id, openReport: true }, reportAt).exam!;
	assert.deepEqual(report, submitted);
	const views = store.recentQuestionViews(reportAt, DAY_MS);
	assert.deepEqual(views.get(answeredCorrect!.id), { assistance: "solution", at: reportAt });
	assert.deepEqual(views.get(answeredWrong!.id), { assistance: "solution", at: reportAt });
	assert.equal(views.has(unanswered!.id), false, "未作答题不受报告查看影响");
	assert.equal(store.recentQuestionViews(reportAt - 1, DAY_MS).size, 0, "查询过滤未来查看记录");
	assert.equal(events.length, eventCountBeforeDefault, "记录报告查看不触发学习变化通知");
	assert.deepEqual(store.attempts(), attemptsBefore, "不新增作答");
	assert.deepEqual(store.topics(courseId), topicsBefore, "不改变掌握证据");
	assert.deepEqual(store.schedule(answeredCorrect!.topicId), scheduleBefore, "不改变 FSRS 排期");
	assert.deepEqual(store.activitySince(0), activityBefore, "不参与活跃天数");
	assert.equal(store.openSession(answeredCorrect!.id), undefined, "不创建练习会话");
	assert.deepEqual(learningSnapshot(store, { now: start + HOUR_MS, minutes: 10 }), snapshotBeforeReport, "学习快照不因查看证据变化");

	// 既有交卷后自动 repeat 保留，且不依赖默认 exam-get 写浏览记录。
	const repeatCourse = run({ action: "import", pack: coursePack("交卷重复", ["自动重做题"]) }, start).courseId!;
	const repeatQuestion = store.question(store.questions(repeatCourse)[0]!.id)!;
	const repeatExam = run({ action: "exam-start", courseId: repeatCourse }, start).exam!;
	run({ action: "exam-save", examId: repeatExam.id, questionId: repeatQuestion.id, choice: repeatQuestion.answer }, start + 1000);
	run({ action: "exam-submit", examId: repeatExam.id }, start + 2000);
	const redoAt = start + 3000;
	run({ action: "exam-get", examId: repeatExam.id }, redoAt);
	assert.equal(store.recentQuestionViews(redoAt, DAY_MS).has(repeatQuestion.id), false);
	const redoSession = run({ action: "start", questionId: repeatQuestion.id }, redoAt).sessionId!;
	const redo = run({ action: "answer", sessionId: redoSession, choice: repeatQuestion.answer }, redoAt).attempt!;
	assert.equal(redo.assistance, "repeat");
});
