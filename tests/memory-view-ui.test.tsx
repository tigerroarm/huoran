import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React, { act } from "react";
import { after, afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { HandbookReader } from "../components/huoran/handbook-reader.tsx";
import { MemoryBoard } from "../components/huoran/memory-board.tsx";
import type { HandbookRecord, LearnerMemory, LearnerMemoryEntry } from "../src/core/index.ts";

(globalThis as Record<string, unknown>).React = React;

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-memory-view-ui-"));
process.env.LH_DATA_DIR = DATA_DIR;
const { LearningLedger } = await import("../src/store/learning.ts");
const { writeLearnerMemory } = await import("../src/server/index.ts");
const { default: MemoryPage } = await import("../app/memory/page.tsx");

const AT = Date.parse("2026-12-27T04:00:00.000Z");

interface MountedDom {
	document: Document;
	rootEl: HTMLElement;
	render: (node: React.ReactNode) => Promise<void>;
	cleanup: () => Promise<void>;
}

const mounted: MountedDom[] = [];

async function mountInDom(options: { fetchImpl?: typeof fetch } = {}): Promise<MountedDom> {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	// linkedom 默认不在 document 上暴露 oninput；React 检测 "oninput" in document 才启用标准 input 事件监听。
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const win = dom.window as unknown as Record<string, unknown>;
	Object.defineProperty(win, "location", {
		configurable: true,
		value: { pathname: "/memory", href: "http://localhost:3000/memory" },
	});
	const globals: Record<string, unknown> = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		SVGElement: dom.window.SVGElement,
		Event: dom.window.Event,
		MouseEvent: dom.window.MouseEvent,
		navigator: { maxTouchPoints: 0, userAgent: "fixture" },
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: options.fetchImpl ?? (async () => new Response(null, { status: 404 })),
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const rootEl = dom.document.getElementById("root")!;
	const root = createRoot(rootEl);
	let cleaned = false;
	const cleanup = async () => {
		if (cleaned) return;
		cleaned = true;
		await act(async () => {
			root.unmount();
		});
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	const mountedDom: MountedDom = {
		document: dom.document,
		rootEl,
		render: async (node: React.ReactNode) => {
			await act(async () => {
				root.render(node);
			});
		},
		cleanup,
	};
	mounted.push(mountedDom);
	return mountedDom;
}

afterEach(async () => {
	while (mounted.length > 0) {
		await mounted.pop()!.cleanup();
	}
});

after(() => {
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

async function click(el: HTMLElement | null): Promise<void> {
	assert.ok(el, "期望找到可点击元素");
	await act(async () => {
		el.click();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

async function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
	await act(async () => {
		const proto = el instanceof window.HTMLTextAreaElement
			? window.HTMLTextAreaElement.prototype
			: window.HTMLInputElement.prototype;
		const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
		el.focus();
		if (setter) setter.call(el, value);
		else el.value = value;
		el.dispatchEvent(new window.Event("input", { bubbles: true }));
		el.dispatchEvent(new window.Event("change", { bubbles: true }));
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function findButton(root: ParentNode, pattern: RegExp): HTMLButtonElement {
	const buttons = [...root.querySelectorAll("button")];
	const found = buttons.find((button) => pattern.test((button.textContent ?? "").replace(/\s+/g, "")));
	assert.ok(found, `未找到匹配 ${pattern} 的按钮，现有按钮：${buttons.map((b) => b.textContent?.trim()).join(" | ")}`);
	return found as HTMLButtonElement;
}

function makeEntry(patch: Partial<LearnerMemoryEntry> & Pick<LearnerMemoryEntry, "id" | "kind" | "title" | "detail">): LearnerMemoryEntry {
	return {
		confidence: 0.8,
		source: "model",
		createdAt: "2026-12-26T08:00:00.000Z",
		updatedAt: "2026-12-26T08:00:00.000Z",
		...patch,
	};
}

function makeMemory(entries: LearnerMemoryEntry[]): LearnerMemory {
	return {
		version: 1,
		updatedAt: "2026-12-27T04:00:00.000Z",
		profile: { name: "小林", stage: "高二" },
		entries,
	};
}

function makeHandbook(): HandbookRecord {
	const chapter = {
		id: "ch_1",
		index: 0,
		title: "导数直觉",
		goal: "理解瞬时变化率",
		blocks: [{ id: "blk_1", type: "section" as const, title: "核心直觉", body: "平均变化率取极限就是导数。" }],
		updatedAt: "2026-12-27T00:00:00.000Z",
		generatedBy: "model" as const,
	};
	return {
		version: 1,
		id: "hb_memory_01",
		title: "微积分入门讲义",
		topic: "导数",
		status: "ready",
		outline: [{ title: chapter.title, goal: chapter.goal }],
		chapters: [chapter],
		createdAt: "2026-12-27T00:00:00.000Z",
		updatedAt: "2026-12-27T00:00:00.000Z",
	};
}

function sampleMemory(): LearnerMemory {
	return makeMemory([
		makeEntry({
			id: "mem_active_weak",
			kind: "weakness",
			title: "当前瓶颈",
			detail: "独立求导时还容易漏掉内层导数",
		}),
		makeEntry({
			id: "mem_active_strong",
			kind: "strength",
			title: "导数定义",
			detail: "能自己从极限推出导数定义",
			source: "answer",
			evidence: { source: "answer", outcome: "correct", detail: "独立答对", at: "2026-12-26T09:00:00.000Z" },
		}),
		makeEntry({
			id: "mem_prev_strong",
			kind: "strength",
			title: "此前掌握结论",
			detail: "模型猜已经会了",
			supersededByPractice: {
				topicId: "topic_guided",
				stage: "guided",
				at: AT,
				reason: "最近练习答错，退回引导下完成",
			},
			history: [
				{
					id: "rev_old_1",
					kind: "strength",
					title: "更早的旧版本",
					detail: "更早之前的说法",
					confidence: 0.7,
					createdAt: "2026-12-20T08:00:00.000Z",
					updatedAt: "2026-12-20T08:00:00.000Z",
				},
			],
		}),
		makeEntry({
			id: "mem_prev_weak",
			kind: "weakness",
			title: "此前薄弱结论",
			detail: "以前总忘记换积分上下限",
			supersededByPractice: {
				topicId: "topic_mastered",
				stage: "mastered",
				at: AT + 60_000,
				reason: "独立答对并通过延迟复习，稳定掌握",
			},
		}),
	]);
}

describe("MemoryBoard 只读视图：当前记忆与此前记录分开", () => {
	it("此前记录不参与当前筛选计数，并显示此前记录标签与最新练习状态时间", async () => {
		const dom = await mountInDom();
		await dom.render(<MemoryBoard initial={sampleMemory()} />);
		const text = dom.rootEl.textContent ?? "";

		assert.equal(dom.rootEl.querySelectorAll('[data-testid="memory-entry"]').length, 2);
		assert.equal(dom.rootEl.querySelectorAll('[data-testid="memory-previous-record"]').length, 2);

		const filterLabels = [...dom.rootEl.querySelectorAll('[aria-label="按类型筛选记忆"] button')]
			.map((button) => (button.textContent ?? "").replace(/\s+/g, ""));
		assert.ok(filterLabels.includes("全部2"), `筛选计数应按当前记忆统计：${filterLabels.join(" | ")}`);
		assert.ok(filterLabels.includes("卡点与易错1"));
		assert.ok(filterLabels.includes("已掌握1"));

		const currentText = [...dom.rootEl.querySelectorAll('[data-testid="memory-entry"]')]
			.map((node) => node.textContent ?? "")
			.join("\n");
		assert.match(currentText, /来源/);
		assert.match(currentText, /我的确认/);
		assert.match(currentText, /练习表现/);
		assert.match(currentText, /模型观察/);
		assert.match(currentText, /练习作答/);
		assert.match(currentText, /答对/);
		assert.doesNotMatch(currentText, /此前掌握结论|此前薄弱结论|记录置信度|把握程度/);
		assert.doesNotMatch(text, /记录置信度|把握程度/);

		const previousSection = dom.rootEl.querySelector('[data-testid="memory-previous-section"]');
		assert.ok(previousSection);
		const previousText = previousSection.textContent ?? "";
		assert.match(previousText, /此前记录/);
		assert.match(previousText, /此前记录 · 已经会了/);
		assert.match(previousText, /最新练习：引导下完成/);
		assert.match(previousText, /最新练习：稳定掌握/);
		assert.match(previousText, /最近练习答错，退回引导下完成/);
		assert.match(previousText, /更早记录（1）/);
		assert.match(previousText, /更早的旧版本/);
		assert.match(previousText, /此前确认过|还没确认/);
	});

	it("编辑和新增都带回全部条目，不丢此前记录与更早历史", async () => {
		const calls: Array<{ url: string; method: string; body?: { entries?: LearnerMemoryEntry[] } }> = [];
		const memory = sampleMemory();
		const dom = await mountInDom({
			fetchImpl: async (input, init) => {
				const method = init?.method ?? "GET";
				const body = init?.body ? JSON.parse(String(init.body)) as { entries?: LearnerMemoryEntry[] } : undefined;
				calls.push({ url: String(input), method, body });
				return Response.json({ memory });
			},
		});
		await dom.render(<MemoryBoard initial={memory} />);

		const currentCard = [...dom.rootEl.querySelectorAll('[data-testid="memory-entry"]')]
			.find((node) => node.textContent?.includes("当前瓶颈"));
		assert.ok(currentCard);
		await click(currentCard.querySelector('button[aria-label="修改：当前瓶颈"]'));
		const input = currentCard.querySelector("input") as HTMLInputElement;
		const textarea = currentCard.querySelector("textarea") as HTMLTextAreaElement;
		await setValue(input, "更新后的当前瓶颈");
		await setValue(textarea, "更新后的说明");
		await click(findButton(currentCard, /^保存$/));

		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.method, "PUT");
		assert.equal(calls[0]!.url, "/api/huoran/memory");
		const editedEntries = calls[0]!.body?.entries ?? [];
		assert.equal(editedEntries.length, memory.entries.length, "编辑不能漏掉此前记录");
		assert.equal(editedEntries.find((entry) => entry.id === "mem_active_weak")?.title, "更新后的当前瓶颈");
		assert.equal(editedEntries.find((entry) => entry.id === "mem_active_weak")?.detail, "更新后的说明");
		const keptPrevious = editedEntries.find((entry) => entry.id === "mem_prev_strong");
		assert.ok(keptPrevious, "此前记录必须随保存带回");
		assert.equal(keptPrevious.history?.[0]?.detail, "更早之前的说法", "旧版本历史必须保留");

		await click(findButton(dom.rootEl, /^手动添加$/));
		const addTitle = dom.rootEl.querySelector('input[placeholder^="一句话说清"]') as HTMLInputElement;
		const addDetail = dom.rootEl.querySelector('textarea[placeholder^="展开一点"]') as HTMLTextAreaElement;
		await setValue(addTitle, "手动记下的新卡点");
		await setValue(addDetail, "复习时总是忘记符号");
		await click(findButton(dom.rootEl, /^记下来$/));

		assert.equal(calls.length, 2);
		const addedEntries = calls[1]!.body?.entries ?? [];
		assert.equal(addedEntries.length, memory.entries.length + 1);
		assert.ok(addedEntries.some((entry) => entry.id === "mem_prev_weak"), "新增不能漏掉此前记录");
		assert.ok(addedEntries.some((entry) => entry.id === "mem_prev_strong" && entry.history?.length === 1));
		assert.ok(addedEntries.some((entry) => entry.title === "手动记下的新卡点" && entry.detail === "复习时总是忘记符号"));
	});

	it("此前记录仍可删除，且仅删除对应条目", async () => {
		const calls: string[] = [];
		const memory = sampleMemory();
		const dom = await mountInDom({
			fetchImpl: async (input, init) => {
				calls.push(`${init?.method ?? "GET"} ${String(input)}`);
				return Response.json({
					memory: {
						...memory,
						entries: memory.entries.filter((entry) => entry.id !== "mem_prev_strong"),
					},
				});
			},
		});
		await dom.render(<MemoryBoard initial={memory} />);
		await click(dom.rootEl.querySelector('button[aria-label="删除：此前掌握结论"]'));
		await click(findButton(dom.rootEl, /^确认删除$/));

		assert.equal(calls.length, 1);
		assert.match(calls[0]!, /^DELETE \/api\/huoran\/memory\?id=mem_prev_strong$/);
		assert.equal(dom.rootEl.querySelectorAll('[data-testid="memory-previous-record"]').length, 1);
		assert.ok(!dom.rootEl.textContent?.includes("此前掌握结论"));
	});

	it("只有此前记录时不渲染冗余空卡", async () => {
		const memory = makeMemory([sampleMemory().entries[3]!]);
		const dom = await mountInDom();
		await dom.render(<MemoryBoard initial={memory} />);
		assert.equal(dom.rootEl.querySelectorAll('[data-testid="memory-entry"]').length, 0);
		assert.equal(dom.rootEl.querySelectorAll('[data-testid="memory-previous-record"]').length, 1);
		assert.match(dom.rootEl.textContent ?? "", /当前没有进行中的记忆/);
		assert.doesNotMatch(dom.rootEl.textContent ?? "", /还没有记忆/);
	});
});

describe("HandbookReader 侧栏：过期结论不当作当前记忆", () => {
	it("只统计当前卡点与当前记忆，此前记录单列并显示最新练习状态与时间", async () => {
		const dom = await mountInDom();
		await dom.render(<HandbookReader initial={makeHandbook()} memory={sampleMemory()} />);
		const text = dom.rootEl.textContent ?? "";

		assert.match(text, /1 个当前卡点 · 2 条当前记忆/);
		assert.match(text, /2 条此前记录/);
		assert.equal(dom.rootEl.querySelectorAll('[data-testid="handbook-memory-card"]').length, 2);
		assert.equal(dom.rootEl.querySelectorAll('[data-testid="handbook-previous-record"]').length, 2);

		const currentText = [...dom.rootEl.querySelectorAll('[data-testid="handbook-memory-card"]')]
			.map((node) => node.textContent ?? "")
			.join("\n");
		assert.match(currentText, /来源/);
		assert.match(currentText, /我的确认/);
		assert.match(currentText, /练习表现/);
		assert.match(currentText, /模型观察/);
		assert.match(currentText, /练习作答/);
		assert.doesNotMatch(currentText, /此前掌握结论|此前薄弱结论|记录置信度|把握程度/);
		assert.doesNotMatch(text, /记录置信度|把握程度/);

		const previousSection = dom.rootEl.querySelector('[data-testid="handbook-previous-section"]');
		assert.ok(previousSection);
		const previousText = previousSection.textContent ?? "";
		assert.match(previousText, /此前记录/);
		assert.match(previousText, /最新练习：稳定掌握/);
		assert.match(previousText, /最新练习：引导下完成/);
		assert.match(previousText, /独立答对并通过延迟复习，稳定掌握/);
		assert.match(previousText, /更早 1 条/);
		const links = [...previousSection.querySelectorAll("a")].map((a) => a.getAttribute("href"));
		assert.ok(links.includes("/memory"));
		assert.match(previousText, /修改或删除/);
	});

	it("只有此前记录时不显示“还没有记录的卡点”空卡", async () => {
		const memory = makeMemory([sampleMemory().entries[3]!]);
		const dom = await mountInDom();
		await dom.render(<HandbookReader initial={makeHandbook()} memory={memory} />);
		assert.equal(dom.rootEl.querySelectorAll('[data-testid="handbook-memory-card"]').length, 0);
		assert.equal(dom.rootEl.querySelectorAll('[data-testid="handbook-previous-record"]').length, 1);
		assert.match(dom.rootEl.textContent ?? "", /0 个当前卡点 · 0 条当前记忆/);
		assert.doesNotMatch(dom.rootEl.textContent ?? "", /还没有记录的卡点/);
	});
});

describe("学习记忆页头计数", () => {
	it("被练习推翻的此前薄弱记录不计入当前卡点数量", async () => {
		fs.mkdirSync(path.join(DATA_DIR, "huoran"), { recursive: true });
		const ledger = new LearningLedger(path.join(DATA_DIR, "huoran", "learning.sqlite"));
		try {
			ledger.saveCourse({ id: "course_calc", title: "微积分", goal: "", minutes: 25, createdAt: AT - 1000 });
			ledger.saveTopic({
				id: "topic_mastered",
				courseId: "course_calc",
				title: "定积分",
				stage: "mastered",
				attempts: 1,
				independentCorrect: 1,
				activeErrors: 0,
				reason: "已独立答对并通过延迟复习，稳定掌握",
				prerequisites: [],
				lastAt: AT,
			});
		} finally {
			ledger.close();
		}
		writeLearnerMemory(makeMemory([
			makeEntry({
				id: "mem_page_current_weak",
				kind: "weakness",
				title: "当前链式法则卡点",
				detail: "求导容易漏乘内层",
			}),
			makeEntry({
				id: "mem_page_old_weak",
				kind: "weakness",
				conceptId: "topic_mastered",
				title: "此前换元卡点",
				detail: "换元总忘换上限",
			}),
		]));

		const pageEl = MemoryPage() as React.ReactElement<{ children: React.ReactNode }>;
		const headerEl = React.Children.toArray(pageEl.props.children)[0] as React.ReactElement<{ description: string }>;
		assert.match(headerEl.props.description, /现在有 1 个卡点被记着/);
		assert.doesNotMatch(headerEl.props.description, /2 个卡点/);
	});
});
