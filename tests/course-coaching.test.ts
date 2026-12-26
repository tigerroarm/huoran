/**
 * 师生离线协作契约回归：严格解析、公开别名、课程关联、内容幂等、原子写入、
 * 符号链接/路径穿越拒绝、公开示范门禁、反馈不改变学习证据；全程离线零模型。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { CourseFeedback, CourseReport } from "../src/core/index.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-course-coaching-"));
const dataDir = path.join(root, "data");
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
delete process.env.LH_PUBLIC_DEMO;

let networkCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {
	networkCalls += 1;
	throw new Error("Unexpected network in course coaching tests");
};

const { parseCourseReport, parseCourseFeedback } = await import("../src/core/index.ts");
const { MAX_COACHING_TOPICS, MAX_COACHING_COMMENTS, MAX_FEEDBACK_TEXT } =
	await import("../src/core/course-coaching.ts");
const { GET, POST } = await import("../app/api/huoran/learning/coaching/route.ts");
const { runLocalCommand, withLedger } = await import("../src/server/learning-service.ts");

const COACHING_DIR = path.join(dataDir, "huoran", "coaching");

after(() => {
	globalThis.fetch = originalFetch;
	fs.rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
	delete process.env.LH_PUBLIC_DEMO;
	fs.rmSync(COACHING_DIR, { recursive: true, force: true });
});

let courseSerial = 0;
function seedCourse(title: string) {
	courseSerial += 1;
	const pack = {
		version: 1,
		title: `${title}-${courseSerial}`,
		topics: [
			{ title: "函数", questions: [{ prompt: "f(x)=x+1，f(1) 等于？", options: ["1", "2"], answer: 1, explanation: "1+1=2" }] },
			{ title: "极限", questions: [{ prompt: "lim x→0 x 等于？", options: ["0", "1"], answer: 0, explanation: "直接代入" }] },
		],
	};
	return withLedger(store => runLocalCommand(store, { action: "import", pack }, 1000).courseId!, true);
}

function answerFirstTopic(courseId: string, at = 2000) {
	withLedger(store => {
		const topic = store.topics(courseId)[0]!;
		const question = store.questions(courseId).find(item => item.topicId === topic.id)!;
		const sessionId = runLocalCommand(store, { action: "start", questionId: question.id }, at).sessionId!;
		runLocalCommand(store, { action: "answer", sessionId, choice: question.answer }, at);
		return null;
	}, true);
}

function getCoaching(courseId: string) {
	return GET(new Request(`http://127.0.0.1:3000/api/huoran/learning/coaching?courseId=${encodeURIComponent(courseId)}`));
}
function postRaw(raw: string) {
	return POST(new Request("http://127.0.0.1:3000/api/huoran/learning/coaching", {
		method: "POST", headers: { "content-type": "application/json" }, body: raw,
	}));
}
function postCoaching(body: unknown) {
	return postRaw(JSON.stringify(body));
}
async function reportOf(courseId: string): Promise<CourseReport> {
	const response = await getCoaching(courseId);
	assert.equal(response.status, 200);
	const payload = await response.json() as { report: CourseReport; feedback: CourseFeedback[] };
	return payload.report;
}
function feedbackFor(report: CourseReport, createdAt = 111): CourseFeedback {
	return {
		kind: "huoran.feedback", version: 1, courseRef: report.courseRef, createdAt,
		comments: [
			{ topicRef: report.topics[1]!.ref, text: "  先复习极限定义。 \r\n" },
			{ topicRef: report.topics[0]!.ref, text: "多练函数代入。" },
		],
	};
}
function evidenceSnapshot(courseId: string) {
	return withLedger(store => JSON.parse(JSON.stringify({
		topics: store.topics(courseId),
		attempts: store.courseAttempts(courseId),
		questions: store.questions(courseId),
	})), false) as unknown;
}

describe("严格离线契约解析", () => {
	const report: CourseReport = {
		kind: "huoran.report", version: 1, courseRef: "a".repeat(64), title: "协作课程", generatedAt: 123,
		topics: [{ ref: "b".repeat(64), title: "函数", stage: "independent", attempts: 1, independentCorrect: 1, activeErrors: 0 }],
	};
	const feedback: CourseFeedback = {
		kind: "huoran.feedback", version: 1, courseRef: "a".repeat(64), createdAt: 5,
		comments: [{ topicRef: "b".repeat(64), text: "先看定义" }],
	};

	it("报告只接受固定形状，拒绝额外字段、非法阶段、伪造计数与超限知识点", () => {
		assert.deepEqual(parseCourseReport(report), report);
		assert.throws(() => parseCourseReport({ ...report, goal: "私有目标" }), /不支持的字段/);
		assert.throws(() => parseCourseReport({ ...report, version: 2 }), /版本/);
		assert.throws(() => parseCourseReport({ ...report, kind: "huoran.feedback" }), /kind/);
		assert.throws(() => parseCourseReport({ ...report, generatedAt: -1 }), /非负整数/);
		assert.throws(() => parseCourseReport({ ...report, topics: [{ ...report.topics[0], stage: "forged" }] }), /学习阶段/);
		assert.throws(() => parseCourseReport({ ...report, topics: [{ ...report.topics[0], independentCorrect: 2 }] }), /作答次数/);
		assert.throws(() => parseCourseReport({ ...report, topics: [{ ...report.topics[0], activeErrors: 2 }] }), /作答次数/);
		const many = Array.from({ length: MAX_COACHING_TOPICS + 1 }, (_, index) => ({
			...report.topics[0]!, ref: `ref-${index}`,
		}));
		assert.throws(() => parseCourseReport({ ...report, topics: many }), /不能超过/);
		assert.throws(() => parseCourseReport({ ...report, topics: [report.topics[0]!, report.topics[0]!] }), /重复/);
		assert.throws(() => parseCourseReport(null));
	});

	it("反馈规范化排序与文本裁剪，并按文本/知识点/上限严格拒绝", () => {
		const parsed = parseCourseFeedback({
			...feedback, comments: [
				{ topicRef: "b", text: "  \r\n先看定义  " },
				{ topicRef: "a", text: "多练" },
			],
		});
		assert.deepEqual(parsed.comments, [{ topicRef: "a", text: "多练" }, { topicRef: "b", text: "先看定义" }]);
		assert.throws(() => parseCourseFeedback({ ...feedback, comments: [{ topicRef: "b", text: " \n\t " }] }), /长度/);
		assert.throws(() => parseCourseFeedback({ ...feedback, comments: [{ topicRef: "b", text: "x".repeat(MAX_FEEDBACK_TEXT + 1) }] }), /长度/);
		assert.throws(() => parseCourseFeedback({
			...feedback, comments: [{ topicRef: "b", text: "ok" }, { topicRef: "b", text: "重复" }],
		}), /最多一条/);
		const many = Array.from({ length: MAX_COACHING_COMMENTS + 1 }, (_, index) => ({ topicRef: `ref-${index}`, text: "ok" }));
		assert.throws(() => parseCourseFeedback({ ...feedback, comments: many }), /不能超过/);
		assert.throws(() => parseCourseFeedback({ ...feedback, comments: [{ topicRef: "b", text: "ok", mastered: true }] }), /不支持的字段/);
		assert.throws(() => parseCourseFeedback({ ...feedback, extra: 1 }), /不支持的字段/);
	});
});

describe("课程报告与反馈协作接口", () => {
	it("GET 报告只含公开字段与稳定别名，学生可先预览再取报告", async () => {
		const courseId = seedCourse("协作课程");
		answerFirstTopic(courseId);
		const first = await getCoaching(courseId);
		const second = await getCoaching(courseId);
		assert.equal(first.status, 200);
		assert.equal(first.headers.get("cache-control"), "private, no-store");
		assert.equal(second.status, 200);
		const one = await first.json() as { report: CourseReport; feedback: CourseFeedback[] };
		const two = await second.json() as { report: CourseReport; feedback: CourseFeedback[] };
		assert.deepEqual(Object.keys(one).sort(), ["feedback", "report"]);
		assert.deepEqual(one.feedback, []);
		assert.deepEqual(Object.keys(one.report).sort(), ["courseRef", "generatedAt", "kind", "title", "topics", "version"]);
		assert.equal(one.report.kind, "huoran.report");
		assert.equal(one.report.version, 1);
		assert.equal(one.report.title.startsWith("协作课程-"), true);
		assert.equal(one.report.courseRef, two.report.courseRef);
		assert.match(one.report.courseRef, /^[a-f0-9]{64}$/);
		assert.equal(one.report.topics.length, 2);
		for (const topic of one.report.topics) {
			assert.deepEqual(Object.keys(topic).sort(),
				["activeErrors", "attempts", "independentCorrect", "ref", "stage", "title"]);
			assert.match(topic.ref, /^[a-f0-9]{64}$/);
			assert.notEqual(topic.ref, one.report.courseRef);
		}
		assert.deepEqual(one.report.topics.map(topic => topic.title), ["函数", "极限"]);
		assert.deepEqual(one.report.topics[0], {
			...one.report.topics[0], stage: "independent", attempts: 1, independentCorrect: 1, activeErrors: 0,
		});
		assert.deepEqual(one.report.topics[1], {
			...one.report.topics[1], stage: "new", attempts: 0, independentCorrect: 0, activeErrors: 0,
		});
		const topicIds = withLedger(store => store.topics(courseId).map(topic => topic.id), false);
		const exposed = JSON.stringify(one);
		for (const raw of [courseId, ...topicIds]) assert.equal(exposed.includes(raw), false);
		assert.doesNotMatch(exposed, /private|reason|goal|examDate/);
	});

	it("保存按规范化内容幂等，不写学习证据，可并发提交；删除同样幂等", async () => {
		const courseId = seedCourse("幂等课程");
		answerFirstTopic(courseId);
		const before = evidenceSnapshot(courseId);
		const report = await reportOf(courseId);
		const initial = feedbackFor(report, 111);
		const saved = await postCoaching({ action: "save", courseId, feedback: initial });
		assert.equal(saved.status, 200);
		const savedBody = await saved.json() as { report: CourseReport; feedback: CourseFeedback[] };
		assert.equal(savedBody.feedback.length, 1);
		assert.deepEqual(savedBody.feedback[0], parseCourseFeedback(initial));
		assert.deepEqual(savedBody.feedback[0]!.comments.map(comment => comment.text).sort(), ["多练函数代入。", "先复习极限定义。"].sort());
		const files = fs.readdirSync(COACHING_DIR);
		assert.equal(files.length, 1);
		assert.match(files[0]!, /^[a-f0-9]{64}\.json$/);
		const storedText = fs.readFileSync(path.join(COACHING_DIR, files[0]!), "utf8");
		assert.deepEqual(JSON.parse(storedText), parseCourseFeedback(initial));
		assert.equal(storedText.includes(courseId), false);

		const reordered: CourseFeedback = {
			...initial, createdAt: 999,
			comments: [
				{ topicRef: report.topics[0]!.ref, text: "  多练函数代入。\t" },
				{ topicRef: report.topics[1]!.ref, text: "先复习极限定义。" },
			],
		};
		const duplicate = await postCoaching({ action: "save", courseId, feedback: reordered });
		assert.equal(duplicate.status, 200);
		const duplicateBody = await duplicate.json() as { report: CourseReport; feedback: CourseFeedback[] };
		assert.deepEqual(duplicateBody.feedback, savedBody.feedback);
		assert.equal(duplicateBody.feedback[0]!.createdAt, 111);
		assert.equal(fs.readdirSync(COACHING_DIR).length, 1);
		assert.deepEqual(evidenceSnapshot(courseId), before);

		const another: CourseFeedback = {
			kind: "huoran.feedback", version: 1, courseRef: report.courseRef, createdAt: 222,
			comments: [{ topicRef: report.topics[0]!.ref, text: "注意定义域。" }],
		};
		const responses = await Promise.all([
			postCoaching({ action: "save", courseId, feedback: another }),
			postCoaching({ action: "save", courseId, feedback: another }),
			postCoaching({ action: "save", courseId, feedback: initial }),
		]);
		assert.deepEqual(responses.map(response => response.status), [200, 200, 200]);
		for (const response of responses) {
			const body = await response.json() as { report: CourseReport; feedback: CourseFeedback[] };
			assert.equal(Array.isArray(body.feedback), true);
		}
		const afterConcurrent = await getCoaching(courseId);
		const concurrentBody = await afterConcurrent.json() as { report: CourseReport; feedback: CourseFeedback[] };
		assert.equal(concurrentBody.feedback.length, 2);
		assert.equal(fs.readdirSync(COACHING_DIR).length, 2);
		assert.deepEqual(evidenceSnapshot(courseId), before);

		const remove = await postCoaching({ action: "remove", courseId, feedback: reordered });
		assert.equal(remove.status, 200);
		const removedBody = await remove.json() as { report: CourseReport; feedback: CourseFeedback[] };
		assert.deepEqual(removedBody.feedback.map(item => item.comments[0]!.text), ["注意定义域。"]);
		const removedAgain = await postCoaching({ action: "remove", courseId, feedback: initial });
		assert.equal(removedAgain.status, 200);
		const finalBody = await removedAgain.json() as { report: CourseReport; feedback: CourseFeedback[] };
		assert.deepEqual(finalBody.feedback.map(item => item.comments[0]!.text), ["注意定义域。"]);
		const last = await postCoaching({ action: "remove", courseId, feedback: another });
		assert.equal(last.status, 200);
		const lastBody = await last.json() as { report: CourseReport; feedback: CourseFeedback[] };
		assert.deepEqual(lastBody.feedback, []);
		assert.equal(fs.readdirSync(COACHING_DIR).length, 0);
		assert.deepEqual(evidenceSnapshot(courseId), before);
		assert.equal(networkCalls, 0);
	});

	it("拒绝跨课程引用、伪造掌握字段、超限请求与未知课程", async () => {
		const firstCourse = seedCourse("甲课程");
		const secondCourse = seedCourse("乙课程");
		const firstReport = await reportOf(firstCourse);
		const secondReport = await reportOf(secondCourse);
		const valid = feedbackFor(firstReport);
		const crossTopic: CourseFeedback = {
			...valid, comments: [{ topicRef: secondReport.topics[0]!.ref, text: "跨课评语" }],
		};
		const crossCourse = { ...valid, courseRef: secondReport.courseRef };
		const before = evidenceSnapshot(firstCourse);
		const cases: Array<{ body: unknown; status: number }> = [
			{ body: { action: "save", courseId: firstCourse, feedback: crossTopic }, status: 400 },
			{ body: { action: "save", courseId: firstCourse, feedback: crossCourse }, status: 400 },
			{ body: { action: "remove", courseId: firstCourse, feedback: crossTopic }, status: 400 },
			{ body: { action: "save", courseId: firstCourse, feedback: { ...valid, mastered: true } }, status: 400 },
			{ body: { action: "save", courseId: firstCourse, feedback: {
				...valid, comments: [{ ...valid.comments[0]!, stage: "mastered" }],
			} }, status: 400 },
			{ body: { action: "save", courseId: firstCourse, feedback: {
				...valid, comments: [valid.comments[0]!, { ...valid.comments[0]!, text: "重复" }],
			} }, status: 400 },
			{ body: { action: "save", courseId: firstCourse, feedback: {
				...valid, comments: [{ topicRef: valid.comments[0]!.topicRef, text: "x".repeat(MAX_FEEDBACK_TEXT + 1) }],
			} }, status: 400 },
			{ body: { action: "save", courseId: firstCourse, feedback: valid, extra: true }, status: 400 },
			{ body: { action: "master", courseId: firstCourse, feedback: valid }, status: 400 },
			{ body: { action: "save", courseId: "unknown-course", feedback: valid }, status: 404 },
		];
		for (const item of cases) {
			const response = await postCoaching(item.body);
			assert.equal(response.status, item.status, JSON.stringify(item.body));
			const body = await response.json() as { error?: string };
			assert.equal(typeof body.error, "string");
		}
		assert.equal(fs.existsSync(COACHING_DIR), false);
		assert.deepEqual(evidenceSnapshot(firstCourse), before);

		const invalidJson = await postRaw("{");
		assert.equal(invalidJson.status, 400);
		const tooLarge = await postRaw(`{"action":"save","courseId":"${firstCourse}","feedback":"${"a".repeat(2 * 1024 * 1024)}"}`);
		assert.equal(tooLarge.status, 413);
		const missing = await GET(new Request("http://127.0.0.1:3000/api/huoran/learning/coaching"));
		assert.equal(missing.status, 400);
		const unknown = await getCoaching("unknown-course");
		assert.equal(unknown.status, 404);
		const traversal = await getCoaching("../../outside");
		assert.equal(traversal.status, 404);
		assert.equal(fs.existsSync(path.join(root, "outside")), false);
		const traversalPost = await postCoaching({ action: "save", courseId: "../../outside", feedback: valid });
		assert.equal(traversalPost.status, 404);
	});

	it("公开示范禁止读写；符号链接目录或记录一律拒绝且不写入外部路径", async t => {
		const courseId = seedCourse("安全课程");
		const report = await reportOf(courseId);
		process.env.LH_PUBLIC_DEMO = "1";
		const demoGet = await getCoaching(courseId);
		assert.equal(demoGet.status, 403);
		const demoPost = await postCoaching({ action: "save", courseId, feedback: feedbackFor(report) });
		assert.equal(demoPost.status, 403);
		assert.equal(fs.existsSync(COACHING_DIR), false);
		delete process.env.LH_PUBLIC_DEMO;

		if (process.platform !== "win32") {
			const outsideDir = path.join(root, "outside-dir");
			fs.mkdirSync(outsideDir, { recursive: true });
			fs.mkdirSync(path.dirname(COACHING_DIR), { recursive: true });
			fs.symlinkSync(outsideDir, COACHING_DIR, "dir");
			const dirGet = await getCoaching(courseId);
			assert.equal(dirGet.status, 409);
			const dirPost = await postCoaching({ action: "save", courseId, feedback: feedbackFor(report) });
			assert.equal(dirPost.status, 409);
			assert.deepEqual(fs.readdirSync(outsideDir), []);
			fs.unlinkSync(COACHING_DIR);

			const saved = await postCoaching({ action: "save", courseId, feedback: feedbackFor(report) });
			assert.equal(saved.status, 200);
			const [name] = fs.readdirSync(COACHING_DIR);
			const file = path.join(COACHING_DIR, name!);
			const outsideFile = path.join(root, "outside-record.json");
			fs.renameSync(file, outsideFile);
			fs.symlinkSync(outsideFile, file, "file");
			const fileGet = await getCoaching(courseId);
			assert.equal(fileGet.status, 409);
			const filePost = await postCoaching({ action: "save", courseId, feedback: feedbackFor(report) });
			assert.equal(filePost.status, 409);
			const fileRemove = await postCoaching({ action: "remove", courseId, feedback: feedbackFor(report) });
			assert.equal(fileRemove.status, 409);
			assert.equal(fs.existsSync(outsideFile), true);
		} else {
			t.skip("Windows symlink fixture requires extra privileges");
		}
	});
});
