import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateToolArguments, type ToolCall } from "@earendil-works/pi-ai";
import { studyUiTool } from "../src/agent/tools/study-ui.ts";
import { normalizeStudyUi } from "../src/core/study-ui.ts";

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

async function executeAndReadText(input: unknown) {
	const validated = prepareAndValidate(input);
	const result = await studyUiTool.execute("call_study_ui", validated);
	assert.notEqual(result.isError, true);
	const textPart = result.content.find((part) => part.type === "text");
	if (!textPart || textPart.type !== "text") throw new Error("missing text content");
	return { result, text: JSON.parse(textPart.text) as Record<string, unknown> };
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

describe("study_ui explorer 返回契约", () => {
	it("工具说明按真实 preset 能力说明控件与参数，不虚构操作或结果", () => {
		const description = studyUiTool.description;
		assert.match(description, /没有滑块/);
		assert.match(description, /不能手动拖动/);
		assert.match(description, /显式 0 保留/);
		assert.match(description, /不代表客户端已渲染、学生已操作或已学会/);
		assert.match(description, /除回 √d_k 后权重不随维度变化/);
		assert.match(description, /只解释某一步时直接短答/);
		assert.ok(description.includes("只可引用返回的 actions 中实际存在的 label 原文"));
		assert.doesNotMatch(description, /卡片已渲染|学生已学会|已掌握/);
	});

	it("没有 explorer 块时文本与 details 保持原 spec，不按题面关键词添加元数据", async () => {
		const input = {
			title: "二分查找与欧姆定律的文字说明",
			summary: "题面里写 binary-search、ohms-law 和拖动边界，但没有请求交互块。",
			blocks: [
				{ type: "explain", body: "binary-search 没有滑块，ohms-law 满足 I=U/R。" },
				{ type: "callout", tone: "warning", body: "caption 提到 secant-tangent 也仍只是文字。" },
			],
			actions: [{ label: "继续", prompt: "继续讲" }],
		};
		const { result, text } = await executeAndReadText(input);
		const details = result.details as unknown as Record<string, unknown>;
		assert.equal("explorer" in text, false);
		assert.equal("explorer" in details, false);
		assert.deepEqual(details, normalizeStudyUi(input, input.title));
		assert.deepEqual(text, JSON.parse(JSON.stringify(details)));
		assert.deepEqual(Object.keys(text).sort(), ["actions", "blocks", "layout", "title", "version"]);
	});

	it("只附带本次实际 explorer 的预设、初值、操作与数学约束，details 仍是原始合法 spec", async () => {
		const input = {
			title: "本次只请求三个交互块",
			blocks: [
				{ type: "explorer", preset: "quadratic-parabola", initial: 0 },
				{ type: "explorer", preset: "binary-search" },
				{ type: "explorer", preset: "ohms-law", initial: 0 },
				{ type: "callout", tone: "info", body: "正文提到 attention-weights、flux-induction、secant-tangent，但本次没有这些 explorer。" },
			],
		};
		const { result, text } = await executeAndReadText(input);
		const expectedSpec = normalizeStudyUi(input, input.title);
		assert.deepEqual(result.details, expectedSpec);
		const details = result.details as unknown as Record<string, unknown>;
		assert.equal("explorer" in details, false);
		const explorer = text.explorer as Array<{
			preset: string;
			initial: Record<string, number>;
			operations: string[];
			constraints: string[];
		}>;
		assert.ok(Array.isArray(explorer));
		assert.deepEqual(explorer.map((entry) => entry.preset), ["quadratic-parabola", "binary-search", "ohms-law"]);
		assert.deepEqual(explorer[0]?.initial, { a: 0, h: 0.5, k: -1.5 });
		assert.deepEqual(explorer[1]?.initial, { target: 56, stepIndex: 0 });
		assert.deepEqual(explorer[2]?.initial, { voltage: 0, resistor: 10 });
		for (const entry of explorer) {
			assert.deepEqual(Object.keys(entry).sort(), ["constraints", "initial", "operations", "preset"]);
		}
		const binaryOperations = explorer[1]!.operations.join("；");
		assert.match(binaryOperations, /目标数 56/);
		assert.doesNotMatch(binaryOperations, /拖动|滑块/);
		const binaryConstraints = explorer[1]!.constraints.join("；");
		assert.match(binaryConstraints, /low ≤ high/);
		assert.match(binaryConstraints, /low=mid\+1/);
		assert.match(binaryConstraints, /high=mid−1/);
		assert.match(binaryConstraints, /拖动 low\/high/);
		const quadraticConstraints = explorer[0]!.constraints.join("；");
		assert.match(quadraticConstraints, /a=0 时是常数函数/);
		assert.match(quadraticConstraints, /未指定初值时 a=1、h=0\.5、k=-1\.5/);
		assert.match(quadraticConstraints, /重置恢复本题初值/);
		assert.match(quadraticConstraints, /所有实数都是根/);
		assert.doesNotMatch(explorer[0]!.operations.join(" "), /重置为 a=1/);
		const ohmsConstraints = explorer[2]!.constraints.join("；");
		for (const pattern of [/通过原点/, /温度等条件不变/, /欧姆元件/, /I=U\/R/, /金属/, /电解液/, /R=U\/I/, /电压决定电阻/, /I=0/, /不可相除/]) {
			assert.match(ohmsConstraints, pattern);
		}
		assert.doesNotMatch(JSON.stringify(explorer), /已渲染|已学会|已掌握|学生会/);
		const serializedSpec = JSON.parse(JSON.stringify(expectedSpec)) as Record<string, unknown>;
		assert.deepEqual(Object.keys(text).sort(), [...Object.keys(serializedSpec), "explorer"].sort());
		assert.deepEqual(text.blocks, serializedSpec.blocks);
	});

	it("二次函数默认 a=1、h=0.5、k=-1.5，显式 initial=0 在 spec 与元数据中都保留", async () => {
		const defaultRun = await executeAndReadText({
			title: "默认二次函数",
			blocks: [{ type: "explorer", preset: "quadratic-parabola" }],
		});
		const defaultMeta = (defaultRun.text.explorer as Array<{ initial: Record<string, number> }>)[0]!;
		assert.deepEqual(defaultMeta.initial, { a: 1, h: 0.5, k: -1.5 });

		const zeroRun = await executeAndReadText({
			title: "零初值二次函数",
			blocks: [{ type: "explorer", preset: "quadratic-parabola", initial: 0 }],
		});
		const zeroMeta = (zeroRun.text.explorer as Array<{ initial: Record<string, number> }>)[0]!;
		assert.deepEqual(zeroMeta.initial, { a: 0, h: 0.5, k: -1.5 });
		const zeroBlock = (zeroRun.result.details as { blocks: Array<{ initial?: number }> }).blocks[0]!;
		assert.equal(zeroBlock.initial, 0);
	});

	it("六个 explorer 预设都只返回各自的默认初值、实际操作与核心约束", async () => {
		const presets = [
			"secant-tangent",
			"flux-induction",
			"attention-weights",
			"quadratic-parabola",
			"binary-search",
			"ohms-law",
		];
		const { text } = await executeAndReadText({
			title: "六种交互图解",
			blocks: presets.map((preset) => ({ type: "explorer", preset })),
		});
		const explorer = text.explorer as Array<{
			preset: string;
			initial: Record<string, number>;
			operations: string[];
			constraints: string[];
		}>;
		assert.deepEqual(explorer.map((entry) => entry.preset), presets);
		assert.deepEqual(explorer.map((entry) => entry.initial), [
			{ deltaT: 0.6 },
			{ time: 1.04, omega: 1 },
			{ d_k: 64 },
			{ a: 1, h: 0.5, k: -1.5 },
			{ target: 56, stepIndex: 0 },
			{ voltage: 6, resistor: 10 },
		]);
		assert.match(explorer[0]!.constraints.join(" "), /差商的极限是导数 2，斜率误差 .* 的极限是 0/);
		assert.match(explorer[0]!.constraints.join(" "), /左右差商趋近同一有限值/);
		assert.match(explorer[1]!.constraints.join(" "), /变化率为正时，感应磁场沿负法向/);
		assert.match(explorer[2]!.constraints.join(" "), /不能用最大权重断定梯度消失/);
		assert.match(explorer[2]!.constraints.join(" "), /除回 √d_k 后权重不随维度变化/);
		assert.match(explorer[2]!.constraints.join(" "), /相同方差不推出相同分布/);
		assert.match(explorer[2]!.constraints.join(" "), /d_k=2 时可取 −√2、0、√2/);
		assert.match(explorer[2]!.operations.join(" "), /先预测.*切换一维和二维.*独立于主图/);
		assert.match(explorer[2]!.constraints.join(" "), /各自概率为 1\/4、1\/2、1\/4/);
		for (const entry of explorer) {
			assert.ok(entry.operations.length > 0);
			assert.ok(entry.constraints.length > 0);
			assert.doesNotMatch(JSON.stringify(entry), /渲染|学会|掌握/);
		}
	});

	it("预设与约束只由真实 explorer 块决定，题面或 caption 关键词不改变返回", async () => {
		const { text } = await executeAndReadText({
			title: "二次函数、二分查找和欧姆定律都在文字里",
			summary: "binary-search、quadratic-parabola、ohms-law、拖动边界。",
			blocks: [
				{ type: "explorer", preset: "secant-tangent", title: "二次函数", caption: "拖动二分边界看欧姆定律" },
				{ type: "explain", body: "flux-induction 和 attention-weights 只是文字。" },
			],
		});
		const explorer = text.explorer as Array<{ preset: string }>;
		assert.deepEqual(explorer.map((entry) => entry.preset), ["secant-tangent"]);
		assert.doesNotMatch(JSON.stringify(explorer[0]), /二分|欧姆|softmax|磁通/);
	});
});
