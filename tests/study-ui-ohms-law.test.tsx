import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { ExplorerWidget } from "../components/artifacts/explorer-widget.tsx";
import {
	OHMS_LAW_DEFAULT_RESISTOR,
	OHMS_LAW_DEFAULT_VOLTAGE,
	OHMS_LAW_RESISTORS,
	OhmsLawExplorer,
	buildOhmsLawChallenges,
	computeOhmsLawReading,
	normalizeOhmsLawVoltage,
} from "../components/artifacts/ohms-law-explorer.tsx";
import type { StudyUiBlock } from "../src/core/index.ts";

interface MountedOhmsLaw {
	host: HTMLElement;
	render: (node: React.ReactNode) => Promise<void>;
	click: (testId: string) => Promise<void>;
	setRange: (value: number) => Promise<void>;
	text: (testId: string) => string;
	button: (testId: string) => HTMLButtonElement;
	slider: () => HTMLInputElement;
	fetchCalls: () => number;
	cleanup: () => Promise<void>;
}

async function mountOhmsLaw(): Promise<MountedOhmsLaw> {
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
			throw new Error("ohms-law explorer must stay offline and never touch learner profile");
		},
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	// React 需在 document.oninput 就绪后再加载，才会把 input 事件绑定到受控 range 滑块。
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
		assert.ok(found, "missing voltage slider");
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

describe("ohms-law pure physics calculations and boundaries", () => {
	it("normalizes voltage initial values with rounding, clamping, and safe fallback", () => {
		assert.equal(normalizeOhmsLawVoltage(undefined), OHMS_LAW_DEFAULT_VOLTAGE);
		assert.equal(normalizeOhmsLawVoltage(Number.NaN), OHMS_LAW_DEFAULT_VOLTAGE);
		assert.equal(normalizeOhmsLawVoltage(Number.POSITIVE_INFINITY), OHMS_LAW_DEFAULT_VOLTAGE);
		assert.equal(normalizeOhmsLawVoltage(-5), 0);
		assert.equal(normalizeOhmsLawVoltage(0), 0);
		assert.equal(normalizeOhmsLawVoltage(5.6), 6);
		assert.equal(normalizeOhmsLawVoltage(5.4), 5);
		assert.equal(normalizeOhmsLawVoltage(99), 12);
	});

	it("computes I = U / R safely across all discrete resistors including U = 0", () => {
		assert.deepEqual([...OHMS_LAW_RESISTORS], [5, 10, 20, 30, 60]);
		assert.equal(OHMS_LAW_DEFAULT_RESISTOR, 10);

		const defaultReading = computeOhmsLawReading(6, 10);
		assert.equal(defaultReading.voltage, 6);
		assert.equal(defaultReading.resistor, 10);
		assert.equal(defaultReading.current, 0.6);
		assert.equal(defaultReading.conductance, 0.1);

		const zeroReading = computeOhmsLawReading(0, 20);
		assert.equal(zeroReading.voltage, 0);
		assert.equal(zeroReading.current, 0);
		assert.equal(Number.isNaN(zeroReading.current), false);
		assert.equal(zeroReading.conductance, 0.05);

		const maxReading = computeOhmsLawReading(12, 5);
		assert.equal(maxReading.current, 2.4);
		assert.equal(maxReading.conductance, 0.2);
	});

	it("builds non-zero baseline prediction challenges even when initial voltage is 0", () => {
		const fromZero = buildOhmsLawChallenges(0);
		assert.equal(fromZero[0]?.baseVoltage, 6);
		assert.equal(fromZero[0]?.baseResistor, 10);
		assert.equal(fromZero[0]?.targetResistor, 20);
		assert.equal(fromZero[0]?.answer, "half");

		const fromEight = buildOhmsLawChallenges(8);
		assert.equal(fromEight[0]?.baseVoltage, 8);
		assert.equal(fromEight[0]?.targetVoltage, 8);
		for (const item of fromEight) {
			assert.ok(item.baseVoltage > 0, "baseline voltage must stay non-zero");
			assert.ok(item.targetVoltage > 0, "target voltage must stay non-zero");
		}
	});
});

describe("ohms-law explorer interactions", () => {
	it("dispatches preset 'ohms-law' from ExplorerWidget while keeping legacy presets working", () => {
		// 后端分支合入前，src/core/study-ui.ts 暂未包含 'ohms-law' 字面量，此处保持精确 preset 契约验证。
		const ohmsBlock: StudyUiBlock = {
			type: "explorer",
			preset: "ohms-law",
			initial: 8,
			caption: String.raw`当温度不变时，$I = U / R$。`,
		};
		const ohmsHtml = renderToStaticMarkup(<ExplorerWidget block={ohmsBlock} />);
		assert.match(ohmsHtml, /data-testid="explorer-widget"/);
		assert.match(ohmsHtml, /data-preset="ohms-law"/);
		assert.match(ohmsHtml, /U = 8 V/);
		assert.match(ohmsHtml, /0\.80 A/);
		assert.match(ohmsHtml, /class="katex"/);

		const secantHtml = renderToStaticMarkup(<ExplorerWidget block={{ type: "explorer", preset: "secant-tangent" }} />);
		assert.match(secantHtml, /data-preset="secant-tangent"/);

		const binaryHtml = renderToStaticMarkup(<ExplorerWidget block={{ type: "explorer", preset: "binary-search" }} />);
		assert.match(binaryHtml, /data-preset="binary-search"/);
	});

	it("renders circuit and I-U graph, handles free slider, resistor swaps, U = 0 boundary, and accessibility", async () => {
		const mounted = await mountOhmsLaw();
		try {
			await mounted.render(<OhmsLawExplorer block={{ type: "explorer", initial: 6.4, caption: "电阻由元件本身决定。" }} />);

			assert.ok(mounted.host.querySelector('[data-testid="explorer-widget"][data-preset="ohms-law"]'));
			assert.equal(mounted.text("ohms-law-voltage-readout"), "6 V");
			assert.equal(mounted.text("ohms-law-resistor-readout"), "10 Ω");
			assert.equal(mounted.text("ohms-law-current-readout"), "0.60 A");
			assert.equal(mounted.text("ohms-law-slope-readout"), "0.100 A/V");
			assert.match(mounted.text("ohms-law-scope-note"), /温度基本恒定/);
			assert.match(mounted.host.textContent ?? "", /电阻由元件本身决定/);

			const initialLineY2 = mounted.host.querySelector('[data-testid="ohms-law-active-line"]')?.getAttribute("y2");
			assert.ok(initialLineY2, "active I-U line should render");

			// 替换定值电阻 R = 5 Ω：斜率翻倍，I = 6 / 5 = 1.20 A，且直线终点明显抬高。
			await mounted.click("ohms-law-resistor-5");
			assert.equal(mounted.text("ohms-law-resistor-readout"), "5 Ω");
			assert.equal(mounted.text("ohms-law-current-readout"), "1.20 A");
			assert.equal(mounted.text("ohms-law-slope-readout"), "0.200 A/V");
			assert.equal(mounted.button("ohms-law-resistor-5").getAttribute("aria-pressed"), "true");
			const steepLineY2 = mounted.host.querySelector('[data-testid="ohms-law-active-line"]')?.getAttribute("y2");
			assert.ok(Number(steepLineY2) < Number(initialLineY2), "smaller R must increase I-U slope (smaller SVG y2)");

			// 拖动电压到 U = 0 V：电流安全为 0.00 A，无 NaN，且电阻仍为当前元件 5 Ω。
			await mounted.setRange(0);
			assert.equal(mounted.text("ohms-law-voltage-readout"), "0 V");
			assert.equal(mounted.text("ohms-law-current-readout"), "0.00 A");
			assert.equal(mounted.text("ohms-law-resistor-readout"), "5 Ω");
			assert.doesNotMatch(mounted.host.textContent ?? "", /NaN|Infinity/);
			assert.match(mounted.host.textContent ?? "", /电阻 R 仍由元件决定（5 Ω）/);

			// 关键视觉回归：U = 0 时工作点不得落入 clipPath 裁切组，且坐标标注位于绘图区上方独立带内不压直线。
			const assertPointUnclippedAndLabelAbovePlot = (expectedLabel: string) => {
				const point = mounted.host.querySelector('[data-testid="ohms-law-operating-point"]');
				assert.ok(point, "operating point circle must render");
				assert.equal(point.closest("[clip-path]"), null, "工作点圆环不得被 plot clipPath 裁切");
				const cx = Number(point.getAttribute("cx"));
				const cy = Number(point.getAttribute("cy"));
				const r = Number(point.getAttribute("r"));
				assert.ok(cx - r >= 0 && cx + r <= 320, "工作点横坐标完整落在 SVG 画布内");
				assert.ok(cy - r >= 0 && cy + r <= 228, "工作点纵坐标完整落在 SVG 画布内");

				const badge = mounted.host.querySelector('[data-testid="ohms-law-point-label"]');
				const badgeRect = badge?.querySelector("rect");
				const activeLine = mounted.host.querySelector('[data-testid="ohms-law-active-line"]');
				assert.ok(badge && badgeRect && activeLine);
				assert.equal(badge.textContent?.trim(), expectedLabel);
				const badgeBottom = Number(badgeRect.getAttribute("y")) + Number(badgeRect.getAttribute("height"));
				const lineTop = Math.min(Number(activeLine.getAttribute("y1")), Number(activeLine.getAttribute("y2")));
				assert.ok(badgeBottom < lineTop, "坐标标注必须位于活动直线与最高端点上方独立带，避免压线");
			};
			assertPointUnclippedAndLabelAbovePlot("(0 V, 0.00 A)");

			// 极端状态 1：U = 12 V、R = 5 Ω（右上最高端点 I = 2.40 A）。
			await mounted.setRange(12);
			assertPointUnclippedAndLabelAbovePlot("(12 V, 2.40 A)");

			// 极端状态 2：U = 12 V、R = 60 Ω（低斜率右端点 I = 0.20 A）。
			await mounted.click("ohms-law-resistor-60");
			assert.equal(mounted.text("ohms-law-voltage-readout"), "12 V");
			assert.equal(mounted.text("ohms-law-resistor-readout"), "60 Ω");
			assert.equal(mounted.text("ohms-law-current-readout"), "0.20 A");
			assertPointUnclippedAndLabelAbovePlot("(12 V, 0.20 A)");

			// 电池极性 +/− 与左侧电压读数保持足够水平留白，避免 − 紧邻数字像负号。
			const circuitVoltage = mounted.host.querySelector('[data-testid="ohms-law-circuit-voltage"]');
			const plusMark = mounted.host.querySelector('[data-testid="ohms-law-polarity-plus"]');
			const minusMark = mounted.host.querySelector('[data-testid="ohms-law-polarity-minus"]');
			assert.ok(circuitVoltage && plusMark && minusMark);
			assert.ok(Number(plusMark.getAttribute("x")) - Number(circuitVoltage.getAttribute("x")) >= 16);
			assert.ok(Number(minusMark.getAttribute("x")) - Number(circuitVoltage.getAttribute("x")) >= 16);

			// 320px 窄屏电阻按钮使用 5 等份单行布局，避免 4+1 孤行且每个按钮保持 44px 触控高度与不换行。
			const resistorGroup = mounted.host.querySelector('[data-testid="ohms-law-resistor-group"]');
			assert.ok(resistorGroup);
			assert.match(resistorGroup.className, /\bgrid-cols-5\b/);
			for (const value of OHMS_LAW_RESISTORS) {
				const cls = mounted.button(`ohms-law-resistor-${value}`).className;
				assert.match(cls, /\bmin-h-11\b/);
				assert.match(cls, /\bwhitespace-nowrap\b/);
			}

			// 所有按钮都是原生 button、带 type="button" 且移动端维持 44px（min-h-11）触控目标。
			for (const btn of mounted.host.querySelectorAll<HTMLButtonElement>("button")) {
				assert.equal(btn.getAttribute("type"), "button");
				assert.ok(btn.className.split(/\s+/).includes("min-h-11"), `button ${btn.textContent} keeps 44px mobile touch target`);
			}
			assert.equal(mounted.fetchCalls(), 0);
		} finally {
			await mounted.cleanup();
		}
	});

	it("runs predict-before-try flow without leaking answers, verifies in circuit, supports retry and full reset", async () => {
		const mounted = await mountOhmsLaw();
		try {
			await mounted.render(<OhmsLawExplorer block={{ type: "explorer", initial: 6 }} />);

			// 未预测前不得暴露答案反馈、代入按钮或目标态核对算式。
			assert.match(mounted.text("ohms-law-prediction-prompt"), /保持电压 U = 6 V 不变.*10 Ω.*20 Ω/);
			assert.equal(mounted.host.querySelector('[data-testid="ohms-law-prediction-feedback"]'), null);
			assert.equal(mounted.host.querySelector('[data-testid="ohms-law-apply-verification"]'), null);
			assert.equal(mounted.host.querySelector('[data-testid="ohms-law-verification-summary"]'), null);
			assert.equal(mounted.host.querySelector('[data-testid="ohms-law-comparison-overlay"]'), null);

			// 选错后立刻给出明确反馈并锁定本题选项，避免看到答案后反复改选。
			await mounted.click("ohms-law-predict-double");
			assert.match(mounted.text("ohms-law-prediction-feedback"), /预测有误/);
			assert.match(mounted.text("ohms-law-prediction-feedback"), /1\/2/);
			assert.equal(mounted.button("ohms-law-predict-half").disabled, true);
			assert.equal(mounted.button("ohms-law-predict-double").disabled, true);

			// 点击“代入电路核对”后真实切换电路到 (6 V, 20 Ω) 并展示原/目标态数值对比与对比曲线。
			await mounted.click("ohms-law-apply-verification");
			assert.equal(mounted.text("ohms-law-voltage-readout"), "6 V");
			assert.equal(mounted.text("ohms-law-resistor-readout"), "20 Ω");
			assert.equal(mounted.text("ohms-law-current-readout"), "0.30 A");
			assert.match(mounted.text("ohms-law-verification-summary"), /0\.60 A.*0\.30 A/);
			assert.ok(mounted.host.querySelector('[data-testid="ohms-law-comparison-overlay"]'));

			// 点击“再试一题”切换到下一题，恢复该题实验前基准态并清空上一次反馈，避免提前暴露新题答案。
			await mounted.click("ohms-law-next-challenge");
			assert.match(mounted.text("ohms-law-prediction-prompt"), /20 Ω.*10 Ω/);
			assert.equal(mounted.text("ohms-law-resistor-readout"), "20 Ω");
			assert.equal(mounted.text("ohms-law-current-readout"), "0.30 A");
			assert.equal(mounted.host.querySelector('[data-testid="ohms-law-prediction-feedback"]'), null);
			assert.equal(mounted.host.querySelector('[data-testid="ohms-law-verification-summary"]'), null);

			// 第二题答对后，通过手动替换电阻 R = 10 Ω 同样可触发核对。
			await mounted.click("ohms-law-predict-double");
			assert.match(mounted.text("ohms-law-prediction-feedback"), /预测正确/);
			await mounted.click("ohms-law-resistor-10");
			assert.match(mounted.text("ohms-law-verification-summary"), /0\.30 A.*0\.60 A/);

			// 一键重置恢复初始电压、默认电阻与第 1 题未作答状态。
			await mounted.click("ohms-law-reset");
			assert.equal(mounted.text("ohms-law-voltage-readout"), "6 V");
			assert.equal(mounted.text("ohms-law-resistor-readout"), "10 Ω");
			assert.equal(mounted.text("ohms-law-current-readout"), "0.60 A");
			assert.match(mounted.text("ohms-law-prediction-prompt"), /10 Ω.*20 Ω/);
			assert.equal(mounted.host.querySelector('[data-testid="ohms-law-prediction-feedback"]'), null);
			assert.equal(mounted.button("ohms-law-predict-half").disabled, false);
			assert.equal(mounted.fetchCalls(), 0);
		} finally {
			await mounted.cleanup();
		}
	});
});
