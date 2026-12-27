import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateToolArguments, type ToolCall } from "@earendil-works/pi-ai";
import { studyUiTool } from "../src/agent/tools/study-ui.ts";

function toolCall(argumentsValue: unknown): ToolCall {
	return {
		id: "call_study_ui",
		type: "toolCall",
		name: "study_ui",
		arguments: argumentsValue as ToolCall["arguments"],
	};
}

function prepareAndValidate(input: unknown) {
	const prepared = studyUiTool.prepareArguments!(input);
	return validateToolArguments(studyUiTool, toolCall(prepared)) as Record<string, unknown>;
}

describe("study_ui 工具的结构化输入约束", () => {
	it("工具说明要求 blocks 及嵌套数据直接传对象数组，避免双重字符串化", () => {
		const description = studyUiTool.description;
		assert.match(description, /`blocks` 直接传对象数组/);
		assert.match(description, /嵌套数组、对象/);
		assert.match(description, /JSON 字符串/);
		assert.match(description, /双重字符串化/);
	});

	it("说明中的合法 JSON 示例都通过现有 prepareArguments 与 schema 校验", () => {
		const examples = [...studyUiTool.description.matchAll(/```json\n([\s\S]*?)\n```/g)]
			.map((match) => JSON.parse(match[1]!) as unknown);
		assert.ok(examples.length >= 3, "应包含最小合法用例及原有示例");
		for (const example of examples) {
			const validated = prepareAndValidate(example);
			assert.ok(Array.isArray(validated.blocks));
		}
	});

	it("直接传对象数组及嵌套数组/对象时通过校验并归一化为可渲染讲解", async () => {
		const input = {
			title: "为什么会有四季",
			summary: "地轴倾斜让同一纬度在不同季节获得的太阳辐射不同。",
			blocks: [
				{ type: "explain", title: "原因", body: "地轴倾斜改变太阳高度角和昼长。" },
				{
					type: "formula",
					formula: "R = \\frac{a}{b}",
					note: '注意引号 "示例" 与 $\\alpha$。',
				},
				{ type: "bars", title: "示意对比", unit: "%", bars: [{ label: "甲", value: 60 }, { label: "乙", value: 40 }] },
				{ type: "flashcards", cards: [{ front: "地轴倾角", back: "约 23.5°" }] },
			],
			actions: [{ label: "举个例子", prompt: "用本地气候再解释一次。" }],
		};
		const validated = prepareAndValidate(input);
		assert.ok(Array.isArray(validated.blocks));
		const result = await studyUiTool.execute("call_legal", validated);
		assert.notEqual(result.isError, true);
		const details = result.details as {
			blocks: Array<{ type: string; bars?: unknown[]; cards?: unknown[] }>;
		};
		assert.deepEqual(details.blocks.map((block) => block.type), ["explain", "formula", "bars", "flashcards"]);
		assert.equal(details.blocks[2]?.bars?.length, 2);
		assert.equal(details.blocks[3]?.cards?.length, 1);
	});

	it("blocks 为无效 JSON 字符串时保持原样并按现有校验拒绝", () => {
		const malformedBlocks = `[{"type":"formula","formula":"\\\\frac{a}{b}","note":"老师问"这是什么？""}]`;
		const prepared = studyUiTool.prepareArguments!({
			title: "坏输入",
			blocks: malformedBlocks,
		}) as { blocks: unknown };
		assert.equal(prepared.blocks, malformedBlocks, "无效字符串不应被猜测或修补");
		assert.throws(
			() => validateToolArguments(studyUiTool, toolCall(prepared)),
			/blocks\.0: expected object, got string/,
		);
	});

	it("blocks 元素或嵌套字段被再次字符串化时按现有校验拒绝", () => {
		const stringifiedElement = studyUiTool.prepareArguments!({
			blocks: [JSON.stringify({ type: "explain", body: "不应双重字符串化" })],
		});
		assert.throws(
			() => validateToolArguments(studyUiTool, toolCall(stringifiedElement)),
			/blocks\.0: expected object, got string/,
		);
		const stringifiedNested = studyUiTool.prepareArguments!({
			blocks: [{ type: "bars", bars: JSON.stringify([{ label: "甲", value: 60 }]) }],
		});
		assert.throws(
			() => validateToolArguments(studyUiTool, toolCall(stringifiedNested)),
			/blocks\.0\.bars\.0: expected object, got string/,
		);
	});
});
