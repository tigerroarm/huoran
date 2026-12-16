import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	emptyLearnerMemory,
	learnerMemoryContext,
	normalizeLearnerMemory,
	upsertMemoryEntry,
} from "../src/core/learner-memory.ts";
import {
	handbookMarkdown,
	normalizeHandbookBlocks,
	normalizeOutline,
	type HandbookRecord,
} from "../src/core/handbook.ts";
import { normalizeStudyUi, studyUiFallbackTitle } from "../src/core/study-ui.ts";
import { studyUiInputSchema, studyUiTool } from "../src/agent/tools/study-ui.ts";

describe("讲解画布：弱模型输出也能落到可渲染结构", () => {
	it("接受纯文本，并保留提问作为标题", () => {
		const spec = normalizeStudyUi("先把变化量除以时间间隔。", "导数为什么表示瞬时速度");
		assert.equal(spec.version, 1);
		assert.equal(spec.title, "导数为什么表示瞬时速度");
		assert.equal(spec.blocks.length, 1);
		assert.equal(spec.blocks[0]?.type, "explain");
		assert.match(spec.blocks[0]?.body ?? "", /变化量/);
	});

	it("修补中文 block 类型、字符串数组和只有标题的卡片", () => {
		const spec = normalizeStudyUi({
			title: "从平均速度到瞬时速度",
			blocks: [
				{ type: "步骤", title: "先算增量", items: "取时间增量\n算位移增量\n作比" },
				{ type: "对照", title: "平均速度 vs 瞬时速度" },
			],
		});
		assert.equal(spec.blocks[0]?.type, "steps");
		assert.deepEqual(spec.blocks[0]?.items, ["取时间增量", "算位移增量", "作比"]);
		assert.equal(spec.blocks[1]?.type, "compare");
		assert.equal(spec.blocks[1]?.body, "平均速度 vs 瞬时速度");
		assert.equal(spec.layout, "split");
	});

	it("summary 与正文重复时只保留一份", () => {
		const spec = normalizeStudyUi({
			title: "只讲一件事",
			summary: "极限不是到达，而是无限靠近。",
			blocks: [{ type: "explain", body: "极限不是到达，而是无限靠近。" }],
		});
		assert.equal(spec.blocks.length, 1);
		assert.equal(spec.blocks[0]?.body, "极限不是到达，而是无限靠近。");
	});

	it("裁剪过量内容，并把动作补成可点击的追问", () => {
		const spec = normalizeStudyUi({
			title: "测试上限",
			blocks: Array.from({ length: 20 }, (_, index) => ({ type: "note", body: `第 ${index} 条` })),
			actions: ["换个例子", { label: "出一道题", prompt: "根据刚才的讲解出一道检查题" }],
		});
		assert.equal(spec.blocks.length, 12);
		assert.deepEqual(spec.actions, [
			{ label: "换个例子", prompt: "换个例子" },
			{ label: "出一道题", prompt: "根据刚才的讲解出一道检查题" },
		]);
	});

	it("空输出仍有可读的兜底，不会出现空白画布", () => {
		const spec = normalizeStudyUi(null, "二次函数");
		assert.equal(spec.title, "二次函数");
		assert.equal(spec.blocks.length, 1);
		assert.match(spec.blocks[0]?.body ?? "", /暂时没有生成/);
		assert.equal(studyUiFallbackTitle("  为什么  导数能表示瞬时速度？  "), "为什么 导数能表示瞬时速度？");
	});
});

describe("讲解画布工具", () => {
	it("不把导数例题塞进其他课程的工具说明", () => {
		assert.doesNotMatch(studyUiTool.description, /导数|瞬时速度|平均速度/);
		assert.match(studyUiTool.description, /当前主题/);
	});

	it("继续接受结构化步骤和追问，而不添加未提供的知识", async () => {
		assert.equal(studyUiTool.parameters, studyUiInputSchema);
		assert.ok(studyUiTool.prepareArguments);
		const prepared = studyUiTool.prepareArguments({
			title: "二分查找",
			blocks: '[{"type":"steps","items":["找中点","缩小区间"]}]',
			actions: '[{"label":"继续","prompt":"怎么确定左边界？"}]',
		});
		const result = await studyUiTool.execute("study-ui-test", prepared);
		const spec = normalizeStudyUi(prepared, "二分查找");
		assert.deepEqual(spec.blocks[0]?.items, ["找中点", "缩小区间"]);
		assert.deepEqual(spec.actions, [{ label: "继续", prompt: "怎么确定左边界？" }]);
		assert.deepEqual(result.details, spec);
	});
});

describe("讲解画布：结构化选择题兼容", () => {
	const encoded = ['{"label":"右半段","value":"b"}', '{"label":"左半段","value":"a"}'];

	it("旧画布记录只显示选项文字，保留明确的正确选项", () => {
		const saved = { type: "quiz", question: "中点小于目标值，去哪一边？", options: encoded, answer: "B" };
		const block = normalizeStudyUi({ blocks: [saved] }).blocks[0]!;
		assert.equal(block.type, "quiz");
		assert.deepEqual(block.options, ["右半段", "左半段"]);
		assert.equal(block.answer, "右半段");
		assert.deepEqual(normalizeStudyUi({ blocks: [block] }).blocks[0], block);
	});

	it("不把缺题干、混合格式或答案冲突的历史输出当成可判分练习", () => {
		const cases = [
			{ title: "练习题", options: encoded, answer: "a" },
			{ question: "去哪一边？", options: [encoded[0], "左半段"], answer: "b" },
			{ question: "去哪一边？", options: ['{"label":"右半段"}', encoded[1]], answer: "b" },
			{ question: "去哪一边？", options: ['{"label":"a","value":"b"}', encoded[1]], answer: "a" },
			{ question: "第几个？", options: ['{"label":"2","value":"first"}', '{"label":"3","value":"second"}'], answer: "first" },
		];
		for (const value of cases) {
			const block = normalizeStudyUi({ blocks: [{ type: "quiz", ...value }] }).blocks[0]!;
			assert.deepEqual([block.type, block.body, block.options, block.answer], ["explain", value.question ?? value.title, undefined, undefined]);
		}
	});

	it("普通文本选项和与选项协议无关的 JSON 字面量保持原样", () => {
		const options = ['{"x":1}', "另一条思路"];
		const block = normalizeStudyUi({ blocks: [{ type: "quiz", question: "哪一个是 JSON？", options, answer: "A" }] }).blocks[0]!;
		assert.deepEqual(block.options, options);
		assert.equal(block.answer, "A");
	});
});

describe("学习记忆：只保存影响讲法的稳定事实", () => {
	it("丢弃坏条目、收窄字段，并补默认分类", () => {
		const memory = normalizeLearnerMemory({
			version: 1,
			updatedAt: "不是日期",
			profile: { name: "小林", stage: "高二", region: "人教版", unknown: "丢掉" },
			entries: [
				{ kind: "weakness", title: "楞次定律方向", detail: "每次都从头推。", confidence: 0.8, tags: ["电磁感应"] },
				{ kind: "invented", title: "最近学过", detail: "刚做完一道大题。", confidence: 2 },
				{ kind: "goal", title: "", detail: "没有标题" },
			],
		});
		assert.equal(memory.version, 1);
		assert.deepEqual(memory.profile, { name: "小林", stage: "高二", region: "人教版" });
		assert.equal(memory.entries.length, 2);
		assert.equal(memory.entries[0]?.kind, "weakness");
		assert.equal(memory.entries[1]?.kind, "episode");
		assert.equal(memory.entries[1]?.confidence, 1);
	});

	it("提示词按优先级注入，低把握条目不会冒充事实", () => {
		const memory = normalizeLearnerMemory({
			profile: { name: "小林", examGoal: "期中考试" },
			entries: [
				{ kind: "episode", title: "昨天练过", detail: "做了一道电磁感应题。", confidence: 0.9 },
				{ kind: "weakness", title: "方向判断", detail: "右手定则和左手定则混。", confidence: 0.8 },
				{ kind: "misconception", title: "把导数当平均速度", detail: "忽略了取极限。", confidence: 0.9 },
				{ kind: "goal", title: "不确定的目标", detail: "可能想补导数。", confidence: 0.2 },
			],
		});
		const context = learnerMemoryContext(memory);
		assert.match(context, /称呼：小林/);
		assert.match(context, /易错点/);
		assert.match(context, /薄弱点/);
		assert.ok(context.indexOf("易错点") < context.indexOf("薄弱点"), "易错点排在薄弱点前");
		assert.doesNotMatch(context, /不确定的目标/);
	});

	it("同类同题合并，而不是堆成一串重复记忆", () => {
		const base = emptyLearnerMemory("2026-12-01T00:00:00.000Z");
		const once = upsertMemoryEntry(base, {
			kind: "weakness",
			title: "方向判断！",
			detail: "先分清楚用哪只手。",
			confidence: 0.5,
		}, "2026-12-02T00:00:00.000Z");
		const twice = upsertMemoryEntry(once, {
			kind: "weakness",
			title: "方向判断",
			detail: "先画磁场，再判断电流方向。",
			confidence: 0.8,
		}, "2026-12-03T00:00:00.000Z");
		assert.equal(twice.entries.length, 1);
		assert.equal(twice.entries[0]?.createdAt, "2026-12-02T00:00:00.000Z");
		assert.equal(twice.entries[0]?.updatedAt, "2026-12-03T00:00:00.000Z");
		assert.equal(twice.entries[0]?.confidence, 0.8);
		assert.match(twice.entries[0]?.detail ?? "", /先画磁场/);
	});
});

describe("智能讲义：目录、章节与导出都能降级", () => {
	it("目录既接受字符串，也接受缺 goal 的对象", () => {
		assert.deepEqual(normalizeOutline(["先把问题说清楚", { title: "核心原理" }, { goal: "没有标题" }]), [
			{ title: "先把问题说清楚", goal: "" },
			{ title: "核心原理", goal: "" },
		]);
	});

	it("检查题选项自动补 A/B，未知块退成正文", () => {
		const blocks = normalizeHandbookBlocks([
			{ type: "quiz", question: "第一步该做什么？", options: ["读题", "套公式"], answer: "A" },
			{ type: "mystery", title: "小节", body: "先判断题型。" },
		]);
		assert.equal(blocks[0]?.type, "quiz");
		assert.deepEqual(blocks[0]?.options, [
			{ label: "A", text: "读题" },
			{ label: "B", text: "套公式" },
		]);
		assert.equal(blocks[1]?.type, "section");
		assert.equal(blocks[1]?.body, "先判断题型。");
	});

	it("导出的 Markdown 包含章节、答案和记忆卡", () => {
		const record: HandbookRecord = {
			version: 1,
			id: "hb_test1234",
			title: "导数入门",
			topic: "导数",
			status: "ready",
			outline: [{ title: "变化率", goal: "能解释平均变化率。" }],
			chapters: [{
				id: "ch_1_test",
				index: 0,
				title: "变化率",
				goal: "能解释平均变化率。",
				blocks: [
					{ id: "blk_a", type: "section", title: "先看一个例子", body: "路程除以时间。" },
					{ id: "blk_b", type: "quiz", question: "平均速度怎么算？", options: [{ label: "A", text: "位移除以时间" }], answer: "A", explanation: "看单位就知道。" },
					{ id: "blk_c", type: "flashcards", cards: [{ front: "变化率", back: "一个量相对另一个量变了多少。" }] },
				],
				updatedAt: "2026-12-07T00:00:00.000Z",
				generatedBy: "model",
			}],
			createdAt: "2026-12-07T00:00:00.000Z",
			updatedAt: "2026-12-07T00:00:00.000Z",
		};
		const markdown = handbookMarkdown(record);
		assert.match(markdown, /^# 导数入门/m);
		assert.match(markdown, /## 1\. 变化率/);
		assert.match(markdown, /\*\*答案：\*\* A/);
		assert.match(markdown, /\*\*变化率\*\*：一个量相对另一个量变了多少/);
	});
});
