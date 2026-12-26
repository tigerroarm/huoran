import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { LearningCourse, LearningTopic, MaterialReference } from "../src/core/index.ts";

// 在加载服务端模块前隔离数据目录、模型凭据与配置；全过程离线。
const root = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-material-anchor-"));
const dataDir = path.join(root, "data");
const materialsDir = path.join(dataDir, "huoran", "materials");
const envKeys = ["LH_DATA_DIR", "LH_AUTH_FILE", "LH_PUBLIC_DEMO", "LH_IGNORE_ENV_KEYS", "OPENAI_API_KEY"] as const;
const previousEnv = new Map<string, string | undefined>();
for (const key of envKeys) previousEnv.set(key, process.env[key]);
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
process.env.OPENAI_API_KEY = "offline-anchor-test-key";

const originalFetch = globalThis.fetch;
let networkCalls = 0;
globalThis.fetch = async () => {
	networkCalls++;
	throw new Error("Unexpected network in material anchor tests");
};

const {
	deleteLearningMaterial,
	importLearningMaterial,
	materialRevision,
	proofreadLearningMaterial,
	readLearningMaterial,
} = await import("../src/server/learning-materials.ts");
const { learningPost } = await import("../src/server/learning-http.ts");
const { runLearningCommand } = await import("../src/server/learning-service.ts");
const { questionSource } = await import("../src/server/learning-generation.ts");
const { exportCourse } = await import("../src/server/learning-courses.ts");
const { learningSnapshot } = await import("../src/server/learning-snapshot.ts");
const { LearningLedger, learningFile } = await import("../src/store/learning.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { LearningError } = await import("../src/server/learning-session.ts");
const { OCR_REVIEW_NOTICE } = await import("../src/server/material-media.ts");

after(() => {
	globalThis.fetch = originalFetch;
	for (const [key, value] of previousEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	fs.rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
	globalThis.fetch = async () => {
		networkCalls++;
		throw new Error("Unexpected network in material anchor tests");
	};
	writeSettings({ version: 1 });
});

function addMaterial(name: string, text: string) {
	return importLearningMaterial(new File([new TextEncoder().encode(text)], name));
}

async function postCourse(course: Record<string, unknown>) {
	const response = await learningPost(new Request("http://localhost/api/huoran/learning", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ action: "create", course }),
	}));
	const body = await response.json() as { courseId?: string; error?: string };
	return { status: response.status, body };
}

function storedCourse(courseId: string) {
	const ledger = new LearningLedger(learningFile());
	try {
		return { course: ledger.course(courseId)!, topics: ledger.topics(courseId), questions: ledger.questions(courseId) };
	} finally {
		ledger.close();
	}
}

let seedSeq = 0;
function seedImage(text: string) {
	seedSeq += 1;
	const id = `mat_${seedSeq.toString(16).padStart(24, "0")}`;
	const directory = path.join(materialsDir, id);
	fs.mkdirSync(directory, { recursive: true });
	const revision = `rev_${"a".repeat(24)}`;
	const original = Buffer.from([1, 2, 3]);
	fs.writeFileSync(path.join(directory, "meta.json"), JSON.stringify({
		version: 1,
		id,
		title: "板书照片",
		fileName: "board.png",
		kind: "image",
		size: original.length,
		createdAt: "2026-12-01T00:00:00.000Z",
		sections: [{ title: "板书照片", line: 1 }],
		revision,
	}));
	fs.writeFileSync(path.join(directory, "text.md"), text);
	fs.writeFileSync(path.join(directory, "original"), original);
	return { id, revision, directory };
}

function modelJson(prompt: string) {
	return JSON.stringify({
		prompt,
		options: ["选项甲", "选项乙", "选项丙"],
		answer: 1,
		explanation: "完整解法不应提前出现在学生 DTO。",
		hint: "先回顾定义。",
		errors: ["误区甲", "", "误区丙"],
		citation: "模型伪造 p.99 L999",
	});
}

function fakeModelResponse(json: string): Response {
	const item = {
		type: "message",
		id: "msg_anchor",
		role: "assistant",
		status: "completed",
		content: [{ type: "output_text", text: json, annotations: [] }],
	};
	const events = [
		{ type: "response.created", response: { id: "resp_anchor", status: "in_progress" } },
		{ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
		{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: json },
		{ type: "response.output_item.done", output_index: 0, item },
		{
			type: "response.completed",
			response: { id: "resp_anchor", status: "completed", output: [item], usage: { input_tokens: 4, output_tokens: 4, total_tokens: 8 } },
		},
	];
	return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
}

function stubModel(json: string, capture?: (payload: string) => void): void {
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		const body = await request.text();
		capture?.(body);
		assert.match(request.url, /^https:\/\/api\.openai\.com\//);
		assert.match(body, /excerpt/);
		return fakeModelResponse(json);
	};
}

function generateSettings() {
	writeSettings({
		version: 1,
		models: { strong: { model: { provider: "openai", id: "gpt-4o-mini" }, thinkingLevel: "minimal" } },
	});
}

test("提纲和原文版本不符时建课返回冲突，更新提纲后指向当前原文", async () => {
	const image = seedImage("# 平均速度\n原来的内容");
	const course = { title: "运动学", topics: ["平均速度"], sourceId: image.id,
		sourceRevision: image.revision, topicAnchors: [{ title: "平均速度", line: 1 }] };
	const revised = proofreadLearningMaterial({ id: image.id, revision: image.revision,
		text: "# 运动学\n## 平均速度\n一段时间内的位移与时间之比。" });
	const stale = await postCourse(course);
	assert.equal(stale.status, 409);
	assert.match(stale.body.error ?? "", /资料已更新/);
	const ledger = new LearningLedger(learningFile());
	try {
		assert.deepEqual(ledger.courses(), []);
	} finally {
		ledger.close();
	}
	const current = await postCourse({ ...course, sourceRevision: revised.material.revision,
		topicAnchors: [{ title: "平均速度", line: 2 }] });
	assert.equal(current.status, 200, current.body.error);
	assert.deepEqual(storedCourse(current.body.courseId!).topics[0]?.materialRef,
		{ id: image.id, revision: revised.material.revision, line: 2 });
});

test("绑定课程只接受唯一合法提纲定位，忽略伪造元数据，手写知识点共用书内检索", async () => {
	const material = await addMaterial("定位笔记.md", [
		"# 定位笔记",
		"",
		"--- Page 2 ---",
		"## 函数",
		"函数是映射关系。",
		"## 导数",
		"导数描述瞬时变化率。",
		"--- Page 3 ---",
		"## 导数",
		"第二段导数补充说明。",
		"## 极限",
		"极限描述无限逼近。",
		"## 算法",
		"算法是有限步骤的求解方法。",
	].join("\n"));
	const materialRecord = readLearningMaterial(material.id)!;
	const expectedRevision = materialRevision(materialRecord.material, materialRecord.text);
	const created = await postCourse({
		title: "资料定位课程",
		goal: "核对定位",
		minutes: 25,
		sourceId: material.id,
		topics: ["函数", "导数", "极限", "算法", "冲突甲", "冲突乙", "坏锚点"],
		topicAnchors: [
			{ title: " 函数 ", line: 4, page: 99, revision: "伪造版本", id: "mat_fake" },
			{ title: "导数", line: 6 },
			{ title: "导数", line: 9 },
			{ title: "极限", line: 999 },
			{ title: "冲突甲", line: 6 },
			{ title: "冲突乙", line: 6 },
			{ title: "坏锚点", line: 2 },
		],
	});
	assert.equal(created.status, 200, created.body.error);
	const stored = storedCourse(created.body.courseId!);
	const byTitle = new Map(stored.topics.map((topic) => [topic.title, topic]));
	const fn = byTitle.get("函数")!;
	assert.deepEqual(fn.materialRef, {
		id: material.id,
		line: 4,
		page: 2,
		revision: expectedRevision,
	} satisfies MaterialReference);
	for (const title of ["导数", "极限", "冲突甲", "冲突乙", "坏锚点"]) {
		assert.equal(byTitle.get(title)?.materialRef, undefined, `${title} 的冲突或失效锚点不得挂载`);
	}
	const algorithm = byTitle.get("算法")!;
	assert.ok(algorithm.materialRef, "无提纲的手动知识点通过书内检索定位");
	assert.equal(algorithm.materialRef.id, material.id);
	assert.equal(algorithm.materialRef.line, 13);
	assert.equal(algorithm.materialRef.page, 3);
	assert.equal(algorithm.materialRef.revision, fn.materialRef.revision);

	const unbound = await postCourse({
		title: "未绑定课程",
		topics: ["函数"],
		topicAnchors: [{ title: "函数", line: 4 }],
	});
	assert.equal(unbound.status, 200, unbound.body.error);
	assert.equal(storedCourse(unbound.body.courseId!).topics[0]!.materialRef, undefined);
});

test("定位出题按真实行号截断标题/页标/重名章节并限制长度，失效回退同书 BM25 且不混用", async () => {
	const long = "长正文".repeat(1800);
	const material = await addMaterial("出题定位.md", [
		"# 标题行",
		"标题后的正文。",
		"--- Page 2 ---",
		"## 重名",
		"第一节正文。",
		"## 重名",
		"第二节正文。",
		"## 长节",
		long,
		"## 无关章节",
		"无关正文不能混入。",
	].join("\n"));
	const imported = readLearningMaterial(material.id)!;
	const expectedRevision = materialRevision(imported.material, imported.text);
	const created = await postCourse({
		title: "出题课程",
		goal: "按原文出题",
		minutes: 25,
		sourceId: material.id,
		topics: ["标题行", "重名", "长节", "无关章节"],
		topicAnchors: [
			{ title: "标题行", line: 1 },
			{ title: "重名", line: 4 },
			{ title: "长节", line: 8 },
		],
	});
	assert.equal(created.status, 200, created.body.error);
	const { course, topics } = storedCourse(created.body.courseId!);
	const byTitle = new Map(topics.map((topic) => [topic.title, topic]));
	const titleTopic = byTitle.get("标题行")!;
	const located = questionSource(course, titleTopic)!;
	assert.match(located.excerpt, /^# 标题行\n标题后的正文。$/);
	assert.doesNotMatch(located.excerpt, /Page 2|重名/);
	assert.deepEqual(located.materialRef, titleTopic.materialRef);
	assert.match(located.citation, /标题行/);
	assert.match(located.citation, /L1–L2/);
	assert.doesNotMatch(located.citation, /p\./);
	const duplicate = questionSource(course, byTitle.get("重名")!)!;
	assert.match(duplicate.excerpt, /^## 重名\n第一节正文。$/);
	assert.doesNotMatch(duplicate.excerpt, /第二节正文/);
	const longSource = questionSource(course, byTitle.get("长节")!)!;
	assert.ok(longSource.excerpt.length <= 5000);
	assert.equal(longSource.materialRef?.line, 8);

	const stale = questionSource(course, {
		...byTitle.get("无关章节")!,
		title: "无关正文",
		materialRef: { id: material.id, line: 11, revision: "rev_stale" },
	})!;
	assert.match(stale.excerpt, /无关正文不能混入/);
	assert.equal(stale.materialRef?.revision, expectedRevision);
	assert.notEqual(stale.materialRef?.revision, "rev_stale");

	const missing = await addMaterial("缺失定位.md", "# 只有标题\n\n--- Page 2 ---\n后续页内容。\n");
	const insufficient = await postCourse({
		title: "内容不足",
		topics: ["只有标题"],
		sourceId: missing.id,
		topicAnchors: [{ title: "只有标题", line: 1 }],
	});
	assert.equal(insufficient.status, 200, insufficient.body.error);
	const insufficientStored = storedCourse(insufficient.body.courseId!);
	assert.throws(
		() => questionSource(insufficientStored.course, insufficientStored.topics[0]!),
		(error: unknown) => error instanceof LearningError && error.status === 422 && /没有可用于出题/.test(error.message),
	);
	assert.equal(deleteLearningMaterial(missing.id), true);
	assert.throws(
		() => questionSource(insufficientStored.course, insufficientStored.topics[0]!),
		(error: unknown) => error instanceof LearningError && error.status === 409 && /资料已移除/.test(error.message),
	);
});

test("未校对板书拒绝出题，校对后旧定位过期并回退新正文；结构定位同步进入学生 DTO", async () => {
	const image = seedImage(`${OCR_REVIEW_NOTICE}\n\n旧板书术语甲`);
	const created = await postCourse({
		title: "板书课程",
		goal: "核对板书",
		minutes: 25,
		sourceId: image.id,
		topics: ["旧板书术语甲"],
		topicAnchors: [{ title: "旧板书术语甲", line: 3 }],
	});
	assert.equal(created.status, 200, created.body.error);
	const before = storedCourse(created.body.courseId!);
	assert.throws(
		() => questionSource(before.course, before.topics[0]!),
		(error: unknown) => error instanceof LearningError && error.status === 409 && /核对/.test(error.message),
	);
	const reviewedText = "# 新板书\n\n新板书术语乙：用来核对更新后的正文。\n";
	const reviewed = proofreadLearningMaterial({ id: image.id, revision: image.revision, text: reviewedText });
	const after = storedCourse(created.body.courseId!);
	const located = questionSource(after.course, after.topics[0]!)!;
	assert.match(located.excerpt, /新板书术语乙/);
	assert.doesNotMatch(located.excerpt, /旧板书术语甲/);
	assert.equal(located.materialRef?.id, image.id);
	assert.equal(located.materialRef?.revision, reviewed.material.revision);
	assert.equal(located.materialRef?.page, undefined);

	generateSettings();
	stubModel(modelJson("新板书术语乙对应哪项？"));
	const generated = await runLearningCommand({ action: "generate", topicId: after.topics[0]!.id }, new AbortController().signal);
	const question = storedCourse(created.body.courseId!).questions.find((item) => item.id === generated.questionId)!;
	assert.deepEqual(question.materialRef, located.materialRef);
	assert.match(question.citation ?? "", /板书照片/);
	const snapshot = learningSnapshot(new LearningLedger(learningFile(), { readOnly: true }), {
		now: Date.now(), timeZone: "Asia/Shanghai", minutes: 20, courseId: created.body.courseId!,
	});
	const dto = snapshot.questions.find((item) => item.id === question.id)!;
	assert.deepEqual(dto.materialRef, located.materialRef);
	for (const key of ["answer", "explanation", "hint", "errors", "materialRef"]) {
		if (key === "materialRef") assert.ok(key in dto);
		else assert.equal(key in dto, false, `学生 DTO 不得提前泄露 ${key}`);
	}
});

test("异步生成期间材料被改写或删除时拒绝入库，完整课包导出剥离本地定位与隐私", async () => {
	const material = await addMaterial("异步课程.md", [
		"# 异步课程",
		"",
		"## 牛顿第二定律",
		"力等于质量乘加速度，公式 F=ma。",
		"## 无关章节",
		"这里的内容不能进入选段。",
	].join("\n"));
	const created = await postCourse({
		title: "异步课程",
		goal: "理解定律",
		minutes: 25,
		sourceId: material.id,
		topics: ["牛顿第二定律"],
		topicAnchors: [{ title: "牛顿第二定律", line: 3 }],
	});
	assert.equal(created.status, 200, created.body.error);
	const courseId = created.body.courseId!;
	const { topics } = storedCourse(courseId);
	generateSettings();

	let capturedPayload = "";
	stubModel(modelJson("关于牛顿第二定律，下列哪项正确？"), (payload) => { capturedPayload = payload; });
	const generated = await runLearningCommand({ action: "generate", topicId: topics[0]!.id }, new AbortController().signal);
	assert.match(capturedPayload, /F=ma/);
	assert.doesNotMatch(capturedPayload, /不能进入选段/);
	const firstStored = storedCourse(courseId);
	const firstQuestion = firstStored.questions.find((item) => item.id === generated.questionId)!;
	assert.deepEqual(firstQuestion.materialRef, firstStored.topics[0]!.materialRef);
	assert.match(firstQuestion.citation ?? "", /L3–L4/);
	assert.doesNotMatch(firstQuestion.citation ?? "", /伪造/);

	stubModel(modelJson("变换情境考查牛顿第二定律？"));
	const variant = await runLearningCommand(
		{ action: "generate", topicId: topics[0]!.id, variantOf: firstQuestion.id },
		new AbortController().signal,
	);
	const variantQuestion = storedCourse(courseId).questions.find((item) => item.id === variant.questionId)!;
	assert.deepEqual(variantQuestion.materialRef, firstStored.topics[0]!.materialRef);

	// 提交带私人思路的错误作答，确认导出不带学生隐私和本地定位。
	const session = (await runLearningCommand({ action: "start", questionId: variantQuestion.id }, new AbortController().signal)).sessionId!;
	const wrongChoice = (variantQuestion.answer + 1) % variantQuestion.options.length;
	await runLearningCommand({ action: "answer", sessionId: session, choice: wrongChoice, reasoning: "我的私人思路" }, new AbortController().signal);
	const snapshot = learningSnapshot(new LearningLedger(learningFile(), { readOnly: true }), {
		now: Date.now(), timeZone: "Asia/Shanghai", minutes: 20, courseId,
	});
	assert.deepEqual(snapshot.topics[0]!.materialRef, firstStored.topics[0]!.materialRef);
	assert.deepEqual(snapshot.mistakes[0]!.question.materialRef, firstStored.topics[0]!.materialRef);
	for (const key of ["answer", "explanation", "hint", "errors"]) assert.equal(key in snapshot.mistakes[0]!.question, false);
	const exported = exportCourse(new LearningLedger(learningFile(), { readOnly: true }), courseId);
	const serialized = JSON.stringify(exported);
	assert.equal(serialized.includes(material.id), false);
	assert.equal(serialized.includes(firstStored.topics[0]!.materialRef!.revision), false);
	assert.equal(serialized.includes("materialRef"), false);
	assert.equal(serialized.includes("私人思路"), false);
	assert.equal(serialized.includes("L3"), false);
	assert.equal(serialized.includes("p."), false);
	assert.equal(serialized.includes("模型伪造"), false);

	const rawImport = {
		version: 1,
		title: "带伪造定位的旧包",
		topics: [{
			title: "旧知识点",
			questions: [{
				prompt: "旧题", options: ["甲", "乙"], answer: 0, explanation: "旧解析",
				materialRef: { id: material.id, line: 1, revision: "rev_old" },
			}],
		}],
	};
	const invalidImport = await runLearningCommand({ action: "import", pack: rawImport }, new AbortController().signal)
		.then(() => null, (error: unknown) => error);
	assert.ok(invalidImport instanceof LearningError, "导入包不能携带服务端定位字段");
	const oldPack = {
		version: 1,
		title: "旧课",
		topics: [{ title: "旧章节", questions: [{ prompt: "旧题", options: ["甲", "乙"], answer: 0, explanation: "旧解析", citation: "旧引用" }] }],
	};
	const imported = await runLearningCommand({ action: "import", pack: oldPack }, new AbortController().signal);
	const oldStored = storedCourse(imported.courseId!);
	assert.equal(oldStored.topics[0]!.materialRef, undefined);
	assert.equal(oldStored.questions[0]!.materialRef, undefined);
	assert.equal(exportCourse(new LearningLedger(learningFile(), { readOnly: true }), imported.courseId!).topics[0]!.questions[0]!.citation, "旧引用");

	// 异步生成等待期间材料被改写。
	generateSettings();
	let releaseFirst!: () => void;
	const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
	let startedFirst!: () => void;
	const firstStarted = new Promise<void>((resolve) => { startedFirst = resolve; });
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		await request.text();
		startedFirst();
		await firstGate;
		return fakeModelResponse(modelJson("修改后的模型题？"));
	};
	const modifiedPending = runLearningCommand({ action: "generate", topicId: topics[0]!.id }, new AbortController().signal);
	await firstStarted;
	fs.writeFileSync(path.join(materialsDir, material.id, "text.md"), "# 改写\n\n改写正文不应入库。\n");
	releaseFirst();
	await assert.rejects(
		modifiedPending,
		(error: unknown) => error instanceof LearningError && error.status === 409 && /更新/.test(error.message),
	);
	assert.equal(storedCourse(courseId).questions.length, 2, "改写期间返回的题目不得入库");

	// 异步生成等待期间材料被删除。
	const deletionMaterial = await addMaterial("待删除课程.md", "# 待删除\n\n## 删除主题\n\n正文仍在等待模型。\n");
	const deletionCourse = await postCourse({
		title: "待删除课程",
		topics: ["删除主题"],
		sourceId: deletionMaterial.id,
		topicAnchors: [{ title: "删除主题", line: 3 }],
	});
	assert.equal(deletionCourse.status, 200, deletionCourse.body.error);
	const deletionTopic = storedCourse(deletionCourse.body.courseId!).topics[0]!;
	let releaseSecond!: () => void;
	const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
	let startedSecond!: () => void;
	const secondStarted = new Promise<void>((resolve) => { startedSecond = resolve; });
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		await request.text();
		startedSecond();
		await secondGate;
		return fakeModelResponse(modelJson("删除后的模型题？"));
	};
	const deletedPending = runLearningCommand({ action: "generate", topicId: deletionTopic.id }, new AbortController().signal);
	await secondStarted;
	assert.equal(deleteLearningMaterial(deletionMaterial.id), true);
	releaseSecond();
	await assert.rejects(
		deletedPending,
		(error: unknown) => error instanceof LearningError && error.status === 409 && /资料已移除/.test(error.message),
	);
	assert.equal(storedCourse(deletionCourse.body.courseId!).questions.length, 0);
	assert.equal(networkCalls, 0);
});

const postLearning = (body: unknown) => learningPost(new Request("http://localhost/api/huoran/learning", {
	method: "POST",
	headers: { "content-type": "application/json" },
	body: JSON.stringify(body),
}));

async function postLearningJson(body: unknown) {
	const response = await postLearning(body);
	return { status: response.status, body: await response.json() as { error?: string } & Record<string, unknown> };
}

function sessionEvidence(sessionId: string) {
	const ledger = new LearningLedger(learningFile());
	try {
		const session = ledger.session(sessionId);
		return { assistance: session?.assistance, started: session?.started };
	} finally { ledger.close(); }
}

function attemptsForQuestion(questionId: string) {
	const ledger = new LearningLedger(learningFile());
	try {
		const topicId = ledger.question(questionId)?.topicId;
		return topicId ? ledger.attempts(topicId).filter(attempt => attempt.questionId === questionId).length : 0;
	} finally { ledger.close(); }
}

test("查看原文只记提示并保持重复、跨页、模拟考与更强辅助语义，且不泄露答案", async () => {
	const material = await addMaterial("原文提示.md", "# 原文提示\n\n## 导数\n导数描述瞬时变化率。\n");
	const created = await postCourse({ title: "原文提示课程", topics: ["导数"], sourceId: material.id,
		topicAnchors: [{ title: "导数", line: 3 }] });
	assert.equal(created.status, 200, created.body.error);
	const courseId = created.body.courseId!;
	const topic = storedCourse(courseId).topics[0]!;
	generateSettings();
	stubModel(modelJson("导数描述什么？"));
	const run = (command: Parameters<typeof runLearningCommand>[0]) =>
		runLearningCommand(command, new AbortController().signal);
	const generated = await run({ action: "generate", topicId: topic.id });
	const question = storedCourse(courseId).questions.find(item => item.id === generated.questionId)!;
	const ref = question.materialRef!;
	assert.ok(ref);

	const sessionId = (await run({ action: "start", questionId: question.id })).sessionId!;
	const first = await run({ action: "reference", sessionId });
	assert.deepEqual(first, { materialRef: ref });
	assert.deepEqual(Object.keys(first), ["materialRef"]);
	assert.equal(sessionEvidence(sessionId).assistance, "hint");
	assert.equal(attemptsForQuestion(question.id), 0);

	// 重复查看幂等，刷新/跨页复用未交卷会话且不创建作答。
	assert.deepEqual(await run({ action: "reference", sessionId }), { materialRef: ref });
	assert.equal((await run({ action: "start", questionId: question.id })).sessionId, sessionId);
	assert.equal(attemptsForQuestion(question.id), 0);

	const http = await postLearningJson({ action: "reference", sessionId });
	assert.equal(http.status, 200);
	assert.deepEqual(http.body, { materialRef: ref });
	for (const invalid of [
		{ action: "reference" },
		{ action: "reference", sessionId, materialRef: ref },
		{ action: "reference", sessionId, materialId: material.id },
	]) {
		const rejected = await postLearningJson(invalid);
		assert.equal(rejected.status, 400);
		assert.equal(typeof rejected.body.error, "string");
	}
	assert.equal(attemptsForQuestion(question.id), 0);

	// 模拟考锁定/交卷继承同一开放会话的提示证据。
	const exam = (await run({ action: "exam-start", courseId })).exam!;
	await run({ action: "exam-save", examId: exam.id, questionId: question.id, choice: question.answer });
	const submitted = (await run({ action: "exam-submit", examId: exam.id })).exam!;
	assert.equal(submitted.attempts?.find(item => item.questionId === question.id)?.assistance, "hint");

	const answered = await run({ action: "answer", sessionId, choice: question.answer });
	assert.equal(answered.attempt?.assistance, "hint");
	const attemptsAfterAnswer = attemptsForQuestion(question.id);
	const duplicate = await postLearningJson({ action: "reference", sessionId });
	assert.equal(duplicate.status, 409);
	assert.equal(duplicate.body.code, "session_closed");
	assert.match(duplicate.body.error ?? "", /已提交/);
	for (const command of [
		{ action: "answer", sessionId, choice: question.answer, reasoning: "另一台设备上的思路" },
		{ action: "answer", sessionId, choice: (question.answer + 1) % question.options.length },
		{ action: "hint", sessionId },
		{ action: "solution", sessionId },
	]) {
		const conflict = await postLearningJson(command);
		assert.equal(conflict.status, 409);
		assert.equal(conflict.body.code, "session_closed");
		assert.deepEqual(Object.keys(conflict.body).sort(), ["code", "error"]);
	}
	const retry = await postLearningJson({ action: "answer", sessionId, choice: question.answer });
	assert.equal(retry.status, 200);
	assert.deepEqual(retry.body.attempt, JSON.parse(JSON.stringify(answered.attempt)));
	assert.equal(attemptsForQuestion(question.id), attemptsAfterAnswer);

	// 已经看了解答的会话再点原文不能降级为轻提示。
	const solutionSession = (await run({ action: "start", questionId: question.id })).sessionId!;
	assert.notEqual(solutionSession, sessionId);
	await run({ action: "solution", sessionId: solutionSession });
	const afterSolution = await run({ action: "reference", sessionId: solutionSession });
	assert.deepEqual(afterSolution, { materialRef: ref });
	assert.equal(sessionEvidence(solutionSession).assistance, "solution");
});

test("查看原文拒绝无定位、材料缺失、未核对与版本或行失效，且失败不写提示", async () => {
	const run = (command: Parameters<typeof runLearningCommand>[0]) =>
		runLearningCommand(command, new AbortController().signal);
	const noSource = await run({ action: "import", pack: "calculus" });
	const noRefQuestion = storedCourse(noSource.courseId!).questions[0]!;
	const noRefSession = (await run({ action: "start", questionId: noRefQuestion.id })).sessionId!;
	const beforeNoRef = sessionEvidence(noRefSession);
	const noRef = await postLearningJson({ action: "reference", sessionId: noRefSession });
	assert.equal(noRef.status, 409);
	assert.match(noRef.body.error ?? "", /没有可查看/);
	assert.deepEqual(sessionEvidence(noRefSession), beforeNoRef);
	assert.equal(attemptsForQuestion(noRefQuestion.id), 0);

	const originalText = "# 失效原文\n\n## 定理\n原正文。\n";
	const material = await addMaterial("失效原文.md", originalText);
	const created = await postCourse({ title: "失效原文课程", topics: ["定理"], sourceId: material.id,
		topicAnchors: [{ title: "定理", line: 3 }] });
	assert.equal(created.status, 200, created.body.error);
	const courseId = created.body.courseId!;
	const topic = storedCourse(courseId).topics[0]!;
	generateSettings();
	stubModel(modelJson("定理说明什么？"));
	const generated = await run({ action: "generate", topicId: topic.id });
	const question = storedCourse(courseId).questions.find(item => item.id === generated.questionId)!;
	const ref = question.materialRef!;
	const sessionId = (await run({ action: "start", questionId: question.id })).sessionId!;
	const before = sessionEvidence(sessionId);

	fs.writeFileSync(path.join(materialsDir, material.id, "text.md"), "# 失效原文\n\n## 定理\n更新后的正文。\n");
	const stale = await postLearningJson({ action: "reference", sessionId });
	assert.equal(stale.status, 409);
	assert.equal(stale.body.code, undefined, "资料过期仍可保留当前作答会话");
	assert.match(stale.body.error ?? "", /过期/);
	assert.deepEqual(sessionEvidence(sessionId), before);
	assert.equal(attemptsForQuestion(question.id), 0);

	fs.writeFileSync(path.join(materialsDir, material.id, "text.md"), originalText);
	const db = new DatabaseSync(learningFile());
	try {
		const row = db.prepare("SELECT body FROM questions WHERE id=?").get(question.id) as { body: string };
		const body = JSON.parse(row.body) as { materialRef: typeof ref };
		body.materialRef = { ...ref, line: 2 };
		db.prepare("UPDATE questions SET body=? WHERE id=?").run(JSON.stringify(body), question.id);
	} finally { db.close(); }
	const invalidLine = await postLearningJson({ action: "reference", sessionId });
	assert.equal(invalidLine.status, 409);
	assert.match(invalidLine.body.error ?? "", /过期/);
	assert.deepEqual(sessionEvidence(sessionId), before);
	assert.equal(attemptsForQuestion(question.id), 0);

	assert.equal(deleteLearningMaterial(material.id), true);
	const missing = await postLearningJson({ action: "reference", sessionId });
	assert.equal(missing.status, 409);
	assert.match(missing.body.error ?? "", /移除/);
	assert.deepEqual(sessionEvidence(sessionId), before);
	assert.equal(attemptsForQuestion(question.id), 0);

	const image = seedImage(`${OCR_REVIEW_NOTICE}\n\n旧板书术语甲`);
	const reviewed = proofreadLearningMaterial({ id: image.id, revision: image.revision,
		text: "# 新板书\n\n新板书术语乙：核对后的正文。\n" });
	const reviewCourse = await postCourse({ title: "待核对原文课程", topics: ["新板书术语乙"], sourceId: image.id,
		topicAnchors: [{ title: "新板书术语乙", line: 3 }] });
	assert.equal(reviewCourse.status, 200, reviewCourse.body.error);
	const reviewTopic = storedCourse(reviewCourse.body.courseId!).topics[0]!;
	assert.equal(reviewTopic.materialRef?.revision, reviewed.material.revision);
	stubModel(modelJson("新板书术语乙对应哪项？"));
	const reviewGenerated = await run({ action: "generate", topicId: reviewTopic.id });
	const reviewQuestion = storedCourse(reviewCourse.body.courseId!).questions.find(item => item.id === reviewGenerated.questionId)!;
	const reviewSession = (await run({ action: "start", questionId: reviewQuestion.id })).sessionId!;
	const beforeReview = sessionEvidence(reviewSession);
	fs.unlinkSync(path.join(image.directory, "proofreading.json"));
	const unverified = await postLearningJson({ action: "reference", sessionId: reviewSession });
	assert.equal(unverified.status, 409);
	assert.match(unverified.body.error ?? "", /核对/);
	assert.deepEqual(sessionEvidence(reviewSession), beforeReview);
	assert.equal(attemptsForQuestion(reviewQuestion.id), 0);
});
