import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	LEARNER_MEMORY_CONTEXT_BUDGET,
	emptyLearnerMemory,
	isVerifiedMastery,
	learnerMemoryContext,
	normalizeLearnerMemory,
	removeLearnerMemoryEntry,
	upsertMemoryEntry,
	type LearnerMemory,
} from "../src/core/learner-memory.ts";

describe("学习记忆重构：当前状态与可审计历史", () => {
	it("两天冲突：模型自报掌握不能覆盖卡点，答题证据可以解除冲突并保留旧历史", () => {
		const day1 = "2026-12-01T08:00:00.000Z";
		const day2 = "2026-12-02T08:00:00.000Z";
		const day3 = "2026-12-03T08:00:00.000Z";
		let memory = upsertMemoryEntry(emptyLearnerMemory(day1), {
			kind: "weakness",
			conceptId: "math.chain_rule",
			title: "链式法则",
			detail: "漏乘内层导数",
			confidence: 0.8,
			source: "model",
			sourceChatId: "lesson_day1",
		}, day1);
		const originalId = memory.entries[0]!.id;

		memory = upsertMemoryEntry(memory, {
			kind: "strength",
			conceptId: "math.chain_rule",
			title: "链式法则求导",
			detail: "模型觉得已经会了",
			confidence: 0.95,
			source: "model",
			sourceChatId: "lesson_day2",
		}, day2);

		assert.equal(memory.entries.length, 1);
		const afterDay2 = memory.entries[0]!;
		assert.equal(afterDay2.kind, "weakness");
		assert.equal(afterDay2.id, originalId);
		assert.equal(afterDay2.detail, "漏乘内层导数");
		assert.equal(afterDay2.sourceChatId, "lesson_day1");
		assert.equal(isVerifiedMastery(afterDay2), false);
		assert.ok(afterDay2.history?.some((revision) =>
			revision.kind === "strength" && revision.detail === "模型觉得已经会了" && revision.reason === "conflict",
		));
		// 历史只在审计里，当前提示词不能把失败方当成当前状态。
		assert.doesNotMatch(learnerMemoryContext(memory, "链式法则"), /模型觉得已经会了/);

		memory = upsertMemoryEntry(memory, {
			kind: "strength",
			conceptId: "math.chain_rule",
			title: "链式法则求导",
			detail: "三道独立变式题都答对",
			confidence: 0.86,
			source: "answer",
			evidence: { source: "answer", outcome: "correct", detail: "三题全对" },
			sourceChatId: "practice_day3",
		}, day3);

		assert.equal(memory.entries.length, 1);
		const afterDay3 = memory.entries[0]!;
		assert.equal(afterDay3.kind, "strength");
		assert.equal(afterDay3.detail, "三道独立变式题都答对");
		assert.equal(isVerifiedMastery(afterDay3), true);
		assert.equal(afterDay3.id, originalId);
		assert.ok(afterDay3.history?.some((revision) =>
			revision.kind === "weakness" && revision.detail === "漏乘内层导数",
		));
		assert.ok(afterDay3.history?.some((revision) =>
			revision.kind === "strength" && revision.detail === "模型觉得已经会了",
		));
	});

	it("已验证掌握不会被新的模型猜测抵消，学习者确认可以主动更新", () => {
		const day1 = "2026-12-01T08:00:00.000Z";
		const day2 = "2026-12-02T08:00:00.000Z";
		let memory = upsertMemoryEntry(emptyLearnerMemory(day1), {
			kind: "strength",
			conceptId: "phy.flux",
			title: "磁通量",
			detail: "能自己推出公式",
			confidence: 0.8,
			source: "learner",
			confirmedByLearner: true,
		}, day1);
		memory = upsertMemoryEntry(memory, {
			kind: "weakness",
			conceptId: "phy.flux",
			title: "磁通量",
			detail: "模型猜他可能又忘了",
			confidence: 0.9,
			source: "model",
		}, day2);
		assert.equal(memory.entries[0]?.kind, "strength");
		assert.equal(memory.entries[0]?.detail, "能自己推出公式");
		assert.ok(memory.entries[0]?.history?.some((revision) => revision.detail === "模型猜他可能又忘了"));

		// 学习者本人明确确认卡点，属于更高优先级的新事实，可以回退掌握状态。
		memory = upsertMemoryEntry(memory, {
			kind: "weakness",
			conceptId: "phy.flux",
			title: "磁通量",
			detail: "其实还是不懂磁通量为什么有正负",
			confidence: 0.8,
			source: "learner",
			confirmedByLearner: true,
		}, "2026-12-03T08:00:00.000Z");
		assert.equal(memory.entries[0]?.kind, "weakness");
		assert.equal(memory.entries[0]?.confirmedByLearner, true);
	});
});

describe("学习记忆重构：旧数据兼容与更新", () => {
	it("读取旧 JSON：补齐来源、归一化同概念冲突、不丢不同知识点", () => {
		const legacy = {
			version: 1,
			updatedAt: "2026-12-05T00:00:00.000Z",
			profile: { name: "小林", stage: "高二", region: "人教版", unknown: "丢掉" },
			entries: [
				{
					id: "mem_legacy_weak",
					kind: "weakness",
					title: "方向判断！",
					detail: "右手定则和左手定则混用",
					confidence: 0.8,
					createdAt: "2026-12-01T00:00:00.000Z",
					updatedAt: "2026-12-01T00:00:00.000Z",
					sourceChatId: "chat_day1",
				},
				{
					id: "mem_legacy_strength",
					kind: "strength",
					title: "方向判断",
					detail: "模型猜已经会了",
					confidence: 0.95,
					createdAt: "2026-12-02T00:00:00.000Z",
					updatedAt: "2026-12-02T00:00:00.000Z",
				},
				{
					id: "mem_legacy_other",
					kind: "misconception",
					title: "左右手定则的区别",
					detail: "把受力方向和电流方向混在一起",
					confidence: 0.75,
					createdAt: "2026-12-03T00:00:00.000Z",
					updatedAt: "2026-12-03T00:00:00.000Z",
				},
			],
		};
		const memory = normalizeLearnerMemory(legacy);
		assert.equal(memory.version, 1);
		assert.deepEqual(memory.profile, { name: "小林", stage: "高二", region: "人教版" });
		// 同标题冲突合并；不同知识点不能因为字面都有“方向/定则”被误删。
		assert.equal(memory.entries.length, 2);
		const direction = memory.entries.find((entry) => entry.title.includes("方向判断"))!;
		assert.equal(direction.kind, "weakness");
		assert.equal(direction.detail, "右手定则和左手定则混用");
		assert.equal(direction.source, "model");
		assert.ok(direction.history?.some((revision) => revision.detail === "模型猜已经会了"));
		assert.ok(memory.entries.some((entry) => entry.title === "左右手定则的区别"));
	});

	it("同一 conceptId 更新保留稳定 id、createdAt 与旧版本历史；精确标题回退不误合并近义标题", () => {
		const day1 = "2026-12-01T08:00:00.000Z";
		const day2 = "2026-12-02T08:00:00.000Z";
		let memory = upsertMemoryEntry(emptyLearnerMemory(day1), {
			kind: "misconception",
			conceptId: "phy.flux-induction",
			title: "磁通量",
			detail: "只看磁感应强度大小",
			confidence: 0.7,
			sourceChatId: "chat_a",
			tags: ["电磁感应"],
		}, day1);
		const id = memory.entries[0]!.id;
		memory = upsertMemoryEntry(memory, {
			kind: "misconception",
			conceptId: "phy.flux-induction",
			title: "磁通量变化",
			detail: "忽略面积和夹角的变化",
			confidence: 0.75,
			sourceChatId: "chat_b",
		}, day2);
		assert.equal(memory.entries.length, 1);
		const current = memory.entries[0]!;
		assert.equal(current.id, id);
		assert.equal(current.createdAt, day1);
		assert.equal(current.updatedAt, day2);
		assert.equal(current.title, "磁通量变化");
		assert.equal(current.detail, "忽略面积和夹角的变化");
		assert.equal(current.sourceChatId, "chat_b");
		assert.equal(current.tags, undefined);
		assert.ok(current.history?.some((revision) =>
			revision.detail === "只看磁感应强度大小" && revision.sourceChatId === "chat_a" && revision.tags?.[0] === "电磁感应",
		));

		memory = upsertMemoryEntry(memory, {
			kind: "weakness",
			title: "加法交换律",
			detail: "交换顺序会改变结果",
			confidence: 0.6,
		}, day2);
		memory = upsertMemoryEntry(memory, {
			kind: "weakness",
			title: "加法结合律",
			detail: "括号位置会改变结果",
			confidence: 0.6,
		}, day2);
		assert.equal(memory.entries.length, 3);
	});
});

describe("学习记忆重构：隐私删除与规模", () => {
	it("删除单个概念会连同历史一起清除，清空不保留任何旧内容", () => {
		const day1 = "2026-12-01T08:00:00.000Z";
		const day2 = "2026-12-02T08:00:00.000Z";
		let memory = upsertMemoryEntry(emptyLearnerMemory(day1), {
			kind: "weakness",
			conceptId: "math.limit",
			title: "极限",
			detail: "隐私旧卡点细节",
			confidence: 0.8,
		}, day1);
		memory = upsertMemoryEntry(memory, {
			kind: "strength",
			conceptId: "math.limit",
			title: "极限",
			detail: "隐私新掌握细节",
			confidence: 0.8,
			source: "answer",
			evidence: { source: "answer", outcome: "correct" },
		}, day2);
		memory = upsertMemoryEntry(memory, {
			kind: "weakness",
			conceptId: "math.derivative",
			title: "导数",
			detail: "保留的另一条",
			confidence: 0.8,
		}, day2);
		const removed = removeLearnerMemoryEntry(memory, memory.entries.find((entry) => entry.conceptId === "math.limit")!.id, "2026-12-03T00:00:00.000Z");
		assert.equal(removed.entries.length, 1);
		assert.equal(removed.entries[0]?.conceptId, "math.derivative");
		assert.doesNotMatch(JSON.stringify(removed), /隐私旧卡点细节|隐私新掌握细节/);

		const cleared = emptyLearnerMemory("2026-12-03T00:00:00.000Z");
		assert.deepEqual(cleared.entries, []);
		assert.deepEqual(cleared.profile, {});
	});

	it("超过 120 条不静默丢弃，上下文按预算召回旧的相关记忆", () => {
		const start = Date.parse("2026-11-01T00:00:00.000Z");
		let memory = emptyLearnerMemory("2026-11-01T00:00:00.000Z");
		memory = upsertMemoryEntry(memory, {
			kind: "weakness",
			conceptId: "phy.tunneling",
			title: "量子隧穿",
			detail: "势垒穿透的旧记忆细节，需要能被重新召回",
			confidence: 0.8,
		}, new Date(start).toISOString());
		for (let index = 0; index < 130; index++) {
			memory = upsertMemoryEntry(memory, {
				kind: index % 2 === 0 ? "weakness" : "episode",
				title: `线性代数复习知识点${index}`,
				detail: `第 ${index} 条无关的线性代数练习记录，包含一些较长的说明文字以免上下文一次塞满。`,
				confidence: 0.7,
			}, new Date(start + (index + 1) * 60_000).toISOString());
		}
		assert.equal(memory.entries.length, 131);
		const normalized = normalizeLearnerMemory(JSON.parse(JSON.stringify(memory)) as unknown);
		assert.equal(normalized.entries.length, 131);
		assert.ok(normalized.entries.some((entry) => entry.title === "量子隧穿"));

		const context = learnerMemoryContext(normalized, "量子隧穿是怎么发生的？");
		assert.ok(context.length <= LEARNER_MEMORY_CONTEXT_BUDGET);
		assert.match(context, /量子隧穿/);
		assert.match(context, /概念 phy\.tunneling/);
		assert.doesNotMatch(context, /线性代数复习知识点129/);
	});
});

describe("学习记忆重构：按当前问题切换主题与提示约束", () => {
	function sampleMemory(): LearnerMemory {
		let memory = emptyLearnerMemory("2026-12-01T00:00:00.000Z");
		memory = upsertMemoryEntry(memory, {
			kind: "weakness",
			conceptId: "math.derivative",
			title: "导数与瞬时速度",
			detail: "总把平均速度和瞬时速度混在一起",
			confidence: 0.8,
			source: "model",
		}, "2026-12-01T00:00:00.000Z");
		memory = upsertMemoryEntry(memory, {
			kind: "misconception",
			conceptId: "phy.induction",
			title: "电磁感应楞次定律",
			detail: "磁通量变化方向容易判断反",
			confidence: 0.85,
			source: "model",
		}, "2026-12-02T00:00:00.000Z");
		memory = upsertMemoryEntry(memory, {
			kind: "strength",
			conceptId: "ml.attention",
			title: "Transformer Self-Attention",
			detail: "知道为什么除以 sqrt(d_k)",
			confidence: 0.8,
			source: "answer",
			evidence: { source: "answer", outcome: "correct" },
		}, "2026-12-03T00:00:00.000Z");
		memory = upsertMemoryEntry(memory, {
			kind: "preference",
			title: "讲法偏好",
			detail: "多用图像和生活里的例子",
			confidence: 0.9,
			source: "learner",
			confirmedByLearner: true,
		}, "2026-12-04T00:00:00.000Z");
		memory = upsertMemoryEntry(memory, {
			kind: "weakness",
			title: "导数低置信猜测",
			detail: "这条不应进入提示词",
			confidence: 0.2,
			source: "model",
		}, "2026-12-05T00:00:00.000Z");
		return memory;
	}

	it("切换中文/英文问题会召回对应旧记忆，不把其他主题的卡点塞进来", () => {
		const memory = sampleMemory();
		const mathContext = learnerMemoryContext(memory, "为什么导数能表示瞬时速度？");
		assert.match(mathContext, /导数与瞬时速度/);
		assert.match(mathContext, /\[概念 math\.derivative\]/);
		assert.doesNotMatch(mathContext, /电磁感应楞次定律/);
		assert.doesNotMatch(mathContext, /导数低置信猜测/);
		assert.match(mathContext, /讲法偏好/);
		assert.match(mathContext, /学习者确认/);
		assert.match(mathContext, /模型观察，未验证/);

		const physicsContext = learnerMemoryContext(memory, "电磁感应里楞次定律怎么判断方向？");
		assert.match(physicsContext, /电磁感应楞次定律/);
		assert.doesNotMatch(physicsContext, /导数与瞬时速度/);

		const englishContext = learnerMemoryContext(memory, "explain Transformer attention");
		assert.match(englishContext, /Transformer Self-Attention/);
		assert.match(englishContext, /答题证据·答对/);
		assert.doesNotMatch(englishContext, /电磁感应楞次定律/);

		// 切回旧主题仍能召回较早的数学记忆。
		const again = learnerMemoryContext(memory, "导数");
		assert.match(again, /导数与瞬时速度/);
	});

	it("提示词说明 conceptId 复用与人工确认规则", () => {
		const memory = sampleMemory();
		const context = learnerMemoryContext(memory, "导数");
		assert.match(context, /复用.*conceptId/);
		assert.match(context, /模型观察和模型自报不能当作已验证掌握/);
		assert.match(context, /学习者确认.*答题证据.*优先/);
	});
});
