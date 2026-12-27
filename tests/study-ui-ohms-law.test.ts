import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { validateToolArguments, type ToolCall } from "@earendil-works/pi-ai";
import { STUDY_UI_EXPLORER_PRESETS, normalizeStudyUi } from "../src/core/study-ui.ts";
import { studyUiTool } from "../src/agent/tools/study-ui.ts";

const PROMPT_PATH = new URL("../src/agent/prompts/shared/18-huoran-cn.md", import.meta.url);

function explorerBlocks(inputs: unknown[]) {
	const spec = normalizeStudyUi({
		title: "欧姆定律 explorer 测试",
		blocks: inputs.map((input) => ({ type: "explorer", ...(input as object) })),
	});
	return spec.blocks;
}

describe("study_ui ohms-law explorer", () => {
	it("只在结构化 preset 精确为 ohms-law 时启用，不靠标题或说明关键词猜测", () => {
		assert.ok(STUDY_UI_EXPLORER_PRESETS.includes("ohms-law"));
		const blocks = explorerBlocks([
			{ preset: "ohms-law" },
			{ preset: " Ohms-Law " },
			{ preset: "欧姆定律" },
			{ preset: "ohms law" },
			{ title: "欧姆定律演示", caption: "I=U/R，温度不变，理想电阻" },
			{ preset: "binary-search" },
		]);
		assert.equal(blocks[0]?.preset, "ohms-law");
		assert.equal(blocks[1]?.preset, "ohms-law");
		// 反例：中文名、空格别名以及标题/说明关键词都回退到原有默认预设。
		assert.equal(blocks[2]?.preset, "secant-tangent");
		assert.equal(blocks[3]?.preset, "secant-tangent");
		assert.equal(blocks[4]?.preset, "secant-tangent");
		assert.equal(blocks[5]?.preset, "binary-search");
	});

	it("强制电压范围 0..12 V、步进 1 V，忽略冲突范围和 paramLabel", () => {
		const [block] = explorerBlocks([{
			preset: "ohms-law",
			title: "固定电阻下的电流",
			caption: "拖动电压，看电流如何随电压变化。",
			min: -8,
			max: 99,
			step: 0.5,
			initial: 6,
			paramLabel: "拖动 R（Ω）",
		}]);
		assert.equal(block?.preset, "ohms-law");
		assert.equal(block?.min, 0);
		assert.equal(block?.max, 12);
		assert.equal(block?.step, 1);
		assert.equal(block?.initial, 6);
		assert.equal(block?.title, "固定电阻下的电流");
		assert.equal(block?.caption, "拖动电压，看电流如何随电压变化。");
		assert.equal(block?.paramLabel, undefined);
	});

	it("把 initial 归一到范围内整数，缺省或非法时回落到 6", () => {
		const initialOf = (initial?: unknown) => explorerBlocks([{
			preset: "ohms-law",
			...(initial === undefined ? {} : { initial }),
		}])[0]?.initial;
		assert.equal(initialOf(), 6);
		assert.equal(initialOf(0), 0);
		assert.equal(initialOf(12), 12);
		assert.equal(initialOf(3.4), 3);
		assert.equal(initialOf(3.6), 4);
		assert.equal(initialOf(-3), 0);
		assert.equal(initialOf(20), 12);
		assert.equal(initialOf(Number.NaN), 6);
		assert.equal(initialOf("9"), 6);
	});

	it("缺词与旧预设兼容，且不改变既有预设语义", () => {
		const blocks = explorerBlocks([
			{ preset: "ohms-law" },
			{ title: "没有 preset 的交互图解" },
			{ preset: "secant-tangent", min: 0.1, max: 1.2, step: 0.1, initial: 0.5, paramLabel: "拖动 Δt" },
		]);
		const [ohms, legacy, secant] = blocks;
		assert.equal(ohms?.min, 0);
		assert.equal(ohms?.max, 12);
		assert.equal(ohms?.step, 1);
		assert.equal(ohms?.initial, 6);
		assert.equal(ohms?.caption, undefined);
		assert.equal(ohms?.paramLabel, undefined);
		assert.equal(legacy?.preset, "secant-tangent");
		assert.equal(legacy?.min, 0.05);
		assert.equal(legacy?.max, 1.5);
		assert.equal(legacy?.step, 0.05);
		assert.equal(legacy?.initial, 0.6);
		assert.equal(secant?.preset, "secant-tangent");
		assert.equal(secant?.min, 0.1);
		assert.equal(secant?.max, 1.2);
		assert.equal(secant?.step, 0.1);
		assert.equal(secant?.initial, 0.5);
		assert.equal(secant?.paramLabel, "拖动 Δt");
	});

	it("经工具 schema 与执行边界仍归一化为 ohms-law 受控参数", async () => {
		const call: ToolCall = {
			id: "call_study_ui_ohms",
			type: "toolCall",
			name: "study_ui",
			arguments: {
				title: "欧姆定律",
				summary: "固定电阻时，电流与电压成正比。",
				blocks: [{
					type: "explorer",
					preset: "ohms-law",
					min: -1,
					max: 50,
					step: 0.5,
					initial: 8.6,
					paramLabel: "R",
				}],
			},
		};
		const prepared = studyUiTool.prepareArguments!(call.arguments);
		const validated = validateToolArguments(studyUiTool, {
			...call,
			arguments: prepared,
		}) as Record<string, unknown>;
		const result = await studyUiTool.execute("call_study_ui_ohms", validated);
		assert.notEqual(result.isError, true);
		const details = result.details as {
			blocks: Array<{ type?: string; preset?: string; min?: number; max?: number; step?: number; initial?: number; paramLabel?: string }>;
		};
		const block = details.blocks.find((entry) => entry.preset === "ohms-law");
		assert.ok(block);
		assert.equal(block.type, "explorer");
		assert.equal(block?.min, 0);
		assert.equal(block?.max, 12);
		assert.equal(block?.step, 1);
		assert.equal(block?.initial, 9);
		assert.equal(block?.paramLabel, undefined);
	});

	it("工具说明与提示词给出适用条件与关键误用边界", () => {
		const prompt = readFileSync(PROMPT_PATH, "utf8");
		const schemaText = JSON.stringify(studyUiTool.parameters);
		for (const text of [studyUiTool.description, prompt, schemaText]) {
			assert.match(text, /ohms-law/);
			assert.match(text, /通过原点/);
			assert.match(text, /温度等条件不变/);
			assert.match(text, /欧姆元件/);
			assert.match(text, /I=U\/R/);
			assert.match(text, /金属/);
			assert.match(text, /电解液/);
			assert.match(text, /R=U\/I/);
			assert.match(text, /电压决定电阻/);
			assert.match(text, /I=0/);
			assert.match(text, /不可相除/);
		}
	});
});
