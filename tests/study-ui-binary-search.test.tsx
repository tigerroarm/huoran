import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import {
	BINARY_SEARCH_ARRAY,
	BINARY_SEARCH_TARGETS,
	BinarySearchExplorer,
	buildBinarySearchSteps,
} from "../components/artifacts/binary-search-explorer.tsx";
import { ExplorerWidget } from "../components/artifacts/explorer-widget.tsx";
import { StudyUiCard } from "../components/artifacts/study-ui-card.tsx";
import { ChatActionsContext } from "../components/chat.tsx";
import type { ArtifactPartProps } from "../src/core/index.ts";

interface MountedWidget {
	host: HTMLElement;
	render: (node: React.ReactNode) => Promise<void>;
	click: (selector: string) => Promise<void>;
	text: (testId: string) => string;
	button: (testId: string) => HTMLButtonElement;
	fetchCalls: () => number;
	cleanup: () => Promise<void>;
}

async function mountWidget(): Promise<MountedWidget> {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	Object.defineProperty(dom.window, "location", {
		configurable: true,
		value: { pathname: "/chat/chat_binary", href: "http://localhost/chat/chat_binary" },
	});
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
			throw new Error("binary-search explorer must stay offline");
		},
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const root = createRoot(dom.document.getElementById("root")!);
	const host = dom.document.getElementById("root") as HTMLElement;
	const button = (testId: string) => {
		const found = host.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
		assert.ok(found, `missing button ${testId}`);
		return found;
	};
	return {
		host,
		render: async (node) => {
			await act(async () => {
				root.render(node);
			});
		},
		click: async (selector) => {
			await act(async () => {
				button(selector).click();
			});
		},
		text: (testId) => {
			const found = host.querySelector(`[data-testid="${testId}"]`);
			assert.ok(found, `missing element ${testId}`);
			return found.textContent?.replace(/\s+/g, " ").trim() ?? "";
		},
		button,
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

function activePseudocodeLine(host: HTMLElement): string {
	const active = host.querySelector('[data-testid="binary-search-pseudocode"] [aria-current="step"]');
	return active?.getAttribute("data-line") ?? "";
}

function partWithBinarySearch(): ArtifactPartProps["part"] {
	const persisted = JSON.stringify({
		version: 1,
		title: "二分查找",
		layout: "focus",
		blocks: [
			{
				type: "explorer",
				title: "在有序数组里查找目标数",
				preset: "binary-search",
				caption: "每比较一次都能排除一半区间。",
			},
		],
	});
	return {
		type: "tool-study_ui",
		state: "output-available",
		toolCallId: "call_binary_search",
		output: JSON.parse(persisted) as unknown,
	};
}

describe("binary-search explorer steps", () => {
	it("builds real step states for a found target and a not-found boundary", () => {
		assert.deepEqual([...BINARY_SEARCH_ARRAY], [2, 5, 8, 12, 16, 23, 38, 56]);
		assert.deepEqual([...BINARY_SEARCH_TARGETS], [56, 30]);

		const found = buildBinarySearchSteps(BINARY_SEARCH_ARRAY, 56);
		assert.deepEqual(
			found.map((step) => [step.low, step.high, step.mid, step.value, step.outcome, step.line]),
			[
				[0, 7, 3, 12, "right", 5],
				[4, 7, 5, 23, "right", 5],
				[6, 7, 6, 38, "right", 5],
				[7, 7, 7, 56, "found", 4],
			],
		);

		const missing = buildBinarySearchSteps(BINARY_SEARCH_ARRAY, 30);
		assert.deepEqual(
			missing.map((step) => [step.low, step.high, step.mid, step.value, step.outcome, step.line]),
			[
				[0, 7, 3, 12, "right", 5],
				[4, 7, 5, 23, "right", 5],
				[6, 7, 6, 38, "left", 6],
				[6, 5, null, null, "not-found", 7],
			],
		);
	});
});

describe("binary-search explorer interactions", () => {
	it("renders through StudyUiCard, steps forward/back/reset, predicts with feedback, and stays offline", async () => {
		const mounted = await mountWidget();
		try {
			await mounted.render(
				<ChatActionsContext.Provider
					value={{ chatId: "chat_binary", syncFromServer: async () => {}, sendText: () => {}, openSetup: () => {} }}
				>
					<StudyUiCard part={partWithBinarySearch()} />
				</ChatActionsContext.Provider>,
			);

			assert.ok(mounted.host.querySelector('[data-testid="explorer-widget"][data-preset="binary-search"]'));
			assert.match(mounted.host.textContent ?? "", /每比较一次都能排除一半区间/);
			assert.equal(mounted.text("binary-search-low"), "0");
			assert.equal(mounted.text("binary-search-high"), "7");
			assert.equal(mounted.text("binary-search-mid"), "3 → 12");
			assert.equal(mounted.text("binary-search-step"), "第 1 / 4 步");
			assert.equal(activePseudocodeLine(mounted.host), "5");
			assert.equal(mounted.button("binary-search-prev").disabled, true);
			assert.equal(mounted.button("binary-search-next").disabled, false);

			// 预测错误与正确都要给出明确文字反馈，不只依赖颜色。
			await mounted.click("binary-search-predict-left");
			assert.match(mounted.text("binary-search-feedback"), /判断有误/);
			assert.match(mounted.text("binary-search-feedback"), /去右半区/);
			await mounted.click("binary-search-predict-right");
			assert.match(mounted.text("binary-search-feedback"), /判断正确/);
			assert.match(mounted.text("binary-search-feedback"), /右半区/);

			// 下一步：真实更新边界、中点与伪代码行；预测反馈为当前步骤服务，前进后清除。
			await mounted.click("binary-search-next");
			assert.equal(mounted.text("binary-search-low"), "4");
			assert.equal(mounted.text("binary-search-high"), "7");
			assert.equal(mounted.text("binary-search-mid"), "5 → 23");
			assert.equal(mounted.text("binary-search-step"), "第 2 / 4 步");
			assert.equal(activePseudocodeLine(mounted.host), "5");
			assert.equal(mounted.host.querySelector('[data-testid="binary-search-feedback"]'), null);
			assert.equal(mounted.button("binary-search-prev").disabled, false);

			await mounted.click("binary-search-next");
			assert.equal(mounted.text("binary-search-mid"), "6 → 38");
			await mounted.click("binary-search-next");
			assert.equal(mounted.text("binary-search-low"), "7");
			assert.equal(mounted.text("binary-search-high"), "7");
			assert.equal(mounted.text("binary-search-mid"), "7 → 56");
			assert.equal(activePseudocodeLine(mounted.host), "4");
			assert.match(mounted.text("binary-search-result"), /命中/);
			assert.match(mounted.text("binary-search-result"), /返回下标 7/);
			assert.equal(mounted.button("binary-search-next").disabled, true);
			assert.equal(mounted.host.querySelector('[data-testid="binary-search-predict-left"]'), null);

			await mounted.click("binary-search-prev");
			assert.equal(mounted.text("binary-search-mid"), "6 → 38");
			await mounted.click("binary-search-reset");
			assert.equal(mounted.text("binary-search-mid"), "3 → 12");
			assert.equal(mounted.text("binary-search-step"), "第 1 / 4 步");
			assert.equal(activePseudocodeLine(mounted.host), "5");
			assert.equal(mounted.text("binary-search-target-56"), "56");
			assert.equal(mounted.button("binary-search-target-56").getAttribute("aria-pressed"), "true");

			// 触控目标使用 Button 且移动端至少 44px 高，原生按钮支持键盘 Enter/Space。
			for (const target of mounted.host.querySelectorAll<HTMLButtonElement>("button")) {
				assert.equal(target.getAttribute("type"), "button");
				assert.ok(target.className.split(/\s+/).includes("min-h-11"), "button keeps 44px mobile touch target");
			}
			assert.equal(mounted.fetchCalls(), 0);
		} finally {
			await mounted.cleanup();
		}
	});

	it("shows the not-found boundary for an absent target and allows target switch/reset", async () => {
		const mounted = await mountWidget();
		try {
			await mounted.render(<BinarySearchExplorer block={{ type: "explorer", preset: "binary-search" }} />);

			await mounted.click("binary-search-target-30");
			assert.equal(mounted.text("binary-search-target-value"), "30");
			assert.equal(mounted.text("binary-search-step"), "第 1 / 4 步");
			assert.equal(activePseudocodeLine(mounted.host), "5");
			await mounted.click("binary-search-next");
			await mounted.click("binary-search-next");
			assert.equal(mounted.text("binary-search-low"), "6");
			assert.equal(mounted.text("binary-search-high"), "7");
			assert.equal(mounted.text("binary-search-mid"), "6 → 38");
			assert.equal(activePseudocodeLine(mounted.host), "6");
			await mounted.click("binary-search-predict-right");
			assert.match(mounted.text("binary-search-feedback"), /判断有误/);
			assert.match(mounted.text("binary-search-feedback"), /比目标大.*左半区/);
			await mounted.click("binary-search-predict-left");
			assert.match(mounted.text("binary-search-feedback"), /判断正确/);
			assert.match(mounted.text("binary-search-feedback"), /目标只能在左半区/);

			await mounted.click("binary-search-next");
			assert.equal(mounted.text("binary-search-low"), "6");
			assert.equal(mounted.text("binary-search-high"), "5");
			assert.equal(mounted.text("binary-search-mid"), "—");
			assert.equal(activePseudocodeLine(mounted.host), "7");
			assert.match(mounted.text("binary-search-result"), /未找到/);
			assert.match(mounted.text("binary-search-result"), /low = 6 > high = 5/);
			assert.equal(mounted.button("binary-search-next").disabled, true);
			assert.equal(mounted.host.querySelector('[data-testid="binary-search-cell-6"]')?.getAttribute("data-in-range"), "false");
			assert.match(mounted.text("binary-search-cell-6"), /low/);
			assert.match(mounted.text("binary-search-cell-5"), /high/);

			await mounted.click("binary-search-reset");
			assert.equal(mounted.text("binary-search-target-value"), "56");
			assert.equal(mounted.text("binary-search-low"), "0");
			assert.equal(mounted.text("binary-search-high"), "7");
			assert.equal(mounted.text("binary-search-mid"), "3 → 12");
			assert.equal(mounted.text("binary-search-step"), "第 1 / 4 步");
			assert.equal(mounted.fetchCalls(), 0);
		} finally {
			await mounted.cleanup();
		}
	});
});
