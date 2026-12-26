import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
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
const { writeHandbook, writeLearnerMemory } = await import("../src/server/index.ts");
const { default: MemoryPage } = await import("../app/memory/page.tsx");
const { default: HandbookPage } = await import("../app/handbooks/[id]/page.tsx");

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

	it("编辑仅提交单条最小字段与原始 updatedAt，新增走 POST 并保留此前记录与更早历史", async () => {
		const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
		const initial = sampleMemory();
		const editedEntry: LearnerMemoryEntry = {
			...initial.entries[0]!,
			title: "更新后的当前瓶颈",
			detail: "更新后的说明",
			updatedAt: "2026-12-27T05:00:00.000Z",
			source: "learner",
			confirmedByLearner: true,
		};
		const afterEdit: LearnerMemory = {
			...initial,
			updatedAt: "2026-12-27T05:00:00.000Z",
			entries: [editedEntry, ...initial.entries.slice(1)],
		};
		const createdEntry = makeEntry({
			id: "mem_manual_added",
			kind: "weakness",
			title: "手动记下的新卡点",
			detail: "复习时总是忘记符号",
			source: "learner",
			confirmedByLearner: true,
			updatedAt: "2026-12-27T05:05:00.000Z",
		});
		const afterAdd: LearnerMemory = {
			...afterEdit,
			updatedAt: "2026-12-27T05:05:00.000Z",
			entries: [createdEntry, ...afterEdit.entries],
		};

		const dom = await mountInDom({
			fetchImpl: async (input, init) => {
				const method = init?.method ?? "GET";
				const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
				calls.push({ url: String(input), method, body });
				if (method === "PUT") return Response.json({ memory: afterEdit });
				if (method === "POST") return Response.json({ entry: createdEntry, memory: afterAdd }, { status: 201 });
				return Response.json({ memory: initial });
			},
		});
		await dom.render(<MemoryBoard initial={initial} />);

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
		// 反例约束：编辑不得整包提交其它条目、profile、history 或伪造客户端 updatedAt。
		assert.deepEqual(Object.keys(calls[0]!.body ?? {}), ["entries"]);
		const editedEntries = (calls[0]!.body?.entries ?? []) as Array<Record<string, unknown>>;
		assert.equal(editedEntries.length, 1, "单条编辑只允许提交当前这一条，不得附带其它条目");
		assert.deepEqual(Object.keys(editedEntries[0]!).sort(), ["detail", "id", "kind", "title", "updatedAt"]);
		assert.deepEqual(editedEntries[0], {
			id: "mem_active_weak",
			updatedAt: "2026-12-26T08:00:00.000Z",
			kind: "weakness",
			title: "更新后的当前瓶颈",
			detail: "更新后的说明",
		});
		assert.equal(dom.rootEl.querySelectorAll('[data-testid="memory-previous-record"]').length, 2);
		assert.match(dom.rootEl.textContent ?? "", /更早的旧版本/);

		await click(findButton(dom.rootEl, /^手动添加$/));
		const addTitle = dom.rootEl.querySelector('input[placeholder^="一句话说清"]') as HTMLInputElement;
		const addDetail = dom.rootEl.querySelector('textarea[placeholder^="展开一点"]') as HTMLTextAreaElement;
		await setValue(addTitle, "手动记下的新卡点");
		await setValue(addDetail, "复习时总是忘记符号");
		await click(findButton(dom.rootEl, /^记下来$/));

		assert.equal(calls.length, 2);
		assert.equal(calls[1]!.method, "POST", "手动新增必须走 POST，不得用整包 PUT");
		assert.equal(calls[1]!.url, "/api/huoran/memory");
		assert.deepEqual(calls[1]!.body, {
			kind: "weakness",
			title: "手动记下的新卡点",
			detail: "复习时总是忘记符号",
			confidence: 0.8,
		});
		assert.equal(dom.rootEl.querySelectorAll('[data-testid="memory-entry"]').length, 3);
		assert.equal(dom.rootEl.querySelectorAll('[data-testid="memory-previous-record"]').length, 2);
		assert.match(dom.rootEl.textContent ?? "", /手动记下的新卡点/);
		assert.match(dom.rootEl.textContent ?? "", /更早的旧版本/);
	});

	it("此前记录仍可删除，且仅删除对应条目并带编码后的 id 与 updatedAt", async () => {
		const calls: string[] = [];
		const base = sampleMemory();
		const targetUpdatedAt = "2026-12-26T08:00:00+08:00";
		const memory: LearnerMemory = {
			...base,
			entries: base.entries.map((entry) =>
				entry.id === "mem_prev_strong" ? { ...entry, updatedAt: targetUpdatedAt } : entry,
			),
		};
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
		assert.equal(
			calls[0],
			`DELETE /api/huoran/memory?id=${encodeURIComponent("mem_prev_strong")}&updatedAt=${encodeURIComponent(targetUpdatedAt)}`,
		);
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

function findProfileInput(root: ParentNode, labelText: string): HTMLInputElement {
	const labels = [...root.querySelectorAll("label")];
	const label = labels.find((item) => item.textContent?.includes(labelText));
	assert.ok(label, `未找到档案字段 ${labelText}`);
	const input = label.querySelector("input");
	assert.ok(input, `档案字段 ${labelText} 缺少输入框`);
	return input as HTMLInputElement;
}

describe("MemoryBoard 并发防误覆盖、删除冲突与断网重试", () => {
	it("编辑条目遇 409（他处已更新）时保留草稿、展示最新值，并支持采用最新版或核对后再提交", async () => {
		const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
		const initial = sampleMemory();
		const serverUpdatedEntry: LearnerMemoryEntry = {
			...initial.entries[0]!,
			title: "别处刚改过的瓶颈",
			detail: "别处刚补充的详细说明",
			updatedAt: "2026-12-27T05:10:00.000Z",
		};
		const siblingUpdatedEntry = makeEntry({
			id: "mem_goal_a",
			kind: "goal",
			title: "A 标签改好的学习目标",
			detail: "冲刺期末高数 90 分",
			updatedAt: "2026-12-27T05:09:00.000Z",
		});
		const conflictMemory: LearnerMemory = {
			...initial,
			updatedAt: "2026-12-27T05:10:00.000Z",
			entries: [serverUpdatedEntry, siblingUpdatedEntry, ...initial.entries.slice(1)],
		};
		const finalEntry: LearnerMemoryEntry = {
			...serverUpdatedEntry,
			title: "核对后合并的新瓶颈",
			detail: "我写的新草稿内容",
			updatedAt: "2026-12-27T05:12:00.000Z",
		};
		const finalMemory: LearnerMemory = {
			...conflictMemory,
			updatedAt: "2026-12-27T05:12:00.000Z",
			entries: [finalEntry, siblingUpdatedEntry, ...initial.entries.slice(1)],
		};

		let step = 0;
		const dom = await mountInDom({
			fetchImpl: async (_input, init) => {
				step += 1;
				const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				calls.push({ method: init?.method ?? "GET", body });
				if (step === 1) {
					return Response.json({ error: "这条记忆刚被更新", memory: conflictMemory }, { status: 409 });
				}
				return Response.json({ memory: finalMemory });
			},
		});
		await dom.render(<MemoryBoard initial={initial} />);

		const card = [...dom.rootEl.querySelectorAll('[data-testid="memory-entry"]')]
			.find((node) => node.textContent?.includes("当前瓶颈"));
		assert.ok(card);
		await click(card.querySelector('button[aria-label="修改：当前瓶颈"]'));
		await setValue(card.querySelector("input") as HTMLInputElement, "我写的新标题");
		await setValue(card.querySelector("textarea") as HTMLTextAreaElement, "我写的新草稿内容");
		await click(findButton(card, /^保存$/));

		// 第一次提交必须带开始编辑时的原始 updatedAt，返回 409 后草稿不丢失且展示最新值。
		assert.equal(calls.length, 1);
		assert.equal((calls[0]!.body.entries as Array<Record<string, unknown>>)[0]!.updatedAt, "2026-12-26T08:00:00.000Z");
		const conflictBox = dom.rootEl.querySelector('[data-testid="memory-entry-conflict"]');
		assert.ok(conflictBox, "应展示条目的并发冲突提示");
		assert.match(conflictBox.textContent ?? "", /别处刚改过的瓶颈/);
		assert.match(conflictBox.textContent ?? "", /别处刚补充的详细说明/);
		assert.match(dom.rootEl.textContent ?? "", /A 标签改好的学习目标/, "并发同步时应展示其它条目的最新变更");

		const activeCard = conflictBox.closest("article");
		assert.ok(activeCard);
		const titleInput = activeCard.querySelector("input") as HTMLInputElement;
		const detailInput = activeCard.querySelector("textarea") as HTMLTextAreaElement;
		assert.equal(titleInput.value, "我写的新标题", "409 后必须保留学生草稿标题");
		assert.equal(detailInput.value, "我写的新草稿内容", "409 后必须保留学生草稿详情");

		// 核对后微调标题再提交：必须以最新 updatedAt 作为乐观锁，不静默覆盖旧基准。
		await setValue(titleInput, "核对后合并的新瓶颈");
		await click(findButton(activeCard, /^核对后继续保存$/));
		assert.equal(calls.length, 2);
		assert.deepEqual(calls[1]!.body, {
			entries: [
				{
					id: "mem_active_weak",
					updatedAt: "2026-12-27T05:10:00.000Z",
					kind: "weakness",
					title: "核对后合并的新瓶颈",
					detail: "我写的新草稿内容",
				},
			],
		});
		assert.equal(dom.rootEl.querySelector('[data-testid="memory-entry-conflict"]'), null);
		assert.match(dom.rootEl.textContent ?? "", /核对后合并的新瓶颈/);

		// 验证“采用最新版”分支：不发额外 PUT，直接切回展示最新服务端内容。
		const domAdopt = await mountInDom({
			fetchImpl: async () => Response.json({ error: "冲突", memory: conflictMemory }, { status: 409 }),
		});
		await domAdopt.render(<MemoryBoard initial={initial} />);
		const card2 = [...domAdopt.rootEl.querySelectorAll('[data-testid="memory-entry"]')]
			.find((node) => node.textContent?.includes("当前瓶颈"));
		assert.ok(card2);
		await click(card2.querySelector('button[aria-label="修改：当前瓶颈"]'));
		await setValue(card2.querySelector("input") as HTMLInputElement, "草稿会被主动放弃");
		await click(findButton(card2, /^保存$/));
		assert.ok(domAdopt.rootEl.querySelector('[data-testid="memory-entry-conflict"]'));
		await click(findButton(domAdopt.rootEl, /^采用最新版$/));
		assert.equal(domAdopt.rootEl.querySelector('[data-testid="memory-entry-conflict"]'), null);
		assert.match(domAdopt.rootEl.textContent ?? "", /别处刚改过的瓶颈/);
		assert.doesNotMatch(domAdopt.rootEl.textContent ?? "", /草稿会被主动放弃/);
	});

	it("编辑条目遇 409（他处已删除）时不静默复活、保留草稿，允许接受已删除或按新记忆 POST 添加", async () => {
		const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
		const initial = sampleMemory();
		const deletedMemory: LearnerMemory = {
			...initial,
			updatedAt: "2026-12-27T05:15:00.000Z",
			entries: initial.entries.filter((entry) => entry.id !== "mem_active_weak"),
		};
		const recreatedEntry = makeEntry({
			id: "mem_recreated_new",
			kind: "weakness",
			title: "被删条目的保留草稿",
			detail: "这是学生辛苦写下的复盘",
			source: "learner",
			confirmedByLearner: true,
			updatedAt: "2026-12-27T05:16:00.000Z",
		});
		const afterRecreate: LearnerMemory = {
			...deletedMemory,
			updatedAt: "2026-12-27T05:16:00.000Z",
			entries: [recreatedEntry, ...deletedMemory.entries],
		};

		const dom = await mountInDom({
			fetchImpl: async (_input, init) => {
				const method = init?.method ?? "GET";
				const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				calls.push({ method, body });
				if (method === "PUT") {
					return Response.json({ error: "该记忆已被删除", memory: deletedMemory }, { status: 409 });
				}
				return Response.json({ entry: recreatedEntry, memory: afterRecreate }, { status: 201 });
			},
		});
		await dom.render(<MemoryBoard initial={initial} />);

		const card = [...dom.rootEl.querySelectorAll('[data-testid="memory-entry"]')]
			.find((node) => node.textContent?.includes("当前瓶颈"));
		assert.ok(card);
		await click(card.querySelector('button[aria-label="修改：当前瓶颈"]'));
		await setValue(card.querySelector("input") as HTMLInputElement, "被删条目的保留草稿");
		await setValue(card.querySelector("textarea") as HTMLTextAreaElement, "这是学生辛苦写下的复盘");
		await click(findButton(card, /^保存$/));

		assert.equal(calls.length, 1, "遇删除冲突后绝不能自动再次 PUT 复活条目");
		const deletedPanel = dom.rootEl.querySelector('[data-testid="memory-deleted-draft-conflict"]');
		assert.ok(deletedPanel, "条目在别处删除后，草稿和明确提示仍必须保留在屏幕上");
		assert.match(deletedPanel.textContent ?? "", /已在别处删除/);
		const draftTitle = deletedPanel.querySelector('input[aria-label="已删除记忆的草稿标题"]') as HTMLInputElement;
		const draftDetail = deletedPanel.querySelector('textarea[aria-label="已删除记忆的草稿内容"]') as HTMLTextAreaElement;
		assert.equal(draftTitle.value, "被删条目的保留草稿");
		// React 挂载受控 textarea 时通过 defaultValue 赋初值；linkedom 不会将 defaultValue 同步到 value，因此兼容读取两者。
		assert.equal(draftDetail.value || draftDetail.defaultValue, "这是学生辛苦写下的复盘");

		// 主动选择“按新记忆重新添加”时走 POST，且不带旧 id。
		await click(findButton(deletedPanel, /^按新记忆重新添加$/));
		assert.equal(calls.length, 2);
		assert.equal(calls[1]!.method, "POST");
		assert.deepEqual(calls[1]!.body, {
			kind: "weakness",
			title: "被删条目的保留草稿",
			detail: "这是学生辛苦写下的复盘",
			confidence: 0.8,
		});
		assert.equal(dom.rootEl.querySelector('[data-testid="memory-deleted-draft-conflict"]'), null);
		assert.match(dom.rootEl.textContent ?? "", /被删条目的保留草稿/);

		// 另一场景：主动“接受已删除”不发任何请求，保持删除状态。
		let acceptCalls = 0;
		const domAccept = await mountInDom({
			fetchImpl: async () => {
				acceptCalls += 1;
				return Response.json({ error: "已删除", memory: deletedMemory }, { status: 409 });
			},
		});
		await domAccept.render(<MemoryBoard initial={initial} />);
		const cardAccept = [...domAccept.rootEl.querySelectorAll('[data-testid="memory-entry"]')]
			.find((node) => node.textContent?.includes("当前瓶颈"));
		assert.ok(cardAccept);
		await click(cardAccept.querySelector('button[aria-label="修改：当前瓶颈"]'));
		await setValue(cardAccept.querySelector("input") as HTMLInputElement, "接受删除的草稿");
		await click(findButton(cardAccept, /^保存$/));
		assert.ok(domAccept.rootEl.querySelector('[data-testid="memory-deleted-draft-conflict"]'));
		await click(findButton(domAccept.rootEl, /^接受已删除$/));
		assert.equal(acceptCalls, 1);
		assert.equal(domAccept.rootEl.querySelector('[data-testid="memory-deleted-draft-conflict"]'), null);
		assert.doesNotMatch(domAccept.rootEl.textContent ?? "", /当前瓶颈/);
	});

	it("删除条目遇 409 时分别处理“他处已更新”与“他处已删除”，防止误删最新内容", async () => {
		const calls: string[] = [];
		const initial = sampleMemory();
		const updatedAtT2 = "2026-12-27T05:20:00.000Z";
		const updatedMemory: LearnerMemory = {
			...initial,
			updatedAt: updatedAtT2,
			entries: initial.entries.map((entry) =>
				entry.id === "mem_active_weak"
					? { ...entry, title: "别处刚更新过的卡点", updatedAt: updatedAtT2 }
					: entry,
			),
		};
		const afterForceDelete: LearnerMemory = {
			...updatedMemory,
			entries: updatedMemory.entries.filter((entry) => entry.id !== "mem_active_weak"),
		};
		const afterAlreadyDeleted: LearnerMemory = {
			...afterForceDelete,
			entries: afterForceDelete.entries.filter((entry) => entry.id !== "mem_active_strong"),
		};

		let step = 0;
		const dom = await mountInDom({
			fetchImpl: async (input, init) => {
				step += 1;
				calls.push(`${init?.method ?? "GET"} ${String(input)}`);
				if (step === 1) {
					return Response.json({ error: "版本已变化", memory: updatedMemory }, { status: 409 });
				}
				if (step === 2) {
					return Response.json({ memory: afterForceDelete });
				}
				return Response.json({ error: "已不存在", memory: afterAlreadyDeleted }, { status: 409 });
			},
		});
		await dom.render(<MemoryBoard initial={initial} />);

		// 第一次删除遇 409（他处已更新）：不移除卡片，展示最新标题并要求核对后仍删除。
		await click(dom.rootEl.querySelector('button[aria-label="删除：当前瓶颈"]'));
		await click(findButton(dom.rootEl, /^确认删除$/));
		assert.equal(
			calls[0],
			`DELETE /api/huoran/memory?id=mem_active_weak&updatedAt=${encodeURIComponent("2026-12-26T08:00:00.000Z")}`,
		);
		assert.match(dom.rootEl.textContent ?? "", /别处刚更新过的卡点/);
		const deleteConflictBox = dom.rootEl.querySelector('[data-testid="memory-delete-conflict"]');
		assert.ok(deleteConflictBox);

		await click(findButton(deleteConflictBox, /^核对后仍删除$/));
		assert.equal(
			calls[1],
			`DELETE /api/huoran/memory?id=mem_active_weak&updatedAt=${encodeURIComponent(updatedAtT2)}`,
		);
		assert.doesNotMatch(dom.rootEl.textContent ?? "", /别处刚更新过的卡点/);

		// 删除另一条时遇 409（他处已删除）：同步列表并给出简短提示。
		await click(dom.rootEl.querySelector('button[aria-label="删除：导数定义"]'));
		await click(findButton(dom.rootEl, /^确认删除$/));
		assert.doesNotMatch(dom.rootEl.textContent ?? "", /导数定义/);
		const notice = dom.rootEl.querySelector('[data-testid="memory-action-notice"]');
		assert.ok(notice);
		assert.match(notice.textContent ?? "", /已在别处删除/);
	});

	it("未保存的学习档案草稿不会被其它接口返回的 memory 覆盖或错误推进 expectedProfile，并支持档案 409 冲突处理", async () => {
		const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
		const initial = sampleMemory(); // profile: { name: "小林", stage: "高二" }
		const remoteProfile = { name: "小林", stage: "高三", region: "上海高考" };
		const createdEntry = makeEntry({
			id: "mem_pref_new",
			kind: "preference",
			title: "偏好先看几何直觉",
			detail: "先画图再推公式",
			source: "learner",
			confirmedByLearner: true,
			updatedAt: "2026-12-27T05:30:00.000Z",
		});
		const memoryWithRemoteProfile: LearnerMemory = {
			...initial,
			updatedAt: "2026-12-27T05:30:00.000Z",
			profile: remoteProfile,
			entries: [createdEntry, ...initial.entries],
		};
		const savedProfileMemory: LearnerMemory = {
			...memoryWithRemoteProfile,
			updatedAt: "2026-12-27T05:32:00.000Z",
			profile: { name: "小林", stage: "高二", examGoal: "期中数学 135" },
		};

		let putStep = 0;
		const dom = await mountInDom({
			fetchImpl: async (_input, init) => {
				const method = init?.method ?? "GET";
				const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				calls.push({ method, body });
				if (method === "POST") {
					return Response.json({ entry: createdEntry, memory: memoryWithRemoteProfile }, { status: 201 });
				}
				putStep += 1;
				if (putStep === 1) {
					return Response.json({ error: "档案已更新", memory: memoryWithRemoteProfile }, { status: 409 });
				}
				return Response.json({ memory: savedProfileMemory });
			},
		});
		await dom.render(<MemoryBoard initial={initial} />);

		// 先修改学习档案草稿但不保存。
		const stageInput = findProfileInput(dom.rootEl, "现在在学什么");
		const goalInput = findProfileInput(dom.rootEl, "最近的目标");
		await setValue(goalInput, "期中数学 135");

		// 随后执行一次无关的“手动添加”条目，服务端返回了已被别处改过的 profile（高三 / 上海高考）。
		await click(findButton(dom.rootEl, /^手动添加$/));
		await setValue(dom.rootEl.querySelector('input[placeholder^="一句话说清"]') as HTMLInputElement, "偏好先看几何直觉");
		await setValue(dom.rootEl.querySelector('textarea[placeholder^="展开一点"]') as HTMLTextAreaElement, "先画图再推公式");
		await click(findButton(dom.rootEl, /^记下来$/));

		// 反例约束：未保存的档案草稿不得被覆盖。
		assert.equal(stageInput.value, "高二", "未保存档案草稿的 stage 不得被 POST 返回的 memory 覆盖");
		assert.equal(goalInput.value, "期中数学 135", "未保存档案草稿的 examGoal 不得丢失");

		// 现在点击“保存档案”：expectedProfile 必须是开始编辑时的原始基准 { name: "小林", stage: "高二" }，不得被误推成高三！
		await click(findButton(dom.rootEl, /^保存档案$/));
		assert.equal(calls.length, 2);
		assert.equal(calls[1]!.method, "PUT");
		assert.deepEqual(calls[1]!.body.expectedProfile, { name: "小林", stage: "高二" });
		assert.deepEqual(calls[1]!.body.profile, { name: "小林", stage: "高二", examGoal: "期中数学 135" });

		// 收到档案 409：展示最新档案，保留用户草稿，主按钮禁用避免误覆盖。
		const conflictBox = dom.rootEl.querySelector('[data-testid="memory-profile-conflict"]');
		assert.ok(conflictBox, "应展示档案冲突提示");
		assert.match(conflictBox.textContent ?? "", /高三/);
		assert.match(conflictBox.textContent ?? "", /上海高考/);
		assert.equal(stageInput.value, "高二");
		assert.equal(goalInput.value, "期中数学 135");
		assert.equal(findButton(dom.rootEl, /请先处理上方冲突/).disabled, true);

		// 主动点击“核对后按我的保存”：使用刚展示的最新版作为 expectedProfile。
		await click(findButton(conflictBox, /^核对后按我的保存$/));
		assert.equal(calls.length, 3);
		assert.deepEqual(calls[2]!.body.expectedProfile, remoteProfile);
		assert.equal(dom.rootEl.querySelector('[data-testid="memory-profile-conflict"]'), null);

		// 验证档案 409 时点击“采用最新版”：直接把输入框和基准同步为服务端最新档案，不发额外 PUT。
		let adoptPutCount = 0;
		const domAdoptProfile = await mountInDom({
			fetchImpl: async () => {
				adoptPutCount += 1;
				return Response.json({ error: "档案已更新", memory: memoryWithRemoteProfile }, { status: 409 });
			},
		});
		await domAdoptProfile.render(<MemoryBoard initial={initial} />);
		await setValue(findProfileInput(domAdoptProfile.rootEl, "最近的目标"), "临时档案草稿");
		await click(findButton(domAdoptProfile.rootEl, /^保存档案$/));
		const adoptConflictBox = domAdoptProfile.rootEl.querySelector('[data-testid="memory-profile-conflict"]');
		assert.ok(adoptConflictBox);
		await click(findButton(adoptConflictBox, /^采用最新版$/));
		assert.equal(adoptPutCount, 1);
		assert.equal(domAdoptProfile.rootEl.querySelector('[data-testid="memory-profile-conflict"]'), null);
		assert.equal(findProfileInput(domAdoptProfile.rootEl, "现在在学什么").value, "高三");
		assert.equal(findProfileInput(domAdoptProfile.rootEl, "教材或考区").value, "上海高考");
		assert.equal(findProfileInput(domAdoptProfile.rootEl, "最近的目标").value, "");

		// 验证无未保存草稿时，其它接口返回的最新 profile 会正常同步到表单与基准。
		const domClean = await mountInDom({
			fetchImpl: async (_input, init) => {
				if (init?.method === "POST") {
					return Response.json({ entry: createdEntry, memory: memoryWithRemoteProfile }, { status: 201 });
				}
				return Response.json({ memory: memoryWithRemoteProfile });
			},
		});
		await domClean.render(<MemoryBoard initial={initial} />);
		await click(findButton(domClean.rootEl, /^手动添加$/));
		await setValue(domClean.rootEl.querySelector('input[placeholder^="一句话说清"]') as HTMLInputElement, "偏好先看几何直觉");
		await setValue(domClean.rootEl.querySelector('textarea[placeholder^="展开一点"]') as HTMLTextAreaElement, "先画图再推公式");
		await click(findButton(domClean.rootEl, /^记下来$/));
		assert.equal(findProfileInput(domClean.rootEl, "现在在学什么").value, "高三");
		assert.equal(findProfileInput(domClean.rootEl, "教材或考区").value, "上海高考");
	});

	it("断网、超时、异常 JSON 均正常收尾并保留草稿可重试，保存中防连点不发重复请求", async () => {
		const initial = sampleMemory();
		const createdEntry = makeEntry({
			id: "mem_retry_ok",
			kind: "weakness",
			title: "断网后重试成功",
			detail: "草稿完好无损",
			source: "learner",
			confirmedByLearner: true,
			updatedAt: "2026-12-27T05:40:00.000Z",
		});
		const afterAdd: LearnerMemory = {
			...initial,
			entries: [createdEntry, ...initial.entries],
		};

		// 1) 断网后草稿保留且可直接重试成功
		let addAttempts = 0;
		const domOffline = await mountInDom({
			fetchImpl: async () => {
				addAttempts += 1;
				if (addAttempts === 1) throw new TypeError("Failed to fetch");
				return Response.json({ entry: createdEntry, memory: afterAdd }, { status: 201 });
			},
		});
		await domOffline.render(<MemoryBoard initial={initial} />);
		await click(findButton(domOffline.rootEl, /^手动添加$/));
		const addTitle = domOffline.rootEl.querySelector('input[placeholder^="一句话说清"]') as HTMLInputElement;
		const addDetail = domOffline.rootEl.querySelector('textarea[placeholder^="展开一点"]') as HTMLTextAreaElement;
		await setValue(addTitle, "断网后重试成功");
		await setValue(addDetail, "草稿完好无损");
		await click(findButton(domOffline.rootEl, /^记下来$/));
		assert.match(domOffline.rootEl.textContent ?? "", /网络或本机服务暂时不可用/);
		assert.equal(addTitle.value, "断网后重试成功", "断网后新增草稿必须保留");
		assert.equal(findButton(domOffline.rootEl, /^记下来$/).disabled, false, "失败后保存态必须解锁");
		await click(findButton(domOffline.rootEl, /^记下来$/));
		assert.equal(addAttempts, 2);
		assert.match(domOffline.rootEl.textContent ?? "", /断网后重试成功/);

		// 2) 请求超时触发 AbortController 收尾，并可再次保存
		let timeoutAttempts = 0;
		const domTimeout = await mountInDom({
			fetchImpl: async (_input, init) => {
				timeoutAttempts += 1;
				if (timeoutAttempts === 1) {
					return await new Promise<Response>((_resolve, reject) => {
						init?.signal?.addEventListener("abort", () => {
							reject(new DOMException("Aborted", "AbortError"));
						});
					});
				}
				return Response.json({
					memory: { ...initial, profile: { name: "小林", stage: "高二", examGoal: "超时后重试" } },
				});
			},
		});
		await domTimeout.render(<MemoryBoard initial={initial} requestTimeoutMs={30} />);
		const goalInput = findProfileInput(domTimeout.rootEl, "最近的目标");
		await setValue(goalInput, "超时后重试");
		await click(findButton(domTimeout.rootEl, /^保存档案$/));
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 60));
		});
		assert.match(domTimeout.rootEl.textContent ?? "", /请求超时/);
		assert.equal(goalInput.value, "超时后重试");
		const retryProfileBtn = findButton(domTimeout.rootEl, /^保存档案$/);
		assert.equal(retryProfileBtn.disabled, false);
		await click(retryProfileBtn);
		assert.equal(timeoutAttempts, 2);
		assert.match(domTimeout.rootEl.textContent ?? "", /已保存/);

		// 3) 异常 JSON 收尾 + 防连点（同一编辑提交进行中连点只发一次 fetch）
		let editCalls = 0;
		let resolveSlowEdit: ((res: Response) => void) | null = null;
		const domBadJsonAndGuard = await mountInDom({
			fetchImpl: async () => {
				editCalls += 1;
				if (editCalls === 1) {
					return new Response("<html>502 Bad Gateway</html>", { status: 200 });
				}
				return await new Promise<Response>((resolve) => {
					resolveSlowEdit = resolve;
				});
			},
		});
		await domBadJsonAndGuard.render(<MemoryBoard initial={initial} />);
		const card = [...domBadJsonAndGuard.rootEl.querySelectorAll('[data-testid="memory-entry"]')]
			.find((node) => node.textContent?.includes("当前瓶颈"));
		assert.ok(card);
		await click(card.querySelector('button[aria-label="修改：当前瓶颈"]'));
		await setValue(card.querySelector("input") as HTMLInputElement, "防连点测试标题");
		await click(findButton(card, /^保存$/));
		assert.match(card.textContent ?? "", /返回数据格式异常/);
		assert.equal((card.querySelector("input") as HTMLInputElement).value, "防连点测试标题");

		// 连续快速点击两次“保存”，只允许发出一次请求。
		const saveBtn = findButton(card, /^保存$/);
		await act(async () => {
			saveBtn.click();
			saveBtn.click();
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		assert.equal(editCalls, 2, "保存进行中连点不得重复发起请求");
		assert.equal(findButton(card, /^保存中…$/).disabled, true);
		assert.ok(resolveSlowEdit);
		await act(async () => {
			resolveSlowEdit!(Response.json({
				memory: {
					...initial,
					entries: initial.entries.map((entry) =>
						entry.id === "mem_active_weak" ? { ...entry, title: "防连点测试标题" } : entry,
					),
				},
			}));
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		assert.match(domBadJsonAndGuard.rootEl.textContent ?? "", /防连点测试标题/);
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

const MEMORY_FILE = path.join(DATA_DIR, "huoran", "memory.json");

function assertRedirectToDemo(error: unknown): boolean {
	assert.ok(error instanceof Error, `预期抛出重定向 Error，实际为: ${String(error)}`);
	const digest = (error as Error & { digest?: string }).digest;
	assert.equal(error.message, "NEXT_REDIRECT");
	assert.equal(digest, "NEXT_REDIRECT;replace;/demo;307;");
	return true;
}

function assertNotFound(error: unknown): boolean {
	assert.ok(error instanceof Error, `预期抛出 notFound Error，实际为: ${String(error)}`);
	const digest = (error as Error & { digest?: string }).digest;
	assert.match(String(digest ?? error.message), /NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
	return true;
}

async function withPublicDemoFlag<T>(value: string | undefined, run: () => Promise<T> | T): Promise<T> {
	const prev = process.env.LH_PUBLIC_DEMO;
	if (value === undefined) delete process.env.LH_PUBLIC_DEMO;
	else process.env.LH_PUBLIC_DEMO = value;
	try {
		return await run();
	} finally {
		if (prev === undefined) delete process.env.LH_PUBLIC_DEMO;
		else process.env.LH_PUBLIC_DEMO = prev;
	}
}

/** 仅在检查 learning.sqlite 时注入非记忆存储异常，用来验证页面绝不吞掉非 LearnerMemoryStorageError。 */
async function withNonMemoryExistsError<T>(message: string, run: () => Promise<T> | T): Promise<T> {
	const origExistsSync = fs.existsSync;
	Reflect.set(fs, "existsSync", (target: fs.PathLike) => {
		const targetPath = typeof target === "string" ? target : target instanceof URL ? target.pathname : String(target);
		if (targetPath.endsWith("learning.sqlite")) {
			throw new Error(message);
		}
		return origExistsSync.call(fs, target);
	});
	syncBuiltinESMExports();
	try {
		return await run();
	} finally {
		Reflect.set(fs, "existsSync", origExistsSync);
		syncBuiltinESMExports();
	}
}

describe("学习记忆页正常路径与损坏文件回退", () => {
	it("正常路径使用稳定无计数页头，由 MemoryBoard 动态统计当前卡点且不计入被练习推翻的此前记录", async () => {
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

		const pageEl = MemoryPage() as React.ReactElement<{ active: string; children: React.ReactNode }>;
		assert.equal(pageEl.props.active, "/memory");
		const [headerEl, boardEl] = React.Children.toArray(pageEl.props.children) as [
			React.ReactElement<{ kicker: string; title: string; description: string }>,
			React.ReactElement<{ initial: LearnerMemory }>,
		];
		assert.equal(headerEl.props.kicker, "学习档案");
		assert.equal(headerEl.props.title, "学习记忆");
		// 页头不得重复输出服务端静态计数、技术术语或自夸文案。
		assert.doesNotMatch(
			`${headerEl.props.title}${headerEl.props.description}`,
			/现在有 \d+ 个卡点|个卡点被记着|\d+ 个卡点|它记住了你哪里卡住|从头再讲一遍|慢慢长出来|memory\.json|JSON/,
		);
		assert.equal(boardEl.props.initial.entries.length, 2);

		const dom = await mountInDom();
		await dom.render(<>{pageEl.props.children}</>);
		const text = dom.rootEl.textContent ?? "";
		assert.equal(dom.rootEl.querySelector('[data-testid="memory-storage-error"]'), null);
		assert.match(text, /卡点与易错\s*1/);
		assert.doesNotMatch(text, /卡点与易错\s*2/);
		assert.match(text, /当前显示 1 \/ 1 条当前记忆，另有 1 条此前记录。/);
		assert.equal(dom.rootEl.querySelectorAll('[data-testid="memory-entry"]').length, 1);
		assert.equal(dom.rootEl.querySelectorAll('[data-testid="memory-previous-record"]').length, 1);
	});

	it("损坏的 memory.json（语法损坏与结构损坏）显示简洁恢复提示、不渲染空白记忆或可写入口、不泄露路径/栈/原文且保留原文件", async () => {
		fs.mkdirSync(path.dirname(MEMORY_FILE), { recursive: true });
		const corruptCases = [
			"{corrupt-secret-token-9981 /Users/private/secret.json",
			JSON.stringify({ version: 1, entries: "broken", rawLeak: "corrupt-struct-token-4421" }),
		];

		for (const corrupt of corruptCases) {
			fs.writeFileSync(MEMORY_FILE, corrupt, "utf-8");

			const pageEl = MemoryPage() as React.ReactElement<{ active: string; children: React.ReactNode }>;
			assert.equal(pageEl.props.active, "/memory");

			const dom = await mountInDom();
			await dom.render(<>{pageEl.props.children}</>);

			const alertBox = dom.rootEl.querySelector('[data-testid="memory-storage-error"]');
			assert.ok(alertBox, "应展示损坏恢复提示区");
			assert.equal(alertBox.getAttribute("role"), "alert");

			const text = dom.rootEl.textContent ?? "";
			assert.match(text, /暂时无法读取学习记忆/);
			assert.match(text, /原文件已保留/);
			assert.match(text, /备份恢复/);

			// 重新加载与返回首页入口齐全，并保留移动端 44px 触控高度（min-h-11）。
			const reloadLink = alertBox.querySelector('a[href="/memory"]');
			const homeLink = alertBox.querySelector('a[href="/"]');
			assert.ok(reloadLink, "应提供重新加载链接");
			assert.ok(homeLink, "应提供返回首页链接");
			assert.match(reloadLink.textContent ?? "", /重新加载/);
			assert.match(homeLink.textContent ?? "", /返回首页/);
			assert.match(reloadLink.getAttribute("class") ?? "", /\bmin-h-11\b/);
			assert.match(homeLink.getAttribute("class") ?? "", /\bmin-h-11\b/);

			// 反例：绝不展示空白记忆、空档案表单、手动添加或清空等会诱发误写的功能。
			assert.equal(dom.rootEl.querySelectorAll("input, textarea").length, 0);
			assert.doesNotMatch(text, /还没有记忆|保存档案|手动添加|清空全部记忆|筛选记忆/);

			// 反例：绝不暴露本机路径、文件名、异常栈或损坏文件原始内容。
			assert.ok(!text.includes(DATA_DIR), "不得暴露本地数据目录路径");
			assert.ok(!text.includes("memory.json"), "不得暴露本地存储文件名");
			assert.ok(!text.includes("corrupt-secret-token-9981"), "不得暴露损坏文件原始内容");
			assert.ok(!text.includes("corrupt-struct-token-4421"), "不得暴露结构损坏文件原始内容");
			assert.ok(!text.includes("/Users/private/secret.json"), "不得暴露损坏内容中的路径");
			assert.doesNotMatch(text, /LearnerMemoryStorageError|Error:|at readStoredLearnerMemory/);

			// 磁盘上的损坏文件保持原样不被覆盖。
			assert.equal(fs.readFileSync(MEMORY_FILE, "utf-8"), corrupt);
		}
	});

	it("非记忆存储异常照常上抛，公开站模式下即便 memory.json 损坏也先重定向 /demo", async () => {
		writeLearnerMemory(makeMemory([]));
		await withNonMemoryExistsError("unexpected-memory-page-boom", () => {
			assert.throws(() => MemoryPage(), /unexpected-memory-page-boom/);
		});

		const corrupt = "{public-demo-corrupt-memory";
		fs.writeFileSync(MEMORY_FILE, corrupt, "utf-8");
		await withPublicDemoFlag("1", () => {
			assert.throws(() => MemoryPage(), assertRedirectToDemo);
		});
		assert.equal(fs.readFileSync(MEMORY_FILE, "utf-8"), corrupt);
	});
});

describe("讲义页损坏记忆只读回退与正常路径", () => {
	const HANDBOOK_ID = "hb_fallback01";

	function seedHandbook(): HandbookRecord {
		const record: HandbookRecord = {
			...makeHandbook(),
			id: HANDBOOK_ID,
			title: "讲义损坏记忆回退测试",
		};
		writeHandbook(record);
		return record;
	}

	it("记忆文件正常时照常透传读取到的记忆给 HandbookReader", async () => {
		seedHandbook();
		writeLearnerMemory(makeMemory([
			makeEntry({
				id: "mem_hb_ok",
				kind: "weakness",
				title: "导数定义易混点",
				detail: "容易把平均变化率当瞬时变化率",
			}),
		]));

		const pageEl = (await HandbookPage({
			params: Promise.resolve({ id: HANDBOOK_ID }),
		})) as React.ReactElement<{ active: string; children: React.ReactElement<{ initial: HandbookRecord; memory: LearnerMemory }> }>;
		assert.equal(pageEl.props.active, "/handbooks");
		assert.equal(pageEl.props.children.props.initial.id, HANDBOOK_ID);
		assert.equal(pageEl.props.children.props.memory.entries.length, 1);
		assert.equal(pageEl.props.children.props.memory.entries[0]?.id, "mem_hb_ok");

		const dom = await mountInDom();
		await dom.render(<>{pageEl.props.children}</>);
		const text = dom.rootEl.textContent ?? "";
		assert.match(text, /讲义损坏记忆回退测试/);
		assert.match(text, /导数定义易混点/);
		assert.match(text, /1 个当前卡点 · 1 条当前记忆/);
	});

	it("记忆文件损坏时照常展示讲义并传空的只读 memory，绝不写入或覆盖原文件", async () => {
		seedHandbook();
		fs.mkdirSync(path.dirname(MEMORY_FILE), { recursive: true });

		for (const corrupt of ["{broken-handbook-memory-raw", JSON.stringify({ version: 1, profile: "invalid" })]) {
			fs.writeFileSync(MEMORY_FILE, corrupt, "utf-8");

			const pageEl = (await HandbookPage({
				params: Promise.resolve({ id: HANDBOOK_ID }),
			})) as React.ReactElement<{ active: string; children: React.ReactElement<{ initial: HandbookRecord; memory: LearnerMemory }> }>;
			assert.equal(pageEl.props.active, "/handbooks");
			assert.equal(pageEl.props.children.props.initial.id, HANDBOOK_ID);
			assert.deepEqual(pageEl.props.children.props.memory.entries, []);
			assert.deepEqual(pageEl.props.children.props.memory.profile, {});

			const dom = await mountInDom();
			await dom.render(<>{pageEl.props.children}</>);
			const text = dom.rootEl.textContent ?? "";
			assert.match(text, /讲义损坏记忆回退测试/);
			assert.match(text, /平均变化率取极限就是导数/);
			assert.match(text, /0 个当前卡点 · 0 条当前记忆/);
			assert.ok(!text.includes("broken-handbook-memory-raw"), "不得泄露损坏记忆原文");

			assert.equal(fs.readFileSync(MEMORY_FILE, "utf-8"), corrupt);
		}
	});

	it("反例：讲义不存在仍 404，非记忆异常不吞，公开站模式下先重定向 /demo", async () => {
		seedHandbook();
		const corrupt = "{broken-handbook-negative-case";
		fs.writeFileSync(MEMORY_FILE, corrupt, "utf-8");

		await assert.rejects(
			() => HandbookPage({ params: Promise.resolve({ id: "hb_missing999" }) }),
			assertNotFound,
		);

		await withPublicDemoFlag("1", async () => {
			await assert.rejects(
				() => HandbookPage({ params: Promise.resolve({ id: HANDBOOK_ID }) }),
				assertRedirectToDemo,
			);
		});
		assert.equal(fs.readFileSync(MEMORY_FILE, "utf-8"), corrupt);

		writeLearnerMemory(makeMemory([]));
		await withNonMemoryExistsError("unexpected-handbook-boom", async () => {
			await assert.rejects(
				() => HandbookPage({ params: Promise.resolve({ id: HANDBOOK_ID }) }),
				/unexpected-handbook-boom/,
			);
		});
	});
});
