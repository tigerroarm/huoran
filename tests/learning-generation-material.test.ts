import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, test } from "node:test";

// 在加载服务端模块前隔离数据目录、凭据与配置；测试全程离线。
const root = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-generation-material-"));
const dataDir = path.join(root, "data");
const materialsDir = path.join(dataDir, "huoran", "materials");
const envKeys = ["LH_DATA_DIR", "LH_AUTH_FILE", "LH_PUBLIC_DEMO", "LH_IGNORE_ENV_KEYS", "OPENAI_API_KEY"] as const;
const previousEnv = new Map<string, string | undefined>();
for (const key of envKeys) previousEnv.set(key, process.env[key]);
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
process.env.OPENAI_API_KEY = "offline-generation-test-key";

const originalFetch = globalThis.fetch;
const offlineFetch: typeof fetch = async () => {
	throw new Error("Unexpected network in learning generation tests");
};
globalThis.fetch = offlineFetch;

const {
	deleteLearningMaterial,
	importLearningMaterial,
	proofreadLearningMaterial,
	readLearningMaterial,
} = await import("../src/server/learning-materials.ts");
const { learningPost } = await import("../src/server/learning-http.ts");
const { generatePracticeQuestion, questionSource } = await import("../src/server/learning-generation.ts");
const { OCR_REVIEW_NOTICE } = await import("../src/server/material-media.ts");
const { LearningError } = await import("../src/server/learning-session.ts");
const { LearningLedger, learningFile } = await import("../src/store/learning.ts");
const { writeSettings } = await import("../src/store/settings.ts");

after(() => {
	globalThis.fetch = originalFetch;
	for (const [key, value] of previousEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	fs.rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
	globalThis.fetch = offlineFetch;
	writeSettings({ version: 1 });
});

function addMaterial(name: string, text: string) {
	return importLearningMaterial(new File([new TextEncoder().encode(text)], name));
}

let seedSeq = 0;
function seedVideo(text: string) {
	seedSeq += 1;
	const id = `mat_${seedSeq.toString(16).padStart(24, "0")}`;
	const revision = `rev_${seedSeq.toString(16).padStart(24, "b")}`;
	const directory = path.join(materialsDir, id);
	const original = Buffer.from([1, 2, 3]);
	fs.mkdirSync(directory, { recursive: true });
	fs.writeFileSync(path.join(directory, "meta.json"), JSON.stringify({
		version: 1,
		id,
		title: "视频资料",
		fileName: "lesson.mp4",
		kind: "video",
		size: original.length,
		createdAt: "2026-12-01T00:00:00.000Z",
		sections: [{ title: "视频资料", line: 1 }],
		revision,
	}));
	fs.writeFileSync(path.join(directory, "text.md"), text);
	fs.writeFileSync(path.join(directory, "original"), original);
	return { id, revision, directory };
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
		return { course: ledger.course(courseId)!, topics: ledger.topics(courseId) };
	} finally {
		ledger.close();
	}
}

function generateSettings() {
	writeSettings({
		version: 1,
		models: { strong: { model: { provider: "openai", id: "gpt-4o-mini" }, thinkingLevel: "minimal" } },
	});
}

function fakeModelResponse(json: string): Response {
	const item = {
		type: "message",
		id: "msg_generation",
		role: "assistant",
		status: "completed",
		content: [{ type: "output_text", text: json, annotations: [] }],
	};
	const events = [
		{ type: "response.created", response: { id: "resp_generation", status: "in_progress" } },
		{ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
		{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: json },
		{ type: "response.output_item.done", output_index: 0, item },
		{
			type: "response.completed",
			response: { id: "resp_generation", status: "completed", output: [item], usage: { input_tokens: 4, output_tokens: 4, total_tokens: 8 } },
		},
	];
	return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
}

const MODEL_JSON = JSON.stringify({
	prompt: "关于梯度，下列哪项正确？",
	options: ["选项甲", "选项乙", "选项丙"],
	answer: 0,
	explanation: "解法。",
	hint: "提示。",
	errors: ["", "误区乙", "误区丙"],
});

test("未锚定回退复用定位结果，按版本、真实正文与资料隔离失效", async () => {
	const material = await addMaterial("缓存教材.md", [
		"# 缓存教材",
		"",
		"## 平均速度",
		"平均速度是位移与时间之比。",
		"",
		"## 瞬时速度",
		"瞬时速度描述某一时刻的变化率。",
	].join("\n"));
	const created = await postCourse({
		title: "缓存课程",
		goal: "核对缓存",
		minutes: 25,
		sourceId: material.id,
		topics: ["平均速度"],
		topicAnchors: [{ title: "平均速度", line: 3 }],
	});
	assert.equal(created.status, 200, created.body.error);
	const stored = storedCourse(created.body.courseId!);
	const unanchored = { ...stored.topics[0]!, materialRef: undefined };
	const first = questionSource(stored.course, unanchored)!;
	assert.match(first.excerpt, /平均速度是位移与时间之比/);
	const second = questionSource(stored.course, unanchored)!;
	assert.deepEqual(second, first);
	assert.notEqual(second.materialRef, first.materialRef, "缓存命中仍返回独立定位对象");

	// 直接改写教材磁盘正文，旧摘录与行号不得因缓存继续暴露。
	fs.writeFileSync(path.join(materialsDir, material.id, "text.md"),
		"# 缓存教材\n\n\n## 平均速度\n改写后的平均速度正文。\n");
	const rewritten = questionSource(stored.course, unanchored)!;
	assert.match(rewritten.excerpt, /改写后的平均速度正文/);
	assert.doesNotMatch(rewritten.excerpt, /位移与时间之比/);
	assert.notEqual(rewritten.materialRef?.revision, first.materialRef?.revision);

	const other = await addMaterial("另一本.md", "# 另一本\n\n## 平均速度\n另一本书的平均速度说明。\n");
	const otherCreated = await postCourse({
		title: "另一门课",
		topics: ["平均速度"],
		sourceId: other.id,
		topicAnchors: [{ title: "平均速度", line: 3 }],
	});
	assert.equal(otherCreated.status, 200, otherCreated.body.error);
	const otherStored = storedCourse(otherCreated.body.courseId!);
	const otherSource = questionSource(otherStored.course, { ...otherStored.topics[0]!, materialRef: undefined })!;
	assert.match(otherSource.excerpt, /另一本书的平均速度说明/);
	assert.doesNotMatch(otherSource.excerpt, /改写后的平均速度正文/);

	// 媒体修订号不随磁盘正文变化，缓存必须绑定真实正文摘要。
	const video = seedVideo("# 视频\n\n## 考点甲\n旧正文甲。\n");
	const videoCreated = await postCourse({
		title: "视频课程",
		topics: ["考点甲"],
		sourceId: video.id,
		topicAnchors: [{ title: "考点甲", line: 3 }],
	});
	assert.equal(videoCreated.status, 200, videoCreated.body.error);
	const videoStored = storedCourse(videoCreated.body.courseId!);
	const videoTopic = { ...videoStored.topics[0]!, materialRef: undefined };
	const oldVideo = questionSource(videoStored.course, videoTopic)!;
	assert.match(oldVideo.excerpt, /旧正文甲/);
	fs.writeFileSync(path.join(video.directory, "text.md"), "# 视频\n\n\n## 考点甲\n新正文乙。\n");
	const newVideo = questionSource(videoStored.course, videoTopic)!;
	assert.match(newVideo.excerpt, /新正文乙/);
	assert.doesNotMatch(newVideo.excerpt, /旧正文甲/);
	assert.equal(newVideo.materialRef?.revision, oldVideo.materialRef?.revision, "媒体修订号保持不变");
	assert.notEqual(newVideo.materialRef?.line, oldVideo.materialRef?.line, "真实正文行号变化必须重新定位");
});

test("异步生成后的合并复检仍拦截修订、待核对与缺失材料", async () => {
	const video = seedVideo("# 视频课\n\n## 梯度\n初始正文。\n");
	const created = await postCourse({
		title: "异步视频",
		topics: ["梯度"],
		sourceId: video.id,
		topicAnchors: [{ title: "梯度", line: 3 }],
	});
	assert.equal(created.status, 200, created.body.error);
	const stored = storedCourse(created.body.courseId!);
	generateSettings();
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	let started!: () => void;
	const startedPromise = new Promise<void>(resolve => { started = resolve; });
	globalThis.fetch = async (input, init) => {
		await new Request(input, init).text();
		started();
		await gate;
		return fakeModelResponse(MODEL_JSON);
	};
	const pending = generatePracticeQuestion(stored.course, stored.topics[0]!, undefined, new AbortController().signal);
	await startedPromise;
	const reviewed = proofreadLearningMaterial({
		id: video.id,
		revision: video.revision,
		text: "# 视频课\n\n## 梯度\n校对后的正文。\n",
	});
	assert.notEqual(reviewed.material.revision, video.revision);
	release();
	await assert.rejects(
		pending,
		(error: unknown) => error instanceof LearningError && error.status === 409 && /已更新/.test(error.message),
	);

	// 生成期间删除校对稿后回到待核对状态。
	const reviewedMaterial = seedVideo(`${OCR_REVIEW_NOTICE}\n\n待核对原文`);
	const proofread = proofreadLearningMaterial({
		id: reviewedMaterial.id,
		revision: reviewedMaterial.revision,
		text: "# 视频课\n\n## 核对\n已核对正文。\n",
	});
	const reviewCreated = await postCourse({
		title: "待核对视频",
		topics: ["核对"],
		sourceId: reviewedMaterial.id,
		topicAnchors: [{ title: "核对", line: 3 }],
	});
	assert.equal(reviewCreated.status, 200, reviewCreated.body.error);
	assert.ok(proofread.material.revision);
	const reviewStored = storedCourse(reviewCreated.body.courseId!);
	let releaseReview!: () => void;
	const reviewGate = new Promise<void>(resolve => { releaseReview = resolve; });
	let startedReview!: () => void;
	const reviewStarted = new Promise<void>(resolve => { startedReview = resolve; });
	globalThis.fetch = async (input, init) => {
		await new Request(input, init).text();
		startedReview();
		await reviewGate;
		return fakeModelResponse(MODEL_JSON);
	};
	const reviewPending = generatePracticeQuestion(reviewStored.course, reviewStored.topics[0]!, undefined, new AbortController().signal);
	await reviewStarted;
	fs.unlinkSync(path.join(reviewedMaterial.directory, "proofreading.json"));
	releaseReview();
	await assert.rejects(
		reviewPending,
		(error: unknown) => error instanceof LearningError && error.status === 409 && /核对/.test(error.message),
	);

	// 找不到资料时仍先要求可用文字模型，配置模型后明确拒绝编题。
	const missing = await addMaterial("缺失.md", "# 缺失\n\n## 定理\n原文。\n");
	const missingCreated = await postCourse({
		title: "缺失课程",
		topics: ["定理"],
		sourceId: missing.id,
		topicAnchors: [{ title: "定理", line: 3 }],
	});
	assert.equal(missingCreated.status, 200, missingCreated.body.error);
	const missingStored = storedCourse(missingCreated.body.courseId!);
	assert.equal(deleteLearningMaterial(missing.id), true);
	assert.equal(readLearningMaterial(missing.id), null);
	writeSettings({ version: 1 });
	await assert.rejects(
		generatePracticeQuestion(missingStored.course, missingStored.topics[0]!, undefined, new AbortController().signal),
		(error: unknown) => error instanceof LearningError && error.status === 503 && /生成新题需要连接文字模型/.test(error.message),
	);
	generateSettings();
	await assert.rejects(
		generatePracticeQuestion(missingStored.course, missingStored.topics[0]!, undefined, new AbortController().signal),
		(error: unknown) => error instanceof LearningError && error.status === 409 && /资料已移除/.test(error.message),
	);
});
