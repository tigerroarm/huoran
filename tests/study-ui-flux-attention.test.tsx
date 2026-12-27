import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { parseHTML } from "linkedom";
import { ExplorerWidget } from "../components/artifacts/explorer-widget.tsx";
import {
	ATTENTION_VARIANCE_ANSWER,
	ATTENTION_VARIANCE_GUESS_OPTIONS,
	computeAttentionVarianceDistribution,
	getAttentionVarianceGuessFeedback,
} from "../components/artifacts/attention-variance-experiment.tsx";
import { StudyUiCard } from "../components/artifacts/study-ui-card.tsx";
import {
	ATTN_DK_DEFAULT,
	ATTN_DK_MAX,
	ATTN_DK_MIN,
	ATTN_DK_PRESETS,
	ATTN_TOKENS,
	FLUX_OMEGA_OPTIONS,
	FLUX_TIME_DEFAULT,
	FLUX_TIME_MAX,
	FLUX_TIME_MIN,
	FLUX_TIME_STEP,
	advanceFluxTime,
	computeAttentionWeightsState,
	computeFluxInductionState,
	computeLogSoftmax,
	formatAttentionEntropy,
	formatAttentionPercent,
	formatSignedPhysicalValue,
	normalizeAttentionDk,
	normalizeFluxTime,
} from "../components/artifacts/flux-attention-math.ts";
import type { ArtifactPartProps, StudyUiBlock } from "../src/core/index.ts";

interface MountedExplorer {
	host: HTMLElement;
	render: (node: React.ReactNode) => Promise<void>;
	click: (testId: string) => Promise<void>;
	setRange: (value: number) => Promise<void>;
	text: (testId: string) => string;
	button: (testId: string) => HTMLButtonElement;
	slider: () => HTMLInputElement;
	flushRaf: (timestampMs: number) => Promise<void>;
	rafCount: () => number;
	fetchCalls: () => number;
	cleanup: () => Promise<void>;
}

async function mountExplorer(options?: { reducedMotion?: boolean }): Promise<MountedExplorer> {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	let fetchCalls = 0;
	let rafSeq = 0;
	const rafCallbacks = new Map<number, (ts: number) => void>();

	const reducedMotion = Boolean(options?.reducedMotion);
	Object.defineProperty(dom.window, "matchMedia", {
		configurable: true,
		value: (query: string) => ({
			matches: query === "(prefers-reduced-motion: reduce)" ? reducedMotion : false,
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
			addEventListener: () => {},
			removeEventListener: () => {},
			dispatchEvent: () => false,
		}),
	});

	const requestAnimationFrame = (cb: (ts: number) => void) => {
		rafSeq += 1;
		rafCallbacks.set(rafSeq, cb);
		return rafSeq;
	};
	const cancelAnimationFrame = (id: number) => {
		rafCallbacks.delete(id);
	};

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
		requestAnimationFrame,
		cancelAnimationFrame,
		navigator: { maxTouchPoints: 0, userAgent: "fixture" },
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: () => {
			fetchCalls += 1;
			throw new Error("explorer must stay offline");
		},
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.getElementById("root")!);
	const host = dom.document.getElementById("root") as HTMLElement;

	const button = (testId: string) => {
		const found = host.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
		assert.ok(found, `missing button ${testId}`);
		return found;
	};
	const slider = () => {
		const found = host.querySelector<HTMLInputElement>('[data-testid="explorer-slider"]');
		assert.ok(found, "missing range slider");
		return found;
	};
	const valueSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;

	return {
		host,
		render: async (node) => {
			await act(async () => {
				root.render(node);
			});
		},
		click: async (testId) => {
			await act(async () => {
				button(testId).click();
			});
		},
		setRange: async (value) => {
			const input = slider();
			await act(async () => {
				if (valueSetter) valueSetter.call(input, String(value));
				else input.value = String(value);
				input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
				input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
			});
		},
		text: (testId) => {
			const found = host.querySelector(`[data-testid="${testId}"]`);
			assert.ok(found, `missing element ${testId}`);
			return found.textContent?.replace(/\s+/g, " ").trim() ?? "";
		},
		button,
		slider,
		flushRaf: async (timestampMs) => {
			const queued = [...rafCallbacks.entries()];
			rafCallbacks.clear();
			await act(async () => {
				for (const [, cb] of queued) cb(timestampMs);
			});
		},
		rafCount: () => rafCallbacks.size,
		fetchCalls: () => fetchCalls,
		cleanup: async () => {
			rafCallbacks.clear();
			await act(async () => root.unmount());
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		},
	};
}

describe("flux-induction pure physics and numerical boundaries", () => {
	it("normalizes time to fixed [0, 6.28] s with 0.04 s step and 1.04 s default", () => {
		assert.equal(normalizeFluxTime(undefined), FLUX_TIME_DEFAULT);
		assert.equal(normalizeFluxTime(Number.NaN), FLUX_TIME_DEFAULT);
		assert.equal(normalizeFluxTime(Number.POSITIVE_INFINITY), FLUX_TIME_DEFAULT);
		assert.equal(normalizeFluxTime(-2), FLUX_TIME_MIN);
		assert.equal(normalizeFluxTime(-0), 0);
		assert.equal(Object.is(normalizeFluxTime(-0), -0), false);
		assert.equal(normalizeFluxTime(0.04), 0.04);
		assert.equal(normalizeFluxTime(1.03), 1.04);
		assert.equal(normalizeFluxTime(99), FLUX_TIME_MAX);
	});

	it("handles t = 0, 0.04, 2.00, 4.00, and 6.28 s without zero contradictions, negative zero, or Φ < 0 errors", () => {
		// t = 0.00 s：唯一在网格上的精确极值零点，不得出现 -0.000。
		const atZero = computeFluxInductionState(0, 1);
		assert.equal(atZero.isZero, true);
		assert.equal(atZero.regime, "exact-zero");
		assert.equal(atZero.fluxText, "+1.000 Wb");
		assert.equal(atZero.dFluxText, "0.000 Wb/s");
		assert.equal(atZero.emfText, "0.000 V");
		assert.doesNotMatch(`${atZero.dFluxText} ${atZero.emfText}`, /-0\.0/);

		// t = 0.04 s（ω = 1）：E ≈ +0.040 V，绝不能同时显示 0.04 又宣称电动势为 0。
		const at004 = computeFluxInductionState(0.04, 1);
		assert.equal(at004.isZero, false);
		assert.equal(at004.isNearZero, true);
		assert.equal(at004.regime, "near-zero-pos-emf");
		assert.equal(at004.dFluxText, "-0.040 Wb/s");
		assert.equal(at004.emfText, "+0.040 V");
		assert.match(at004.directionSummary, /接近磁通极值但不为零/);
		assert.match(at004.directionSummary, /\+n̂/);
		assert.doesNotMatch(at004.directionSummary, /感应电动势为\s*0|E\s*=\s*0/);

		// t = 6.28 s（ω = 1）：6.28 < 2π，E ≈ -0.00319 V，不得显示 -0.00 或判定为 0。
		const at628w1 = computeFluxInductionState(6.28, 1);
		assert.equal(at628w1.isZero, false);
		assert.equal(at628w1.isNearZero, true);
		assert.equal(at628w1.regime, "near-zero-neg-emf");
		assert.equal(at628w1.dFluxText, "+0.003 Wb/s");
		assert.equal(at628w1.emfText, "-0.003 V");
		assert.doesNotMatch(`${at628w1.fluxText} ${at628w1.dFluxText} ${at628w1.emfText}`, /-0\.0+ /);
		assert.match(at628w1.directionSummary, /接近磁通极值但不为零/);
		assert.match(at628w1.directionSummary, /−n̂/);

		// t = 6.28 s（ω = 2）：E = 2 sin(12.56) ≈ -0.013 V。
		const at628w2 = computeFluxInductionState(6.28, 2);
		assert.equal(at628w2.isZero, false);
		assert.equal(at628w2.dFluxText, "+0.013 Wb/s");
		assert.equal(at628w2.emfText, "-0.013 V");

		// t = 2.00 s（ω = 1）：Φ < 0 且 dΦ/dt < 0 => |Φ| 增大，E > 0，感应磁场沿 +n̂（与外场反向，不可误称“与原场同向”）。
		const at2 = computeFluxInductionState(2, 1);
		assert.ok(at2.flux < 0 && at2.dFluxDt < 0 && at2.emf > 0);
		assert.match(at2.emfDirectionText, /\+n̂/);
		assert.match(at2.directionSummary, /Φ < 0/);
		assert.match(at2.directionSummary, /与外磁场实际反向/);
		assert.doesNotMatch(at2.directionSummary, /感应磁场与原磁场同向/);

		// t = 4.00 s（ω = 1）：Φ < 0 且 dΦ/dt > 0 => |Φ| 减小，E < 0，感应磁场沿 −n̂（与外场同向，不可误称“与原场反向”）。
		const at4 = computeFluxInductionState(4, 1);
		assert.ok(at4.flux < 0 && at4.dFluxDt > 0 && at4.emf < 0);
		assert.match(at4.emfDirectionText, /−n̂/);
		assert.match(at4.directionSummary, /Φ < 0/);
		assert.match(at4.directionSummary, /与外磁场同沿 −n̂/);
		assert.doesNotMatch(at4.directionSummary, /感应磁场与原磁场反向/);
	});

	it("never emits negative zero or sign/zero contradictions across all 0.04 s stops and both ω presets", () => {
		for (const omega of FLUX_OMEGA_OPTIONS) {
			for (let stepIdx = 0; stepIdx <= Math.round(FLUX_TIME_MAX / FLUX_TIME_STEP); stepIdx += 1) {
				const t = Number((stepIdx * FLUX_TIME_STEP).toFixed(2));
				const s = computeFluxInductionState(t, omega);
				assert.ok(Math.abs(s.emf + s.dFluxDt) < 1e-12, "E must equal -dΦ/dt");
				for (const text of [s.fluxText, s.dFluxText, s.emfText]) {
					assert.doesNotMatch(text, /^-0\.0+\s/, `negative zero found at t=${t}, ω=${omega}: ${text}`);
				}
				if (t > 0) {
					assert.equal(s.isZero, false, `non-zero t=${t} cannot be an exact multiple of π`);
					assert.notEqual(s.emfText, "0.000 V");
					assert.notEqual(s.dFluxText, "0.000 Wb/s");
				}
			}
		}
		// 极小非零值格式化保留符号并标明接近零但不为零。
		assert.equal(formatSignedPhysicalValue(-0, "V", 3), "0.000 V");
		assert.equal(formatSignedPhysicalValue(-0.0003, "V", 3), "-0.0003 V");
		assert.equal(formatSignedPhysicalValue(0.00001, "V", 3), "+<0.0001 V");
		assert.equal(formatSignedPhysicalValue(-0.00001, "V", 3), "-<0.0001 V");
	});

	it("advances playback strictly by real elapsed time without multiplying by ω", () => {
		assert.equal(advanceFluxTime(1.0, 0.05), 1.05);
		assert.equal(advanceFluxTime(6.25, 0.05), 0.02);
		// 切后台超长帧间隔被安全限幅，防止时间跳变。
		assert.equal(advanceFluxTime(1.0, 2.5), 1.1);
	});
});

describe("attention-weights pure math and numerical boundaries", () => {
	it("normalizes d_k to fixed [1, 512] step 1 with default 64", () => {
		assert.equal(normalizeAttentionDk(undefined), ATTN_DK_DEFAULT);
		assert.equal(normalizeAttentionDk(Number.NaN), ATTN_DK_DEFAULT);
		assert.equal(normalizeAttentionDk(0), ATTN_DK_MIN);
		assert.equal(normalizeAttentionDk(-10), ATTN_DK_MIN);
		assert.equal(normalizeAttentionDk(63.6), 64);
		assert.equal(normalizeAttentionDk(999), ATTN_DK_MAX);
	});

	it("keeps scaled synthetic weights invariant across d_k while removing the 3% bar floor and bounding extreme readouts", () => {
		const baseline = computeAttentionWeightsState(1, true);
		assert.deepEqual(baseline.rows.map((r) => r.token), [...ATTN_TOKENS]);
		for (const dk of ATTN_DK_PRESETS) {
			const scaled = computeAttentionWeightsState(dk, true);
			for (let i = 0; i < ATTN_TOKENS.length; i += 1) {
				assert.ok(
					Math.abs(scaled.rows[i]!.weight - baseline.rows[i]!.weight) < 1e-12,
					`scaled weight must stay invariant at d_k=${dk}`,
				);
			}
			assert.equal(scaled.entropyLabel, "1.33 nat");
			assert.equal(scaled.concentrationLabel, "分布较分散");
		}

		// 不缩放且 d_k = 512：比例条无 3% 人工下限，极端非零/非一值必须使用界限读数，熵带 nat 单位且不显示 0.00。
		const extreme = computeAttentionWeightsState(512, false);
		assert.ok(extreme.rows[0]!.barWidthPct > 0 && extreme.rows[0]!.barWidthPct < 0.001, "smallest bar must not be floored at 3%");
		assert.ok(extreme.rows[1]!.barWidthPct > 0 && extreme.rows[1]!.barWidthPct < 0.001);
		assert.ok(extreme.rows[2]!.barWidthPct > 0 && extreme.rows[2]!.barWidthPct < 0.05);
		assert.ok(extreme.rows[3]!.barWidthPct > 99.9 && extreme.rows[3]!.barWidthPct < 100);
		assert.equal(extreme.rows[0]!.percentLabel, "< 0.1%");
		assert.equal(extreme.rows[1]!.percentLabel, "< 0.1%");
		assert.equal(extreme.rows[2]!.percentLabel, "< 0.1%");
		assert.equal(extreme.rows[3]!.percentLabel, "> 99.9%");
		assert.equal(extreme.maxWeightLabel, "> 99.9%");
		assert.equal(extreme.entropyLabel, "< 0.01 nat");
		assert.equal(extreme.concentrationLabel, "极度集中");
		assert.doesNotMatch(extreme.concentrationLabel, /梯度消失|平滑可训/);

		// 即使极端合成 logits 导致浮点 exp 下溢，有限 log-softmax 仍保持严格界限读数。
		const underflow = computeLogSoftmax([0, 1000]);
		assert.equal(formatAttentionPercent(underflow.weights[0]!, underflow.logWeights[0]!, 2), "< 0.1%");
		assert.equal(formatAttentionPercent(underflow.weights[1]!, underflow.logWeights[1]!, 2), "> 99.9%");
		assert.equal(formatAttentionEntropy(1e-6, 4), "< 0.01 nat");
	});
});

describe("flux-induction and attention-weights interactive UI, accessibility, and 320px layout", () => {
	it("drives FluxInductionExplorer interactions, real-time playback (ω acts once), reduced motion, and 44px/320px constraints", async () => {
		const mounted = await mountExplorer();
		try {
			const block: StudyUiBlock = {
				type: "explorer",
				preset: "flux-induction",
				min: 1,
				max: 3,
				step: 0.5,
				initial: 1.04,
				caption: "单匝回路忽略自感时，$E = -d\\Phi/dt$。",
			};
			await mounted.render(<ExplorerWidget block={block} />);

			// 即使传入自定义 min/max/step，时间滑块仍固定 0..6.28 步长 0.04。
			const slider = mounted.slider();
			assert.equal(slider.getAttribute("min"), "0");
			assert.equal(slider.getAttribute("max"), "6.28");
			assert.equal(slider.getAttribute("step"), "0.04");
			assert.equal(slider.value, "1.04");
			assert.equal(mounted.text("flux-time-value"), "t = 1.04 s");
			assert.equal(mounted.button("flux-omega-1").getAttribute("aria-pressed"), "true");
			assert.equal(mounted.button("flux-omega-2").getAttribute("aria-pressed"), "false");
			const fluxNote = mounted.text("flux-model-note");
			assert.match(fluxNote, /单匝固定闭合电阻回路（忽略自感）/);
			assert.match(fluxNote, /外磁场均匀且垂直回路平面/);
			assert.ok(fluxNote.length <= 90, `磁通量条件文案应精简易读，当前 ${fluxNote.length} 字`);

			// 图表无障碍描述不得再使用易误解的“电磁感应双曲线”，并采用容器查询 + HTML 12px 刻度避免窄屏缩放失真。
			const fluxSvg = mounted.host.querySelector<SVGSVGElement>('[data-testid="flux-chart-svg"]');
			assert.ok(fluxSvg, "missing flux-chart-svg");
			const fluxAria = fluxSvg.getAttribute("aria-label") ?? "";
			assert.match(fluxAria, /外磁通量与感应电动势随时间变化/);
			assert.doesNotMatch(fluxAria, /电磁感应双曲线/);
			assert.doesNotMatch(mounted.host.textContent ?? "", /电磁感应双曲线/);
			// 反例：刻度与轴名必须脱离 SVG 等比缩放，避免 580px 画布缩到 196px 时字号跌破 5px。
			assert.equal(fluxSvg.querySelectorAll("text").length, 0, "坐标轴刻度应由 HTML text-xs 承载而非随 SVG 缩小的 <text>");
			const fluxCard = mounted.host.querySelector<HTMLElement>('[data-testid="flux-chart-card"]');
			assert.ok(fluxCard?.className.split(/\s+/).includes("@container"), "磁通量图应按容器宽度自适应");
			const yTicks = [...mounted.host.querySelectorAll<HTMLElement>('[data-testid="flux-y-ticks"] > span')];
			assert.deepEqual(yTicks.map((el) => el.textContent?.trim()), ["-2", "-1", "0", "1", "2"]);
			for (const el of yTicks) {
				const label = el.textContent?.trim();
				const tokens = el.className.split(/\s+/);
				if (label === "-1" || label === "1") {
					assert.ok(tokens.includes("hidden") && tokens.includes("@sm:inline"), `窄容器应隐藏中间刻度 ${label} 避免纵向贴字`);
				} else {
					assert.equal(tokens.includes("hidden"), false, `主刻度 ${label} 在窄容器也应保持可见`);
				}
			}
			const xTicks = [...mounted.host.querySelectorAll<HTMLElement>('[data-testid="flux-x-ticks"] > span')];
			assert.deepEqual(xTicks.map((el) => el.textContent?.trim()), ["0", "1.57", "3.14", "4.71", "6.28"]);
			assert.ok(xTicks[0]!.className.split(/\s+/).includes("left-0"), "首刻度应左贴边防止裁切");
			assert.ok(xTicks[4]!.className.split(/\s+/).includes("right-0"), "末刻度应右贴边防止裁切");
			assert.ok(xTicks[1]!.className.split(/\s+/).includes("hidden") && xTicks[1]!.className.split(/\s+/).includes("@sm:inline"));
			assert.ok(xTicks[3]!.className.split(/\s+/).includes("hidden") && xTicks[3]!.className.split(/\s+/).includes("@sm:inline"));
			assert.equal(xTicks[2]!.className.split(/\s+/).includes("hidden"), false, "3.14 中点刻度在窄容器应可见");

			// t = 0.04 s：读数非零，横幅标明接近极值但不为零。
			await mounted.setRange(0.04);
			assert.equal(mounted.text("flux-time-value"), "t = 0.04 s");
			assert.equal(mounted.text("flux-dphi-readout"), "-0.040 Wb/s");
			assert.equal(mounted.text("flux-emf-readout"), "+0.040 V");
			assert.match(mounted.text("flux-direction-banner"), /接近磁通极值但不为零/);

			// t = 0.00 s：唯一精确极值零点，读数为无符号 0.000。
			await mounted.setRange(0);
			assert.equal(mounted.text("flux-time-value"), "t = 0.00 s");
			assert.equal(mounted.text("flux-dphi-readout"), "0.000 Wb/s");
			assert.equal(mounted.text("flux-emf-readout"), "0.000 V");
			assert.doesNotMatch(mounted.host.textContent ?? "", /-0\.0+(?!\d)/);

			// t = 6.28 s：无负零，明确非零且指向 −n̂。
			await mounted.setRange(6.28);
			assert.equal(mounted.text("flux-time-value"), "t = 6.28 s");
			assert.equal(mounted.text("flux-emf-readout"), "-0.003 V");
			assert.doesNotMatch(mounted.host.textContent ?? "", /-0\.0+(?!\d)/);
			assert.match(mounted.text("flux-direction-banner"), /−n̂/);

			// t = 2.00 s & t = 4.00 s（Φ < 0）：按正法向判断，绝不套用“与原磁场同向/反向”错判。
			await mounted.setRange(2);
			assert.match(mounted.text("flux-phi-readout"), /^-0\.416 Wb$/);
			assert.match(mounted.text("flux-direction-banner"), /Φ < 0/);
			assert.doesNotMatch(mounted.text("flux-direction-banner"), /感应磁场与原磁场同向/);

			await mounted.setRange(4);
			assert.match(mounted.text("flux-phi-readout"), /^-0\.654 Wb$/);
			assert.match(mounted.text("flux-direction-banner"), /Φ < 0/);
			assert.doesNotMatch(mounted.text("flux-direction-banner"), /感应磁场与原磁场反向/);

			// 切换 ω = 2 rad/s 后按真实时间播放：ω 只在波形中作用一次，不加速 t。
			await mounted.setRange(1);
			await mounted.click("flux-omega-2");
			assert.equal(mounted.button("flux-omega-2").getAttribute("aria-pressed"), "true");
			await mounted.click("flux-play-toggle");
			assert.equal(mounted.button("flux-play-toggle").getAttribute("aria-pressed"), "true");
			assert.ok(mounted.rafCount() >= 1);
			await mounted.flushRaf(1000);
			await mounted.flushRaf(1050);
			assert.equal(mounted.text("flux-time-value"), "t = 1.05 s");
			await mounted.click("flux-play-toggle");
			assert.equal(mounted.button("flux-play-toggle").getAttribute("aria-pressed"), "false");

			// 320px 窄屏与 44px 移动端触控目标检查。
			for (const btn of mounted.host.querySelectorAll<HTMLButtonElement>("button")) {
				assert.equal(btn.getAttribute("type"), "button");
				assert.ok(btn.className.split(/\s+/).includes("min-h-11"), `button ${btn.textContent} must keep 44px mobile touch target`);
			}
			assert.ok(slider.className.split(/\s+/).includes("min-h-11"), "slider must keep 44px mobile touch target");
			const metricGrid = mounted.host.querySelector('[data-testid="flux-phi-readout"]')?.closest(".grid");
			assert.ok(metricGrid);
			assert.match(metricGrid.className, /\bgrid-cols-1\b/);
			assert.match(metricGrid.className, /\bsm:grid-cols-3\b/);
			assert.equal(mounted.fetchCalls(), 0);
		} finally {
			await mounted.cleanup();
		}

		// 减少动态效果偏好下点击播放不得启动 rAF，保持 t 不变并显示静态提示。
		const reduced = await mountExplorer({ reducedMotion: true });
		try {
			await reduced.render(<ExplorerWidget block={{ type: "explorer", preset: "flux-induction", initial: 1.04 }} />);
			await reduced.click("flux-play-toggle");
			assert.equal(reduced.rafCount(), 0);
			assert.equal(reduced.text("flux-time-value"), "t = 1.04 s");
			assert.match(reduced.text("flux-reduced-motion-hint"), /减少动态效果/);
		} finally {
			await reduced.cleanup();
		}
	});

	it("drives AttentionWeightsExplorer interactions, exact proportional bars, bounded readouts, and 44px/320px layout", async () => {
		const mounted = await mountExplorer();
		try {
			await mounted.render(<ExplorerWidget block={{ type: "explorer", preset: "attention-weights", initial: 16 }} />);

			// d_k 固定 1..512 步长 1，并接收 initial。
			const slider = mounted.slider();
			assert.equal(slider.getAttribute("min"), "1");
			assert.equal(slider.getAttribute("max"), "512");
			assert.equal(slider.getAttribute("step"), "1");
			assert.equal(slider.value, "16");
			assert.equal(mounted.text("attention-dk-value"), "d_k = 16");
			assert.equal(mounted.button("attention-dk-16").getAttribute("aria-pressed"), "true");
			assert.equal(mounted.button("attention-mode-scaled").getAttribute("aria-pressed"), "true");
			assert.match(mounted.text("attention-bars-header"), /缩放分数 s\/√d_k/);
			assert.match(mounted.text("attention-entropy"), /1\.33 nat/);
			const attnNote = mounted.text("attention-model-note");
			assert.match(attnNote, /并非真实模型观测/);
			assert.match(attnNote, /缩放模式下拖动 d_k 权重保持不变/);
			assert.match(attnNote, /\(0, 1\)/);
			assert.match(attnNote, /ln 4 ≈ 1\.39 nat/);
			assert.match(attnNote, /梯度消失/);
			assert.ok(attnNote.length <= 120, `注意力底部说明应精简避免手机端冗长复述，当前 ${attnNote.length} 字`);

			// 窄容器（@container）分行展示满宽轨道，宽容器（@sm）保持紧凑单行；反例：轨道禁止带 flex-1（在 flex-col 下会压扁为 0px）。
			const barsCard = mounted.host.querySelector<HTMLElement>('[data-testid="attention-bars-card"]');
			assert.ok(barsCard?.className.split(/\s+/).includes("@container"), "注意力条卡片应按容器宽度而非视窗宽度自适应");
			for (let i = 0; i < ATTN_TOKENS.length; i += 1) {
				const row = mounted.host.querySelector<HTMLElement>(`[data-testid="attention-row-${i}"]`);
				const track = mounted.host.querySelector<HTMLElement>(`[data-testid="attention-track-${i}"]`);
				const score = mounted.host.querySelector<HTMLElement>(`[data-testid="attention-score-${i}"]`);
				const weight = mounted.host.querySelector<HTMLElement>(`[data-testid="attention-weight-${i}"]`);
				assert.ok(row && track && score && weight, `missing row/track/score/weight for index ${i}`);
				const rowTokens = row.className.split(/\s+/);
				assert.ok(rowTokens.includes("grid"), "注意力行应使用 Grid 分行/单行自适应");
				assert.ok(rowTokens.some((token) => token.startsWith("@sm:grid-cols-")), "宽容器应切换为紧凑单行三列");
				assert.equal(rowTokens.includes("flex-col"), false, "不得退回易导致轨道高度塌陷的 flex-col 写法");
				const trackTokens = track.className.split(/\s+/);
				assert.ok(trackTokens.includes("h-5") && trackTokens.includes("w-full"), "比例条轨道必须保持固定高度与满宽");
				assert.ok(trackTokens.includes("col-start-1") && trackTokens.includes("col-end-3") && trackTokens.includes("row-start-2"));
				assert.ok(trackTokens.includes("@sm:col-start-2") && trackTokens.includes("@sm:col-end-3") && trackTokens.includes("@sm:row-start-1"));
				assert.equal(trackTokens.includes("flex-1"), false, "轨道不得携带 flex-1，防止纵向塌陷为 0 高度");
				assert.equal(score.closest(".hidden"), null, "分数读数在窄容器与宽容器均应唯一且可见");
				assert.equal(weight.closest(".hidden"), null, "权重读数在窄容器与宽容器均应唯一且可见");
			}

			// 切到 d_k = 512 且不缩放：验证去除 3% 下限、界限读数、熵单位、不宣告梯度消失/平滑可训。
			await mounted.click("attention-dk-512");
			assert.equal(mounted.text("attention-dk-value"), "d_k = 512");
			await mounted.click("attention-mode-unscaled");
			assert.equal(mounted.button("attention-mode-unscaled").getAttribute("aria-pressed"), "true");
			assert.match(mounted.text("attention-bars-header"), /未缩放分数 s = q·k/);
			assert.equal(mounted.text("attention-weight-0"), "< 0.1%");
			assert.equal(mounted.text("attention-weight-3"), "> 99.9%");
			assert.equal(mounted.text("attention-max-weight"), "> 99.9%");
			assert.equal(mounted.text("attention-entropy"), "< 0.01 nat");
			assert.equal(mounted.text("attention-concentration"), "极度集中");
			assert.doesNotMatch(mounted.text("attention-concentration"), /梯度消失|平滑可训/);

			const bar0 = mounted.host.querySelector<HTMLElement>('[data-testid="attention-bar-0"]');
			const bar3 = mounted.host.querySelector<HTMLElement>('[data-testid="attention-bar-3"]');
			assert.ok(bar0 && bar3);
			const width0 = Number.parseFloat(bar0.style.width);
			const width3 = Number.parseFloat(bar3.style.width);
			assert.ok(width0 > 0 && width0 < 0.001, `bar 0 width must be exact proportion, got ${bar0.style.width}`);
			assert.ok(width3 > 99.9 && width3 < 100, `bar 3 width must be exact proportion, got ${bar3.style.width}`);

			// 验证无 initial 时默认 d_k = 64。
			await mounted.render(<ExplorerWidget block={{ type: "explorer", preset: "attention-weights" }} />);
			assert.equal(mounted.text("attention-dk-value"), "d_k = 64");

			// 320px 窄屏布局与 44px 移动端触控目标检查。
			for (const btn of mounted.host.querySelectorAll<HTMLButtonElement>("button")) {
				assert.equal(btn.getAttribute("type"), "button");
				assert.ok(btn.className.split(/\s+/).includes("min-h-11"), `button ${btn.textContent} must keep 44px mobile touch target`);
			}
			assert.ok(slider.className.split(/\s+/).includes("min-h-11"), "slider must keep 44px mobile touch target");
			const presetsGrid = mounted.host.querySelector('[data-testid="attention-dk-presets"]');
			assert.ok(presetsGrid);
			assert.match(presetsGrid.className, /\bgrid-cols-3\b/);
			const metricGrid = mounted.host.querySelector('[data-testid="attention-max-weight"]')?.closest(".grid");
			assert.ok(metricGrid);
			assert.match(metricGrid.className, /\bgrid-cols-1\b/);
			assert.match(metricGrid.className, /\bsm:grid-cols-3\b/);
			assert.equal(mounted.fetchCalls(), 0);
		} finally {
			await mounted.cleanup();
		}
	});

	it("preserves ExplorerWidget SSR markup and valid HTML nesting for both presets without touching sibling presets", () => {
		const spec = {
			version: 1,
			title: "电磁感应与缩放点积注意力",
			layout: "focus",
			blocks: [
				{
					type: "explorer",
					preset: "flux-induction",
					initial: 1.04,
					caption: String.raw`法拉第电磁感应定律：$E(t) = -d\Phi/dt$。`,
				},
				{
					type: "explorer",
					preset: "attention-weights",
					initial: 64,
					caption: String.raw`缩放因子为 $1/\sqrt{d_k}$。`,
				},
			],
		};
		const part: ArtifactPartProps["part"] = {
			type: "tool-study_ui",
			state: "output-available",
			toolCallId: "tc_flux_attn",
			output: spec,
		};
		const html = renderToString(<StudyUiCard part={part} />);
		const dom = parseHTML(`<!doctype html><html><body><div id="root">${html}</div></body></html>`);
		const rootEl = dom.document.getElementById("root") as HTMLElement;

		// 确保无非法块级元素嵌套进 phrasing 容器（防 React #418 水合错误）。
		const blockTags = new Set(["div", "p", "ul", "ol", "table", "section", "article"]);
		for (const container of rootEl.querySelectorAll("p, h1, h2, h3, h4, span, button, label")) {
			const nested = [...container.querySelectorAll("*")]
				.map((el) => el.tagName.toLowerCase())
				.filter((tag) => blockTags.has(tag));
			assert.deepEqual(nested, [], `<${container.tagName.toLowerCase()}> must not contain block elements`);
		}
		assert.ok(rootEl.querySelector('[data-testid="explorer-widget"][data-preset="flux-induction"]'));
		assert.ok(rootEl.querySelector('[data-testid="explorer-widget"][data-preset="attention-weights"]'));

		// 确认原有二次函数、割线、欧姆定律与二分查找预设导出分发均未受影响。
		const parabolaHtml = renderToStaticMarkup(<ExplorerWidget block={{ type: "explorer", preset: "quadratic-parabola" }} />);
		assert.match(parabolaHtml, /data-preset="quadratic-parabola"/);
	});
});

describe("attention-variance experiment pure math and guess feedback", () => {
	it("enumerates the independent ±1 products, giving identical mean 0 / variance 1 but different distributions", () => {
		const one = computeAttentionVarianceDistribution(1);
		assert.equal(one.sampleCount, 2);
		assert.deepEqual(one.outcomes.map((item) => item.valueLabel), ["−1", "+1"]);
		assert.deepEqual(one.outcomes.map((item) => item.fraction), ["1/2", "1/2"]);
		assert.deepEqual(one.outcomes.map((item) => item.probability), [0.5, 0.5]);
		assert.equal(one.mean, 0);
		assert.equal(one.variance, 1);

		const two = computeAttentionVarianceDistribution(2);
		assert.equal(two.sampleCount, 4);
		assert.deepEqual(two.outcomes.map((item) => item.valueLabel), ["−√2", "0", "√2"]);
		assert.deepEqual(two.outcomes.map((item) => item.fraction), ["1/4", "1/2", "1/4"]);
		assert.deepEqual(two.outcomes.map((item) => item.probability), [0.25, 0.5, 0.25]);
		assert.ok(Math.abs(two.outcomes[0]!.value + Math.SQRT2) < 1e-12);
		assert.equal(two.outcomes[1]!.value, 0);
		assert.ok(Math.abs(two.outcomes[2]!.value - Math.SQRT2) < 1e-12);
		assert.equal(two.mean, 0);
		assert.equal(two.variance, 1);

		const feedbacks = ATTENTION_VARIANCE_GUESS_OPTIONS.map((option) => getAttentionVarianceGuessFeedback(option.id));
		assert.equal(new Set(feedbacks.map((item) => `${item.title}|${item.detail}`)).size, 3);
		for (const item of feedbacks) {
			const text = `${item.title} ${item.detail}`;
			assert.match(text, /抵消/);
			assert.match(item.detail, /概率/);
			assert.match(text, /2\/4 = 1\/2/);
			assert.match(item.detail, /均值同为 0、方差同为 1/);
			assert.match(item.detail, /但取值不同：1 维取 ±1，2 维取 −√2、0、√2/);
			assert.match(item.detail, /相同方差不代表相同分布/);
			assert.doesNotMatch(text, /2 维还取/);
			assert.ok(text.length <= 150, `反馈应简短易懂，当前 ${text.length} 字`);
		}

		const zero = getAttentionVarianceGuessFeedback("zero");
		assert.equal(zero.tone, "stuck");
		assert.match(zero.title, /两个乘积可以抵消/);
		assert.match(zero.detail, /单个乘积不会为 0/);
		assert.match(zero.detail, /相加为 0/);
		assert.doesNotMatch(`${zero.title}${zero.detail}`, /不是不可能|并非不可能/);

		const quarter = getAttentionVarianceGuessFeedback("quarter");
		assert.equal(quarter.tone, "stuck");
		assert.match(quarter.title, /少算了一种顺序/);
		assert.match(quarter.detail, /两种相反顺序/);
		assert.match(quarter.detail, /不是 1\/4/);

		const half = getAttentionVarianceGuessFeedback(ATTENTION_VARIANCE_ANSWER);
		assert.equal(half.tone, "mastered");
		assert.match(half.title, /两种顺序都会抵消/);
		assert.match(half.detail, /顺序相反/);
	});
});

describe("attention-variance experiment interaction, accessibility, and 320px layout", () => {
	it("stays collapsed by default, expands by button, keeps guess unmarked before submit, and shows distinct feedback", async () => {
		const mounted = await mountExplorer();
		try {
			await mounted.render(<ExplorerWidget block={{ type: "explorer", preset: "attention-weights", initial: 16 }} />);

			// 默认收起，只保留 44px 可聚焦按钮；不改变原有四词元图与 d_k 操作。
			const toggle = mounted.button("attention-variance-toggle");
			assert.equal(toggle.tagName, "BUTTON");
			assert.equal(toggle.getAttribute("type"), "button");
			assert.equal(toggle.getAttribute("aria-expanded"), "false");
			assert.match(toggle.textContent ?? "", /另一个实验/);
			assert.match(toggle.textContent ?? "", /方差相同，分布也一样吗？/);
			assert.equal(mounted.host.querySelector('[data-testid="attention-variance-panel"]'), null);
			assert.equal(mounted.host.querySelector('[data-testid="attention-variance-guess-prompt"]'), null);
			assert.equal(mounted.text("attention-dk-value"), "d_k = 16");
			assert.equal(mounted.host.querySelectorAll('[data-testid^="attention-bar-"]').length, 4);

			await mounted.click("attention-variance-toggle");
			const expandedToggle = mounted.button("attention-variance-toggle");
			assert.equal(expandedToggle.getAttribute("aria-expanded"), "true");
			const panel = mounted.host.querySelector<HTMLElement>('[data-testid="attention-variance-panel"]');
			assert.ok(panel);
			assert.equal(expandedToggle.getAttribute("aria-controls"), panel.id);
			assert.equal(
				mounted.text("attention-variance-guess-prompt"),
				"先猜：二维时 S₂ 恰好为 0 的概率？",
			);
			const intro = mounted.text("attention-variance-intro");
			assert.match(intro, /此实验独立于上方四词元注意力图/);
			assert.match(intro, /研究随机向量 q、k 和随机变量 Sd/);
			assert.match(intro, /q、k 的所有分量相互独立，等概率取 ±1/);
			assert.match(intro, /q·k 是各分量乘积之和/);
			assert.match(intro, /再除以 √d，得到缩放后的点积 Sd/);
			assert.doesNotMatch(intro, /q_i|k_i|S_d|把和.*等同/);
			const formula = panel.querySelector<HTMLElement>('[data-testid="attention-variance-formula"]');
			assert.ok(formula, "missing variance formula block");
			const formulaLines = [...formula.children] as HTMLElement[];
			assert.equal(formulaLines.length, 2);
			for (const line of formulaLines) {
				assert.ok(
					line.className.split(/\s+/).includes("whitespace-nowrap"),
					"公式应独立短行且不得在斜杠处换行",
				);
			}
			assert.equal(formulaLines[0]!.textContent?.replace(/\s+/g, " ").trim(), "q·k = Σ qi ki");
			assert.equal(formulaLines[1]!.textContent?.replace(/\s+/g, " ").trim(), "Sd = (q·k) / √d");
			assert.equal(formula.querySelectorAll("sub").length, 3, "公式应使用下标而非下划线");
			assert.doesNotMatch(formula.textContent ?? "", /_/);
			assert.equal(mounted.button("attention-variance-option-zero").textContent?.trim(), "0");
			assert.equal(mounted.button("attention-variance-option-quarter").textContent?.trim(), "1/4");
			assert.equal(mounted.button("attention-variance-option-half").textContent?.trim(), "1/2");

			// 未选未交：无反馈文字、无正确/错误着色、提交按钮禁用。
			assert.equal(mounted.host.querySelector('[data-testid="attention-variance-feedback"]'), null);
			assert.equal(mounted.button("attention-variance-submit").disabled, true);
			for (const id of ["zero", "quarter", "half"]) {
				const option = mounted.button(`attention-variance-option-${id}`);
				assert.equal(option.getAttribute("aria-pressed"), "false");
				assert.doesNotMatch(option.className, /semantic-(mastered|stuck)/);
			}

			// 1 维概率质量：±1 各 1/2，均值 0、方差 1；所有比例条高度与分数可读。
			assert.equal(mounted.button("attention-variance-dim-1").getAttribute("aria-pressed"), "true");
			assert.equal(mounted.button("attention-variance-dim-2").getAttribute("aria-pressed"), "false");
			assert.equal(
				mounted.text("attention-variance-chart-meta"),
				"d = 1 · 2 种等可能的乘积符号组合，只有 2 种可能的和",
			);
			assert.doesNotMatch(mounted.text("attention-variance-chart-meta"), /个等可能结果/);
			assert.equal(mounted.text("attention-variance-mean"), "0");
			assert.equal(mounted.text("attention-variance-variance"), "1");
			let bars = [...mounted.host.querySelectorAll<HTMLElement>('[data-testid^="attention-variance-bar-"]')];
			assert.equal(bars.length, 2);
			assert.deepEqual(bars.map((bar) => bar.textContent?.trim()), ["1/2", "1/2"]);
			assert.deepEqual(bars.map((bar) => bar.style.height), ["100%", "100%"]);
			let plotAria = mounted.host.querySelector('[data-testid="attention-variance-plot"]')?.getAttribute("aria-label") ?? "";
			assert.match(plotAria, /−1 的概率为 1\/2/);
			assert.match(plotAria, /\+1 的概率为 1\/2/);
			assert.match(plotAria, /均值 0，方差 1/);

			// 主动切到 2 维观察：−√2、0、√2 对应 1/4、1/2、1/4，未提交仍不标记答案（允许操作观察）。
			await mounted.click("attention-variance-dim-2");
			assert.equal(mounted.button("attention-variance-dim-2").getAttribute("aria-pressed"), "true");
			assert.equal(
				mounted.text("attention-variance-chart-meta"),
				"d = 2 · 4 种等可能的乘积符号组合，只有 3 种可能的和",
			);
			assert.equal(mounted.text("attention-variance-mean"), "0");
			assert.equal(mounted.text("attention-variance-variance"), "1");
			bars = [...mounted.host.querySelectorAll<HTMLElement>('[data-testid^="attention-variance-bar-"]')];
			assert.equal(bars.length, 3);
			assert.deepEqual(bars.map((bar) => bar.textContent?.trim()), ["1/4", "1/2", "1/4"]);
			assert.deepEqual(bars.map((bar) => bar.style.height), ["50%", "100%", "50%"]);
			const panelText = panel.textContent?.replace(/\s+/g, " ") ?? "";
			for (const expected of ["−√2", "√2", "1/4", "1/2"]) {
				assert.ok(panelText.includes(expected), `2 维图应显示 ${expected}`);
			}
			plotAria = mounted.host.querySelector('[data-testid="attention-variance-plot"]')?.getAttribute("aria-label") ?? "";
			assert.match(plotAria, /−√2 的概率为 1\/4/);
			assert.match(plotAria, /0 的概率为 1\/2/);
			assert.match(plotAria, /√2 的概率为 1\/4/);
			assert.match(plotAria, /均值 0，方差 1/);
			assert.equal(mounted.host.querySelector('[data-testid="attention-variance-feedback"]'), null);

			// 选择错误项但尚未提交：仍不显示反馈或正误着色。
			await mounted.click("attention-variance-option-zero");
			assert.equal(mounted.button("attention-variance-option-zero").getAttribute("aria-pressed"), "true");
			assert.equal(mounted.button("attention-variance-submit").disabled, false);
			assert.equal(mounted.host.querySelector('[data-testid="attention-variance-feedback"]'), null);
			assert.doesNotMatch(mounted.button("attention-variance-option-zero").className, /semantic-(mastered|stuck)/);
			assert.doesNotMatch(mounted.button("attention-variance-option-half").className, /semantic-(mastered|stuck)/);

			// 提交 0：反馈解释抵消不是不可能，并说明相同方差不代表相同分布。
			await mounted.click("attention-variance-submit");
			const feedbackZero = mounted.text("attention-variance-feedback");
			assert.match(feedbackZero, /不是 0/);
			assert.match(feedbackZero, /两个乘积可以抵消/);
			assert.match(feedbackZero, /单个乘积不会为 0/);
			assert.match(feedbackZero, /2\/4 = 1\/2/);
			assert.match(feedbackZero, /均值同为 0、方差同为 1/);
			assert.match(feedbackZero, /但取值不同/);
			assert.match(feedbackZero, /相同方差不代表相同分布/);
			assert.doesNotMatch(feedbackZero, /不是不可能|并非不可能|2 维还取/);
			assert.match(mounted.button("attention-variance-option-half").className, /semantic-mastered/);
			assert.match(mounted.button("attention-variance-option-zero").className, /semantic-stuck/);
			assert.equal(mounted.button("attention-variance-option-quarter").disabled, true);

			// 重置后回到 1 维与未提交状态，再试 1/4 与 1/2 得到另外两种不同反馈。
			await mounted.click("attention-variance-reset");
			assert.equal(mounted.host.querySelector('[data-testid="attention-variance-feedback"]'), null);
			assert.equal(mounted.button("attention-variance-submit").disabled, true);
			assert.equal(mounted.button("attention-variance-dim-1").getAttribute("aria-pressed"), "true");
			assert.equal(mounted.button("attention-variance-option-zero").getAttribute("aria-pressed"), "false");
			await mounted.click("attention-variance-option-quarter");
			await mounted.click("attention-variance-submit");
			const feedbackQuarter = mounted.text("attention-variance-feedback");
			assert.match(feedbackQuarter, /不是 1\/4/);
			assert.match(feedbackQuarter, /少算了一种顺序/);
			assert.match(feedbackQuarter, /两种相反顺序/);
			assert.match(feedbackQuarter, /抵消/);
			assert.match(feedbackQuarter, /相同方差不代表相同分布/);
			assert.doesNotMatch(feedbackQuarter, /2 维还取/);

			await mounted.click("attention-variance-reset");
			await mounted.click("attention-variance-option-half");
			await mounted.click("attention-variance-submit");
			const feedbackHalf = mounted.text("attention-variance-feedback");
			assert.match(feedbackHalf, /答对了/);
			assert.match(feedbackHalf, /两种顺序都会抵消/);
			assert.match(feedbackHalf, /顺序相反/);
			assert.match(feedbackHalf, /1\/2/);
			assert.match(feedbackHalf, /但取值不同/);
			assert.match(feedbackHalf, /相同方差不代表相同分布/);
			assert.match(mounted.button("attention-variance-option-half").className, /semantic-mastered/);
			assert.equal(new Set([feedbackZero, feedbackQuarter, feedbackHalf]).size, 3);

			// 展开后的所有控件保持原生 button、移动端 44px 触控高度、无网络请求。
			for (const btn of mounted.host.querySelectorAll<HTMLButtonElement>("button")) {
				assert.equal(btn.getAttribute("type"), "button");
				assert.ok(btn.className.split(/\s+/).includes("min-h-11"), `button ${btn.textContent} must keep 44px mobile touch target`);
			}
			const dimensions = mounted.host.querySelector('[data-testid="attention-variance-dimensions"]');
			assert.ok(dimensions);
			assert.match(dimensions.className, /\bgrid-cols-2\b/);
			const chartMeta = mounted.host.querySelector('[data-testid="attention-variance-chart-meta"]');
			assert.ok(chartMeta);
			assert.ok(chartMeta.className.split(/\s+/).includes("min-w-0"), "图表元信息应可收缩换行避免窄屏溢出");
			assert.equal(mounted.fetchCalls(), 0);

			// 再次点击收起，恢复默认不抢主内容状态。
			await mounted.click("attention-variance-toggle");
			assert.equal(mounted.button("attention-variance-toggle").getAttribute("aria-expanded"), "false");
			assert.equal(mounted.host.querySelector('[data-testid="attention-variance-panel"]'), null);
		} finally {
			await mounted.cleanup();
		}
	});
});
