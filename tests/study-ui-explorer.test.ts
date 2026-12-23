import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { STUDY_UI_BLOCK_TYPES, normalizeStudyUi } from "../src/core/study-ui.ts";

describe("study_ui explorer block", () => {
	it("registers explorer inside STUDY_UI_BLOCK_TYPES", () => {
		assert.ok(STUDY_UI_BLOCK_TYPES.includes("explorer"));
	});

	it("normalizes explorer block with safe defaults", () => {
		const spec = normalizeStudyUi({
			title: "割线逼近切线",
			blocks: [{ type: "explorer", title: "拖动滑块观察逼近" }],
		});
		assert.equal(spec.blocks.length, 1);
		const block = spec.blocks[0]!;
		assert.equal(block.type, "explorer");
		assert.equal(block.title, "拖动滑块观察逼近");
		assert.equal(block.preset, "secant-tangent");
		assert.equal(block.min, 0.05);
		assert.equal(block.max, 1.5);
		assert.equal(block.step, 0.05);
		assert.equal(block.initial, 0.6);
	});

	it("clamps invalid bounds and unknown presets safely", () => {
		const spec = normalizeStudyUi({
			title: "边界检查",
			blocks: [
				{
					type: "explorer",
					preset: "unknown-preset",
					min: -2,
					max: 0.01,
					step: -1,
					initial: 99,
					caption: "看看 Δt → 0.05 时斜率如何收敛。",
					paramLabel: "拖动 Δt",
				},
			],
		});
		const block = spec.blocks[0]!;
		assert.equal(block.type, "explorer");
		assert.equal(block.preset, "secant-tangent");
		assert.equal(block.min, 0.05);
		assert.ok((block.max ?? 0) > (block.min ?? 0));
		assert.ok((block.step ?? 0) > 0 && (block.step ?? 0) <= (block.max ?? 0) - (block.min ?? 0));
		assert.equal(block.initial, block.max);
		assert.equal(block.paramLabel, "拖动 Δt");
		assert.equal(block.caption, "看看 Δt → 0.05 时斜率如何收敛。");
	});

	it("maps interactive Chinese/English aliases to explorer", () => {
		const spec = normalizeStudyUi({
			blocks: [{ type: "交互图解", title: "动态演示" }],
		});
		assert.equal(spec.blocks[0]?.type, "explorer");
		assert.equal(spec.blocks[0]?.preset, "secant-tangent");
	});

	it("preserves existing block types without regression", () => {
		const spec = normalizeStudyUi({
			title: "兼容性验证",
			blocks: [
				{ type: "explain", body: "核心直觉" },
				{ type: "steps", items: ["第一步", "第二步"] },
				{ type: "formula", formula: "s'(t) = 2t" },
				{ type: "explorer", preset: "secant-tangent", min: 0.1, max: 1.2, step: 0.1, initial: 0.5 },
			],
		});
		assert.deepEqual(
			spec.blocks.map((b) => b.type),
			["explain", "steps", "formula", "explorer"],
		);
		assert.equal(spec.blocks[3]?.initial, 0.5);
	});
});
