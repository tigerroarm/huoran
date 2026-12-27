import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { HandbookReader } from "../components/huoran/handbook-reader.tsx";
import type { HandbookChapter, HandbookRecord } from "../src/core/index.ts";

interface MountedDom {
	rootEl: HTMLElement;
	render: (node: React.ReactNode) => Promise<void>;
	cleanup: () => Promise<void>;
	flush: () => Promise<void>;
}

const mounted: MountedDom[] = [];

async function mountInDom(options: { fetchImpl?: typeof fetch } = {}): Promise<MountedDom> {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const win = dom.window as unknown as Record<string, unknown>;
	Object.defineProperty(win, "location", {
		configurable: true,
		value: { pathname: "/handbooks/hb_failure1", href: "http://localhost:3000/handbooks/hb_failure1" },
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
		navigator: { maxTouchPoints: 0, userAgent: "fixture" },
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: options.fetchImpl ?? (async () => Response.json({ viewed: true })),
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
		await act(async () => root.unmount());
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	const flush = async () => {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
	};
	const result: MountedDom = {
		rootEl,
		render: async (node) => {
			await act(async () => root.render(node));
		},
		cleanup,
		flush,
	};
	mounted.push(result);
	return result;
}

afterEach(async () => {
	while (mounted.length > 0) await mounted.pop()!.cleanup();
});

function findButton(root: ParentNode, pattern: RegExp): HTMLButtonElement {
	const buttons = [...root.querySelectorAll("button")];
	const found = buttons.find((button) => pattern.test(button.textContent ?? "") || pattern.test(button.getAttribute("aria-label") ?? ""));
	assert.ok(found, `未找到按钮 ${pattern}，实际：${buttons.map((button) => `${button.getAttribute("aria-label") ?? ""}:${button.textContent?.trim()}`).join(" | ")}`);
	return found as HTMLButtonElement;
}

async function click(el: HTMLElement): Promise<void> {
	await act(async () => {
		el.click();
	});
}

function chapter(index: number, title = `章节${index + 1}`): HandbookChapter {
	return {
		id: `ch_${index + 1}_test`,
		index,
		title,
		goal: `目标${index + 1}`,
		summary: `摘要${index + 1}`,
		blocks: [
			{ id: `blk_${index + 1}_a`, type: "section", title: "已完成内容", body: `第${index + 1}章已完成正文。` },
			{ id: `blk_${index + 1}_b`, type: "section", title: "另一节", body: "继续保留。" },
		],
		updatedAt: "2026-12-27T00:00:00.000Z",
		generatedBy: "model",
	};
}

function makeRecord(overrides: Partial<HandbookRecord> = {}): HandbookRecord {
	const total = overrides.outline?.length ?? 3;
	const chapters = overrides.chapters ?? [chapter(0)];
	return {
		version: 1,
		id: "hb_failure1",
		title: "导数讲义",
		topic: "导数",
		status: chapters.length >= total ? "ready" : "writing",
		outline: Array.from({ length: total }, (_, index) => ({ title: `章节${index + 1}`, goal: `目标${index + 1}` })),
		chapters,
		createdAt: "2026-12-27T00:00:00.000Z",
		updatedAt: "2026-12-27T00:00:00.000Z",
		...overrides,
	};
}

describe("HandbookReader failure, cancel, retry", () => {
	it("首次加载已失败记录即显示持久化原因、未完成章节与重试入口，重试后隐藏旧错误并推进进度", async () => {
		const failureMessage = "模型响应超时，已完成的章节仍然保留，请重试。";
		const initial = makeRecord({
			status: "failed",
			failure: { code: "timeout", stage: "chapter", message: failureMessage, retryable: true, at: "2026-12-27T00:00:00.000Z" },
			error: failureMessage,
		});
		const requests: Array<{ url: string; method?: string; signal?: AbortSignal | null }> = [];
		const resolvers: Array<(response: Response) => void> = [];
		const dom = await mountInDom({
			fetchImpl: async (input, init) => {
				requests.push({ url: String(input), method: init?.method, signal: init?.signal });
				return new Promise<Response>((resolve) => resolvers.push(resolve));
			},
		});
		try {
			await dom.render(<HandbookReader initial={initial} />);
			assert.equal(requests.length, 0, "初始加载不应自动发请求");
			const text = dom.rootEl.textContent ?? "";
			assert.match(text, /模型响应超时/);
			assert.match(text, /第 2 章/);
			assert.match(text, /尚未完成/);
			assert.match(text, /第1章已完成正文/);
			assert.doesNotMatch(text, /离线骨架/);
			assert.ok(findButton(dom.rootEl, /重试本章/));
			assert.ok(findButton(dom.rootEl, /继续写作/));

			await click(findButton(dom.rootEl, /重试本章/));
			assert.equal(requests.length, 1);
			assert.equal(requests[0]?.method, "POST");
			assert.equal(requests[0]?.url, "/api/huoran/handbooks/hb_failure1/chapters");
			assert.ok(requests[0]?.signal, "生成请求应携带 AbortSignal");
			assert.equal((dom.rootEl.textContent ?? "").includes(failureMessage), false, "重试开始时旧错误不再阻塞界面");

			const afterSecond = makeRecord({
				status: "writing",
				chapters: [chapter(0), chapter(1)],
				failure: undefined,
				error: undefined,
			});
			await act(async () => {
				resolvers[0]!(Response.json({ handbook: afterSecond, added: true }));
			});
			await dom.flush();
			assert.equal(requests.length, 2, "自动续写继续下一章");
			assert.equal((dom.rootEl.textContent ?? "").includes("第2章已完成正文"), true);
			assert.doesNotMatch(dom.rootEl.textContent ?? "", /模型响应超时/);

			const finished = makeRecord({ status: "ready", chapters: [chapter(0), chapter(1), chapter(2)], failure: undefined, error: undefined });
			await act(async () => {
				resolvers[1]!(Response.json({ handbook: finished, added: true }));
			});
			await dom.flush();
			assert.match(dom.rootEl.textContent ?? "", /整本讲义已完成/);
			assert.equal(requests.length, 2);
		} finally {
			await dom.cleanup();
		}
	});

	it("取消生成立即中止当前 fetch 并落为 cancelled，保留已完成章节且不自动重试；重试可恢复", async () => {
		const initial = makeRecord({
			outline: [{ title: "章节1", goal: "目标1" }, { title: "章节2", goal: "目标2" }],
			chapters: [chapter(0)],
			status: "writing",
		});
		const signals: Array<AbortSignal | null | undefined> = [];
		let attempt = 0;
		const dom = await mountInDom({
			fetchImpl: (_input, init) => {
				attempt += 1;
				signals.push(init?.signal);
				if (attempt === 1) {
					return new Promise<Response>((_resolve, reject) => {
						const signal = init?.signal;
						const abort = () => reject(new DOMException("Aborted", "AbortError"));
						if (signal?.aborted) abort();
						else signal?.addEventListener("abort", abort, { once: true });
					});
				}
				return Promise.resolve(Response.json({
					handbook: makeRecord({
						outline: initial.outline,
						chapters: [chapter(0), chapter(1)],
						status: "ready",
						failure: undefined,
						error: undefined,
					}),
					added: true,
				}));
			},
		});
		try {
			await dom.render(<HandbookReader initial={initial} />);
			await click(findButton(dom.rootEl, /继续写作/));
			await dom.flush();
			assert.equal(attempt, 1);
			assert.ok(findButton(dom.rootEl, /取消生成/), "生成中应提供取消生成");
			assert.ok(findButton(dom.rootEl, /暂停写作/), "仍保留暂停自动续写");

			await click(findButton(dom.rootEl, /取消生成/));
			await dom.flush();
			assert.equal(signals[0]?.aborted, true, "取消按钮必须中止当前 fetch");
			assert.equal(attempt, 1, "取消后不得自动重试");
			const cancelledText = dom.rootEl.textContent ?? "";
			assert.match(cancelledText, /已取消本次生成/);
			assert.match(cancelledText, /第1章已完成正文/);
			assert.doesNotMatch(cancelledText, /本章完成后暂停/);
			assert.ok(findButton(dom.rootEl, /重试本章/));

			await click(findButton(dom.rootEl, /重试本章/));
			await dom.flush();
			assert.equal(attempt, 2);
			assert.match(dom.rootEl.textContent ?? "", /整本讲义已完成/);
			assert.match(dom.rootEl.textContent ?? "", /第2章已完成正文/);
		} finally {
			await dom.cleanup();
		}
	});

	it("服务端失败会停止自动续写并保留已完成章节，重试成功后清除失败", async () => {
		const outline = [{ title: "章节1", goal: "目标1" }, { title: "章节2", goal: "目标2" }];
		const initial = makeRecord({ status: "writing", outline, chapters: [chapter(0)] });
		const failureMessage = "模型服务请求过于频繁，请稍后重试。";
		let attempt = 0;
		const dom = await mountInDom({
			fetchImpl: async () => {
				attempt += 1;
				if (attempt === 1) {
					return Response.json({
						handbook: makeRecord({
							status: "failed",
							outline,
							chapters: [chapter(0)],
							failure: { code: "rate_limit", stage: "chapter", message: failureMessage, retryable: true, at: "2026-12-27T00:00:00.000Z" },
							error: failureMessage,
						}),
						added: false,
					});
				}
				return Response.json({
					handbook: makeRecord({
						status: "ready",
						outline,
						chapters: [chapter(0), chapter(1)],
						failure: undefined,
						error: undefined,
					}),
					added: true,
				});
			},
		});
		try {
			await dom.render(<HandbookReader initial={initial} />);
			await click(findButton(dom.rootEl, /继续写作/));
			await dom.flush();
			await dom.flush();
			assert.equal(attempt, 1, "失败后自动续写必须停止");
			const failedText = dom.rootEl.textContent ?? "";
			assert.match(failedText, new RegExp(failureMessage));
			assert.match(failedText, /第1章已完成正文/);
			assert.match(failedText, /第 2 章/);

			await click(findButton(dom.rootEl, /重试本章/));
			await dom.flush();
			assert.equal(attempt, 2);
			assert.doesNotMatch(dom.rootEl.textContent ?? "", new RegExp(failureMessage));
			assert.match(dom.rootEl.textContent ?? "", /第2章已完成正文/);
			assert.match(dom.rootEl.textContent ?? "", /整本讲义已完成/);
		} finally {
			await dom.cleanup();
		}
	});

	it("重写章节失败时保留前面已完成章节与错误消息，且不会继续自动生成", async () => {
		const initial = makeRecord({
			status: "ready",
			outline: [{ title: "章节1", goal: "目标1" }, { title: "章节2", goal: "目标2" }],
			chapters: [chapter(0), chapter(1)],
		});
		const failureMessage = "模型返回的内容格式不完整或无法解析，请重试。";
		const requests: Array<{ url: string; method?: string; body?: string }> = [];
		const dom = await mountInDom({
			fetchImpl: async (input, init) => {
				const url = String(input);
				requests.push({ url, method: init?.method, body: typeof init?.body === "string" ? init.body : undefined });
				if (url.endsWith("/chapters") && init?.method === "POST") {
					return Response.json({
						handbook: makeRecord({
							status: "writing",
							outline: initial.outline,
							chapters: [chapter(0)],
						}),
						added: false,
					});
				}
				return Response.json({
					handbook: makeRecord({
						status: "failed",
						outline: initial.outline,
						chapters: [chapter(0)],
						failure: { code: "invalid_output", stage: "chapter", message: failureMessage, retryable: true, at: "2026-12-27T00:00:00.000Z" },
						error: failureMessage,
					}),
				});
			},
		});
		try {
			await dom.render(<HandbookReader initial={initial} />);
			await click(findButton(dom.rootEl, /重写第 2 章/));
			await click(findButton(dom.rootEl, /确认重写/));
			await dom.flush();
			assert.deepEqual(requests.map((request) => request.method ?? "GET"), ["POST", "GET"]);
			assert.equal(requests[0]?.body, JSON.stringify({ index: 1 }));
			const text = dom.rootEl.textContent ?? "";
			assert.match(text, new RegExp(failureMessage));
			assert.match(text, /第1章已完成正文/);
			assert.match(text, /第 2 章/);
			assert.equal(requests.filter((request) => request.url.endsWith("/chapters")).length, 1, "失败后不得自动继续生成");
		} finally {
			await dom.cleanup();
		}
	});

	it("保留旧版 template 离线骨架章节的读取提示", async () => {
		const legacy = makeRecord({
			status: "ready",
			outline: [{ title: "旧章", goal: "旧目标" }],
			chapters: [{ ...chapter(0, "旧章"), generatedBy: "template" }],
		});
		const dom = await mountInDom();
		try {
			await dom.render(<HandbookReader initial={legacy} />);
			const text = dom.rootEl.textContent ?? "";
			assert.match(text, /这一章当前是离线骨架/);
			assert.match(text, /部分章节仍为骨架/);
		} finally {
			await dom.cleanup();
		}
	});
});
