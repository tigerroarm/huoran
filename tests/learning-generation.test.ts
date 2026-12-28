import { strict as assert } from "node:assert";
import { test } from "node:test";
import { orderGeneratedQuestion } from "../src/server/learning-generation.ts";

test("生成题重排后把答案与每个错误原因、错因标签绑定到原选项，保留原文定位", () => {
	const input = { prompt: "2x + 1 = 5", options: ["2", "4", "3"], answer: 0,
		errors: ["", "漏掉除以 2", "移项符号错了"],
		errorPatterns: ["", "漏除以系数", "移项符号错误"], explanation: "移项后两边除以 2", citation: "一元一次方程 L7" };
	for (const a of [0, 1, 2]) for (const b of [0, 1]) {
		const sequence = [a, b];
		const result = orderGeneratedQuestion(input, () => sequence.shift()!);
		assert.equal(result.options[result.answer], "2");
		assert.equal(result.citation, input.citation);
		assert.equal(new Set(result.options).size, 3);
		result.options.forEach((option, i) => {
			const originalIndex = input.options.indexOf(option);
			assert.equal(result.errors?.[i], input.errors[originalIndex]);
			assert.equal(result.errorPatterns?.[i], input.errorPatterns[originalIndex]);
		});
	}
	assert.deepEqual(input.options, ["2", "4", "3"]);
	assert.deepEqual(input.errorPatterns, ["", "漏除以系数", "移项符号错误"]);
});

test("旧格式生成题没有错因标签时重排不凭空补字段", () => {
	const input = { prompt: "2x + 1 = 5", options: ["2", "4", "3"], answer: 0,
		errors: ["", "漏掉除以 2", "移项符号错了"], explanation: "移项后两边除以 2" };
	const sequence = [1, 0];
	const result = orderGeneratedQuestion(input, () => sequence.shift()!);
	assert.equal(result.options[result.answer], "2");
	assert.equal("errorPatterns" in result, false);
});
