import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveQuizAnswerIndex } from "../src/core/quiz-answer.ts";

const STANDARD = [
	{ label: "A", text: "割线长度" },
	{ label: "B", text: "切线斜率" },
	{ label: "C", text: "函数极值" },
];

const CUSTOM = [
	{ label: "甲", text: "割线长度" },
	{ label: "乙", text: "切线斜率" },
];

describe("resolveQuizAnswerIndex 共享答案解析", () => {
	it("支持标签、标点、词头、全角写法与一基序号", () => {
		assert.equal(resolveQuizAnswerIndex("B", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("b", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("B.", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("B、", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("B。", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("（B）", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("答案：B", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("答案:B", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("参考答案：C", STANDARD), 2);
		assert.equal(resolveQuizAnswerIndex("选项C", STANDARD), 2);
		assert.equal(resolveQuizAnswerIndex("Ｂ", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("答案：Ｂ", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("Ｂ．", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("2", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("２", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("答案：2", STANDARD), 1);
	});

	it("正文只在完整匹配时命中，并支持标签加正文", () => {
		assert.equal(resolveQuizAnswerIndex("切线斜率", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("  切线斜率 ", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("答案：切线斜率", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("B. 切线斜率", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("B、切线斜率", STANDARD), 1);
		assert.equal(resolveQuizAnswerIndex("切", STANDARD), null);
		assert.equal(resolveQuizAnswerIndex("切线", STANDARD), null);
	});

	it("支持自定义标签，并拒绝标签与正文冲突或无依据的尾巴", () => {
		assert.equal(resolveQuizAnswerIndex("甲", CUSTOM), 0);
		assert.equal(resolveQuizAnswerIndex("乙.", CUSTOM), 1);
		assert.equal(resolveQuizAnswerIndex("答案：乙", CUSTOM), 1);
		assert.equal(resolveQuizAnswerIndex("乙、", CUSTOM), 1);
		assert.equal(resolveQuizAnswerIndex("乙、切线斜率", CUSTOM), 1);
		// 自定义标签已声明时，未出现的默认字母不能当作标签；标签与尾随正文指向不同选项也必须拒判。
		assert.equal(resolveQuizAnswerIndex("A", CUSTOM), null);
		assert.equal(resolveQuizAnswerIndex("甲、切线斜率", CUSTOM), null);
		assert.equal(resolveQuizAnswerIndex("乙. 无关说明", CUSTOM), null);
	});

	it("标签、正文、序号冲突或重复时一律拒判", () => {
		const numberTextConflict = [
			{ label: "A", text: "2" },
			{ label: "B", text: "1" },
		];
		assert.equal(resolveQuizAnswerIndex("1", numberTextConflict), null);
		assert.equal(resolveQuizAnswerIndex("2", numberTextConflict), null);

		const labelTextConflict = [
			{ label: "A", text: "B" },
			{ label: "B", text: "C" },
		];
		assert.equal(resolveQuizAnswerIndex("B", labelTextConflict), null);

		const prefixedLiteralConflict = [
			{ label: "A", text: "答案：B" },
			{ label: "B", text: "其他" },
		];
		assert.equal(resolveQuizAnswerIndex("答案：B", prefixedLiteralConflict), null);

		const agreeing = [
			{ label: "A", text: "1" },
			{ label: "B", text: "2" },
		];
		assert.equal(resolveQuizAnswerIndex("1", agreeing), 0);

		const duplicateLabels = [
			{ label: "A", text: "第一个" },
			{ label: "A", text: "第二个" },
		];
		assert.equal(resolveQuizAnswerIndex("A", duplicateLabels), null);
		assert.equal(resolveQuizAnswerIndex("第一个", duplicateLabels), null);

		const duplicateTexts = [
			{ label: "A", text: "同一个" },
			{ label: "B", text: "同一个" },
		];
		assert.equal(resolveQuizAnswerIndex("同一个", duplicateTexts), null);
		assert.equal(resolveQuizAnswerIndex("A", duplicateTexts), null);
	});

	it("缺失、越界、英文词和松散标点均返回 null", () => {
		for (const invalid of [
			undefined,
			null,
			"",
			"   ",
			"Apple",
			"答案：Apple",
			"见解析",
			"选",
			"答案：",
			"0",
			"01",
			"9",
			"-1",
			"1.5",
			"A B",
			"A..",
			"(B",
		]) {
			assert.equal(resolveQuizAnswerIndex(invalid, STANDARD), null, String(invalid));
		}
		assert.equal(resolveQuizAnswerIndex("A", []), null);
	});
});
