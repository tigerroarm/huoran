import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "huoran-exam-refresh-http-"));
process.env.LH_DATA_DIR = join(root, "data");
process.env.LH_AUTH_FILE = join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
delete process.env.LH_DESKTOP_SERVER;
delete process.env.LH_DESKTOP_API_SECRET;

after(() => rmSync(root, { recursive: true, force: true }));

const { learningPost } = await import("../src/server/learning-http.ts");
const { apiRequestRefusal } = await import("../src/server/desktop-access.ts");
const { addPracticeQuestion } = await import("../src/server/learning-courses.ts");
const { LearningLedger, learningFile } = await import("../src/store/learning.ts");

const start = Date.parse("2026-12-25T23:30:00.000Z");

function coursePack(title: string, prompts: string[]) {
	return {
		version: 1,
		title,
		topics: [{
			title: `${title}主题`,
			questions: prompts.map((prompt, index) => ({
				prompt,
				options: ["甲", "乙", "丙"],
				answer: index % 3,
				explanation: `${prompt}秘密解析`,
				hint: `${prompt}秘密提示`,
			})),
		}],
	};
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

function withStore<T>(work: (store: InstanceType<typeof LearningLedger>) => T): T {
	const store = new LearningLedger(learningFile());
	try { return work(store); } finally { store.close(); }
}

async function addQuestion(courseId: string) {
	return withStore(store => {
		const topic = store.topics(courseId)[0]!;
		return store.transaction(() => addPracticeQuestion(store, topic.id, {
			prompt: "新增题", options: ["甲", "乙", "丙"], answer: 2,
			explanation: "秘密新解析", hint: "秘密新提示",
		}, "generated"));
	});
}

test("exam-refresh 严格校验并按最新题库追加新题，保留旧契约与幂等", async () => {
	const imported = await post({ action: "import", pack: coursePack("刷新接口课程", ["原题一", "原题二"]) });
	const courseId = imported.body.courseId as string;
	const started = await post({ action: "exam-start", courseId });
	assert.equal(started.status, 200);
	assert.deepEqual(Object.keys(started.body as object), ["exam"]);
	const original = started.body.exam as Record<string, unknown>;
	assert.deepEqual(Object.keys(original).sort(), ["answers", "courseId", "id", "questionIds", "startedAt"]);
	const originalIds = original.questionIds as string[];
	const examId = original.id as string;

	for (const invalid of [
		{},
		{ action: "exam-refresh" },
		{ action: "exam-refresh", examId: "" },
		{ action: "exam-refresh", examId: "   " },
		{ action: "exam-refresh", examId, expectedQuestionCount: originalIds.length },
		{ action: "exam-refresh", examId, courseId },
	]) {
		const rejected = await post(invalid);
		assert.equal(rejected.status, 400, JSON.stringify(invalid));
		assert.equal(typeof rejected.body.error, "string");
	}
	assert.equal((await post({ action: "exam-refresh", examId: "missing" })).status, 404);

	const unchanged = await post({ action: "exam-refresh", examId });
	assert.equal(unchanged.status, 200);
	assert.equal(unchanged.cacheControl, "private, no-store");
	assert.deepEqual(unchanged.body.exam, original);

	const added = await addQuestion(courseId);
	const refreshed = await post({ action: "exam-refresh", examId });
	assert.equal(refreshed.status, 200);
	assert.equal(refreshed.cacheControl, "private, no-store");
	assert.deepEqual(Object.keys(refreshed.body), ["exam"]);
	const exam = refreshed.body.exam as Record<string, unknown>;
	assert.deepEqual(Object.keys(exam).sort(), ["answers", "courseId", "id", "questionIds", "startedAt"]);
	assert.equal(exam.id, examId);
	assert.equal(exam.startedAt, original.startedAt);
	assert.deepEqual(exam.questionIds, [...originalIds, added.id]);
	assert.deepEqual(exam.answers, []);
	assert.equal(JSON.stringify(refreshed.body).includes("秘密新解析"), false);
	assert.deepEqual((await post({ action: "exam-refresh", examId })).body.exam, exam);
	assert.deepEqual((await post({ action: "exam-start", courseId })).body.exam, exam);
	assert.deepEqual((await post({ action: "exam-get", examId })).body.exam, exam);
});

test("旧窗口 expectedQuestionCount 不一致返回 409 exam_changed，新旧不传字段各自兼容", async () => {
	const imported = await post({ action: "import", pack: coursePack("防旧窗口课程", ["旧题"]) });
	const courseId = imported.body.courseId as string;
	const started = await post({ action: "exam-start", courseId });
	const original = started.body.exam as { id: string; questionIds: string[] };
	const examId = original.id;
	const questionId = original.questionIds[0]!;
	const oldCount = original.questionIds.length;
	await addQuestion(courseId);
	const refreshed = await post({ action: "exam-refresh", examId });
	const newCount = (refreshed.body.exam as { questionIds: string[] }).questionIds.length;
	assert.equal(newCount, oldCount + 1);

	for (const invalid of [-1, 1.5, "2", null, true]) {
		const save = await post({ action: "exam-save", examId, questionId, choice: 0, expectedQuestionCount: invalid });
		assert.equal(save.status, 400, `save ${JSON.stringify(invalid)}`);
		const submit = await post({ action: "exam-submit", examId, expectedQuestionCount: invalid });
		assert.equal(submit.status, 400, `submit ${JSON.stringify(invalid)}`);
	}

	const staleSave = await post({ action: "exam-save", examId, questionId, choice: 0, expectedQuestionCount: oldCount });
	assert.equal(staleSave.status, 409);
	assert.deepEqual(staleSave.body, { error: staleSave.body.error, code: "exam_changed" });
	assert.equal(typeof staleSave.body.error, "string");
	assert.deepEqual(Object.keys(staleSave.body).sort(), ["code", "error"]);

	const staleSubmit = await post({ action: "exam-submit", examId, expectedQuestionCount: oldCount });
	assert.equal(staleSubmit.status, 409);
	assert.deepEqual(staleSubmit.body, { error: staleSubmit.body.error, code: "exam_changed" });
	assert.equal(typeof staleSubmit.body.error, "string");

	const stillEmpty = await post({ action: "exam-get", examId });
	assert.deepEqual((stillEmpty.body.exam as { answers: unknown[] }).answers, []);
	assert.equal("submittedAt" in (stillEmpty.body.exam as object), false);

	const saved = await post({ action: "exam-save", examId, questionId, choice: 1, expectedQuestionCount: newCount });
	assert.equal(saved.status, 200);
	assert.equal((saved.body.exam as { answers: unknown[] }).answers.length, 1);
	const stillStaleSubmit = await post({ action: "exam-submit", examId, expectedQuestionCount: oldCount });
	assert.equal(stillStaleSubmit.status, 409);
	assert.equal(stillStaleSubmit.body.code, "exam_changed");
	const submitted = await post({ action: "exam-submit", examId, expectedQuestionCount: newCount });
	assert.equal(submitted.status, 200);
	assert.equal(typeof (submitted.body.exam as { submittedAt?: unknown }).submittedAt, "number");

	const afterSubmit = await post({ action: "exam-refresh", examId });
	assert.equal(afterSubmit.status, 409);
	assert.equal(afterSubmit.body.code, "exam_changed");

	const legacy = await post({ action: "import", pack: coursePack("兼容旧调用课程", ["旧调用题"]) });
	const legacyCourseId = legacy.body.courseId as string;
	const legacyStarted = await post({ action: "exam-start", courseId: legacyCourseId });
	const legacyExam = legacyStarted.body.exam as { id: string; questionIds: string[] };
	await addQuestion(legacyCourseId);
	await post({ action: "exam-refresh", examId: legacyExam.id });
	const legacySave = await post({
		action: "exam-save", examId: legacyExam.id, questionId: legacyExam.questionIds[0]!, choice: 0,
	});
	assert.equal(legacySave.status, 200);
	const legacySubmit = await post({ action: "exam-submit", examId: legacyExam.id });
	assert.equal(legacySubmit.status, 200);
	assert.equal(typeof (legacySubmit.body.exam as { submittedAt?: unknown }).submittedAt, "number");
});

test("公开示范隔离和桌面凭据边界覆盖学习写接口", async () => {
	const imported = await post({ action: "import", pack: coursePack("边界课程", ["边界题"]) });
	const started = await post({ action: "exam-start", courseId: imported.body.courseId as string });
	const examId = (started.body.exam as { id: string }).id;

	process.env.LH_PUBLIC_DEMO = "1";
	try {
		for (const body of [
			{ action: "exam-refresh", examId },
			{ action: "exam-refresh", examId: "missing" },
			{ action: "exam-save", examId, questionId: "missing", choice: 0, expectedQuestionCount: 1 },
			{ action: "exam-submit", examId, expectedQuestionCount: 1 },
		]) {
			const response = await post(body);
			assert.equal(response.status, 403, JSON.stringify(body));
			assert.match(String(response.body.error), /公开示范/);
			assert.equal("code" in response.body, false);
		}
		for (const env of [{ VERCEL: "1" }, { LH_PUBLIC_DEMO: "1" }]) {
			const request = new Request("http://localhost/api/huoran/learning", { method: "POST" });
			assert.match(apiRequestRefusal(request, env)!, /公开示范课/);
		}
	} finally {
		delete process.env.LH_PUBLIC_DEMO;
	}

	const secret = "d".repeat(64);
	const desktopEnv = { LH_DESKTOP_SERVER: "1", LH_DESKTOP_API_SECRET: secret };
	const unauthorized = new Request("http://localhost/api/huoran/learning", {
		method: "POST", body: JSON.stringify({ action: "exam-refresh", examId }),
	});
	assert.match(apiRequestRefusal(unauthorized, desktopEnv)!, /Desktop API access/);
	const authorized = new Request("http://localhost/api/huoran/learning", {
		method: "POST",
		headers: { "x-learnharness-desktop": secret },
		body: JSON.stringify({ action: "exam-refresh", examId }),
	});
	assert.equal(apiRequestRefusal(authorized, desktopEnv), undefined);

	const stillOpen = await post({ action: "exam-get", examId });
	assert.equal((stillOpen.body.exam as { id: string }).id, examId);
});
