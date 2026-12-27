import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { createLearningClient } from "../src/sdk/learning.ts";

const root = mkdtempSync(join(tmpdir(), "huoran-policy-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = join(root, "auth.json");
delete process.env.LH_PUBLIC_DEMO;
after(() => rmSync(root, { recursive: true, force: true }));
const { learningFile, LearningLedger } = await import("../src/store/learning.ts");
const { GET, POST } = await import("../app/api/huoran/learning/policy/route.ts");
const { learningGet, learningPost } = await import("../src/server/learning-http.ts");
const url = "http://127.0.0.1:4310/api/huoran/learning/policy";
const post = (value: unknown) => POST(new Request(url, { method: "POST", body: JSON.stringify(value) }));
const client = createLearningClient({ baseUrl: new URL(url).origin, fetch: async (input, init) => {
	const req = new Request(input, init);
	assert.equal(req.redirect, "error");
	if (req.url === url) return req.method === "GET" ? GET(req) : POST(req);
	return req.method === "GET" ? learningGet(req) : learningPost(req);
} });

test("v3 在学档案带未交卷升级后可定制排课与恢复默认，学生作答证据不变", async () => {
	const { courseId } = await client.send({ action: "import", pack: "calculus" });
	assert.ok(courseId);
	const { exam } = await client.startExam(courseId);
	assert.ok(exam);
	await client.saveExamAnswer({ examId: exam.id, questionId: exam.questionIds[0]!, choice: 1 });
	await client.send({ action: "create", course: { title: "英语", topics: ["时态", "动词"] } });
	const previous = new DatabaseSync(learningFile());
	try { previous.exec("DROP TABLE planning_policy; PRAGMA user_version=3;"); }
	finally { previous.close(); }
	assert.deepEqual(await client.getPolicy(), {});
	const original = await client.getSnapshot({ minutes: 60 });
	assert.ok(original.plan.length > 1);
	const preferences = { maxTasks: 1, taskMinutes: { learn: 7 } };
	assert.deepEqual(await client.setPolicy(preferences), preferences);
	const plan = await client.getPlan({ minutes: 60 });
	assert.equal(plan.length, 1);
	assert.equal(plan[0]?.minutes, 7);
	assert.deepEqual((await client.getSnapshot({ minutes: 60 })).plan, plan);
	const reopened = new LearningLedger();
	try {
		assert.deepEqual(reopened.policy(), preferences);
		assert.equal(reopened.activeExam(courseId)?.answers[0]?.choice, 1);
	} finally { reopened.close(); }
	for (const invalid of [{ maxTasks: 0 }, { stage: "mastered" }, { delayedReviewDays: 0 }, { taskMinutes: { learn: 1000 } }]) {
		assert.equal((await post(invalid)).status, 400);
	}
	assert.equal((await post({ title: "a".repeat(5000) })).status, 413);
	assert.deepEqual(await client.getPolicy(), preferences);
	await client.setPolicy({});
	assert.deepEqual(await client.getSnapshot({ minutes: 60 }), original);
	await client.send({ action: "archive", courseId, archived: true });
	assert.equal((await client.getHomeSnapshot()).courses.length, 1);
	assert.equal((await client.getSnapshot({ scope: "all" })).courses.length, 2);
	assert.equal((await client.getSnapshot({ scope: "archived" })).courses[0]?.id, courseId);
});

test("公开演示模式拒绝读取和修改排课策略", async () => {
	process.env.LH_PUBLIC_DEMO = "1";
	try {
		assert.equal((await GET(new Request(url))).status, 403);
		assert.equal((await post({ maxTasks: 1 })).status, 403);
	} finally { delete process.env.LH_PUBLIC_DEMO; }
	const response = await GET(new Request(url));
	assert.equal(response.headers.get("cache-control"), "private, no-store");
	assert.deepEqual(await response.json(), {});
});
