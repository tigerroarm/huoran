import React, { StrictMode, act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { SECANT_PLOT_BOUNDS, SecantTangentExplorer } from "../components/artifacts/secant-tangent-explorer.tsx";
import { DemoCarTrack } from "../components/huoran/demo-car-track.tsx";
import { DemoLesson } from "../components/huoran/demo-lesson.tsx";
import { secantRange } from "../lib/secant-range.ts";
import type { StudyUiBlock } from "../src/core/index.ts";

interface RafController {
	pendingCount: () => number;
	totalScheduled: () => number;
	totalCancelled: () => number;
	step: (ts: number) => Promise<boolean>;
	runUntilIdle: (opts?: { startTs?: number; frameMs?: number; maxFrames?: number; onFrame?: () => void }) => Promise<number>;
}

interface MountedExplorer {
	host: HTMLElement;
	raf: RafController;
	consoleErrors: string[];
	setReducedMotion: (reduced: boolean) => void;
	render: (node: React.ReactNode) => Promise<void>;
	slider: () => HTMLInputElement;
	dtBadgeText: () => string;
	secantSlopeText: () => string;
	errorText: () => string;
	playButton: () => HTMLButtonElement;
	resetButton: () => HTMLButtonElement;
	snapshotButtons: () => HTMLButtonElement[];
	click: (button: HTMLButtonElement) => Promise<void>;
	setRange: (value: number) => Promise<void>;
	cleanup: () => Promise<void>;
}

function toTicks(value: number): number {
	return Math.round(value * 100);
}

function assertOnGrid(value: number, min: number, max: number, step: number, context: string) {
	const vTicks = toTicks(value);
	const minTicks = toTicks(min);
	const maxTicks = toTicks(max);
	const stepTicks = toTicks(step);
	assert.ok(Math.abs(value * 100 - vTicks) < 1e-6, `${context}: ${value} 必须保持两位小数网格精度`);
	assert.ok(vTicks >= minTicks && vTicks <= maxTicks, `${context}: ${value} 越出 [${min}, ${max}]`);
	assert.equal((vTicks - minTicks) % stepTicks, 0, `${context}: ${value} 未对齐 min=${min}, step=${step}`);
}

/** 模拟真实浏览器 <input type="range"> 对非法/非步长 value 的取整行为，检验组件不会产出偏离网格的中间态。 */
function browserSnapRangeValue(slider: HTMLInputElement): number {
	const min = Number(slider.getAttribute("min"));
	const max = Number(slider.getAttribute("max"));
	const step = Number(slider.getAttribute("step"));
	const raw = Number(slider.value);
	const clamped = Math.min(max, Math.max(min, raw));
	const minTicks = toTicks(min);
	const stepTicks = Math.max(1, toTicks(step));
	const snappedTicks = minTicks + Math.round((clamped * 100 - minTicks) / stepTicks) * stepTicks;
	return Math.min(toTicks(max), Math.max(minTicks, snappedTicks)) / 100;
}

async function mountDom(opts: { reducedMotion?: boolean } = {}): Promise<MountedExplorer> {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });

	let reducedMotion = opts.reducedMotion ?? false;
	let nextRafId = 1;
	let totalScheduled = 0;
	let totalCancelled = 0;
	const pendingRafs = new Map<number, FrameRequestCallback>();

	const mockRequestAnimationFrame = (cb: FrameRequestCallback): number => {
		const id = nextRafId++;
		totalScheduled += 1;
		pendingRafs.set(id, cb);
		return id;
	};
	const mockCancelAnimationFrame = (id: number): void => {
		if (pendingRafs.delete(id)) {
			totalCancelled += 1;
		}
	};
	const mockMatchMedia = (query: string) => ({
		matches: query === "(prefers-reduced-motion: reduce)" ? reducedMotion : false,
		media: query,
		onchange: null,
		addListener: () => {},
		removeListener: () => {},
		addEventListener: () => {},
		removeEventListener: () => {},
		dispatchEvent: () => false,
	});

	const store = new Map<string, string>();
	const mockStorage = {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => {
			store.set(key, value);
		},
		removeItem: (key: string) => {
			store.delete(key);
		},
		clear: () => {
			store.clear();
		},
	};

	Object.assign(dom.window, {
		requestAnimationFrame: mockRequestAnimationFrame,
		cancelAnimationFrame: mockCancelAnimationFrame,
		matchMedia: mockMatchMedia,
		localStorage: mockStorage,
	});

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
		KeyboardEvent: dom.window.KeyboardEvent,
		requestAnimationFrame: mockRequestAnimationFrame,
		cancelAnimationFrame: mockCancelAnimationFrame,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	const consoleErrors: string[] = [];
	const originalConsoleError = console.error;
	console.error = (...args: unknown[]) => {
		consoleErrors.push(args.map((arg) => String(arg)).join(" "));
	};

	const { createRoot } = await import("react-dom/client");
	const host = dom.document.getElementById("root") as HTMLElement;
	const root = createRoot(host);
	const valueSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;

	const slider = () => {
		const el = host.querySelector<HTMLInputElement>('[data-testid="explorer-slider"]');
		assert.ok(el, "missing explorer-slider");
		return el;
	};
	const playButton = () => {
		const buttons = [...host.querySelectorAll<HTMLButtonElement>("button")];
		const found = buttons.find((btn) => {
			const label = btn.getAttribute("aria-label") ?? "";
			return label.includes("逼近动画") || label.includes("趋近");
		});
		assert.ok(found, "missing play/pause button");
		return found;
	};
	const resetButton = () => {
		const found = host.querySelector<HTMLButtonElement>('button[aria-label="重置 Δt"]');
		assert.ok(found, "missing reset button");
		return found;
	};
	const snapshotButtons = () =>
		[...host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];

	const step = async (ts: number): Promise<boolean> => {
		const first = pendingRafs.entries().next();
		if (first.done) return false;
		const [id, cb] = first.value;
		pendingRafs.delete(id);
		await act(async () => {
			cb(ts);
		});
		return true;
	};

	const raf: RafController = {
		pendingCount: () => pendingRafs.size,
		totalScheduled: () => totalScheduled,
		totalCancelled: () => totalCancelled,
		step,
		runUntilIdle: async ({ startTs = 0, frameMs = 60, maxFrames = 300, onFrame } = {}) => {
			let frames = 0;
			let ts = startTs;
			while (pendingRafs.size > 0 && frames < maxFrames) {
				await step(ts);
				frames += 1;
				ts += frameMs;
				onFrame?.();
			}
			return frames;
		},
	};

	return {
		host,
		raf,
		consoleErrors,
		setReducedMotion: (reduced) => {
			reducedMotion = reduced;
		},
		render: async (node) => {
			await act(async () => {
				root.render(node);
			});
		},
		slider,
		dtBadgeText: () => host.querySelector('[data-testid="explorer-dt-value"]')?.textContent?.trim() ?? "",
		secantSlopeText: () => host.querySelector('[data-testid="explorer-secant-slope"]')?.textContent?.trim() ?? "",
		errorText: () => host.querySelector('[data-testid="explorer-error"]')?.textContent?.trim() ?? "",
		playButton,
		resetButton,
		snapshotButtons,
		click: async (button) => {
			await act(async () => {
				button.click();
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
		cleanup: async () => {
			await act(async () => {
				root.unmount();
			});
			console.error = originalConsoleError;
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		},
	};
}

describe("SecantTangentExplorer boundary, snapshot, and animation correctness", () => {
	it("clamps out-of-bounds and dirty historical parameters inside [0.05, 1.50] and keeps SVG point Q in plot", async () => {
		const mounted = await mountDom();
		try {
			// 复现基线缺陷 secant-big40 以及越界、反转、非有限历史数据。
			const dirtyCases: StudyUiBlock[] = [
				{ type: "explorer", preset: "secant-tangent", min: -2, max: 40, step: 0.05, initial: 15 },
				{ type: "explorer", preset: "secant-tangent", min: 0, max: 10, step: -0.5, initial: 99 },
				{ type: "explorer", preset: "secant-tangent", min: 2.5, max: 0.01, step: 0.001, initial: Number.NaN },
				{ type: "explorer", preset: "secant-tangent", min: Number.NEGATIVE_INFINITY, max: Number.POSITIVE_INFINITY, step: 5, initial: -3 },
			];

			for (const block of dirtyCases) {
				const expected = secantRange(block);
				await mounted.render(<SecantTangentExplorer block={block} />);

				const slider = mounted.slider();
				assert.equal(Number(slider.getAttribute("min")), expected.min);
				assert.equal(Number(slider.getAttribute("max")), expected.max);
				assert.equal(Number(slider.getAttribute("step")), expected.step);
				assert.equal(Number(slider.value), expected.initial);
				assertOnGrid(expected.initial, expected.min, expected.max, expected.step, "dirty initial");

				// 读数与斜率必须落在有限可见范围，绝不重现 Δt = 15.00 / 斜率 17.00。
				assert.equal(mounted.dtBadgeText(), `Δt = ${expected.initial.toFixed(2)}`);
				assert.equal(mounted.secantSlopeText(), (2 + expected.initial).toFixed(2));
				assert.doesNotMatch(mounted.host.textContent ?? "", /NaN|Infinity|15\.00|17\.00/);

				// 坐标轴刻度移出 SVG 后，绘图区边界收紧至 SECANT_PLOT_BOUNDS（同时与 clipPath rect 一致）；
				// 等强校验 P 与 Q 两点圆心都完整落在真实绘图区内，绝不飞出画布。
				const clipRect = mounted.host.querySelector("svg clipPath rect");
				assert.ok(clipRect, "missing SVG plot clipPath rect");
				const clipX = Number(clipRect.getAttribute("x"));
				const clipY = Number(clipRect.getAttribute("y"));
				const clipW = Number(clipRect.getAttribute("width"));
				const clipH = Number(clipRect.getAttribute("height"));
				assert.equal(clipX, SECANT_PLOT_BOUNDS.xMin);
				assert.equal(clipX + clipW, SECANT_PLOT_BOUNDS.xMax);
				assert.equal(clipY, SECANT_PLOT_BOUNDS.yMin);
				assert.equal(clipY + clipH, SECANT_PLOT_BOUNDS.yMax);

				const circles = [...mounted.host.querySelectorAll("svg circle")];
				assert.equal(circles.length, 2, "P 与 Q 两点均应渲染");
				for (const [label, circle] of [["Q", circles[0]!], ["P", circles[1]!]] as const) {
					const cx = Number(circle.getAttribute("cx"));
					const cy = Number(circle.getAttribute("cy"));
					assert.ok(cx >= clipX && cx <= clipX + clipW, `${label}.cx=${cx} 必须落在绘图区横向边界 [${clipX}, ${clipX + clipW}] 内`);
					assert.ok(cy >= clipY && cy <= clipY + clipH, `${label}.cy=${cy} 必须落在绘图区纵向边界 [${clipY}, ${clipY + clipH}] 内`);
				}
			}
			assert.deepEqual(mounted.consoleErrors, []);
		} finally {
			await mounted.cleanup();
		}
	});

	it("matches custom min in default slider label and play button aria-label while honoring explicit paramLabel", async () => {
		const mounted = await mountDom();
		try {
			await mounted.render(
				<SecantTangentExplorer
					block={{ type: "explorer", preset: "secant-tangent", min: 0.25, max: 1.25, step: 0.05, initial: 0.8 }}
				/>,
			);

			const label = mounted.host.querySelector("label");
			assert.equal(label?.textContent?.trim(), "拖动 Δt → 0.25");
			assert.equal(mounted.playButton().getAttribute("aria-label"), "播放 Δt 趋近 0.25 动画");

			// 反例：默认文案不得硬编码残留 0.05。
			assert.doesNotMatch(label?.textContent ?? "", /0\.05/);
			assert.doesNotMatch(mounted.playButton().getAttribute("aria-label") ?? "", /0\.05/);

			// 播放中切换为暂停无障碍标签；手动指定 paramLabel 时保留用户文案，但播放按钮仍反映真实 min。
			await mounted.click(mounted.playButton());
			assert.equal(mounted.playButton().getAttribute("aria-label"), "暂停逼近动画");
			await mounted.click(mounted.playButton());
			assert.equal(mounted.playButton().getAttribute("aria-label"), "播放 Δt 趋近 0.25 动画");

			await mounted.render(
				<SecantTangentExplorer
					block={{
						type: "explorer",
						preset: "secant-tangent",
						min: 0.3,
						max: 1.2,
						step: 0.1,
						initial: 0.9,
						paramLabel: "自定义时间间隔 Δt",
					}}
				/>,
			);
			assert.equal(mounted.host.querySelector("label")?.textContent?.trim(), "自定义时间间隔 Δt");
			assert.equal(mounted.playButton().getAttribute("aria-label"), "播放 Δt 趋近 0.30 动画");
			assert.deepEqual(mounted.consoleErrors, []);
		} finally {
			await mounted.cleanup();
		}
	});

	it("renders only deduplicated real grid snapshots across off-grid steps, fine steps, and ultra-narrow ranges", async () => {
		const mounted = await mountDom();
		try {
			const cases: Array<{ name: string; block: StudyUiBlock; forbiddenLabels?: string[] }> = [
				{
					name: "错位粗步长（默认快照 1.00/0.50/0.20 均不在网格上）",
					block: { type: "explorer", preset: "secant-tangent", min: 0.05, max: 1.45, step: 0.2, initial: 0.85 },
					forbiddenLabels: ["Δt = 1.00", "Δt = 0.50", "Δt = 0.20"],
				},
				{
					name: "极窄单步区间 [0.20, 0.21]",
					block: { type: "explorer", preset: "secant-tangent", min: 0.2, max: 0.21, step: 0.01, initial: 0.21 },
				},
				{
					name: "上界极窄区间 [1.49, 1.50]",
					block: { type: "explorer", preset: "secant-tangent", min: 1.49, max: 1.5, step: 0.01, initial: 1.5 },
				},
				{
					name: "不可整除跨度（secantRange 自动截齐 max = 1.30）",
					block: { type: "explorer", preset: "secant-tangent", min: 0.1, max: 1.5, step: 0.3, initial: 0.7 },
				},
				{
					name: "非 0.05 倍数细步长 step = 0.07",
					block: { type: "explorer", preset: "secant-tangent", min: 0.1, max: 1.5, step: 0.07, initial: 0.8 },
					forbiddenLabels: ["Δt = 1.00", "Δt = 0.50", "Δt = 0.20", "Δt = 0.05"],
				},
				{
					name: "细步长自定义下界 step = 0.01",
					block: { type: "explorer", preset: "secant-tangent", min: 0.25, max: 1.25, step: 0.01, initial: 0.75 },
				},
			];

			for (const testCase of cases) {
				const range = secantRange(testCase.block);
				await mounted.render(<SecantTangentExplorer block={testCase.block} />);

				const buttons = mounted.snapshotButtons();
				assert.ok(buttons.length >= 2, `${testCase.name}: 至少保留 2 个有效网格快照`);

				const labels = buttons.map((btn) => btn.textContent?.trim() ?? "");
				const values = labels.map((text) => {
					const match = text.match(/^Δt = ([0-9]+\.[0-9]{2})$/);
					assert.ok(match, `${testCase.name}: 快照格式应为两位小数，实际 ${text}`);
					return Number(match[1]);
				});

				// 严格去重、严格降序，且每个值都精确落在真实网格上。
				assert.equal(new Set(values.map(toTicks)).size, values.length, `${testCase.name}: 快照不得重复 (${labels.join(", ")})`);
				for (let i = 0; i < values.length; i++) {
					assertOnGrid(values[i]!, range.min, range.max, range.step, testCase.name);
					if (i > 0) {
						assert.ok(values[i - 1]! > values[i]!, `${testCase.name}: 快照应保持降序`);
					}
				}
				for (const forbidden of testCase.forbiddenLabels ?? []) {
					assert.equal(labels.includes(forbidden), false, `${testCase.name}: 不得出现非网格快照 ${forbidden}`);
				}

				// 逐个点击快照：滑块、读数与 aria-pressed 必须精确命中该按钮且仅命中一个。
				for (const btn of buttons) {
					const expectedLabel = btn.textContent?.trim() ?? "";
					const expectedVal = Number(expectedLabel.replace("Δt = ", ""));
					await mounted.click(btn);
					assert.equal(mounted.dtBadgeText(), expectedLabel, `${testCase.name}: 点击快照后读数应完全一致`);
					assert.equal(Number(mounted.slider().value), expectedVal, `${testCase.name}: 点击快照后滑块应完全一致`);
					const pressed = mounted.snapshotButtons().filter((b) => b.getAttribute("aria-pressed") === "true");
					assert.equal(pressed.length, 1, `${testCase.name}: 点击 ${expectedLabel} 后应唯一激活对应快照`);
					assert.equal(pressed[0]?.textContent?.trim(), expectedLabel);
				}
			}

			// 反例：所有窄区间场景均不得触发 React duplicate key 报错。
			assert.deepEqual(mounted.consoleErrors, []);
		} finally {
			await mounted.cleanup();
		}
	});

	it("keeps readings, slider, and car callback synchronized per frame, supports pause/resume, and terminates cleanly under StrictMode", async () => {
		const mounted = await mountDom();
		try {
			// 用与 DemoLesson 一致的读取逻辑（优先读滑块 value）驱动小车，验证播放期间三方读数完全一致。
			function ExplorerWithCarHarness({ block }: { block: StudyUiBlock }) {
				const wrapRef = React.useRef<HTMLDivElement | null>(null);
				const [carDt, setCarDt] = React.useState(() => secantRange(block).initial);
				const syncCar = React.useCallback(() => {
					const slider = wrapRef.current?.querySelector<HTMLInputElement>('[data-testid="explorer-slider"]');
					if (!slider) return;
					const snapped = browserSnapRangeValue(slider);
					setCarDt((prev) => (prev === snapped ? prev : snapped));
				}, []);

				return (
					<div ref={wrapRef} data-testid="car-sync-harness">
						<DemoCarTrack dt={carDt} />
						<div onChange={syncCar} onInput={syncCar} onClick={() => queueMicrotask(syncCar)}>
							<SecantTangentExplorer block={block} />
						</div>
						<button type="button" data-testid="sync-car-probe" onClick={syncCar}>
							sync
						</button>
					</div>
				);
			}

			const block: StudyUiBlock = {
				type: "explorer",
				preset: "secant-tangent",
				min: 0.05,
				max: 1.5,
				step: 0.05,
				initial: 0.6,
			};
			await mounted.render(
				<StrictMode>
					<ExplorerWithCarHarness block={block} />
				</StrictMode>,
			);

			const syncProbe = () => {
				const btn = mounted.host.querySelector<HTMLButtonElement>('[data-testid="sync-car-probe"]');
				assert.ok(btn);
				return btn;
			};
			const assertTripleConsistent = async (stage: string) => {
				await mounted.click(syncProbe());
				const slider = mounted.slider();
				const sliderNum = Number(slider.value);
				const browserSnapped = browserSnapRangeValue(slider);
				assert.equal(sliderNum, browserSnapped, `${stage}: 滑块 value=${slider.value} 必须本身就是合法步长值，避免浏览器偷偷取整`);
				assertOnGrid(sliderNum, 0.05, 1.5, 0.05, stage);
				assert.equal(mounted.dtBadgeText(), `Δt = ${sliderNum.toFixed(2)}`, `${stage}: 徽章读数须与滑块一致`);
				assert.equal(mounted.secantSlopeText(), (2 + sliderNum).toFixed(2), `${stage}: 割线斜率须与滑块一致`);
				assert.match(
					mounted.host.querySelector('[data-testid="demo-car-avg-speed"]')?.textContent ?? "",
					new RegExp(`平均速度 ${(2 + sliderNum).toFixed(2).replace(".", "\\.")} m/s`),
					`${stage}: 小车平均速度须与割线读数一致`,
				);
			};

			// 启动播放并步进若干帧，在中间态暂停。
			await mounted.click(mounted.playButton());
			assert.equal(mounted.playButton().textContent?.trim(), "暂停");
			assert.ok(mounted.raf.pendingCount() > 0, "点击逼近后应注册 rAF");

			let ts = 0;
			for (let i = 0; i < 8; i++) {
				const ran = await mounted.raf.step(ts);
				assert.equal(ran, true);
				ts += 60;
				await assertTripleConsistent(`frame-${i}`);
			}
			const pausedDt = Number(mounted.slider().value);
			assert.ok(pausedDt < 0.6 && pausedDt > 0.05, `暂停时应处于中途网格刻度，实际 ${pausedDt}`);

			// 暂停后立即取消待执行 rAF，不再推进读数。
			const cancelledBefore = mounted.raf.totalCancelled();
			await mounted.click(mounted.playButton());
			assert.equal(mounted.playButton().textContent?.trim(), "逼近");
			assert.equal(mounted.raf.pendingCount(), 0, "暂停后不得残留未取消的 rAF");
			assert.ok(mounted.raf.totalCancelled() > cancelledBefore, "暂停应调用 cancelAnimationFrame");
			assert.equal(Number(mounted.slider().value), pausedDt);

			// 再次点击“逼近”应从暂停刻度继续（不跳回 max），直至落到 min 并立即停止 rAF。
			await mounted.click(mounted.playButton());
			assert.equal(Number(mounted.slider().value), pausedDt, "恢复播放不得错误重置回 max");
			assert.equal(mounted.playButton().textContent?.trim(), "暂停");

			const frames = await mounted.raf.runUntilIdle({
				startTs: ts,
				frameMs: 60,
				maxFrames: 120,
				onFrame: () => {
					const val = Number(mounted.slider().value);
					assertOnGrid(val, 0.05, 1.5, 0.05, "resume-frame");
					assert.equal(mounted.dtBadgeText(), `Δt = ${val.toFixed(2)}`);
				},
			});
			assert.ok(frames > 0 && frames < 120, `动画应在有限帧内自然终止，实际帧数 ${frames}`);
			assert.equal(mounted.raf.pendingCount(), 0, "到达 min 后必须停止继续调度 rAF（禁止 updater 副作用失效导致死循环）");
			assert.equal(mounted.playButton().textContent?.trim(), "逼近");
			assert.equal(Number(mounted.slider().value), 0.05);
			await assertTripleConsistent("finished");

			// 在 min 处再次点击“逼近”应从 max 重播，并再次干净终止于 min。
			await mounted.click(mounted.playButton());
			assert.equal(Number(mounted.slider().value), 1.5);
			await mounted.raf.runUntilIdle({ startTs: 0, frameMs: 60, maxFrames: 150 });
			assert.equal(mounted.raf.pendingCount(), 0);
			assert.equal(mounted.playButton().textContent?.trim(), "逼近");
			assert.equal(Number(mounted.slider().value), 0.05);
			await assertTripleConsistent("replayed");

			assert.deepEqual(mounted.consoleErrors, []);
		} finally {
			await mounted.cleanup();
		}
	});

	it("handles fine step near min and ultra-narrow interval playback without premature jump or rAF leak", async () => {
		const mounted = await mountDom();
		try {
			// 细步长 step = 0.01，当前 dt = 0.06（仅比 min = 0.05 大一个细步长）：
			// 点击逼近不应误判为已到 min 而跳回 max = 0.20，而是平滑收敛到 0.05 并停止。
			await mounted.render(
				<SecantTangentExplorer
					block={{ type: "explorer", preset: "secant-tangent", min: 0.05, max: 0.2, step: 0.01, initial: 0.06 }}
				/>,
			);
			await mounted.click(mounted.playButton());
			assert.equal(Number(mounted.slider().value), 0.06, "细步长距 min 一步时不应误跳回 max");
			await mounted.raf.runUntilIdle({ startTs: 0, frameMs: 60, maxFrames: 100 });
			assert.equal(mounted.raf.pendingCount(), 0);
			assert.equal(mounted.playButton().textContent?.trim(), "逼近");
			assert.equal(Number(mounted.slider().value), 0.05);
			assert.equal(mounted.dtBadgeText(), "Δt = 0.05");

			// 极窄单步区间 [0.20, 0.21]，从 0.21 播放到 0.20 后正常停止，不泄漏 rAF。
			await mounted.render(
				<SecantTangentExplorer
					block={{ type: "explorer", preset: "secant-tangent", min: 0.2, max: 0.21, step: 0.01, initial: 0.21 }}
				/>,
			);
			await mounted.click(mounted.playButton());
			assert.equal(mounted.playButton().textContent?.trim(), "暂停");
			const frames = await mounted.raf.runUntilIdle({ startTs: 0, frameMs: 60, maxFrames: 120 });
			assert.ok(frames > 0 && frames < 120);
			assert.equal(mounted.raf.pendingCount(), 0);
			assert.equal(mounted.playButton().textContent?.trim(), "逼近");
			assert.equal(Number(mounted.slider().value), 0.2);
			assert.equal(mounted.dtBadgeText(), "Δt = 0.20");
			assert.deepEqual(mounted.consoleErrors, []);
		} finally {
			await mounted.cleanup();
		}
	});

	it("lands deterministically on min without scheduling rAF or flashing to max when prefers-reduced-motion is enabled", async () => {
		const mounted = await mountDom({ reducedMotion: true });
		try {
			await mounted.render(
				<SecantTangentExplorer
					block={{ type: "explorer", preset: "secant-tangent", min: 0.25, max: 1.25, step: 0.05, initial: 0.9 }}
				/>,
			);
			const scheduledBefore = mounted.raf.totalScheduled();

			// 第一次点击“逼近”：立即到达确定终态 min = 0.25，不进入播放态，不调度 rAF。
			await mounted.click(mounted.playButton());
			assert.equal(Number(mounted.slider().value), 0.25);
			assert.equal(mounted.dtBadgeText(), "Δt = 0.25");
			assert.equal(mounted.secantSlopeText(), "2.25");
			assert.equal(mounted.playButton().textContent?.trim(), "逼近");
			assert.equal(mounted.raf.totalScheduled(), scheduledBefore);
			assert.equal(mounted.raf.pendingCount(), 0);

			// 已在 min 再次点击“逼近”：保持确定终态 min = 0.25，不得跳回 max = 1.25。
			await mounted.click(mounted.playButton());
			assert.equal(Number(mounted.slider().value), 0.25);
			assert.equal(mounted.dtBadgeText(), "Δt = 0.25");
			assert.equal(mounted.playButton().textContent?.trim(), "逼近");
			assert.equal(mounted.raf.totalScheduled(), scheduledBefore);

			// 重置仍可回到归一化初始值 0.90。
			await mounted.click(mounted.resetButton());
			assert.equal(Number(mounted.slider().value), 0.9);
			assert.equal(mounted.dtBadgeText(), "Δt = 0.90");
			assert.deepEqual(mounted.consoleErrors, []);
		} finally {
			await mounted.cleanup();
		}
	});

	it("keeps DemoLesson car track aligned with SecantTangentExplorer during reduced-motion approach and slider interaction", async () => {
		const mounted = await mountDom({ reducedMotion: true });
		try {
			await mounted.render(<DemoLesson initialStep="explore" homeHref={null} showHeader={false} />);
			assert.equal(mounted.dtBadgeText(), "Δt = 1.00");
			assert.match(mounted.host.querySelector('[data-testid="demo-car-avg-speed"]')?.textContent ?? "", /3\.00 m\/s/);

			// 点击“逼近”在减少动态效果下直接收敛到 0.05，示范课小车通过点击微任务同步到 2.05 m/s。
			await mounted.click(mounted.playButton());
			await act(async () => {
				await Promise.resolve();
			});
			assert.equal(mounted.dtBadgeText(), "Δt = 0.05");
			assert.equal(Number(mounted.slider().value), 0.05);
			assert.match(mounted.host.querySelector('[data-testid="demo-car-avg-speed"]')?.textContent ?? "", /2\.05 m\/s/);

			// 重置回到 1.00，小车同步回到 3.00 m/s。
			await mounted.click(mounted.resetButton());
			await act(async () => {
				await Promise.resolve();
			});
			assert.equal(mounted.dtBadgeText(), "Δt = 1.00");
			assert.match(mounted.host.querySelector('[data-testid="demo-car-avg-speed"]')?.textContent ?? "", /3\.00 m\/s/);
			assert.deepEqual(mounted.consoleErrors, []);
		} finally {
			await mounted.cleanup();
		}
	});

	it("keeps narrow-container readability with HTML 12px axes, sparse ticks, short P/Q badges, and live synchronized summary", async () => {
		const mounted = await mountDom();
		try {
			await mounted.render(
				<SecantTangentExplorer
					block={{ type: "explorer", preset: "secant-tangent", min: 0.1, max: 1.5, step: 0.05, initial: 1.35 }}
				/>,
			);

			// 反例约束：SVG 内不得残留随 viewBox 缩小的 <text>，避免 320px 对话（194px 图框）下缩至 3px 读不清。
			const svg = mounted.host.querySelector<SVGSVGElement>('[data-testid="secant-chart-svg"]');
			assert.ok(svg, "missing secant-chart-svg");
			assert.equal(svg.querySelectorAll("text").length, 0, "割线图刻度与点标注必须由 HTML text-xs 承载，不得使用 SVG <text>");

			const card = mounted.host.querySelector<HTMLElement>('[data-testid="secant-chart-card"]');
			assert.ok(card?.className.split(/\s+/).includes("@container"), "割线图框必须按容器宽度响应式切换");
			assert.equal(mounted.host.querySelector('[data-testid="secant-axis-header"]')?.textContent?.trim(), "s(t)t (s)");

			// 纵刻度：窄容器隐藏中间 2/4 仅留 0/6，桌面（@sm）显示完整 0/2/4/6。
			const yTicks = [...mounted.host.querySelectorAll<HTMLElement>('[data-testid="secant-y-ticks"] > span')];
			assert.deepEqual(yTicks.map((el) => el.textContent?.trim()), ["0", "2", "4", "6"]);
			for (const el of yTicks) {
				const label = el.textContent?.trim();
				const tokens = el.className.split(/\s+/);
				if (label === "2" || label === "4") {
					assert.ok(tokens.includes("hidden") && tokens.includes("@sm:inline"), `窄容器应隐藏中间纵刻度 ${label}`);
				} else {
					assert.equal(tokens.includes("hidden"), false, `关键纵刻度 ${label} 在窄容器应保持可见`);
				}
			}

			// 横刻度：窄容器仅留等步长 0 / 1.0 / 2.0 且首刻度贴左，桌面显示全部 6 刻度。
			const xTicks = [...mounted.host.querySelectorAll<HTMLElement>('[data-testid="secant-x-ticks"] > span')];
			assert.deepEqual(xTicks.map((el) => el.textContent?.trim()), ["0", "0.5", "1.0", "1.5", "2.0", "2.5"]);
			assert.ok(xTicks[0]!.className.split(/\s+/).includes("left-0"), "首横刻度应左贴边防止裁切");
			for (const el of xTicks) {
				const label = el.textContent?.trim();
				const tokens = el.className.split(/\s+/);
				if (label === "0.5" || label === "1.5" || label === "2.5") {
					assert.ok(tokens.includes("hidden") && tokens.includes("@sm:inline"), `窄容器应隐藏中间横刻度 ${label}`);
				} else {
					assert.equal(tokens.includes("hidden"), false, `关键横刻度 ${label} 在窄容器应保持可见`);
				}
			}

			// 点旁短 P/Q 标识（窄容器 @sm:hidden）与完整坐标（桌面 hidden @sm:inline）并存，不重叠。
			const pLabel = mounted.host.querySelector<HTMLElement>('[data-testid="secant-point-p-label"]');
			const qLabel = mounted.host.querySelector<HTMLElement>('[data-testid="secant-point-q-label"]');
			assert.ok(pLabel && qLabel, "missing P/Q HTML labels");
			assert.equal(pLabel.querySelector(".\\@sm\\:hidden")?.textContent?.trim(), "P");
			assert.equal(pLabel.querySelector(".hidden")?.textContent?.trim(), "P(1, 1)");
			assert.equal(qLabel.querySelector(".\\@sm\\:hidden")?.textContent?.trim(), "Q");
			assert.equal(qLabel.querySelector(".hidden")?.textContent?.trim(), "Q(2.35, 5.52)");

			// 图下同步实时读数条在窄容器可见（@sm:hidden），并随滑块拖动实时更新。
			const summary = mounted.host.querySelector<HTMLElement>('[data-testid="secant-plot-summary"]');
			assert.ok(summary, "missing secant-plot-summary");
			assert.ok(summary.className.split(/\s+/).includes("@sm:hidden"), "图下同步条仅在窄容器展示，保持桌面布局不变");
			assert.match(summary.textContent ?? "", /P\(1, 1\)/);
			assert.match(summary.textContent ?? "", /Q\(2\.35, 5\.52\)/);
			assert.match(summary.textContent ?? "", /Δt = 1\.35/);
			assert.match(summary.textContent ?? "", /Δs = 4\.52/);

			// 拖动到极小 Δt = 0.25：Q 标注切至点右侧避让左侧 P 标注，图下同步读数实时更新。
			await mounted.setRange(0.25);
			assert.equal(qLabel.querySelector(".hidden")?.textContent?.trim(), "Q(1.25, 1.56)");
			assert.ok(qLabel.style.left, "Δt <= 0.5 时 Q 标注应定位在点右侧避开左侧 P 标注");
			assert.equal(qLabel.style.right, "");
			assert.match(summary.textContent ?? "", /Q\(1\.25, 1\.56\)/);
			assert.match(summary.textContent ?? "", /Δt = 0\.25/);
			assert.match(summary.textContent ?? "", /Δs = 0\.56/);
			assert.deepEqual(mounted.consoleErrors, []);
		} finally {
			await mounted.cleanup();
		}
	});
});
