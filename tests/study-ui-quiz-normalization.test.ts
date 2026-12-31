import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeStudyUi } from "../src/core/study-ui.ts";
import { resolveQuizAnswerIndex } from "../src/core/quiz-answer.ts";

const question = "中点小于目标，接下来去哪里？";
const encoded = (label: string, value: string) => JSON.stringify({ label, value });
function normalize(options: unknown, answer?: unknown) {
	return normalizeStudyUi({
		summary: "二分查找每次排除不可能的一半。",
		blocks: [
			{ type: "quiz", title: "二分查找", question, options, answer, explanation: "需要缩小搜索区间。" },
			{ type: "steps", items: ["继续查找"] },
		],
	});
}

function assertSafeFallback(options: unknown, answer?: unknown) {
	const spec = normalize(options, answer);
	assert.equal(spec.blocks[0]?.body, "二分查找每次排除不可能的一半。");
	const block = spec.blocks[1]!;
	assert.equal(block.type, "quiz");
	assert.equal(block.question, question);
	assert.equal(block.explanation, "需要缩小搜索区间。");
	assert.equal(block.options, undefined);
	assert.equal(block.answer, undefined);
	assert.equal(spec.blocks[2]?.type, "steps", "降级不能改变后续证据题块的下标");
	assert.equal(JSON.stringify(normalizeStudyUi(spec)), JSON.stringify(spec), "重新打开记录时降级结果不改变");
}

describe("study_ui 旧选择题归一化", () => {
	it("明确省略 options 的自查题保留参考答案与解析，且不能生成可判分选项", () => {
		const input = { blocks: [{ type: "quiz", question: "2+2?", answer: "4", explanation: "两个二相加。" }] };
		const spec = normalizeStudyUi(input);
		const block = spec.blocks[0]!;
		assert.equal(block.type, "quiz");
		assert.equal(block.question, "2+2?");
		assert.equal(block.options, undefined);
		assert.equal(block.answer, "4");
		assert.equal(block.explanation, "两个二相加。");
		assert.equal(resolveQuizAnswerIndex(block.answer, []), null);
		assert.equal(JSON.stringify(normalizeStudyUi(spec)), JSON.stringify(spec));
	});

	it("解码唯一明确的旧别名，保留显示顺序，并且再次归一化不改变答案", () => {
		for (const entry of [
			{ options: [encoded("右半段", "right"), encoded("左半段", "left")], answer: "right" },
			{ options: [encoded("右半段", "a"), encoded("左半段", "b")], answer: "答案：Ａ" },
		]) {
			const spec = normalize(entry.options, entry.answer);
			const block = spec.blocks[1]!;
			assert.equal(block.type, "quiz");
			assert.deepEqual(block.options, ["右半段", "左半段"]);
			assert.equal(block.answer, "右半段");
			assert.equal(JSON.stringify(normalizeStudyUi(spec)), JSON.stringify(spec));
			assert.equal(resolveQuizAnswerIndex(block.answer, block.options!.map(text => ({ text }))), 0);
		}
	});
	it("拒绝空选项、空标签、重复标签/别名及 JSON 混合格式，不移动题块", () => {
		for (const options of [
			null,
			"",
			[],
			["单项"],
			42,
			["", "右侧", "左侧"],
			[null, "右侧", "左侧"],
			"；右侧；左侧",
			[encoded("", "right"), encoded("左半段", "left")],
			[encoded("右半段", ""), encoded("左半段", "left")],
			[encoded("相同", "right"), encoded("相同", "left")],
			[encoded("右半段", "right"), encoded("左半段", "ＲＩＧＨＴ")],
			[encoded("右半段", "right"), "左半段"],
			['{"label":"右半段"}', encoded("左半段", "left")],
			Array.from({ length: 13 }, (_, index) => `选项${index}`),
		]) assertSafeFallback(options, "B");
	});
	it("旧 value 和显示位置冲突时不任选解释，纯数字正文仍遵守共享判分规则", () => {
		assertSafeFallback([encoded("右半段", "b"), encoded("左半段", "a")], "B");
		assertSafeFallback([encoded("右半段", "b"), encoded("左半段", "a")], "答案：Ｂ");
		assertSafeFallback([encoded("右半段", "b"), encoded("b", "other")], "b");
		assertSafeFallback([encoded("2", "first"), encoded("3", "second")], "first");
	});
	it("正常位置答案、纯文本和非选项协议 JSON 保持原样，答不明仍留原有 ungraded 流程", () => {
		const normal = normalize(["右半段", "左半段"], "答案：B").blocks[1]!;
		assert.equal(normal.type, "quiz");
		assert.equal(normal.answer, "答案：B");
		assert.deepEqual(normal.options, ["右半段", "左半段"]);
		const literal = normalize(['{"x":1}', "另一个 JSON"], "A").blocks[1]!;
		assert.deepEqual(literal.options, ['{"x":1}', "另一个 JSON"]);
		const unknown = normalize(["2", "1"], "1").blocks[1]!;
		assert.equal(unknown.type, "quiz");
		assert.equal(resolveQuizAnswerIndex(unknown.answer, unknown.options!.map(text => ({ text }))), null);
		const answerless = normalize(["右半段", "左半段"]).blocks[1]!;
		assert.equal(answerless.type, "quiz");
		assert.equal(answerless.answer, undefined);
	});
});
