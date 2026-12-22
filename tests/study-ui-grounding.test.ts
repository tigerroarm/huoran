import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeStudyUi } from "../src/core/study-ui.ts";
import { studyUiInputSchema, studyUiTool } from "../src/agent/tools/study-ui.ts";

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


describe("讲解画布：普通文本练习必须有唯一可判分答案", () => {
	it("不让过滤、裁剪或位置缩写冲突使练习判错", () => {
		for (const value of [
			{ options: ["B", "别的"], answer: "B" },
			{ options: ["相同", "相同"], answer: "相同" },
			{ options: ["", "左边", "右边"], answer: "B" },
			{ options: ["左边", "右边"], answer: "C" },
			{ options: ["左边", "右边"] },
			{ options: Array.from({ length: 13 }, (_, n) => `选项${n}`), answer: "A" },
		]) {
			const block = normalizeStudyUi({ blocks: [{ type: "quiz", question: "哪边？", ...value }] }).blocks[0]!;
			assert.deepEqual([block.type, block.body, block.options, block.answer], ["explain", "哪边？", undefined, undefined]);
		}
	});
	it("保留正常文字题与位置答案", () => {
		const block = normalizeStudyUi({ blocks: [{ type: "quiz", question: "哪边？", options: ["左边", "右边"], answer: "B" }] }).blocks[0]!;
		assert.equal(block.type, "quiz");
		assert.equal(block.answer, "B");
	});
});

describe("讲解画布真实卡片渲染入口", () => {
	it("兼容历史选项而不显示 JSON；不能判分的输出不显示答题按钮", async () => {
		const React = await import("react");
		(globalThis as Record<string, unknown>).React = React.default;
		const { renderToStaticMarkup } = await import("react-dom/server");
		const { StudyUiCard } = await import("../components/artifacts/study-ui-card.tsx");
		const render = (answer: string) => renderToStaticMarkup(React.createElement(StudyUiCard, {
			part: { type: "tool-study_ui", state: "output-available", toolCallId: "fixture", output: {
				blocks: [{ type: "quiz", question: "下一步？", options: ['{"label":"找中点","value":"left"}', '{"label":"缩小范围","value":"right"}'], answer }],
			} },
		}));
		const valid = render("left");
		assert.match(valid, /找中点/);
		assert.match(valid, /缩小范围/);
		assert.match(valid, /看答案/);
		assert.doesNotMatch(valid, /&quot;value&quot;/);
		const invalid = render("unknown");
		assert.match(invalid, /下一步/);
		assert.doesNotMatch(invalid, /看答案/);
	});
});
