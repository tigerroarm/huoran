import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import type { MaterialItem } from "../components/huoran/material-types.ts";

// 在加载 react-dom 与 Radix 组件前先准备好隔离 DOM，并开启 React 的 oninput 事件通路。
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
const inputTypeDesc = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "type");
if (inputTypeDesc?.get) {
	Object.defineProperty(dom.window.HTMLInputElement.prototype, "type", {
		...inputTypeDesc,
		get() {
			return inputTypeDesc.get!.call(this) ?? "text";
		},
	});
}
dom.window.HTMLElement.prototype.scrollIntoView = () => {};

const storageMap = new Map<string, string>();
const memoryStorage: Storage = {
	get length() {
		return storageMap.size;
	},
	clear() {
		storageMap.clear();
	},
	getItem(key: string) {
		return storageMap.has(key) ? storageMap.get(key)! : null;
	},
	key(index: number) {
		return [...storageMap.keys()][index] ?? null;
	},
	removeItem(key: string) {
		storageMap.delete(key);
	},
	setItem(key: string, value: string) {
		storageMap.set(key, String(value));
	},
};

const replacedUrls: string[] = [];
Object.assign(dom.window, {
	sessionStorage: memoryStorage,
	history: {
		replaceState(_data: unknown, _unused: string, url?: string | URL | null) {
			if (typeof url === "string") replacedUrls.push(url);
		},
	},
	location: { origin: "http://localhost:3000", search: "", assign: () => {} },
});

Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	CustomEvent: dom.window.CustomEvent,
	sessionStorage: memoryStorage,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const restoreDom = installModalDom(dom);
after(restoreDom);

const { createRoot } = await import("react-dom/client");
type Root = ReturnType<typeof createRoot>;
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { readOpeningPrompt } = await import("../components/opening-prompt.ts");
const {
	buildMaterialChatPrompt,
	buildMaterialUrl,
	buildOriginalDownloadUrl,
	computeLineWindow,
	describeKnowledgeSearchHit,
	deriveInitialCourseTopics,
	formatMaterialSearchAnchor,
	formatMaterialSize,
	isSupportedMaterialFile,
	MAX_PROMPT_QUOTE_CHARS,
	parseMaterialDocument,
	parseMaterialLocationParams,
	resolveMaterialSearchLocation,
} = await import("../components/huoran/material-types.ts");
const { MaterialWorkspace } = await import("../components/huoran/material-workspace.tsx");
const { default: MaterialsPage } = await import("../app/materials/page.tsx");

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const originalFetch = globalThis.fetch;

afterEach(async () => {
	await act(async () => {
		root?.unmount();
	});
	root = undefined;
	await new Promise((resolve) => setTimeout(resolve, 10));
	host?.remove();
	globalThis.fetch = originalFetch;
	storageMap.clear();
	replacedUrls.length = 0;
	Reflect.deleteProperty(dom.window, "getSelection");
});

const SAMPLE_MATERIALS: MaterialItem[] = [
	{
		id: "mat-calc",
		title: "高等数学 · 导数讲义.pdf",
		size: 24576,
		sections: [
			{ title: "割线与切线", line: 2, page: 1 },
			{ title: "拉格朗日中值定理", line: 6, page: 2 },
		],
	},
	{
		id: "mat-attn",
		title: "Transformer 注意力笔记.md",
		size: 4096,
		sections: [{ title: "缩放点积注意力", line: 1 }],
	},
];

const CALC_TEXT = [
	"--- Page 1 ---",
	"# 割线与切线",
	"导数衡量函数在某一点处的瞬时变化率。",
	"当增量 Δx 趋近于 0 时，割线斜率收敛到切线斜率。",
	"--- Page 2 ---",
	"# 拉格朗日中值定理",
	"若函数在闭区间 [a, b] 连续且在开区间 (a, b) 可导，则存在一点 ξ 使 f'(ξ) = (f(b)-f(a))/(b-a)。",
].join("\n");

const ATTN_TEXT = [
	"# 缩放点积注意力",
	"Attention(Q, K, V) = softmax(QK^T / sqrt(d_k)) V。",
	"除以根号 d_k 防止内积方差过大导致 softmax 梯度消失。",
].join("\n");

const READY_MODEL_CATALOG = {
	providers: [{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", label: "DeepSeek", keyPresent: true }],
	models: [
		{
			provider: "deepseek",
			id: "deepseek-chat",
			name: "DeepSeek Chat",
			reasoning: false,
			input: ["text"],
			supportedLevels: ["off", "low", "medium"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 65536,
			maxTokens: 4096,
		},
	],
	slots: {
		strong: { model: { provider: "deepseek", id: "deepseek-chat" }, thinkingLevel: "medium" },
		cheap: { model: { provider: "deepseek", id: "deepseek-chat" }, thinkingLevel: "low" },
		vision: { model: { provider: "deepseek", id: "deepseek-chat" }, thinkingLevel: "low" },
	},
};

async function mount(node: React.ReactNode) {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
	});
	// 等待挂载后的异步微任务与首轮数据拉取落定。
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 15));
	});
}

async function clickTestId(testId: string) {
	const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
	assert.ok(el, `应存在 data-testid="${testId}"`);
	await act(async () => {
		el.click();
	});
}

async function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
	const proto = el instanceof dom.window.HTMLTextAreaElement
		? dom.window.HTMLTextAreaElement.prototype
		: dom.window.HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
	await act(async () => {
		el.focus();
		const tracker = Reflect.get(el, "_valueTracker") as { setValue?: (v: string) => void } | undefined;
		const prev = el.value;
		if (setter) setter.call(el, value);
		else el.value = value;
		tracker?.setValue?.(prev);
		el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
}

async function submitFormOf(el: HTMLElement) {
	const form = el.closest("form");
	assert.ok(form, "元素应位于 <form> 内");
	await act(async () => {
		form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
	});
}

function makeDefaultFetch(overrides?: {
	materials?: MaterialItem[];
	texts?: Record<string, string>;
	onRequest?: (url: string, init?: RequestInit) => Promise<Response | undefined> | Response | undefined;
}) {
	const list = [...(overrides?.materials ?? SAMPLE_MATERIALS)];
	const texts: Record<string, string> = {
		"mat-calc": CALC_TEXT,
		"mat-attn": ATTN_TEXT,
		...(overrides?.texts ?? {}),
	};
	return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		if (overrides?.onRequest) {
			const custom = await overrides.onRequest(url, init);
			if (custom) return custom;
		}
		if (url.startsWith("/api/models")) {
			return Response.json(READY_MODEL_CATALOG);
		}
		if (url.startsWith("/api/keys")) {
			return Response.json({ providers: READY_MODEL_CATALOG.providers, keys: [] });
		}
		if (url.startsWith("/api/custom-provider")) {
			return Response.json({
				baseUrl: "",
				authMode: "keyless",
				keySource: "none",
				keyPresent: false,
				models: [],
				overrides: {},
				manualModels: [],
			});
		}
		if (url.startsWith("/api/huoran/materials")) {
			const parsed = new URL(url, "http://localhost:3000");
			const id = parsed.searchParams.get("id");
			const method = (init?.method ?? "GET").toUpperCase();
			if (method === "GET" && id) {
				const found = list.find((item) => item.id === id);
				if (!found) return Response.json({ error: "资料不存在" }, { status: 404 });
				return Response.json({ material: found, text: texts[id] ?? "" });
			}
			if (method === "GET") {
				return Response.json({ materials: list });
			}
		}
		return Response.json({ error: `未匹配的请求: ${url}` }, { status: 404 });
	};
}

describe("material-types 纯逻辑契约", () => {
	it("精确校验 8 类支持格式并拒绝未支持扩展名（含反例）", () => {
		for (const okName of [
			"a.pdf", "b.txt", "c.md", "d.markdown", "e.html", "f.htm", "g.docx", "h.pptx", "i.srt", "j.vtt", "UPPER.PDF",
		]) {
			assert.equal(isSupportedMaterialFile(okName), true, okName);
		}
		for (const badName of ["malware.exe", "archive.zip", "photo.png", "sheet.xlsx", "noext", ""]) {
			assert.equal(isSupportedMaterialFile(badName), false, badName);
		}
	});

	it("长文分窗计算确保万行文档仅渲染有界窗口且必定包含定位行", () => {
		const short = computeLineWindow(120, 50);
		assert.deepEqual(short, { startLine: 1, endLine: 120, windowed: false });

		const huge = computeLineWindow(10000, 8500, 200);
		assert.equal(huge.windowed, true);
		assert.equal(huge.endLine - huge.startLine + 1, 200);
		assert.ok(huge.startLine <= 8500 && huge.endLine >= 8500);

		const tail = computeLineWindow(10000, 9995, 200);
		assert.equal(tail.endLine, 10000);
		assert.equal(tail.startLine, 9801);
	});

	it("解析分页标记、提炼去重章节、规范化 URL 与截断超长选区提示词", () => {
		const parsed = parseMaterialDocument(CALC_TEXT, SAMPLE_MATERIALS[0]!.sections);
		assert.equal(parsed.pages.length, 2);
		assert.equal(parsed.pages[0]!.page, 1);
		assert.equal(parsed.pages[1]!.page, 2);

		const topics = deriveInitialCourseTopics({
			title: "微积分",
			sections: [
				{ title: " 极限 ", line: 1 },
				{ title: "极限", line: 10 },
				{ title: "导数", line: 20 },
			],
		});
		assert.deepEqual(topics, ["极限", "导数"]);
		assert.deepEqual(deriveInitialCourseTopics({ title: "单篇资料", sections: [] }), ["单篇资料"]);

		assert.deepEqual(
			parseMaterialLocationParams({ id: "mat-1", line: "42", page: "3", q: "导数" }),
			{ id: "mat-1", line: 42, page: 3, q: "导数" },
		);
		// 反例：非法行号与负数页码被拒绝
		assert.deepEqual(
			parseMaterialLocationParams({ id: " ", line: "-5", page: "abc", q: "" }),
			{ id: undefined, line: undefined, page: undefined, q: undefined },
		);
		assert.equal(buildMaterialUrl({ id: "a b", line: 12 }), "/materials?id=a+b&line=12");
		assert.equal(buildOriginalDownloadUrl("mat/1"), "/api/huoran/materials?id=mat%2F1&original=1");
		assert.equal(formatMaterialSize(2048), "2.0 KB");

		const longQuote = "微".repeat(MAX_PROMPT_QUOTE_CHARS + 200);
		const built = buildMaterialChatPrompt({
			mode: "explain",
			materialTitle: "高数",
			selection: { text: longQuote, lineStart: 10, lineEnd: 15, page: 2, sectionTitle: "中值定理" },
		});
		assert.equal(built.truncated, true);
		assert.match(built.prompt, /第 2 页/);
		assert.match(built.prompt, /第 10–15 行/);
		assert.ok(built.prompt.length < MAX_PROMPT_QUOTE_CHARS + 260);
	});

	it("全库检索只把当前资料清单内带有效行/页锚点的命中视为可定位，并给出真实来源与摘要", () => {
		assert.deepEqual(
			resolveMaterialSearchLocation({ sourceId: "mat-attn", lineStart: 3, lineEnd: 3 }, SAMPLE_MATERIALS),
			{ materialId: "mat-attn", line: 3 },
		);
		assert.deepEqual(
			resolveMaterialSearchLocation({ sourceId: "mat-calc", page: 2 }, SAMPLE_MATERIALS),
			{ materialId: "mat-calc", page: 2 },
		);

		// 反例：图谱笔记/概念页 sourceId、非清单资料、缺失或非法锚点均不得定位。
		assert.equal(
			resolveMaterialSearchLocation({ sourceId: "notes/线性代数.md", lineStart: 4, lineEnd: 4 }, SAMPLE_MATERIALS),
			null,
		);
		assert.equal(
			resolveMaterialSearchLocation({ sourceId: "mat_removed", lineStart: 4, lineEnd: 4 }, SAMPLE_MATERIALS),
			null,
		);
		assert.equal(resolveMaterialSearchLocation({ sourceId: "mat-attn" }, SAMPLE_MATERIALS), null);
		assert.equal(
			resolveMaterialSearchLocation({ sourceId: "mat-attn", lineStart: 0, page: 0 }, SAMPLE_MATERIALS),
			null,
		);
		assert.equal(
			resolveMaterialSearchLocation({ sourceId: "mat-attn", lineStart: 3, lineEnd: 1 }, SAMPLE_MATERIALS),
			null,
		);

		assert.equal(
			formatMaterialSearchAnchor({ page: 2, line: 6 }),
			"第 2 页 · 第 6 行",
		);
		const noteSummary = describeKnowledgeSearchHit({
			id: "note#s0",
			title: "梯度下降笔记",
			statement: "沿负梯度方向更新参数。",
			citation: "线性代数笔记.md § 梯度下降 (L12)",
			kind: "资料",
			sourceId: "notes/linear-algebra.md",
			lineStart: 12,
			lineEnd: 12,
			score: 10,
		});
		assert.equal(noteSummary.source, "线性代数笔记.md § 梯度下降 (L12)");
		assert.equal(noteSummary.summary, "沿负梯度方向更新参数。");
		const propositionSummary = describeKnowledgeSearchHit({
			id: "node-1",
			title: "注意力机制",
			statement: "按权重聚合上下文信息。",
			kind: "命题",
			score: 8,
		});
		assert.equal(propositionSummary.source, "知识图谱");
		assert.equal(propositionSummary.summary, "按权重聚合上下文信息。");
	});
});

describe("MaterialWorkspace 端到端交互与边界测试", () => {
	it("支持 /materials?id=&line= 长文直达定位、页码切换、目录跳转与原件下载链接", async () => {
		const longLines = Array.from({ length: 10000 }, (_, i) => `第 ${i + 1} 行：核心公式推导内容 f_${i + 1}(x)`);
		longLines[0] = "--- Page 1 ---";
		longLines[4999] = "--- Page 2 ---";
		const hugeMaterial: MaterialItem = {
			id: "mat-huge",
			title: "超长数学教材.pdf",
			size: 2 * 1024 * 1024,
			sections: [
				{ title: "第一章 绪论", line: 2, page: 1 },
				{ title: "第五章 级数收敛", line: 8500, page: 2 },
			],
		};

		globalThis.fetch = makeDefaultFetch({
			materials: [hugeMaterial],
			texts: { "mat-huge": longLines.join("\n") },
		});

		await mount(
			<MaterialWorkspace
				initialConfigured
				initialLocation={{ id: "mat-huge", line: 8500 }}
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);

		// 仅渲染窗口行数而非 10000 行，同时第 8500 行被精准定位高亮
		const renderedLines = document.querySelectorAll('[data-testid="material-lines-container"] [data-line]');
		assert.equal(renderedLines.length, 200);
		const targetRow = document.querySelector('[data-line="8500"]');
		assert.ok(targetRow, "目标定位行 8500 应在窗口内");
		assert.equal(targetRow!.getAttribute("data-highlighted"), "true");
		assert.match(document.querySelector('[data-testid="material-window-status"]')!.textContent!, /共 10000 行/);

		// 原件下载链接严格指向 ?id=&original=1
		const downloadLink = document.querySelector<HTMLAnchorElement>('[data-testid="material-download-link"]');
		assert.ok(downloadLink);
		assert.equal(downloadLink.getAttribute("href"), "/api/huoran/materials?id=mat-huge&original=1");

		// 点击目录第一章，窗口与 URL 同步回到第 2 行
		await clickTestId("material-section-0");
		assert.equal(document.querySelector('[data-line="2"]')?.getAttribute("data-highlighted"), "true");
		assert.equal(replacedUrls.at(-1), "/materials?id=mat-huge&line=2");
	});

	it("支持文件上传、拖放上传、拦截非法格式并保留服务端报错反馈", async () => {
		const uploadedFiles: string[] = [];
		const dynamicList = [...SAMPLE_MATERIALS];
		const dynamicTexts: Record<string, string> = { "mat-calc": CALC_TEXT, "mat-attn": ATTN_TEXT };

		globalThis.fetch = makeDefaultFetch({
			materials: dynamicList,
			texts: dynamicTexts,
			onRequest: async (url, init) => {
				if (url === "/api/huoran/materials" && init?.method === "POST") {
					const form = init.body as FormData;
					const file = form.get("file") as File | null;
					assert.ok(file, "POST /api/huoran/materials 必须使用 FormData 字段 file");
					uploadedFiles.push(file.name);
					if (file.name === "broken.docx") {
						return Response.json({ error: "文档已损坏，无法解析" }, { status: 422 });
					}
					const created: MaterialItem = {
						id: "mat-srt-1",
						title: file.name,
						size: file.size || 512,
						sections: [{ title: "00:00 开场", line: 1 }],
					};
					dynamicList.unshift(created);
					dynamicTexts[created.id] = "00:00:01,000 --> 00:00:04,000\n今天讲解线性代数特征值。";
					return Response.json({ material: created });
				}
				return undefined;
			},
		});

		await mount(
			<MaterialWorkspace
				initialConfigured
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);

		// 反例：拖放不支持的 .exe 文件，不发网络请求并给出清晰格式提示
		const dropzone = document.querySelector<HTMLElement>('[data-testid="material-dropzone"]')!;
		const badDropEvent = Object.assign(new dom.window.Event("drop", { bubbles: true, cancelable: true }), {
			dataTransfer: { files: [new File(["bin"], "hack.exe", { type: "application/octet-stream" })] },
		});
		await act(async () => {
			dropzone.dispatchEvent(badDropEvent);
		});
		assert.equal(uploadedFiles.length, 0);
		assert.match(document.querySelector('[data-testid="material-upload-error"]')!.textContent!, /PDF/);

		// 正例 + 服务端错误混合拖放：一个 .srt 成功、一个 .docx 返回 422
		const mixedDropEvent = Object.assign(new dom.window.Event("drop", { bubbles: true, cancelable: true }), {
			dataTransfer: {
				files: [
					new File(["1\n00:00:01,000 --> 00:00:04,000\n特征值"], "lecture.srt", { type: "text/plain" }),
					new File(["bad"], "broken.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }),
				],
			},
		});
		await act(async () => {
			dropzone.dispatchEvent(mixedDropEvent);
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		assert.deepEqual(uploadedFiles, ["lecture.srt", "broken.docx"]);
		assert.match(document.querySelector('[data-testid="material-upload-notice"]')!.textContent!, /lecture\.srt/);
		assert.match(document.querySelector('[data-testid="material-upload-error"]')!.textContent!, /文档已损坏/);
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "lecture.srt");
	});

	it("删除资料必须经过二次确认：取消不发 DELETE，确认后发送 DELETE ?id= 并更新状态", async () => {
		const deletedIds: string[] = [];
		globalThis.fetch = makeDefaultFetch({
			onRequest: async (url, init) => {
				if (url.startsWith("/api/huoran/materials") && init?.method === "DELETE") {
					const id = new URL(url, "http://localhost:3000").searchParams.get("id");
					if (id) deletedIds.push(id);
					return Response.json({ ok: true });
				}
				return undefined;
			},
		});

		await mount(
			<MaterialWorkspace
				initialConfigured
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);

		const deleteTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="删除资料 高等数学 · 导数讲义.pdf"]');
		assert.ok(deleteTrigger);
		await act(async () => {
			deleteTrigger.click();
		});
		// 仅展开确认条，尚未发出 DELETE
		assert.deepEqual(deletedIds, []);

		// 反例：点取消不删除
		const cancelBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "取消");
		assert.ok(cancelBtn);
		await act(async () => {
			cancelBtn.click();
		});
		assert.deepEqual(deletedIds, []);

		// 正例：再次展开并点“确认删除”
		const triggerAgain = document.querySelector<HTMLButtonElement>('button[aria-label="删除资料 高等数学 · 导数讲义.pdf"]');
		assert.ok(triggerAgain);
		await act(async () => {
			triggerAgain.click();
		});
		const confirmBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "确认删除");
		assert.ok(confirmBtn);
		await act(async () => {
			confirmBtn.click();
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		assert.deepEqual(deletedIds, ["mat-calc"]);
		assert.equal(document.querySelector('[data-testid="material-item-mat-calc"]'), null);
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "Transformer 注意力笔记.md");
	});

	it("通过 GET /api/huoran/knowledge?q= 检索命中，并点击直达目标资料与精确行号", async () => {
		const queried: string[] = [];
		globalThis.fetch = makeDefaultFetch({
			onRequest: async (url) => {
				if (url.startsWith("/api/huoran/knowledge")) {
					const q = new URL(url, "http://localhost:3000").searchParams.get("q") ?? "";
					queried.push(q);
					return Response.json({
						query: q,
						results: [
							{
								id: "mat-attn#s0",
								title: "Transformer 注意力笔记.md · 缩放点积注意力",
								statement: "除以根号 d_k 防止内积方差过大导致 softmax 梯度消失。",
								excerpt: "除以根号 d_k 防止内积方差过大导致 softmax 梯度消失。",
								citation: "Transformer 注意力笔记.md § 缩放点积注意力 (L3)",
								score: 12.5,
								kind: "资料",
								sourceId: "mat-attn",
								lineStart: 3,
								lineEnd: 3,
							},
						],
					});
				}
				return undefined;
			},
		});

		await mount(
			<MaterialWorkspace
				initialConfigured
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);

		await clickTestId("material-tab-search");
		const searchInput = document.querySelector<HTMLInputElement>('[data-testid="material-search-input"]')!;
		await setInputValue(searchInput, "softmax 梯度消失");
		await submitFormOf(searchInput);
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 15));
		});

		assert.deepEqual(queried, ["softmax 梯度消失"]);
		await clickTestId("material-search-hit-0");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
		});

		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "Transformer 注意力笔记.md");
		assert.equal(document.querySelector('[data-line="3"]')?.getAttribute("data-highlighted"), "true");
		assert.equal(replacedUrls.at(-1), "/materials?id=mat-attn&line=3");
	});

	it("捕获阅读区实际选中文本并经由已有聊天入口发起定向讲解与出题；未配置模型时拦截并保留选区", async () => {
		const chatBodies: Array<{ title: string; kind?: string }> = [];
		const navigated: string[] = [];
		let seq = 0;

		globalThis.fetch = makeDefaultFetch({
			onRequest: async (url, init) => {
				if (url === "/api/chats" && init?.method === "POST") {
					const body = JSON.parse(init.body as string) as { title: string; kind?: string };
					chatBodies.push(body);
					seq += 1;
					return Response.json({ id: `chat_mat_${seq}`, title: body.title });
				}
				return undefined;
			},
		});

		// 先测试正例：模型已配置，捕获真实 DOM 选区后分别触发讲解与出题
		await mount(
			<MaterialWorkspace
				initialConfigured
				navigate={(href) => navigated.push(href)}
				modelSetupOverride={{ configured: true, zeroKeys: false, strongSlotIdentity: "deepseek:chat" }}
			/>,
		);

		const line7 = document.querySelector<HTMLElement>('[data-line="7"]')!;
		assert.ok(line7);
		const selectedExcerpt = "存在一点 ξ 使 f'(ξ) = (f(b)-f(a))/(b-a)";
		Object.assign(dom.window, {
			getSelection: () => ({
				isCollapsed: false,
				anchorNode: line7,
				focusNode: line7,
				toString: () => selectedExcerpt,
			}),
		});
		await act(async () => {
			line7.dispatchEvent(new dom.window.Event("mouseup", { bubbles: true }));
		});

		assert.match(document.querySelector('[data-testid="material-selection-preview"]')!.textContent!, /f'\(ξ\)/);

		// 1) 定向讲解
		await clickTestId("material-selection-explain-btn");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(chatBodies.length, 1);
		assert.equal(chatBodies[0]!.kind, undefined);
		assert.ok(chatBodies[0]!.title.includes(selectedExcerpt), "讲解提示词必须包含实际选中的原文");
		assert.ok(readOpeningPrompt("chat_mat_1")?.includes(selectedExcerpt), "sessionStorage 必须保存实际选中文本");
		assert.equal(navigated[0], "/chat/chat_mat_1");

		// 2) 定向出题（kind: "practice"）
		await clickTestId("material-selection-practice-btn");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(chatBodies.length, 2);
		assert.equal(chatBodies[1]!.kind, "practice");
		assert.ok(chatBodies[1]!.title.includes(selectedExcerpt), "出题提示词必须包含实际选中的原文");
		assert.equal(navigated[1], "/chat/chat_mat_2");

		// 3) 反例：模型未配置时拦截聊天，不创建空会话，保留选区与错误提示
		await act(async () => {
			root?.unmount();
		});
		host?.remove();
		await mount(
			<MaterialWorkspace
				initialConfigured={false}
				navigate={(href) => navigated.push(href)}
				modelSetupOverride={{ configured: false, zeroKeys: true }}
			/>,
		);
		await clickTestId("material-pick-line-3");
		await clickTestId("material-selection-explain-btn");
		assert.equal(chatBodies.length, 2, "未配置模型时不应请求 /api/chats");
		assert.ok(document.querySelector('[data-testid="material-selection-bar"]'), "拦截后选中文本仍应保留");
		assert.match(document.querySelector('[data-testid="material-chat-error"]')!.textContent!, /模型/);
	});

	it("从材料目录编辑章节/目标/考试日期后 POST /api/huoran/learning 创建课程并进入 /courses?id=（含失败保留草稿反例）", async () => {
		const learningRequests: unknown[] = [];
		const navigated: string[] = [];
		let failOnce = true;

		globalThis.fetch = makeDefaultFetch({
			onRequest: async (url, init) => {
				if (url === "/api/huoran/learning" && init?.method === "POST") {
					const payload = JSON.parse(init.body as string);
					learningRequests.push(payload);
					if (failOnce) {
						failOnce = false;
						return Response.json({ error: "课程保存暂时不可用" }, { status: 500 });
					}
					return Response.json({ courseId: "course_calc_01" });
				}
				return undefined;
			},
		});

		await mount(
			<MaterialWorkspace
				initialConfigured
				navigate={(href) => navigated.push(href)}
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);

		await clickTestId("material-create-course-btn");
		assert.ok(document.querySelector('[data-testid="material-course-dialog"]'));

		// 修改标题、目标、考试日期、时长，编辑第一章并新增一章
		await setInputValue(document.querySelector<HTMLInputElement>('[data-testid="course-title-input"]')!, "高数期中冲刺");
		await setInputValue(document.querySelector<HTMLTextAreaElement>('[data-testid="course-goal-input"]')!, "掌握中值定理证明题");
		await setInputValue(document.querySelector<HTMLInputElement>('[data-testid="course-exam-date-input"]')!, "2027-01-20");
		await setInputValue(document.querySelector<HTMLInputElement>('[data-testid="course-minutes-input"]')!, "45");
		await setInputValue(document.querySelector<HTMLInputElement>('[data-testid="course-topic-input-0"]')!, "导数几何意义");
		await setInputValue(document.querySelector<HTMLInputElement>('[data-testid="course-new-topic-input"]')!, "泰勒展开应用");
		await clickTestId("course-add-topic-btn");

		// 第一次提交模拟 500 失败：弹窗不关闭、草稿不丢失、显示错误
		await clickTestId("course-submit-btn");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.match(document.querySelector('[data-testid="course-create-error"]')!.textContent!, /课程保存暂时不可用/);
		assert.equal(document.querySelector<HTMLInputElement>('[data-testid="course-title-input"]')!.value, "高数期中冲刺");
		assert.deepEqual(navigated, []);

		// 第二次提交成功：核对载荷契约并跳转 /courses?id=course_calc_01
		await clickTestId("course-submit-btn");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.deepEqual(learningRequests[1], {
			action: "create",
			course: {
				title: "高数期中冲刺",
				goal: "掌握中值定理证明题",
				examDate: "2027-01-20",
				minutes: 45,
				sourceId: "mat-calc",
				topics: ["导数几何意义", "拉格朗日中值定理", "泰勒展开应用"],
			},
		});
		assert.deepEqual(navigated, ["/courses?id=course_calc_01"]);
	});

	it("支持空态、列表/原文异常重试、快速切换防竞态覆盖，以及行号表单与页码选择定位", async () => {
		// 1) 空态 + accept 扩展名契约验证
		globalThis.fetch = makeDefaultFetch({ materials: [] });
		await mount(
			<MaterialWorkspace
				initialConfigured
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		assert.ok(document.querySelector('[data-testid="material-empty-stage"]'));
		const acceptAttr = document.querySelector<HTMLInputElement>('[data-testid="material-file-input"]')?.getAttribute("accept") ?? "";
		for (const ext of [".pdf", ".txt", ".md", ".html", ".docx", ".pptx", ".srt", ".vtt"]) {
			assert.ok(acceptAttr.includes(ext), `file input accept 应包含 ${ext}`);
		}

		// 2) 竞态防串扰：先切换 mat-calc（慢响应），再切 mat-attn（快响应），晚到的 mat-calc 响应不能覆盖 mat-attn 原文
		await act(async () => {
			root?.unmount();
		});
		host?.remove();

		let resolveSlowCalc!: (res: Response) => void;
		let calcCount = 0;
		globalThis.fetch = makeDefaultFetch({
			onRequest: async (url) => {
				if (url.startsWith("/api/huoran/materials?id=mat-calc")) {
					calcCount += 1;
					if (calcCount === 1) {
						return new Promise<Response>((resolve) => {
							resolveSlowCalc = resolve;
						});
					}
				}
				return undefined;
			},
		});

		await mount(
			<MaterialWorkspace
				initialConfigured
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);

		// 此时 mat-calc 仍在挂起，立刻切换到 mat-attn
		await clickTestId("material-item-mat-attn");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /缩放点积注意力/);

		// 让早先的慢请求返回，不得覆盖当前 mat-attn 原文
		await act(async () => {
			resolveSlowCalc(Response.json({ material: SAMPLE_MATERIALS[0], text: CALC_TEXT }));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "Transformer 注意力笔记.md");
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /缩放点积注意力/);

		// 3) 切回 mat-calc 后测试按页码与按行号输入定位
		await clickTestId("material-item-mat-calc");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		const pageSelect = document.querySelector<HTMLSelectElement>('[data-testid="material-page-select"]')!;
		const page2Option = pageSelect.querySelector<HTMLOptionElement>('option[value="2"]');
		assert.ok(page2Option);
		await act(async () => {
			for (const opt of pageSelect.querySelectorAll("option")) {
				(opt as HTMLOptionElement).selected = opt === page2Option;
			}
			pageSelect.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		});
		assert.equal(document.querySelector('[data-line="6"]')?.getAttribute("data-highlighted"), "true");

		const lineInput = document.querySelector<HTMLInputElement>('[data-testid="material-line-input"]')!;
		await setInputValue(lineInput, "3");
		await submitFormOf(lineInput);
		assert.equal(document.querySelector('[data-line="3"]')?.getAttribute("data-highlighted"), "true");
		assert.equal(replacedUrls.at(-1), "/materials?id=mat-calc&line=3");
	});

	it("全库检索同时展示图谱笔记与导入资料：仅真实资料可定位，其他命中显示来源与摘要且不请求材料接口", async () => {
		const materialFetches: string[] = [];
		globalThis.fetch = makeDefaultFetch({
			onRequest: async (url) => {
				if (url.startsWith("/api/huoran/materials?id=")) {
					const id = new URL(url, "http://localhost:3000").searchParams.get("id");
					if (id) materialFetches.push(id);
				}
				if (url.startsWith("/api/huoran/knowledge")) {
					return Response.json({
						query: "注意力",
						results: [
							{
								id: "mat-attn#s0",
								title: "Transformer 注意力笔记.md · 缩放点积注意力",
								statement: "除以根号 d_k 防止梯度消失。",
								excerpt: "除以根号 d_k 防止梯度消失。",
								citation: "Transformer 注意力笔记.md § 缩放点积注意力 (L3)",
								score: 12,
								kind: "资料",
								sourceId: "mat-attn",
								lineStart: 3,
								lineEnd: 3,
							},
							{
								id: "note#s2",
								title: "梯度下降笔记",
								statement: "沿负梯度方向更新参数。",
								excerpt: "沿负梯度方向更新参数。",
								citation: "线性代数笔记.md § 梯度下降 (L12)",
								score: 10,
								kind: "资料",
								sourceId: "notes/linear-algebra.md",
								lineStart: 12,
								lineEnd: 12,
							},
							{
								id: "node-attn",
								title: "注意力机制",
								statement: "按权重聚合上下文信息。",
								citation: "知识图谱 · 注意力机制",
								score: 9,
								kind: "命题",
							},
							{
								id: "wiki:attention",
								title: "注意力",
								statement: "概念页摘要：注意力分配权重。",
								excerpt: "概念页摘要：注意力分配权重。",
								citation: "wiki/concepts/attention.md",
								score: 8,
								kind: "维基",
							},
							{
								id: "mat-calc#p2",
								title: "高等数学 · 导数讲义.pdf · 拉格朗日中值定理",
								statement: "若函数连续可导则存在中值点。",
								excerpt: "若函数连续可导则存在中值点。",
								citation: "高等数学 · 导数讲义.pdf p.2 § 拉格朗日中值定理",
								score: 7,
								kind: "资料",
								sourceId: "mat-calc",
								page: 2,
							},
							{
								id: "mat-attn#bad",
								title: "无锚点命中",
								statement: "无效锚点不应假定位到第 1 行。",
								excerpt: "无效锚点不应假定位到第 1 行。",
								citation: "Transformer 注意力笔记.md",
								score: 6,
								kind: "资料",
								sourceId: "mat-attn",
								lineStart: 0,
							},
							{
								id: "removed#s0",
								title: "已移除资料命中",
								statement: "不在当前清单",
								excerpt: "不在当前清单",
								citation: "removed.md (L2)",
								score: 5,
								kind: "资料",
								sourceId: "mat_removed",
								lineStart: 2,
								lineEnd: 2,
							},
						],
					});
				}
				return undefined;
			},
		});

		await mount(
			<MaterialWorkspace
				initialConfigured
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		materialFetches.length = 0;
		const replacedBefore = replacedUrls.length;
		await clickTestId("material-tab-search");
		const searchInput = document.querySelector<HTMLInputElement>('[data-testid="material-search-input"]')!;
		await setInputValue(searchInput, "注意力");
		await submitFormOf(searchInput);
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
		});

		const results = document.querySelector('[data-testid="material-search-results"]')!;
		assert.match(results.textContent!, /Transformer 注意力笔记/);
		assert.match(results.textContent!, /梯度下降笔记/);
		assert.match(results.textContent!, /注意力机制/);
		assert.match(results.textContent!, /线性代数笔记\.md § 梯度下降 \(L12\)/);
		assert.match(results.textContent!, /沿负梯度方向更新参数/);
		assert.match(results.textContent!, /按权重聚合上下文信息/);
		for (const idx of [1, 2, 3, 5, 6]) {
			const hit = document.querySelector(`[data-testid="material-search-hit-${idx}"]`)!;
			assert.equal(hit.getAttribute("data-locatable"), "false", `hit ${idx} 不应可定位`);
			const li = hit.closest("li")!;
			assert.match(li.textContent!, /来源：/);
			assert.ok(!li.textContent!.includes("定位原文"), `hit ${idx} 不应提供假定位`);
		}
		assert.equal(
			document.querySelector('[data-testid="material-search-hit-0"]')!.getAttribute("data-locatable"),
			"true",
		);

		for (const idx of [1, 2, 3, 5, 6]) {
			await act(async () => {
				document.querySelector<HTMLElement>(`[data-testid="material-search-hit-${idx}"]`)!.click();
			});
		}
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(materialFetches.length, 0, "非资料或无效锚点命中不得请求 /api/huoran/materials");
		assert.equal(replacedUrls.length, replacedBefore, "不可定位命中不得改动地址栏");

		// 真实资料且带行锚点：点击命中可定位并同步地址栏
		await clickTestId("material-search-hit-0");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "Transformer 注意力笔记.md");
		assert.equal(document.querySelector('[data-line="3"]')?.getAttribute("data-highlighted"), "true");
		assert.equal(replacedUrls.at(-1), "/materials?id=mat-attn&line=3");
		assert.deepEqual(materialFetches, ["mat-attn"]);

		// 仅页码锚点的命中同样可定位到该页首行
		await clickTestId("material-search-hit-4");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "高等数学 · 导数讲义.pdf");
		assert.equal(document.querySelector('[data-line="6"]')?.getAttribute("data-highlighted"), "true");
		assert.equal(replacedUrls.at(-1), "/materials?id=mat-calc&line=6");
		assert.deepEqual(materialFetches, ["mat-attn", "mat-calc"]);
	});

	it("切换材料加载失败保留原正文/高亮/地址栏并提示重试，恢复后正确切换", async () => {
		let failAttn = true;
		const requests: string[] = [];
		globalThis.fetch = makeDefaultFetch({
			onRequest: async (url) => {
				if (url.startsWith("/api/huoran/materials?id=mat-attn")) {
					requests.push(url);
					if (failAttn) {
						failAttn = false;
						return Response.json({ error: "资料暂时无法读取" }, { status: 503 });
					}
				}
				return undefined;
			},
		});

		await mount(
			<MaterialWorkspace
				initialConfigured
				initialLocation={{ id: "mat-calc", line: 3 }}
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "高等数学 · 导数讲义.pdf");
		assert.equal(document.querySelector('[data-line="3"]')?.getAttribute("data-highlighted"), "true");
		const urlsBefore = replacedUrls.length;

		await clickTestId("material-item-mat-attn");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		// 失败时不得清空/替换原资料，也不能把地址栏或高亮切到目标资料。
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "高等数学 · 导数讲义.pdf");
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /导数衡量函数/);
		assert.equal(document.querySelector('[data-line="3"]')?.getAttribute("data-highlighted"), "true");
		assert.equal(replacedUrls.length, urlsBefore);
		assert.ok(!replacedUrls.some((url) => url.includes("mat-attn")));
		assert.match(document.querySelector('[data-testid="material-reader-error"]')!.textContent!, /资料暂时无法读取/);

		const retry = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="material-reader-error"] button')]
			.find((button) => button.textContent?.includes("重试"));
		assert.ok(retry, "失败提示应提供重试");
		await act(async () => {
			retry.click();
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "Transformer 注意力笔记.md");
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /缩放点积注意力/);
		assert.equal(replacedUrls.at(-1), "/materials?id=mat-attn");
		assert.equal(document.querySelector('[data-testid="material-reader-error"]'), null);
		assert.ok(requests.length >= 2);
	});

	it("慢请求不覆盖用户选择：取消挂起加载、旧列表响应与慢上传都不抢占当前资料", async () => {
		// 1) 慢原文请求被“再次点击当前资料”取消后，成功或失败都不得覆盖当前资料与地址栏。
		const slowResolvers: Array<(response: Response) => void> = [];
		globalThis.fetch = makeDefaultFetch({
			onRequest: async (url) => {
				if (url.startsWith("/api/huoran/materials?id=mat-attn")) {
					return new Promise<Response>((resolve) => {
						slowResolvers.push(resolve);
					});
				}
				return undefined;
			},
		});

		await mount(
			<MaterialWorkspace
				initialConfigured
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "高等数学 · 导数讲义.pdf");

		await clickTestId("material-item-mat-attn");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		assert.ok(document.querySelector('[data-testid="material-reader-loading"]'), "切换慢资料时应显示读取中");
		await clickTestId("material-item-mat-calc");
		assert.equal(document.querySelector('[data-testid="material-reader-loading"]'), null);
		await act(async () => {
			slowResolvers[0]!(Response.json({ material: SAMPLE_MATERIALS[1], text: ATTN_TEXT }));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "高等数学 · 导数讲义.pdf");
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /导数衡量函数/);
		assert.ok(!replacedUrls.some((url) => url.includes("mat-attn")));

		await clickTestId("material-item-mat-attn");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		await clickTestId("material-item-mat-calc");
		await act(async () => {
			slowResolvers[1]!(Response.json({ error: "迟到失败" }, { status: 500 }));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "高等数学 · 导数讲义.pdf");
		assert.equal(document.querySelector('[data-testid="material-reader-error"]'), null, "被取消请求的迟到失败不得显示错误");

		// 2) 慢列表响应在用户已上传并阅读新资料后返回，只刷新清单，不改当前选择与地址栏。
		await act(async () => {
			root?.unmount();
		});
		root = undefined;
		host?.remove();

		let resolveList!: (response: Response) => void;
		globalThis.fetch = makeDefaultFetch({
			onRequest: async (url, init) => {
				const method = (init?.method ?? "GET").toUpperCase();
				if (url === "/api/huoran/materials" && method === "GET") {
					return new Promise<Response>((resolve) => {
						resolveList = resolve;
					});
				}
				if (url === "/api/huoran/materials" && method === "POST") {
					return Response.json({
						material: {
							id: "mat_new_upload",
							title: "新上传.md",
							size: 128,
							sections: [{ title: "新上传", line: 1 }],
						},
						text: "# 新上传\n新内容",
					});
				}
				return undefined;
			},
		});
		await mount(
			<MaterialWorkspace
				initialConfigured
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		assert.ok(document.querySelector('[data-testid="material-initial-loading"]'), "列表未返回时不应闪出空态卡");
		const dropzone = document.querySelector<HTMLElement>('[data-testid="material-dropzone"]')!;
		const dropEvent = Object.assign(new dom.window.Event("drop", { bubbles: true, cancelable: true }), {
			dataTransfer: {
				files: [new File(["# 新上传"], "新上传.md", { type: "text/markdown" })],
			},
		});
		await act(async () => {
			dropzone.dispatchEvent(dropEvent);
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "新上传.md");
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /新内容/);
		assert.equal(replacedUrls.at(-1), "/materials?id=mat_new_upload");

		await act(async () => {
			resolveList(Response.json({ materials: SAMPLE_MATERIALS }));
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "新上传.md");
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /新内容/);
		assert.equal(replacedUrls.at(-1), "/materials?id=mat_new_upload");
		assert.ok(document.querySelector('[data-testid="material-item-mat_new_upload"]'), "列表响应后仍保留已上传资料");
		assert.ok(document.querySelector('[data-testid="material-item-mat-calc"]'));

		// 3) 慢上传完成后，用户已切到另一份资料：只提示导入结果，不改当前阅读与地址栏。
		await act(async () => {
			root?.unmount();
		});
		root = undefined;
		host?.remove();

		let resolveSlowUpload!: (response: Response) => void;
		let uploadStarted = false;
		globalThis.fetch = makeDefaultFetch({
			onRequest: async (url, init) => {
				if (url === "/api/huoran/materials" && init?.method === "POST") {
					uploadStarted = true;
					return new Promise<Response>((resolve) => {
						resolveSlowUpload = resolve;
					});
				}
				return undefined;
			},
		});
		await mount(
			<MaterialWorkspace
				initialConfigured
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		const lateDropzone = document.querySelector<HTMLElement>('[data-testid="material-dropzone"]')!;
		await act(async () => {
			lateDropzone.dispatchEvent(Object.assign(new dom.window.Event("drop", { bubbles: true, cancelable: true }), {
				dataTransfer: {
					files: [new File(["late"], "慢上传.md", { type: "text/markdown" })],
				},
			}));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(uploadStarted, true);
		await clickTestId("material-item-mat-attn");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "Transformer 注意力笔记.md");
		assert.equal(replacedUrls.at(-1), "/materials?id=mat-attn");

		await act(async () => {
			resolveSlowUpload(Response.json({
				material: {
					id: "mat_late_upload",
					title: "慢上传.md",
					size: 10,
					sections: [],
				},
				text: "# 慢上传\n不应抢占",
			}));
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "Transformer 注意力笔记.md");
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /缩放点积注意力/);
		assert.equal(replacedUrls.at(-1), "/materials?id=mat-attn");
		assert.match(document.querySelector('[data-testid="material-upload-notice"]')!.textContent!, /慢上传\.md/);
		assert.ok(document.querySelector('[data-testid="material-item-mat_late_upload"]'), "慢上传结果仍进入资料列表");
	});

	it("浏览器后退到读取失败的目标资料时恢复原地址与高亮，不留下错配", async () => {
		globalThis.fetch = makeDefaultFetch({
			onRequest: async (url) => {
				if (url.startsWith("/api/huoran/materials?id=mat-attn")) {
					return Response.json({ error: "资料已不可用" }, { status: 404 });
				}
				return undefined;
			},
		});
		await mount(
			<MaterialWorkspace
				initialConfigured
				initialLocation={{ id: "mat-calc", line: 3 }}
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		const previousSearch = dom.window.location.search;
		try {
			dom.window.location.search = "?id=mat-attn&line=2";
			await act(async () => {
				dom.window.dispatchEvent(new dom.window.Event("popstate"));
				await new Promise((resolve) => setTimeout(resolve, 20));
			});
			assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "高等数学 · 导数讲义.pdf");
			assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /导数衡量函数/);
			assert.equal(document.querySelector('[data-line="3"]')?.getAttribute("data-highlighted"), "true");
			assert.equal(replacedUrls.at(-1), "/materials?id=mat-calc&line=3");
			assert.match(document.querySelector('[data-testid="material-reader-error"]')!.textContent!, /资料已不可用/);
		} finally {
			dom.window.location.search = previousSearch;
		}
	});

	it("app/materials/page.tsx 向 HuoranPageShell 传入 active=/materials 并透传 URL 定位参数，公开模式重定向 /demo", async () => {
		const saved = {
			LH_PUBLIC_DEMO: process.env.LH_PUBLIC_DEMO,
			VERCEL: process.env.VERCEL,
			VERCEL_ENV: process.env.VERCEL_ENV,
		};
		try {
			// 私有模式：透传真实路由字面量 "/materials" 与定位参数
			delete process.env.LH_PUBLIC_DEMO;
			delete process.env.VERCEL;
			delete process.env.VERCEL_ENV;

			const element = await MaterialsPage({
				searchParams: Promise.resolve({ id: "mat-calc", line: "6", q: "中值定理" }),
			});
			assert.equal((element.props as { active?: string }).active, "/materials");
			const children = React.Children.toArray((element.props as { children?: React.ReactNode }).children);
			const workspaceEl = children.find(
				(child) => React.isValidElement(child) && "initialLocation" in (child.props as Record<string, unknown>),
			) as React.ReactElement<{ initialLocation?: { id?: string; line?: number; q?: string } }> | undefined;
			assert.ok(workspaceEl, "页面应渲染 MaterialWorkspacePageClient");
			assert.deepEqual(workspaceEl.props.initialLocation, {
				id: "mat-calc",
				line: 6,
				page: undefined,
				q: "中值定理",
			});

			// 公开示范模式：在消费 searchParams 与本地设置前统一重定向到 /demo
			process.env.LH_PUBLIC_DEMO = "1";
			let awaited = false;
			const guardedSearch = new Proxy(Promise.resolve({ id: "mat-calc", line: "6" }), {
				get(target, prop, receiver) {
					if (prop === "then") awaited = true;
					const member = Reflect.get(target, prop, receiver);
					return typeof member === "function" ? member.bind(target) : member;
				},
			});
			await assert.rejects(
				() => MaterialsPage({ searchParams: guardedSearch }),
				(error: unknown) => {
					assert.ok(error instanceof Error);
					assert.equal(error.message, "NEXT_REDIRECT");
					assert.equal((error as Error & { digest?: string }).digest, "NEXT_REDIRECT;replace;/demo;307;");
					return true;
				},
			);
			assert.equal(awaited, false, "公开示范模式下应在解析 searchParams 之前拦截重定向");
		} finally {
			for (const [key, prev] of Object.entries(saved)) {
				if (prev === undefined) delete process.env[key];
				else process.env[key] = prev;
			}
		}
	});
});
