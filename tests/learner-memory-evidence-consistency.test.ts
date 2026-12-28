import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { LearningStage, LearningTopic } from "../src/core/learning.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-memory-evidence-"));
process.env.LH_DATA_DIR = DATA_DIR;

const {
	annotateLearnerMemory,
	emptyLearnerMemory,
	learnerMemoryContext,
	normalizeLearnerMemory,
	upsertMemoryEntry,
} = await import("../src/core/learner-memory.ts");
const { LearningLedger } = await import("../src/store/learning.ts");
const {
	activeLearningContext,
	clearLearnerMemory,
	learningMemoryPrompt,
	readLearnerMemory,
	reconcileLearningEvidence,
	rememberLearnerFact,
	viewLearnerMemory,
	writeLearnerMemory,
} = await import("../src/server/huoran-memory.ts");
const { GET, POST, PUT, DELETE } = await import("../app/api/huoran/memory/route.ts");
const { loadHomeDashboard } = await import("../src/server/home-dashboard.ts");

const BASE = Date.parse("2026-12-20T10:00:00.000Z");
const CHAIN_TOPIC = "topic_chain";
const MASTERED_TOPIC = "topic_mastered";
const DUP_A = "topic_dir_a";
const DUP_B = "topic_dir_b";
const MEMORY_FILE = path.join(DATA_DIR, "huoran", "memory.json");

function topic(id: string, courseId: string, title: string, stage: LearningStage, lastAt: number, reason: string): LearningTopic {
	return {
		id,
		courseId,
		title,
		stage,
		attempts: 1,
		independentCorrect: 0,
		activeErrors: stage === "guided" ? 1 : 0,
		reason,
		prerequisites: [],
		lastAt,
	};
}

const TOPICS = [
	topic(CHAIN_TOPIC, "course_calc", "链式法则", "guided", BASE, "在提示或答案帮助下答对，尚未独立通过"),
	topic(MASTERED_TOPIC, "course_calc", "定积分", "mastered", BASE + 1000, "已独立答对并通过延迟复习，稳定掌握"),
	topic(DUP_A, "course_calc", "方向判断", "guided", BASE + 2000, "练习中仍有错题"),
	topic(DUP_B, "course_phy", "方向判断", "mastered", BASE + 3000, "已经稳定掌握"),
];

function seedLedger(): void {
	const store = new LearningLedger(path.join(DATA_DIR, "huoran", "learning.sqlite"));
	try {
		store.saveCourse({ id: "course_calc", title: "微积分", goal: "", minutes: 25, createdAt: BASE - 1000 });
		store.saveCourse({ id: "course_phy", title: "物理", goal: "", minutes: 25, createdAt: BASE - 1000 });
		for (const item of TOPICS) store.saveTopic({ ...item });
	} finally {
		store.close();
	}
}

function seedMemory(): void {
	writeLearnerMemory({
		version: 1,
		updatedAt: new Date(BASE - 500).toISOString(),
		profile: { name: "小林" },
		entries: [
			{
				id: "mem_chain_old",
				kind: "strength",
				title: "链式法则",
				detail: "模型猜已经会了",
				confidence: 0.85,
				createdAt: new Date(BASE - 9000).toISOString(),
				updatedAt: new Date(BASE - 9000).toISOString(),
			},
			{
				id: "mem_mastered_old",
				kind: "weakness",
				conceptId: MASTERED_TOPIC,
				title: "定积分换元旧卡点",
				detail: "换元总忘换限",
				confidence: 0.8,
				createdAt: new Date(BASE - 8000).toISOString(),
				updatedAt: new Date(BASE - 8000).toISOString(),
			},
			{
				id: "mem_ambiguous",
				kind: "weakness",
				title: "方向判断",
				detail: "左右手容易混",
				confidence: 0.8,
				createdAt: new Date(BASE - 7000).toISOString(),
				updatedAt: new Date(BASE - 7000).toISOString(),
			},
		],
	});
}

fs.mkdirSync(path.join(DATA_DIR, "huoran", "handbooks"), { recursive: true });
seedLedger();

beforeEach(() => {
	seedMemory();
});

after(() => {
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

describe("学习记忆视图：结构化练习证据标记", () => {
	it("归档隐藏课程的主动提醒，保留历史、其他课程和同名歧义，恢复后接续原卡点", () => {
		rememberLearnerFact({ kind: "weakness", conceptId: CHAIN_TOPIC, title: "链式法则",
			detail: "对复合函数求导时容易漏乘内层导数", source: "learner" });
		const before = fs.readFileSync(MEMORY_FILE, "utf8");
		assert.match(learningMemoryPrompt("链式法则"), /漏乘内层导数/);
		const store = new LearningLedger(path.join(DATA_DIR, "huoran", "learning.sqlite"));
		const course = store.course("course_calc")!;
		try {
			store.saveCourse({ ...course, archivedAt: BASE + 5000 });
			const context = activeLearningContext();
			assert.deepEqual(context.topics.map(item => item.id), [DUP_B]);
			assert.deepEqual(context.memory.entries.map(item => item.id), ["mem_ambiguous"]);
			assert.equal(context.memory.entries[0]?.conceptId, undefined);
			assert.deepEqual(loadHomeDashboard().dashboard.stuckPoints.map(item => item.id), ["mem_ambiguous"]);
			assert.doesNotMatch(learningMemoryPrompt("链式法则"), /漏乘内层导数|待订正错题|换元总忘换限/);
			assert.ok(readLearnerMemory().entries.some(item => item.conceptId === CHAIN_TOPIC));
			assert.equal(fs.readFileSync(MEMORY_FILE, "utf8"), before);
		} finally {
			store.saveCourse(course);
			store.close();
		}
		assert.match(learningMemoryPrompt("链式法则"), /漏乘内层导数/);
		assert.equal(loadHomeDashboard().dashboard.counts.stuckCount, 2);
	});

	it("只读视图保留旧记录并派生标记与唯一精确标题对应的 conceptId，模型上下文不消费过期结论", () => {
		const view = readLearnerMemory();
		const chain = view.entries.find((entry) => entry.id === "mem_chain_old")!;
		assert.equal(chain.conceptId, CHAIN_TOPIC);
		assert.deepEqual(chain.supersededByPractice, {
			topicId: CHAIN_TOPIC,
			stage: "guided",
			at: BASE,
			reason: "在提示或答案帮助下答对，尚未独立通过",
		});

		const mastered = view.entries.find((entry) => entry.id === "mem_mastered_old")!;
		assert.equal(mastered.conceptId, MASTERED_TOPIC);
		assert.equal(mastered.title, "定积分换元旧卡点");
		assert.deepEqual(mastered.supersededByPractice, {
			topicId: MASTERED_TOPIC,
			stage: "mastered",
			at: BASE + 1000,
			reason: "已独立答对并通过延迟复习，稳定掌握",
		});

		// 同名知识点出现在不同课程时不按标题猜着混合，也不补 conceptId。
		const ambiguous = view.entries.find((entry) => entry.id === "mem_ambiguous")!;
		assert.equal(ambiguous.conceptId, undefined);
		assert.equal(ambiguous.supersededByPractice, undefined);

		// 只读视图派生不写回持久化文件。
		const onDisk = fs.readFileSync(MEMORY_FILE, "utf-8");
		assert.doesNotMatch(onDisk, /supersededByPractice/);

		// 消费侧只拿有效记录；模型上下文即使直接收到视图也不消费被推翻的结论。
		const raw = readLearnerMemory({ raw: true });
		assert.equal(raw.entries.find((entry) => entry.id === "mem_chain_old")?.supersededByPractice, undefined);
		assert.equal(raw.entries.find((entry) => entry.id === "mem_chain_old")?.conceptId, undefined);
		const active = reconcileLearningEvidence(raw, TOPICS);
		assert.deepEqual(active.entries.map((entry) => entry.id), ["mem_ambiguous"]);
		const context = learnerMemoryContext(view);
		assert.match(context, /方向判断/);
		assert.doesNotMatch(context, /模型猜已经会了|换元总忘换限/);
	});

	it("后于练习证据的学习者确认受保护；旧确认仍可被更晚练习标记；伪造标记会被丢弃", () => {
		const memory = upsertMemoryEntry(emptyLearnerMemory(new Date(BASE).toISOString()), {
			kind: "strength",
			conceptId: CHAIN_TOPIC,
			title: "复合函数求导",
			detail: "我自己确认已经会了",
			confidence: 0.9,
			source: "learner",
			confirmedByLearner: true,
			updatedAt: new Date(BASE + 5000).toISOString(),
		}, new Date(BASE + 5000).toISOString());
		const protectedView = annotateLearnerMemory(memory, TOPICS);
		assert.equal(protectedView.entries[0]?.supersededByPractice, undefined);
		assert.equal(learnerMemoryContext(protectedView, "复合函数求导").includes("我自己确认已经会了"), true);

		const forged = {
			...memory.entries[0]!,
			supersededByPractice: { topicId: "fake", stage: "guided" as const, at: 1, reason: "伪造" },
		};
		const sanitized = normalizeLearnerMemory({ ...memory, entries: [forged] });
		assert.equal(sanitized.entries.length, 1);
		assert.equal(sanitized.entries[0]?.supersededByPractice, undefined);
		const stripped = annotateLearnerMemory({ ...memory, entries: [forged] }, []);
		assert.equal(stripped.entries[0]?.supersededByPractice, undefined);

		// 即使标题不同，已有 conceptId 仍能关联结构化知识点并按练习证据判断。
		const contradicted = upsertMemoryEntry(emptyLearnerMemory(new Date(BASE).toISOString()), {
			kind: "weakness",
			conceptId: MASTERED_TOPIC,
			title: "换元积分法",
			detail: "换元后忘记换上下限",
			confidence: 0.8,
		}, new Date(BASE - 1000).toISOString());
		const marked = annotateLearnerMemory(contradicted, TOPICS).entries[0]!;
		assert.equal(marked.supersededByPractice?.topicId, MASTERED_TOPIC);
	});

	it("标题精确匹配唯一结构化知识点时，模型上下文展示可复用的 conceptId", () => {
		const memory = upsertMemoryEntry(emptyLearnerMemory(new Date(BASE - 1000).toISOString()), {
			kind: "weakness",
			title: "链式法则",
			detail: "独立做复合函数求导还容易漏项",
			confidence: 0.8,
			source: "model",
		}, new Date(BASE - 1000).toISOString());
		const view = annotateLearnerMemory(memory, TOPICS);
		assert.equal(view.entries[0]?.conceptId, CHAIN_TOPIC);
		const context = learnerMemoryContext(view, "链式法则");
		assert.match(context, /\[概念 topic_chain\]/);
		assert.match(context, /独立做复合函数求导还容易漏项/);
	});
});

describe("学习记忆接口与写入一致性", () => {
	it("GET/POST/PUT/DELETE 返回带视图标记的完整记忆，HTTP 不能伪造或持久化标记", async () => {
		const getResponse = await GET();
		const getBody = await getResponse.json() as { memory: ReturnType<typeof readLearnerMemory> };
		assert.equal(getBody.memory.entries.find((entry) => entry.id === "mem_chain_old")?.supersededByPractice?.topicId, CHAIN_TOPIC);

		const postResponse = await POST(new Request("http://localhost/api/huoran/memory", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "episode",
				title: "新观察",
				detail: "新记录的内容",
				supersededByPractice: { topicId: "fake", stage: "guided", at: 1, reason: "伪造" },
			}),
		}));
		assert.equal(postResponse.status, 201);
		const postBody = await postResponse.json() as { entry: { supersededByPractice?: unknown }; memory: ReturnType<typeof readLearnerMemory> };
		assert.equal(postBody.entry.supersededByPractice, undefined);
		assert.equal(postBody.memory.entries.length, 4);
		// 修改后的完整结果仍带其余旧记录的视图标记。
		assert.equal(postBody.memory.entries.find((entry) => entry.id === "mem_chain_old")?.supersededByPractice?.topicId, CHAIN_TOPIC);
		assert.doesNotMatch(fs.readFileSync(MEMORY_FILE, "utf-8"), /supersededByPractice/);

		const view = readLearnerMemory();
		const chainView = view.entries.find((entry) => entry.id === "mem_chain_old")!;
		const putResponse = await PUT(new Request("http://localhost/api/huoran/memory", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				entries: [
					{ ...chainView, detail: "我改过的说明", supersededByPractice: { topicId: "fake", stage: "guided", at: 1, reason: "伪造" } },
				],
			}),
		}));
		const putBody = await putResponse.json() as { memory: ReturnType<typeof readLearnerMemory> };
		const edited = putBody.memory.entries.find((entry) => entry.id === "mem_chain_old")!;
		assert.equal(edited.detail, "我改过的说明");
		assert.equal(edited.supersededByPractice, undefined, "学习者在练习之后修改，不再显示过期标记");
		assert.equal(edited.history?.[0]?.detail, "模型猜已经会了", "保留可审计的旧版本历史");
		assert.equal(edited.source, "learner");
		assert.equal(edited.conceptId, CHAIN_TOPIC);
		// 请求未带回的旧记录没有被抹掉，仍保留且带视图标记。
		const untouched = putBody.memory.entries.find((entry) => entry.id === "mem_mastered_old")!;
		assert.equal(untouched.supersededByPractice?.topicId, MASTERED_TOPIC);
		assert.equal(putBody.memory.entries.find((entry) => entry.id === "mem_ambiguous")?.detail, "左右手容易混");
		assert.doesNotMatch(fs.readFileSync(MEMORY_FILE, "utf-8"), /supersededByPractice/);

		const deleteResponse = await DELETE(new Request("http://localhost/api/huoran/memory?id=mem_ambiguous", { method: "DELETE" }));
		const deleteBody = await deleteResponse.json() as { memory: ReturnType<typeof readLearnerMemory> };
		assert.equal(deleteBody.memory.entries.some((entry) => entry.id === "mem_ambiguous"), false);
		assert.equal(deleteBody.memory.entries.find((entry) => entry.id === "mem_mastered_old")?.supersededByPractice?.topicId, MASTERED_TOPIC);
	});

	it("rememberLearnerFact 复用视图补全的 conceptId，即使标题不同也更新同一条旧记忆", () => {
		const before = readLearnerMemory();
		const old = before.entries.find((entry) => entry.id === "mem_chain_old")!;
		assert.equal(old.conceptId, CHAIN_TOPIC);

		const updated = rememberLearnerFact({
			kind: "weakness",
			conceptId: CHAIN_TOPIC,
			title: "复合函数求导顺序",
			detail: "先分层再乘内层导数，仍然容易漏项",
			confidence: 0.9,
			source: "model",
		});
		assert.equal(updated.id, "mem_chain_old");
		assert.equal(updated.title, "复合函数求导顺序");
		assert.equal(updated.conceptId, CHAIN_TOPIC);
		assert.ok(updated.history?.some((revision) => revision.title === "链式法则" && revision.detail === "模型猜已经会了"));

		const persisted = readLearnerMemory({ raw: true });
		assert.equal(persisted.entries.some((entry) => entry.title === "链式法则"), false);
		assert.equal(persisted.entries.find((entry) => entry.id === "mem_chain_old")?.conceptId, CHAIN_TOPIC);

		const view = viewLearnerMemory(persisted);
		assert.equal(view.entries.find((entry) => entry.id === "mem_chain_old")?.detail, "先分层再乘内层导数，仍然容易漏项");
		// 其他记录不因这次写入丢失。
		assert.equal(view.entries.some((entry) => entry.id === "mem_mastered_old"), true);
		assert.equal(view.entries.some((entry) => entry.id === "mem_ambiguous"), true);
	});

	it("clearLearnerMemory 返回空视图，后续读取没有残留", () => {
		assert.deepEqual(clearLearnerMemory().entries, []);
		assert.deepEqual(readLearnerMemory().entries, []);
		assert.doesNotMatch(fs.readFileSync(MEMORY_FILE, "utf-8"), /模型猜已经会了|换元总忘换限/);
	});

	it("首页不消费被结构化练习推翻的旧结论", () => {
		const { dashboard } = loadHomeDashboard({ timeZone: "UTC" });
		assert.equal(dashboard.counts.stuckCount, 1);
		assert.equal(dashboard.counts.strengthCount, 0);
		assert.deepEqual(dashboard.stuckPoints.map((entry) => entry.id), ["mem_ambiguous"]);
	});

	it("模型提示词使用派生 conceptId，且不包含被练习推翻的旧结论", () => {
		writeLearnerMemory({
			version: 1,
			updatedAt: new Date(BASE - 1000).toISOString(),
			profile: {},
			entries: [
				{
					id: "mem_chain_active",
					kind: "weakness",
					title: "链式法则",
					detail: "独立求导总漏掉内层函数",
					confidence: 0.8,
					source: "model",
					createdAt: new Date(BASE - 2000).toISOString(),
					updatedAt: new Date(BASE - 2000).toISOString(),
				},
				{
					id: "mem_chain_stale",
					kind: "strength",
					title: "复合函数求导",
					detail: "模型猜已经会了",
					confidence: 0.9,
					source: "model",
					createdAt: new Date(BASE - 3000).toISOString(),
					updatedAt: new Date(BASE - 3000).toISOString(),
				},
			],
		});
		const prompt = learningMemoryPrompt("链式法则");
		assert.match(prompt, /\[概念 topic_chain\]/);
		assert.match(prompt, /独立求导总漏掉内层函数/);
		assert.doesNotMatch(prompt, /模型猜已经会了/);
	});
});
