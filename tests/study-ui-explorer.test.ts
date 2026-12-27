import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { STUDY_UI_BLOCK_TYPES, STUDY_UI_EXPLORER_PRESETS, normalizeStudyUi } from "../src/core/study-ui.ts";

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

	it("normalizes diagram, bars, callout, and new explorer presets", () => {
		const spec = normalizeStudyUi({
			title: "图文并茂综合测试",
			blocks: [
				{ type: "diagram", title: "流程图", diagram: "```mermaid\ngraph LR\n  A[\"输入\"] --> B[\"输出\"]\n```" },
				{ type: "bars", title: "权重分布", unit: "%", bars: [{ label: "主语", value: 46, max: 100, tone: "accent" }, { label: "动词", value: 32 }] },
				{ type: "callout", tone: "类比", title: "图书馆", body: "Query 是你手里的主题词。" },
				{ type: "explorer", preset: "attention-weights" },
				{ type: "explorer", preset: "楞次定律" },
				{ type: "explorer", preset: "二次函数" },
			],
		});
		assert.deepEqual(
			spec.blocks.map((b) => b.type),
			["diagram", "bars", "callout", "explorer", "explorer", "explorer"],
		);
		assert.equal(spec.blocks[0]?.diagram, "graph LR\n  A[\"输入\"] --> B[\"输出\"]");
		assert.equal(spec.blocks[1]?.bars?.length, 2);
		assert.equal(spec.blocks[1]?.unit, "%");
		assert.equal(spec.blocks[2]?.tone, "analogy");
		assert.equal(spec.blocks[3]?.preset, "attention-weights");
		assert.equal(spec.blocks[3]?.max, 512);
		assert.equal(spec.blocks[4]?.preset, "flux-induction");
		assert.equal(spec.blocks[5]?.preset, "quadratic-parabola");
	});

	it("uses the real time, dimension and binary search controls regardless of model-supplied bounds", () => {
		for (const [preset, initial, expected] of [
			["flux-induction", 0.04, [0, 6.28, 0.04, 0.04]],
			["flux-induction", 1.03, [0, 6.28, 0.04, 1.04]],
			["flux-induction", 60, [0, 6.28, 0.04, 6.28]],
			["attention-weights", 0, [1, 512, 1, 1]],
			["attention-weights", 16.8, [1, 512, 1, 17]],
			["attention-weights", 1024, [1, 512, 1, 512]],
			["binary-search", 5, [0, 7, 1, 0]],
		] as const) {
			const spec = normalizeStudyUi({ blocks: [{ type: "explorer", preset, min: 9, max: 80, step: 5, initial }] });
			const block = spec.blocks[0]!;
			assert.deepEqual([block.min, block.max, block.step, block.initial], expected);
			assert.deepEqual(normalizeStudyUi(spec).blocks, spec.blocks);
		}
	});

	it("keeps the secant endpoint visible and all restored values on the same slider grid", () => {
		for (const [min, max, step, initial, expected] of [
			[0.1, 20, 0.05, 15, [0.1, 1.5, 0.05, 1.5]],
			[20, 20, 0, 0, [0.05, 1.5, 0.05, 0.05]],
			[1.49, 1.5, 0.05, 1.5, [1.49, 1.5, 0.01, 1.5]],
			[0.2, 1.4, 0.3, 0.65, [0.2, 1.4, 0.3, 0.8]],
			[0.1, 1.5, 0.25, 1.5, [0.1, 1.35, 0.25, 1.35]],
			[0.05, 0.051, 1e-15, Number.NaN, [0.05, 1.5, 0.05, 0.6]],
		] as const) {
			const spec = normalizeStudyUi({ blocks: [{ type: "explorer", preset: "secant-tangent", min, max, step, initial }] });
			const block = spec.blocks[0]!;
			assert.deepEqual([block.min, block.max, block.step, block.initial], expected);
			assert.deepEqual(normalizeStudyUi(spec).blocks, spec.blocks);
		}
	});

	it("matches the fixed parabola coefficient controls, including the constant-function boundary", () => {
		for (const [initial, expected] of [
			[undefined, 1], [Number.NaN, 1], [0, 0], [-0.05, 0], [0.05, 0.1], [-0.15, -0.1],
			[1.25, 1.3], [-2.9, -2.5], [Number.MAX_VALUE, 2.5],
		] as const) {
			const spec = normalizeStudyUi({
				blocks: [{ type: "explorer", preset: "quadratic-parabola", min: 7, max: 9, step: 0.25, initial }],
			});
			const block = spec.blocks[0]!;
			assert.deepEqual([block.min, block.max, block.step, block.initial], [-2.5, 2.5, 0.1, expected]);
			assert.deepEqual(normalizeStudyUi(spec).blocks, spec.blocks);
		}
	});

	it("enables binary-search only from the exact structured preset value", () => {
		assert.ok(STUDY_UI_EXPLORER_PRESETS.includes("binary-search"));
		const spec = normalizeStudyUi({
			title: "二分查找",
			blocks: [
				{ type: "explorer", preset: "binary-search", title: "查找目标 56", caption: "每次排除一半区间。" },
				{ type: "explorer", preset: "二分查找" },
				{ type: "explorer", preset: "binary search" },
				{ type: "explorer", title: "二分查找演示", caption: "binary-search 关键词不应触发预设" },
			],
		});
		assert.equal(spec.blocks[0]?.type, "explorer");
		assert.equal(spec.blocks[0]?.preset, "binary-search");
		assert.equal(spec.blocks[0]?.min, 0);
		assert.equal(spec.blocks[0]?.max, 7);
		assert.equal(spec.blocks[0]?.step, 1);
		assert.equal(spec.blocks[0]?.initial, 0);
		assert.equal(spec.blocks[0]?.caption, "每次排除一半区间。");
		// 反例：中文、空格别名以及标题/说明里的关键词都不能猜测启用该预设。
		assert.equal(spec.blocks[1]?.preset, "secant-tangent");
		assert.equal(spec.blocks[2]?.preset, "secant-tangent");
		assert.equal(spec.blocks[3]?.preset, "secant-tangent");
	});
});
