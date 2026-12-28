import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { LearningCommand } from "../src/core/learning.ts";
import type { LearningLedger } from "../src/store/learning.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-learning-exams-"));
process.env.LH_DATA_DIR = path.join(root, "data");
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
delete process.env.VERCEL;
delete process.env.VERCEL_ENV;

const { GET } = await import("../app/api/huoran/learning/exams/route.ts");
const { LearningLedger: Ledger, learningFile } = await import("../src/store/learning.ts");
const { runLocalCommand } = await import("../src/server/learning-service.ts");

after(() => fs.rmSync(root, { recursive: true, force: true }));

type Command = Exclude<LearningCommand, { action: "generate" }>;

function pack(title: string, prompts: string[]) {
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

function withStore(work: (store: LearningLedger, run: (command: Command, at: number) => ReturnType<typeof runLocalCommand>) => void) {
	const store = new Ledger(learningFile());
	try {
		work(store, (command, at) => store.transaction(() => runLocalCommand(store, command, at)));
	} finally {
		store.close();
	}
}

function get(query: string) {
	const response = GET(new Request(`http://localhost/api/huoran/learning/exams${query}`));
	assert.match(response.headers.get("cache-control") ?? "", /no-store/);
	return response;
}

const start = Date.parse("2026-12-25T23:30:00.000Z");

test("已交卷历史只返回摘要，隔离课程与未交卷并按提交时间和 rowid 倒序分页", async () => {
	let mainId = "";
	let otherId = "";
	let emptyId = "";
	let pagedId = "";
	let otherExamId = "";
	const ids: Record<string, string> = {};
	const startedAt: Record<string, number> = {};
	const submittedAt = start + 10_000;

	withStore((store, run) => {
		mainId = run({ action: "import", pack: pack("主课程", ["秘密题干一", "秘密题干二", "秘密题干三"]) }, start).courseId!;
		otherId = run({ action: "import", pack: pack("其他课程", ["其他题干"]) }, start).courseId!;
		emptyId = run({ action: "create", course: { title: "空课程", topics: ["空主题"] } }, start).courseId!;
		const mainQuestions = store.questions(mainId).map(question => store.question(question.id)!);
		const otherQuestion = store.questions(otherId).map(question => store.question(question.id)!)[0]!;

		const startExam = (courseId: string, at: number) => {
			const exam = run({ action: "exam-start", courseId }, at).exam!;
			startedAt[exam.id] = exam.startedAt;
			return exam.id;
		};
		const saveAndSubmit = (examId: string, answers: Array<{ questionId: string; choice: number; reasoning: string }>, at: number) => {
			for (const answer of answers) run({ action: "exam-save", examId, ...answer }, at - 1);
			run({ action: "exam-submit", examId }, at);
		};

		ids.a = startExam(mainId, start);
		saveAndSubmit(ids.a!, [{ questionId: mainQuestions[0]!.id, choice: mainQuestions[0]!.answer, reasoning: "秘密推理A" }], submittedAt);

		ids.b = startExam(mainId, start + 1);
		saveAndSubmit(ids.b!, [
			{ questionId: mainQuestions[0]!.id, choice: mainQuestions[0]!.answer, reasoning: "秘密推理B" },
			{ questionId: mainQuestions[1]!.id, choice: (mainQuestions[1]!.answer + 1) % 3, reasoning: "秘密推理B2" },
		], submittedAt);

		ids.c = startExam(mainId, start + 2);
		saveAndSubmit(ids.c!, [{ questionId: mainQuestions[1]!.id, choice: (mainQuestions[1]!.answer + 1) % 3, reasoning: "秘密推理C" }], submittedAt);

		otherExamId = startExam(otherId, start + 3);
		saveAndSubmit(otherExamId, [{ questionId: otherQuestion.id, choice: otherQuestion.answer, reasoning: "其他秘密推理" }], submittedAt + 100);

		ids.open = startExam(mainId, start + 4);
		run({ action: "exam-save", examId: ids.open!, questionId: mainQuestions[2]!.id, choice: 0, reasoning: "秘密未交卷推理" }, start + 5);

		pagedId = run({ action: "import", pack: pack("分页课程", ["分页题干"]) }, start).courseId!;
		const pagedQuestion = store.questions(pagedId).map(question => store.question(question.id)!)[0]!;
		for (let index = 0; index < 12; index++) {
			const examId = startExam(pagedId, start + 100 + index);
			saveAndSubmit(examId, [{ questionId: pagedQuestion.id, choice: pagedQuestion.answer, reasoning: `分页推理${index}` }], start + 1000 + index * 10);
			ids[`p${index}`] = examId;
		}
	});

	const emptyResponse = get(`?courseId=${emptyId}`);
	assert.equal(emptyResponse.status, 200);
	assert.deepEqual(await emptyResponse.json(), { exams: [], nextOffset: null });

	const mainResponse = get(`?courseId=${mainId}`);
	assert.equal(mainResponse.status, 200);
	const mainText = await mainResponse.clone().text();
	const main = JSON.parse(mainText) as {
		exams: Array<Record<string, unknown>>;
		nextOffset: number | null;
	};
	assert.equal(main.nextOffset, null);
	assert.deepEqual(main.exams.map(exam => exam.id), [ids.c, ids.b, ids.a]);
	assert.deepEqual(main.exams[0], {
		id: ids.c, courseId: mainId, startedAt: start + 2, submittedAt,
		total: 3, answered: 1, correct: 0,
	});
	assert.deepEqual(main.exams[1], {
		id: ids.b, courseId: mainId, startedAt: start + 1, submittedAt,
		total: 3, answered: 2, correct: 1,
	});
	assert.deepEqual(main.exams[2], {
		id: ids.a, courseId: mainId, startedAt: start, submittedAt,
		total: 3, answered: 1, correct: 1,
	});
	for (const exam of main.exams) {
		assert.deepEqual(Object.keys(exam).sort(), ["answered", "correct", "courseId", "id", "startedAt", "submittedAt", "total"]);
	}
	for (const secret of ["秘密题干", "秘密解析", "秘密提示", "秘密推理", "秘密未交卷推理", ids.open!, "attempts", "questionIds", "answers", "reasoning", "explanation", "choice"]) {
		assert.equal(mainText.includes(secret), false, `摘要不应泄漏 ${secret}`);
	}

	const otherResponse = get(`?courseId=${otherId}`);
	assert.equal(otherResponse.status, 200);
	const other = await otherResponse.json() as { exams: Array<{ id: string; courseId: string; submittedAt: number; total: number; answered: number; correct: number }>; nextOffset: number | null };
	assert.equal(other.nextOffset, null);
	assert.equal(other.exams.length, 1);
	assert.equal(other.exams[0]!.id, otherExamId);
	assert.equal(other.exams[0]!.courseId, otherId);
	assert.equal(other.exams[0]!.total, 1);
	assert.equal(other.exams[0]!.answered, 1);
	assert.equal(other.exams[0]!.correct, 1);
	assert.equal(JSON.stringify(other).includes(mainId), false);

	const firstPage = get(`?courseId=${pagedId}`);
	assert.equal(firstPage.status, 200);
	const firstPageBody = await firstPage.json() as { exams: Array<{ id: string }>; nextOffset: number | null };
	assert.equal(firstPageBody.exams.length, 10);
	assert.equal(firstPageBody.nextOffset, 10);
	assert.deepEqual(firstPageBody.exams.map(exam => exam.id), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2].map(index => ids[`p${index}`]));

	const secondPage = get(`?courseId=${pagedId}&offset=10`);
	const secondPageBody = await secondPage.json() as { exams: Array<{ id: string }>; nextOffset: number | null };
	assert.deepEqual(secondPageBody.exams.map(exam => exam.id), [ids.p1, ids.p0]);
	assert.equal(secondPageBody.nextOffset, null);

	const middlePage = get(`?courseId=${pagedId}&offset=5&limit=5`);
	const middlePageBody = await middlePage.json() as { exams: Array<{ id: string }>; nextOffset: number | null };
	assert.deepEqual(middlePageBody.exams.map(exam => exam.id), [6, 5, 4, 3, 2].map(index => ids[`p${index}`]));
	assert.equal(middlePageBody.nextOffset, 10);

	const beyond = get(`?courseId=${pagedId}&offset=20&limit=5`);
	assert.deepEqual(await beyond.json(), { exams: [], nextOffset: null });

	const maxLimit = get(`?courseId=${pagedId}&limit=50`);
	const maxLimitBody = await maxLimit.json() as { exams: Array<{ id: string }>; nextOffset: number | null };
	assert.equal(maxLimitBody.exams.length, 12);
	assert.equal(maxLimitBody.nextOffset, null);
});


test("历史摘要严格校验课程与分页参数，并为不存在的课程返回 404", async () => {
	const invalid = [
		"",
		"?courseId=",
		"?courseId=%20",
		`?courseId=${"x".repeat(257)}`,
		"?courseId=missing&offset=-1",
		"?courseId=missing&offset=1.5",
		"?courseId=missing&offset=abc",
		"?courseId=missing&offset=",
		"?courseId=missing&offset=9007199254740992",
		"?courseId=missing&limit=0",
		"?courseId=missing&limit=51",
		"?courseId=missing&limit=1.5",
		"?courseId=missing&limit=abc",
		"?courseId=missing&limit=",
	];
	for (const query of invalid) {
		const response = get(query);
		assert.equal(response.status, 400, query);
		const body = await response.json() as { error?: string; exams?: unknown };
		assert.equal(typeof body.error, "string", query);
		assert.equal(body.exams, undefined, query);
	}
	const missing = get("?courseId=missing");
	assert.equal(missing.status, 404);
	const missingBody = await missing.json() as { error?: string; exams?: unknown };
	assert.match(missingBody.error ?? "", /找不到这门课程/);
	assert.equal(missingBody.exams, undefined);
});

test("公开示范模式拒绝读取考试历史且不返回摘要", async () => {
	process.env.LH_PUBLIC_DEMO = "1";
	try {
		const response = get("?courseId=missing&offset=0&limit=10");
		assert.equal(response.status, 403);
		const body = await response.json() as { error?: string; exams?: unknown };
		assert.match(body.error ?? "", /公开示范/);
		assert.equal(body.exams, undefined);
	} finally {
		delete process.env.LH_PUBLIC_DEMO;
	}
});
