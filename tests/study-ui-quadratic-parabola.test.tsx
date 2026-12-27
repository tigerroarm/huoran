import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { ExplorerWidget } from "../components/artifacts/explorer-widget.tsx";
import {
	PARABOLA_A_MAX,
	PARABOLA_A_MIN,
	PARABOLA_A_STEP,
	PARABOLA_DEFAULT_A,
	PARABOLA_DEFAULT_H,
	PARABOLA_DEFAULT_K,
	PARABOLA_H_MAX,
	PARABOLA_H_MIN,
	PARABOLA_H_STEP,
	PARABOLA_K_MAX,
	PARABOLA_K_MIN,
	PARABOLA_K_STEP,
	QuadraticParabolaExplorer,
	analyzeQuadraticParabola,
	formatCleanNumber,
	normalizeParabolaA,
	normalizeParabolaH,
	normalizeParabolaK,
	normalizeZero,
} from "../components/artifacts/quadratic-parabola-explorer.tsx";
import type { StudyUiBlock } from "../src/core/index.ts";

interface MountedParabola {
	host: HTMLElement;
	render: (node: React.ReactNode) => Promise<void>;
	setSlider: (param: "a" | "h" | "k", value: number) => Promise<void>;
	clickReset: () => Promise<void>;
	slider: (param: "a" | "h" | "k") => HTMLInputElement;
	text: (testId: string) => string;
	fetchCalls: () => number;
	cleanup: () => Promise<void>;
}

async function mountParabola(): Promise<MountedParabola> {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	let fetchCalls = 0;
	const globals: Record<string, unknown> = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		SVGElement: dom.window.SVGElement,
		Event: dom.window.Event,
		MouseEvent: dom.window.MouseEvent,
		navigator: { maxTouchPoints: 0, userAgent: "fixture" },
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: () => {
			fetchCalls += 1;
			throw new Error("quadratic-parabola explorer must remain completely offline");
		},
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.getElementById("root")!);
	const host = dom.document.getElementById("root") as HTMLElement;
	const valueSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;

	const slider = (param: "a" | "h" | "k") => {
		const found = host.querySelector<HTMLInputElement>(`[data-testid="parabola-slider-${param}"]`);
		assert.ok(found, `missing slider ${param}`);
		return found;
	};

	return {
		host,
		render: async (node) => {
			await act(async () => {
				root.render(node);
			});
		},
		setSlider: async (param, value) => {
			const input = slider(param);
			await act(async () => {
				if (valueSetter) valueSetter.call(input, String(value));
				else input.value = String(value);
				input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
				input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
			});
		},
		clickReset: async () => {
			const btn = host.querySelector<HTMLButtonElement>('[data-testid="parabola-reset"]');
			assert.ok(btn, "missing reset button");
			await act(async () => {
				btn.click();
			});
		},
		slider,
		text: (testId) => {
			const found = host.querySelector(`[data-testid="${testId}"]`);
			assert.ok(found, `missing element ${testId}`);
			return found.textContent?.replace(/\s+/g, " ").trim() ?? "";
		},
		fetchCalls: () => fetchCalls,
		cleanup: async () => {
			await act(async () => root.unmount());
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		},
	};
}

describe("quadratic-parabola parameter normalization and math analysis", () => {
	it("normalizes a with fixed [-2.5, 2.5] step 0.1, explicit 0 preserved, midpoint toward +Infinity, and no -0", () => {
		assert.equal(PARABOLA_A_MIN, -2.5);
		assert.equal(PARABOLA_A_MAX, 2.5);
		assert.equal(PARABOLA_A_STEP, 0.1);
		assert.equal(PARABOLA_DEFAULT_A, 1);

		assert.equal(normalizeParabolaA(undefined), 1);
		assert.equal(normalizeParabolaA(Number.NaN), 1);
		assert.equal(normalizeParabolaA(Number.POSITIVE_INFINITY), 1);
		assert.equal(normalizeParabolaA(Number.NEGATIVE_INFINITY), 1);

		// 显式 initial = 0 必须保留，不能回退成默认 1；同时消除 -0。
		const zero = normalizeParabolaA(0);
		assert.equal(zero, 0);
		assert.equal(Object.is(zero, -0), false);
		const negZero = normalizeParabolaA(-0);
		assert.equal(negZero, 0);
		assert.equal(Object.is(negZero, -0), false);

		// 越界夹断。
		assert.equal(normalizeParabolaA(-99), -2.5);
		assert.equal(normalizeParabolaA(99), 2.5);

		// 非中点取最近格点。
		assert.equal(normalizeParabolaA(0.14), 0.1);
		assert.equal(normalizeParabolaA(0.16), 0.2);
		assert.equal(normalizeParabolaA(-0.14), -0.1);
		assert.equal(normalizeParabolaA(-0.16), -0.2);

		// 遍历 [-2.5, 2.5] 全部 50 个步长正中点，验证与 HTML range 一致向数值较大侧取整且永不出现 -0。
		for (let i = -25; i < 25; i++) {
			const midpoint = Number(((i + 0.5) / 10).toFixed(2));
			const expected = normalizeZero(Number(((i + 1) / 10).toFixed(1)));
			const actual = normalizeParabolaA(midpoint);
			assert.equal(actual, expected, `midpoint ${midpoint} should snap to ${expected}, got ${actual}`);
			assert.equal(Object.is(actual, -0), false, `midpoint ${midpoint} must not produce -0`);
		}
	});

	it("normalizes h [-3, 3] and k [-4, 4] with 0.25 step and defaults 0.5 / -1.5", () => {
		assert.equal(PARABOLA_H_MIN, -3);
		assert.equal(PARABOLA_H_MAX, 3);
		assert.equal(PARABOLA_H_STEP, 0.25);
		assert.equal(PARABOLA_DEFAULT_H, 0.5);

		assert.equal(PARABOLA_K_MIN, -4);
		assert.equal(PARABOLA_K_MAX, 4);
		assert.equal(PARABOLA_K_STEP, 0.25);
		assert.equal(PARABOLA_DEFAULT_K, -1.5);

		assert.equal(normalizeParabolaH(undefined), 0.5);
		assert.equal(normalizeParabolaH(0.125), 0.25);
		assert.equal(normalizeParabolaH(-0.125), 0);
		assert.equal(Object.is(normalizeParabolaH(-0.125), -0), false);
		assert.equal(normalizeParabolaH(-10), -3);
		assert.equal(normalizeParabolaH(10), 3);

		assert.equal(normalizeParabolaK(undefined), -1.5);
		assert.equal(normalizeParabolaK(-0.125), 0);
		assert.equal(Object.is(normalizeParabolaK(-0.125), -0), false);
		assert.equal(normalizeParabolaK(-10), -4);
		assert.equal(normalizeParabolaK(10), 4);
		assert.equal(formatCleanNumber(-0.0001, 2), "0");
	});

	it("handles a = 0 degenerate constant functions, exact/approximate roots, double root, and out-of-viewport roots", () => {
		// a = 0, k = 0：水平常值函数 y = 0，无唯一顶点/对称轴，所有实数都是根。
		const zeroConst = analyzeQuadraticParabola(0, 0.25, 0);
		assert.equal(zeroConst.isConstant, true);
		assert.equal(zeroConst.formula, "f(x) = 0");
		assert.equal(zeroConst.vertex, null);
		assert.equal(zeroConst.axisOfSymmetry, null);
		assert.equal(zeroConst.rootKind, "all-reals");
		assert.equal(zeroConst.roots.length, 0);
		assert.equal(zeroConst.rootsSummary, "所有实数都是根");

		// a = 0, k = 0.75：水平常值函数 y = 0.75，无唯一顶点/对称轴，无实根。
		const nonZeroConst = analyzeQuadraticParabola(0, 0.25, 0.75);
		assert.equal(nonZeroConst.isConstant, true);
		assert.equal(nonZeroConst.formula, "f(x) = 0.75");
		assert.equal(nonZeroConst.vertex, null);
		assert.equal(nonZeroConst.axisOfSymmetry, null);
		assert.equal(nonZeroConst.rootKind, "none");
		assert.equal(nonZeroConst.roots.length, 0);
		assert.equal(nonZeroConst.rootsSummary, "无实根");

		// 重根精确读数：a = -0.1, h = 0.25, k = 0，保持完整 0.25 精度而非误舍入为 0.3。
		const doubleRoot = analyzeQuadraticParabola(-0.1, 0.25, 0);
		assert.equal(doubleRoot.formula, "f(x) = -0.1(x − 0.25)²");
		assert.deepEqual(doubleRoot.vertex, { x: 0.25, y: 0 });
		assert.equal(doubleRoot.rootKind, "double");
		assert.equal(doubleRoot.roots.length, 1);
		assert.equal(doubleRoot.rootsApproximate, false);
		assert.equal(doubleRoot.rootsSummary, "1 个重根：x = 0.25");

		// 精确两根不标约等于。
		const exactTwo = analyzeQuadraticParabola(1, 0.5, -2.25);
		assert.equal(exactTwo.formula, "f(x) = (x − 0.5)² − 2.25");
		assert.equal(exactTwo.rootsApproximate, false);
		assert.equal(exactTwo.rootsSummary, "2 个实根：x = -1, 2");

		// 无限循环小数根（sqrt(25/9) = 5/3）和无理根都必须明确标明约等于 ≈。
		const repeatingRational = analyzeQuadraticParabola(0.9, 0, -2.5);
		assert.equal(repeatingRational.rootsApproximate, true);
		assert.equal(repeatingRational.rootsSummary, "2 个实根：x ≈ -1.67, 1.67");

		const irrationalTwo = analyzeQuadraticParabola(-0.1, 0.25, 0.75);
		assert.equal(irrationalTwo.formula, "f(x) = -0.1(x − 0.25)² + 0.75");
		assert.equal(irrationalTwo.rootsApproximate, true);
		assert.equal(irrationalTwo.rootsSummary, "2 个实根：x ≈ -2.49, 2.99");

		// 接近 0 的负近似根（r1 ≈ -0.00378）四舍五入后不得显示为 -0 或 -0.00。
		const nearZeroNeg = analyzeQuadraticParabola(-2.2, 0.75, 1.25);
		assert.equal(nearZeroNeg.rootsApproximate, true);
		assert.equal(nearZeroNeg.roots[0]?.text, "0.00");
		assert.doesNotMatch(nearZeroNeg.rootsSummary, /-0(?:\.0+)?\b/);

		// 超视窗单根与双根提示。
		const oneOut = analyzeQuadraticParabola(0.1, 3, -4);
		assert.equal(oneOut.outOfViewRoots.length, 1);
		assert.equal(oneOut.outOfViewRoots[0]?.side, "right");
		assert.match(oneOut.outOfViewNote ?? "", /右根.*9\.32.*超出图窗/);

		const bothOut = analyzeQuadraticParabola(0.1, 0, -4);
		assert.equal(bothOut.outOfViewRoots.length, 2);
		assert.match(bothOut.outOfViewNote ?? "", /两个实根.*-6\.32.*6\.32.*均超出图窗/);
	});

	it("guarantees zero negative-zero strings and structural invariants across the entire parameter grid", () => {
		const negZeroPattern = /(?:^|[^\d])-0(?:\.0+)?(?![\d.])/;
		for (let ia = -25; ia <= 25; ia++) {
			const a = Number((ia / 10).toFixed(1));
			for (let ih = -12; ih <= 12; ih++) {
				const h = ih / 4;
				for (let ik = -16; ik <= 16; ik++) {
					const k = ik / 4;
					const res = analyzeQuadraticParabola(a, h, k);
					const joined = [res.formula, res.rootsSummary, res.shapeSummary, res.outOfViewNote ?? ""].join(" | ");
					assert.equal(negZeroPattern.test(joined), false, `unexpected -0 in (${a}, ${h}, ${k}): ${joined}`);
					assert.equal(/NaN|Infinity/.test(joined), false, `unexpected NaN/Infinity in (${a}, ${h}, ${k})`);
					if (a === 0) {
						assert.equal(res.vertex, null);
						assert.equal(res.axisOfSymmetry, null);
						assert.equal(res.roots.length, 0);
					}
				}
			}
		}
	});
});

describe("quadratic-parabola explorer SSR and real DOM interactions", () => {
	it("dispatches preset 'quadratic-parabola' from ExplorerWidget with formula captions and preserves legacy presets", () => {
		const block: StudyUiBlock = {
			type: "explorer",
			preset: "quadratic-parabola",
			initial: 0,
			caption: String.raw`当 $a = 0$ 时，$f(x) = k$ 退化为常值函数。`,
		};
		const html = renderToStaticMarkup(<ExplorerWidget block={block} />);
		assert.match(html, /data-testid="explorer-widget"/);
		assert.match(html, /data-preset="quadratic-parabola"/);
		assert.match(html, /f\(x\) = -1\.5/);
		assert.match(html, /无唯一顶点与对称轴/);
		assert.match(html, /class="katex"/);

		const plainHtml = renderToStaticMarkup(<QuadraticParabolaExplorer block={{ type: "explorer", caption: "纯文本说明" }} />);
		assert.match(plainHtml, /data-preset="quadratic-parabola"/);
		assert.match(plainHtml, /纯文本说明/);

		// 既有其它预设保持不变。
		const secantHtml = renderToStaticMarkup(<ExplorerWidget block={{ type: "explorer", preset: "secant-tangent" }} />);
		assert.match(secantHtml, /data-preset="secant-tangent"/);
	});

	it("preserves explicit initial = 0, restores passed initial on reset, and syncs prop updates offline", async () => {
		const mounted = await mountParabola();
		try {
			await mounted.render(<QuadraticParabolaExplorer block={{ type: "explorer", preset: "quadratic-parabola", initial: 0 }} />);

			assert.equal(mounted.slider("a").value, "0");
			assert.equal(mounted.slider("h").value, "0.5");
			assert.equal(mounted.slider("k").value, "-1.5");
			assert.equal(mounted.text("parabola-formula"), "f(x) = -1.5");
			assert.equal(mounted.text("parabola-vertex-readout"), "无唯一顶点与对称轴");
			assert.equal(mounted.text("parabola-roots-readout"), "无实根");
			assert.equal(mounted.host.querySelector('[data-testid="parabola-vertex-point"]'), null);
			assert.equal(mounted.host.querySelector('[data-testid="parabola-axis-line"]'), null);
			assert.equal(mounted.host.querySelectorAll('[data-testid="parabola-root-point"]').length, 0);

			// 拖动所有参数后再点击重置，应回到传入的 initial = 0，而不是硬编码 1。
			await mounted.setSlider("a", -1.4);
			await mounted.setSlider("h", -2.25);
			await mounted.setSlider("k", 2.75);
			assert.equal(mounted.text("parabola-value-a"), "-1.4");
			assert.equal(mounted.text("parabola-value-h"), "-2.25");
			assert.equal(mounted.text("parabola-value-k"), "2.75");

			await mounted.clickReset();
			assert.equal(mounted.slider("a").value, "0");
			assert.equal(mounted.slider("h").value, "0.5");
			assert.equal(mounted.slider("k").value, "-1.5");
			assert.equal(mounted.text("parabola-formula"), "f(x) = -1.5");

			// 传入中点值 -1.25 按 HTML range 向数值较大值取整为 -1.2，且重置恢复到 -1.2。
			await mounted.render(<QuadraticParabolaExplorer block={{ type: "explorer", preset: "quadratic-parabola", initial: -1.25 }} />);
			assert.equal(mounted.slider("a").value, "-1.2");
			assert.equal(mounted.text("parabola-value-a"), "-1.2");
			await mounted.setSlider("a", 2.0);
			await mounted.setSlider("h", 1.25);
			await mounted.setSlider("k", 0.75);
			await mounted.clickReset();
			assert.equal(mounted.slider("a").value, "-1.2");
			assert.equal(mounted.slider("h").value, "0.5");
			assert.equal(mounted.slider("k").value, "-1.5");

			assert.equal(mounted.fetchCalls(), 0);
		} finally {
			await mounted.cleanup();
		}
	});

	it("keeps formula, labels, SVG markers, roots, out-of-view notices, and mobile 44px touch targets consistent", async () => {
		const mounted = await mountParabola();
		try {
			await mounted.render(<QuadraticParabolaExplorer block={{ type: "explorer", preset: "quadratic-parabola" }} />);

			// 1. 默认态：a = 1, h = 0.5, k = -1.5（近似两根）
			assert.equal(mounted.text("parabola-formula"), "f(x) = (x − 0.5)² − 1.5");
			assert.equal(mounted.text("parabola-vertex-readout"), "(0.5, -1.5)");
			assert.equal(mounted.text("parabola-roots-readout"), "2 个实根：x ≈ -0.72, 1.72");
			assert.equal(mounted.host.querySelectorAll('[data-testid="parabola-root-point"]').length, 2);
			assert.ok(mounted.host.querySelector('[data-testid="parabola-vertex-point"]'));
			assert.ok(mounted.host.querySelector('[data-testid="parabola-axis-line"]'));

			// 2. a = 0, h = 0.25, k = 0：退化为 y = 0，全实数均为根，无虚假顶点/单一轴/散根
			await mounted.setSlider("a", 0);
			await mounted.setSlider("h", 0.25);
			await mounted.setSlider("k", 0);
			assert.equal(mounted.text("parabola-formula"), "f(x) = 0");
			assert.equal(mounted.text("parabola-vertex-readout"), "无唯一顶点与对称轴");
			assert.equal(mounted.text("parabola-roots-readout"), "所有实数都是根");
			assert.equal(mounted.host.querySelector('[data-testid="parabola-vertex-point"]'), null);
			assert.equal(mounted.host.querySelector('[data-testid="parabola-axis-line"]'), null);
			assert.equal(mounted.host.querySelectorAll('[data-testid="parabola-root-point"]').length, 0);
			assert.ok(mounted.host.querySelector('[data-testid="parabola-all-roots-line"]'));

			// 3. a = 0, h = 0.25, k = 0.75：非零常值函数，无实根且不视为错误（无 stuck/error 类）
			await mounted.setSlider("k", 0.75);
			assert.equal(mounted.text("parabola-formula"), "f(x) = 0.75");
			assert.equal(mounted.text("parabola-value-h"), "0.25");
			assert.equal(mounted.text("parabola-value-k"), "0.75");
			assert.equal(mounted.text("parabola-roots-readout"), "无实根");
			const constantRootsEl = mounted.host.querySelector('[data-testid="parabola-roots-readout"]')!;
			assert.doesNotMatch(constantRootsEl.className, /semantic-stuck|lh-error|destructive/);
			assert.equal(mounted.host.querySelector('[data-testid="parabola-vertex-point"]'), null);
			assert.equal(mounted.host.querySelector('[data-testid="parabola-axis-line"]'), null);

			// 4. a = -0.1, h = 0.25, k = 0.75：公式、滑块、顶点与近似两根完全一致
			await mounted.setSlider("a", -0.1);
			assert.equal(mounted.text("parabola-formula"), "f(x) = -0.1(x − 0.25)² + 0.75");
			assert.equal(mounted.text("parabola-vertex-readout"), "(0.25, 0.75)");
			assert.equal(mounted.text("parabola-roots-readout"), "2 个实根：x ≈ -2.49, 2.99");
			assert.equal(mounted.host.querySelectorAll('[data-testid="parabola-root-point"]').length, 2);

			// 5. 重根：a = -0.1, h = 0.25, k = 0，精确重根且仅 1 个根标记，不叠加两点
			await mounted.setSlider("k", 0);
			assert.equal(mounted.text("parabola-formula"), "f(x) = -0.1(x − 0.25)²");
			assert.equal(mounted.text("parabola-roots-readout"), "1 个重根：x = 0.25");
			assert.equal(mounted.host.querySelectorAll('[data-testid="parabola-root-point"]').length, 1);

			// 6. 抛物线无实根：a = 1, h = 0.5, k = 1，中性展示不标红/橙错态
			await mounted.setSlider("a", 1);
			await mounted.setSlider("h", 0.5);
			await mounted.setSlider("k", 1);
			assert.equal(mounted.text("parabola-roots-readout"), "无实根");
			assert.equal(mounted.host.querySelectorAll('[data-testid="parabola-root-point"]').length, 0);
			assert.doesNotMatch(
				mounted.host.querySelector('[data-testid="parabola-roots-readout"]')!.className,
				/semantic-stuck|lh-error|destructive/,
			);

			// 7. 单侧超视窗根：a = 0.1, h = 3, k = -4 -> 仅左根在 [-5, 5] 内，右根 9.32 有边缘提示与说明
			await mounted.setSlider("a", 0.1);
			await mounted.setSlider("h", 3);
			await mounted.setSlider("k", -4);
			assert.equal(mounted.host.querySelectorAll('[data-testid="parabola-root-point"]').length, 1);
			assert.equal(mounted.host.querySelector('[data-testid="parabola-out-of-view-left"]'), null);
			assert.match(mounted.text("parabola-out-of-view-right"), /9\.32/);
			assert.match(mounted.text("parabola-notice"), /右根.*9\.32/);

			// 8. 双侧超视窗根：a = 0.1, h = 0, k = -4 -> 两根均超视窗
			await mounted.setSlider("h", 0);
			assert.equal(mounted.host.querySelectorAll('[data-testid="parabola-root-point"]').length, 0);
			assert.match(mounted.text("parabola-out-of-view-left"), /-6\.32/);
			assert.match(mounted.text("parabola-out-of-view-right"), /6\.32/);
			assert.match(mounted.text("parabola-notice"), /两个实根.*均超出图窗/);

			// 9. 视窗边界精确根：a = 1, h = 3, k = -4 -> x = 1, 5，且圆点不被 clipPath 裁切
			await mounted.setSlider("a", 1);
			await mounted.setSlider("h", 3);
			await mounted.setSlider("k", -4);
			assert.equal(mounted.text("parabola-roots-readout"), "2 个实根：x = 1, 5");
			const boundaryRoots = [...mounted.host.querySelectorAll('[data-testid="parabola-root-point"]')];
			assert.equal(boundaryRoots.length, 2);
			for (const dot of boundaryRoots) {
				assert.equal(dot.closest("[clip-path]"), null, "边界实根圆点不得被 plot clipPath 裁切");
			}

			// 10. 控件规格、键盘/辅助属性与移动端 44px（min-h-11）触控目标
			assert.equal(mounted.slider("a").getAttribute("min"), "-2.5");
			assert.equal(mounted.slider("a").getAttribute("max"), "2.5");
			assert.equal(mounted.slider("a").getAttribute("step"), "0.1");
			assert.equal(mounted.slider("h").getAttribute("min"), "-3");
			assert.equal(mounted.slider("h").getAttribute("max"), "3");
			assert.equal(mounted.slider("h").getAttribute("step"), "0.25");
			assert.equal(mounted.slider("k").getAttribute("min"), "-4");
			assert.equal(mounted.slider("k").getAttribute("max"), "4");
			assert.equal(mounted.slider("k").getAttribute("step"), "0.25");

			for (const param of ["a", "h", "k"] as const) {
				const input = mounted.slider(param);
				assert.match(input.className, /\bmin-h-11\b/);
				assert.ok(input.getAttribute("aria-label"), `slider ${param} needs aria-label`);
				assert.ok(input.getAttribute("aria-valuetext"), `slider ${param} needs aria-valuetext`);
				const label = mounted.host.querySelector(`label[for="${input.id}"]`);
				assert.ok(label, `slider ${param} must bind to a visible label`);
			}

			const resetBtn = mounted.host.querySelector<HTMLButtonElement>('[data-testid="parabola-reset"]')!;
			assert.equal(resetBtn.getAttribute("type"), "button");
			assert.match(resetBtn.className, /\bmin-h-11\b/);

			assert.equal(mounted.fetchCalls(), 0);
		} finally {
			await mounted.cleanup();
		}
	});

	it("keeps narrow-container readability with HTML 12px axes, sparse symmetric ticks, short V/y=k badges, and live summary", async () => {
		const mounted = await mountParabola();
		try {
			await mounted.render(<QuadraticParabolaExplorer block={{ type: "explorer", preset: "quadratic-parabola" }} />);
			await mounted.setSlider("a", -0.1);
			await mounted.setSlider("h", 0.25);
			await mounted.setSlider("k", 0.75);

			// 反例约束：SVG 内不得残留随 viewBox 缩小的 <text>，确保 320px 对话（194px 图框）下无 3px 不可读字。
			const svg = mounted.host.querySelector<SVGSVGElement>('[data-testid="parabola-svg"]');
			assert.ok(svg, "missing parabola-svg");
			assert.equal(svg.querySelectorAll("text").length, 0, "二次函数图刻度与标注必须由 HTML text-xs 承载，不得使用 SVG <text>");

			const card = mounted.host.querySelector<HTMLElement>('[data-testid="parabola-chart-card"]');
			assert.ok(card?.className.split(/\s+/).includes("@container"), "二次函数图框必须按容器宽度响应式切换");
			assert.equal(mounted.host.querySelector('[data-testid="parabola-axis-header"]')?.textContent?.trim(), "yx");

			// 横纵刻度：窄容器隐藏 ±2 仅留对称关键刻度 -4 / 0 / 4，桌面（@sm）显示全部 5 刻度。
			for (const testId of ["parabola-y-ticks", "parabola-x-ticks"]) {
				const ticks = [...mounted.host.querySelectorAll<HTMLElement>(`[data-testid="${testId}"] > span`)];
				assert.deepEqual(ticks.map((el) => el.textContent?.trim()), ["-4", "-2", "0", "2", "4"]);
				for (const el of ticks) {
					const label = el.textContent?.trim();
					const tokens = el.className.split(/\s+/);
					if (label === "-2" || label === "2") {
						assert.ok(tokens.includes("hidden") && tokens.includes("@sm:inline"), `${testId} 窄容器应隐藏中间刻度 ${label}`);
					} else {
						assert.equal(tokens.includes("hidden"), false, `${testId} 关键刻度 ${label} 在窄容器应保持可见`);
					}
				}
			}

			// 顶点短标识 V（窄容器）+ 完整坐标（桌面），配图下实时同步读数条。
			const vertexLabel = mounted.host.querySelector<HTMLElement>('[data-testid="parabola-vertex-label"]');
			assert.ok(vertexLabel, "missing parabola-vertex-label");
			assert.equal(vertexLabel.querySelector(".\\@sm\\:hidden")?.textContent?.trim(), "V");
			assert.equal(vertexLabel.querySelector(".hidden")?.textContent?.trim(), "(0.25, 0.75)");

			const summary = mounted.host.querySelector<HTMLElement>('[data-testid="parabola-plot-summary"]');
			assert.ok(summary, "missing parabola-plot-summary");
			assert.ok(summary.className.split(/\s+/).includes("@sm:hidden"), "图下同步条仅在窄容器展示，保持桌面显示");
			assert.match(summary.textContent ?? "", /顶点 V\(0\.25, 0\.75\)/);
			assert.match(summary.textContent ?? "", /对称轴 x = 0\.25/);
			assert.match(summary.textContent ?? "", /交点 x ≈ -2\.49, 2\.99/);

			// 靠近顶部边缘（k = 4, a = -0.1）：顶点标注向抛物线内侧（下方）翻转防止裁顶，且超视窗双根落在可换行 12px 栏中不互撞。
			await mounted.setSlider("k", 4);
			assert.ok(vertexLabel.className.split(/\s+/).includes("mt-1.5"), "开口向下且顶点靠近上边缘时标注应翻转到点下方防裁切");
			assert.equal(vertexLabel.className.split(/\s+/).includes("-translate-y-full"), false);
			const outBar = mounted.host.querySelector<HTMLElement>('[data-testid="parabola-out-of-view-bar"]');
			assert.ok(outBar, "missing parabola-out-of-view-bar");
			assert.ok(outBar.className.split(/\s+/).includes("flex-wrap"), "双侧超视窗实根条须支持换行防 320px 重叠");
			assert.match(mounted.text("parabola-out-of-view-left"), /-6\.07/);
			assert.match(mounted.text("parabola-out-of-view-right"), /6\.57/);

			// a = 0 常值函数：图内窄容器显示短 y = 0，桌面显示完整语义，图下同步条实时切换且不残留虚假顶点 V。
			await mounted.setSlider("a", 0);
			await mounted.setSlider("k", 0);
			assert.equal(mounted.host.querySelector('[data-testid="parabola-vertex-label"]'), null);
			const constLabel = mounted.host.querySelector<HTMLElement>('[data-testid="parabola-constant-label"]');
			assert.ok(constLabel, "missing parabola-constant-label");
			assert.equal(constLabel.querySelector(".\\@sm\\:hidden")?.textContent?.trim(), "y = 0");
			assert.match(constLabel.querySelector(".hidden")?.textContent ?? "", /整条直线与 x 轴重合/);
			assert.match(summary.textContent ?? "", /y = 0（整条直线与 x 轴重合）/);

			assert.equal(mounted.fetchCalls(), 0);
		} finally {
			await mounted.cleanup();
		}
	});
});
