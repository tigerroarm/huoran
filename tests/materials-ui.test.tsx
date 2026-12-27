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
	buildMaterialRefUrl,
	buildMaterialUrl,
	buildOriginalDownloadUrl,
	collectTopicAnchors,
	computeLineWindow,
	describeKnowledgeSearchHit,
	deriveInitialCourseTopics,
	detectMaterialKind,
	extractPdfPageMarkers,
	formatMaterialSearchAnchor,
	formatMaterialSize,
	isMaterialRevisionTrusted,
	isMaterialTextReviewable,
	isSupportedMaterialFile,
	MAX_PROMPT_QUOTE_CHARS,
	parseMaterialRef,
	parseMaterialReviewNotice,
	parseMaterialDocument,
	parseMaterialLocationParams,
	readMaterialRef,
	requiresMaterialReview,
	resolveMaterialKind,
	resolveMaterialRevision,
	resolveMaterialSearchLocation,
	stripMaterialReviewNotice,
	validatePdfPageMarkers,
	withMaterialKind,
	withMaterialKindHint,
	withResolvedMaterialRevision,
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

async function flush(ms = 15) {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, ms));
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

async function selectInputFiles(input: HTMLInputElement, files: File[], wait = 20) {
	Object.defineProperty(input, "files", { configurable: true, value: files });
	await act(async () => {
		input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		await new Promise((resolve) => setTimeout(resolve, wait));
	});
}

function makeDefaultFetch(overrides?: {
	materials?: MaterialItem[];
	texts?: Record<string, string>;
	sourceRevisions?: Record<string, string>;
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
				const sourceRevision = overrides?.sourceRevisions?.[id];
				return Response.json({
					material: found,
					text: texts[id] ?? "",
					...(sourceRevision !== undefined ? { sourceRevision } : {}),
				});
			}
			if (method === "GET") {
				return Response.json({ materials: list });
			}
		}
		return Response.json({ error: `未匹配的请求: ${url}` }, { status: 404 });
	};
}

describe("material-types 纯逻辑契约", () => {
	it("精确校验支持格式（含图片/视频）并拒绝未支持扩展名（含反例）", () => {
		for (const okName of [
			"a.pdf", "b.txt", "c.md", "d.markdown", "e.html", "f.htm", "g.docx", "h.pptx", "i.srt", "j.vtt", "UPPER.PDF",
			"photo.png", "scan.JPG", "board.jpeg", "page.webp", "lecture.mp4", "clip.MOV", "lesson.webm", "screen.mkv",
		]) {
			assert.equal(isSupportedMaterialFile(okName), true, okName);
		}
		for (const badName of ["malware.exe", "archive.zip", "anim.gif", "sheet.xlsx", "noext", ""]) {
			assert.equal(isSupportedMaterialFile(badName), false, badName);
		}
		assert.equal(detectMaterialKind("板书.PNG"), "image");
		assert.equal(detectMaterialKind("lecture.mov"), "video");
		assert.equal(detectMaterialKind("notes.md"), "markdown");
		assert.equal(detectMaterialKind("anim.gif"), null);
		assert.equal(resolveMaterialKind({ title: "板书", kind: "image" }), "image");
		// 兼容旧资料：服务端未携带 kind 时仍按标题后缀推断，无法推断时回退未知类型。
		assert.equal(resolveMaterialKind({ title: "旧资料.pdf" }), "pdf");
		assert.equal(resolveMaterialKind({ title: "无后缀旧资料" }), "unknown");
		assert.equal(withMaterialKindHint({ id: "m1", title: "板书", size: 1, sections: [] }, "板书.webp").kind, "image");
		assert.equal(withMaterialKind({ id: "m2", title: "旧视频", size: 1, sections: [] }, "video").kind, "video");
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

	it("结构化 materialRef 仅从完整字段生成带 revision 的原文链接，无字段旧数据与非法结构不猜 citation", () => {
		assert.equal(
			buildMaterialUrl({ id: "mat calc", line: 6, page: 2, revision: "rev_2" }),
			"/materials?id=mat+calc&line=6&page=2&revision=rev_2",
		);
		assert.deepEqual(
			parseMaterialLocationParams({ id: "mat-calc", line: "6", page: "2", revision: "rev_2", q: "极限" }),
			{ id: "mat-calc", line: 6, page: 2, revision: "rev_2", q: "极限" },
		);
		const legacyLocation = parseMaterialLocationParams({ id: "mat-calc", line: "3" });
		assert.deepEqual(legacyLocation, { id: "mat-calc", line: 3, page: undefined, q: undefined });
		assert.equal("revision" in legacyLocation, false, "无 revision 的旧地址保持原形状");

		const validRef = parseMaterialRef({ id: "mat-calc", line: 6, page: 2, revision: "rev_2" });
		assert.deepEqual(validRef, { id: "mat-calc", line: 6, page: 2, revision: "rev_2" });
		assert.equal(buildMaterialRefUrl(validRef!), "/materials?id=mat-calc&line=6&page=2&revision=rev_2");
		assert.deepEqual(readMaterialRef({ id: "q1", materialRef: validRef }), validRef);

		// 反例：无 materialRef、仅 citation、缺 revision/行号、非法 page 均不得推断出链接。
		assert.equal(readMaterialRef({ id: "q1", citation: "高等数学 · 导数讲义.pdf 第 2 页 L6" }), null);
		assert.equal(readMaterialRef({ id: "q2" }), null);
		assert.equal(readMaterialRef({ materialRef: { id: "mat-calc", line: 6 } }), null);
		assert.equal(readMaterialRef({ materialRef: { id: "", line: 6, revision: "rev_2" } }), null);
		assert.equal(readMaterialRef({ materialRef: { id: "mat-calc", line: 0, revision: "rev_2" } }), null);
		assert.equal(readMaterialRef({ materialRef: { id: "mat-calc", line: 6, page: 0, revision: "rev_2" } }), null);
		assert.equal(readMaterialRef({ materialRef: { id: "mat-calc", line: 6, revision: " " } }), null);

		assert.equal(isMaterialRevisionTrusted({ revision: "rev_2" }, "rev_2"), true);
		assert.equal(isMaterialRevisionTrusted({ revision: "rev_3" }, "rev_2"), false);
		assert.equal(isMaterialRevisionTrusted({}, "rev_2"), false, "缺少校对 revision 时不得相信旧行定位");
		assert.equal(isMaterialRevisionTrusted({}, undefined), true, "旧的无版本地址照常定位");

		assert.deepEqual(
			collectTopicAnchors([
				{ title: "导数", selected: true, anchor: { title: "导数", line: 2 } },
				{ title: "改名", selected: true, anchor: { title: "中值定理", line: 6 } },
				{ title: "柯西", selected: false, anchor: { title: "柯西", line: 10 } },
				{ title: "导数", selected: true, anchor: { title: "导数", line: 2 } },
			]),
			[],
			"改名、未勾选和同名歧义都不提交锚点",
		);
		assert.deepEqual(
			collectTopicAnchors([
				{ title: "柯西", selected: true, anchor: { title: "柯西", line: 10 } },
				{ title: "导数", selected: true, anchor: { title: "导数", line: 2 } },
			]),
			[{ title: "柯西", line: 10 }, { title: "导数", line: 2 }],
		);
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

	it("核对状态只认 needsReview，编辑正文时剥离首行服务端提示且不误删正文", () => {
		const noticeText = "> 待核对：以下内容由本机 Tesseract OCR 自动识别。\n\n# 极限\n导数表示瞬时变化率。";
		assert.equal(parseMaterialReviewNotice("> 待核对：OCR 提示"), "OCR 提示");
		assert.equal(parseMaterialReviewNotice("# 标题"), null);
		assert.equal(stripMaterialReviewNotice(noticeText), "# 极限\n导数表示瞬时变化率。");
		assert.equal(stripMaterialReviewNotice("> 待核对：仅提示"), "");
		assert.equal(
			stripMaterialReviewNotice("> 待核对：提示\r\n\r\n正文\r\n第二行"),
			"正文\r\n第二行",
		);
		// 反例：提示出现在非首行或普通正文时保持原样。
		assert.equal(
			stripMaterialReviewNotice("普通正文\n> 待核对：不是首行"),
			"普通正文\n> 待核对：不是首行",
		);
		assert.equal(stripMaterialReviewNotice("普通正文"), "普通正文");

		assert.equal(requiresMaterialReview({ needsReview: true }), true);
		assert.equal(requiresMaterialReview({ needsReview: false }), false);
		assert.equal(requiresMaterialReview({}), false, "正文带提示但字段未标记时不得猜成待核对");

		assert.equal(isMaterialTextReviewable({ title: "板书", kind: "image", needsReview: true }), true);
		assert.equal(isMaterialTextReviewable({ title: "板书", kind: "image", needsReview: false }), true);
		assert.equal(isMaterialTextReviewable({ title: "板书", kind: "image" }), false);
		assert.equal(isMaterialTextReviewable({ title: "板书", kind: "image", revision: "rev_1" }), true);
		assert.equal(isMaterialTextReviewable({ title: "旧视频", kind: "video", needsReview: false }), true);
		assert.equal(isMaterialTextReviewable({ title: "讲义.pdf", kind: "pdf", needsReview: true }), false);
	});

	it("扫描 PDF 按 material.revision 判定可校对，普通 PDF 的详情顶层 sourceRevision 绝不当作可编辑", () => {
		const scannedPending: MaterialItem = {
			id: "mat_scan_1",
			title: "扫描教材.pdf",
			size: 1024,
			sections: [],
			kind: "pdf",
			revision: "rev_scan_1",
			needsReview: true,
		};
		const scannedDone: MaterialItem = {
			...scannedPending,
			revision: "rev_scan_2",
			needsReview: false,
		};
		const scannedOmittedFlag: MaterialItem = {
			id: "mat_scan_3",
			title: "已校对扫描件.pdf",
			size: 1024,
			sections: [],
			kind: "pdf",
			revision: "rev_scan_3",
		};
		assert.equal(isMaterialTextReviewable(scannedPending), true);
		assert.equal(requiresMaterialReview(scannedPending), true);
		assert.equal(isMaterialTextReviewable(scannedDone), true);
		assert.equal(requiresMaterialReview(scannedDone), false);
		assert.equal(isMaterialTextReviewable(scannedOmittedFlag), true);

		// 反例：普通 PDF 旧格式无 material.revision，即使详情顶层带 sourceRevision 也必须保持只读。
		const plainPdf: MaterialItem = {
			id: "mat_plain_pdf",
			title: "普通讲义.pdf",
			size: 2048,
			sections: [],
		};
		const resolvedPlain = withResolvedMaterialRevision(withMaterialKind(plainPdf), "rev_top_plain_1");
		assert.equal(resolvedPlain.revision, undefined, "普通 PDF 不得把顶层 sourceRevision 提升为 material.revision");
		assert.equal(resolvedPlain.sourceRevision, "rev_top_plain_1");
		assert.equal(isMaterialTextReviewable(resolvedPlain), false);
		assert.equal(resolveMaterialRevision(resolvedPlain), "rev_top_plain_1");
		assert.equal(isMaterialRevisionTrusted(resolvedPlain, "rev_top_plain_1"), true);
		assert.equal(isMaterialRevisionTrusted(resolvedPlain, "rev_top_old"), false);

		// 反例：空白 revision 不视为有效版本，也不得放开编辑。
		const blankRevPdf = withResolvedMaterialRevision(
			{ ...plainPdf, kind: "pdf", revision: "   " },
			"rev_top_plain_2",
		);
		assert.equal(blankRevPdf.revision, undefined);
		assert.equal(isMaterialTextReviewable(blankRevPdf), false);

		// 扫描 PDF 自身 revision 优先于顶层旧 sourceRevision。
		const resolvedScan = withResolvedMaterialRevision(scannedPending, "rev_top_stale");
		assert.equal(resolvedScan.revision, "rev_scan_1");
		assert.equal(isMaterialTextReviewable(resolvedScan), true);
	});

	it("扫描 PDF 分隔行校验准确识别误删、新增、重复、调换顺序与格式破坏，且正常改文零误报", () => {
		const baseline = [
			"--- Page 1 ---",
			"# 第一章 极限",
			"原始 OCR 正文",
			"--- Page 2 ---",
			"$$f(x)=\\int_{-\\infty}^{\\infty}e^{-x^2}\\,dx$$",
			"--- Page 3 ---",
			"第三页正文",
		].join("\n");

		assert.deepEqual(extractPdfPageMarkers(baseline), [1, 2, 3]);
		// 正例：保留分隔行仅改正文、增删空行、换 CRLF 与修改长公式均放行。
		const validEdit = [
			"--- Page 1 ---",
			"# 第一章 极限与连续",
			"",
			"核对后的清晰正文。",
			"--- Page 2 ---",
			"$$F(\\omega)=\\int_{-\\infty}^{\\infty}\\frac{e^{-x^2/2}\\cos(\\omega x)}{(1+x^2+\\lambda^2)^{3/2}}\\,dx$$",
			"--- Page 3 ---",
			"第三页核对完成。",
		].join("\r\n");
		assert.equal(validatePdfPageMarkers(baseline, validEdit), null);
		// 正例：基线无分页标记时不误报。
		assert.equal(validatePdfPageMarkers("无分页纯正文", "改写后的正文"), null);

		// 反例 1：误删 --- Page 2 ---
		const missing = validatePdfPageMarkers(
			baseline,
			"--- Page 1 ---\n正文一\n正文二\n--- Page 3 ---\n正文三",
		);
		assert.ok(missing);
		assert.equal(missing.kind, "missing");
		assert.deepEqual(missing.missingPages, [2]);
		assert.match(missing.message, /--- Page 2 ---/);
		assert.match(missing.message, /草稿已保留/);

		// 反例 2：新增 --- Page 4 ---
		const extra = validatePdfPageMarkers(
			baseline,
			`${baseline}\n--- Page 4 ---\n多出的页`,
		);
		assert.ok(extra);
		assert.equal(extra.kind, "extra");
		assert.deepEqual(extra.extraPages, [4]);
		assert.match(extra.message, /--- Page 4 ---/);

		// 反例 3：重复 --- Page 2 ---
		const duplicate = validatePdfPageMarkers(
			baseline,
			`${baseline}\n--- Page 2 ---\n重复页眉`,
		);
		assert.ok(duplicate);
		assert.equal(duplicate.kind, "duplicate");
		assert.deepEqual(duplicate.duplicatePages, [2]);
		assert.match(duplicate.message, /--- Page 2 ---/);

		// 反例 4：调换页眉顺序（2 与 3 互换）
		const reordered = validatePdfPageMarkers(
			baseline,
			"--- Page 1 ---\n一\n--- Page 3 ---\n三\n--- Page 2 ---\n二",
		);
		assert.ok(reordered);
		assert.equal(reordered.kind, "reordered");
		assert.deepEqual(reordered.actualPages, [1, 3, 2]);
		assert.match(reordered.message, /顺序/);

		// 反例 5：篡改页号（Page 2 -> Page 9）
		const modified = validatePdfPageMarkers(
			baseline,
			"--- Page 1 ---\n一\n--- Page 9 ---\n二\n--- Page 3 ---\n三",
		);
		assert.ok(modified);
		assert.equal(modified.kind, "modified");
		assert.deepEqual(modified.missingPages, [2]);
		assert.deepEqual(modified.extraPages, [9]);

		// 反例 6：破坏分隔行格式（改小写或同行拼正文）
		const lowerCase = validatePdfPageMarkers(
			baseline,
			"--- Page 1 ---\n一\n--- page 2 ---\n二\n--- Page 3 ---\n三",
		);
		assert.ok(lowerCase);
		assert.deepEqual(lowerCase.missingPages, [2]);
		const mergedLine = validatePdfPageMarkers(
			baseline,
			"--- Page 1 ---\n一\n--- Page 2 --- 正文粘到页眉\n--- Page 3 ---\n三",
		);
		assert.ok(mergedLine);
		assert.deepEqual(mergedLine.missingPages, [2]);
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

	it("上传入口支持图片/视频扩展名，移动端提供独立 capture=environment 拍板书入口并保留文件选择", async () => {
		globalThis.fetch = makeDefaultFetch({ materials: [] });
		await mount(
			<MaterialWorkspace
				initialConfigured
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);

		const fileInput = document.querySelector<HTMLInputElement>('[data-testid="material-file-input"]')!;
		const accept = fileInput.getAttribute("accept") ?? "";
		for (const ext of [".pdf", ".docx", ".pptx", ".srt", ".vtt", ".png", ".jpg", ".jpeg", ".webp", ".mp4", ".mov", ".webm", ".mkv"]) {
			assert.ok(accept.includes(ext), `accept 应包含 ${ext}`);
		}
		assert.equal(fileInput.multiple, true);
		assert.equal(fileInput.tabIndex, -1, "隐藏文件输入不得成为额外交互焦点");

		// 独立拍板书入口：只用后置相机、只收本机 OCR 支持的图片，且单张拍摄。
		const captureInput = document.querySelector<HTMLInputElement>('[data-testid="material-capture-input"]')!;
		assert.ok(captureInput, "应提供独立拍板书 input");
		assert.equal(captureInput.getAttribute("capture"), "environment");
		const captureAccept = captureInput.getAttribute("accept") ?? "";
		for (const ext of [".png", ".jpg", ".jpeg", ".webp"]) {
			assert.ok(captureAccept.includes(ext), `拍板书 accept 应包含 ${ext}`);
		}
		assert.ok(!captureAccept.includes(".mp4"), "拍板书入口不得混入视频");
		assert.equal(captureInput.hasAttribute("multiple"), false);

		const captureBtn = document.querySelector<HTMLButtonElement>('[data-testid="material-capture-btn"]')!;
		assert.ok(captureBtn, "手机端应显示独立拍板书按钮");
		assert.match(captureBtn.textContent ?? "", /拍板书/);
		assert.ok(captureBtn.querySelector("svg"), "拍板书按钮应带图标");
		assert.equal(captureBtn.type, "button");
		assert.match(captureBtn.className, /min-h-11/, "移动端拍板书按钮需满足 44px 触控热区");
		let captureClicked = 0;
		captureInput.click = () => {
			captureClicked += 1;
		};
		await act(async () => {
			captureBtn.click();
		});
		assert.equal(captureClicked, 1);

		// 普通选择入口保持可用（含相册图片与文档）。
		const uploadBtn = document.querySelector<HTMLButtonElement>('[data-testid="material-upload-btn"]')!;
		assert.match(uploadBtn.textContent ?? "", /选择文件/);
		assert.match(uploadBtn.className, /min-h-11/);
		let fileClicked = 0;
		fileInput.click = () => {
			fileClicked += 1;
		};
		await act(async () => {
			uploadBtn.click();
		});
		assert.equal(fileClicked, 1);
	});

	it("图片上传显示提取中、缺少工具错误直达用户、可再次选择同名文件，OCR 结果标注待核对且不调用模型", async () => {
		const postNames: string[] = [];
		const modelCalls: string[] = [];
		let resolveFirst!: (response: Response) => void;
		let postCount = 0;
		const boardMaterial: MaterialItem = {
			id: "mat_board",
			title: "板书",
			size: 512,
			sections: [{ title: "极限", line: 3 }],
			kind: "image",
			revision: "rev_board_1",
			needsReview: true,
		};
		globalThis.fetch = makeDefaultFetch({
			materials: [],
			onRequest: async (url, init) => {
				if (url === "/api/huoran/materials" && init?.method === "POST") {
					const form = init.body as FormData;
					const file = form.get("file") as File | null;
					assert.ok(file);
					postNames.push(file.name);
					postCount += 1;
					if (postCount === 1) {
						return new Promise<Response>((resolve) => {
							resolveFirst = resolve;
						});
					}
					return Response.json({ material: boardMaterial });
				}
				if (url.startsWith("/api/huoran/materials?id=mat_board")) {
					return Response.json({
						material: boardMaterial,
						text: "> 待核对：以下内容由本机 Tesseract OCR 自动识别，可能存在错字、缺字或公式误读。\n\n# 极限\n导数表示瞬时变化率。",
					});
				}
				if (url.startsWith("/api/huoran/materials/outline") || url === "/api/chats") {
					modelCalls.push(url);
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
		const input = document.querySelector<HTMLInputElement>('[data-testid="material-file-input"]')!;
		const boardFile = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "board.png", { type: "image/png" });

		// 第一次选择：慢提取期间显示“提取中”，输入值立即清空。
		await selectInputFiles(input, [boardFile()], 10);
		assert.equal(input.value, "", "每次选择后必须重置 input 值");
		const dropzone = document.querySelector<HTMLElement>('[data-testid="material-dropzone"]')!;
		assert.match(dropzone.textContent ?? "", /提取中/);
		assert.equal(dropzone.getAttribute("aria-busy"), "true");
		assert.ok(document.querySelector('[data-testid="material-extracting-status"]'));
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-upload-btn"]')!.disabled, true);

		// 缺少本机工具：服务端错误原文直接展示（role=alert），不混成通用失败。
		await act(async () => {
			resolveFirst(Response.json({
				error: "本机未找到可执行的 Tesseract OCR。请安装 Tesseract 并提供 chi_sim/eng 语言包，或设置 LH_TESSERACT_CMD。",
			}, { status: 400 }));
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		const uploadError = document.querySelector('[data-testid="material-upload-error"]')!;
		assert.equal(uploadError.getAttribute("role"), "alert");
		assert.match(uploadError.textContent ?? "", /未找到可执行的 Tesseract OCR/);
		assert.match(uploadError.textContent ?? "", /LH_TESSERACT_CMD/);
		assert.equal(dropzone.getAttribute("aria-busy"), null);
		assert.equal(document.querySelector('[data-testid="material-extracting-status"]'), null);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-upload-btn"]')!.disabled, false);

		// 再次选择同名文件仍能触发上传并成功导入。
		await selectInputFiles(input, [boardFile()], 25);
		assert.deepEqual(postNames, ["board.png", "board.png"]);
		assert.equal(input.value, "");
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "板书");

		// OCR 正文首行标为“待核对”，阅读区与列表展示图片类型，正文仍可读。
		assert.match(document.querySelector('[data-testid="material-review-badge"]')!.textContent ?? "", /待核对/);
		assert.match(document.querySelector('[data-testid="material-review-banner"]')!.textContent ?? "", /核对文字/);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-explain-btn"]')!.disabled, true);
		assert.match(document.querySelector('[data-testid="material-review-notice"]')!.textContent ?? "", /待核对/);
		assert.match(document.querySelector('[data-testid="material-review-notice"]')!.textContent ?? "", /Tesseract OCR/);
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent ?? "", /导数表示瞬时变化率/);
		assert.ok(document.querySelector('[data-testid="material-item-mat_board"] [data-material-kind="image"]'));
		assert.ok(document.querySelector('[data-testid="material-reader"] [data-material-kind="image"]'));
		assert.deepEqual(modelCalls, [], "上传和阅读不得私自调用模型或聊天接口");
	});

	it("待核对图片可阅读但拦截模型与课程，核对编辑剥离提示、单次 PATCH 确认后解锁并可再次修改", async () => {
		const boardBase: MaterialItem = {
			id: "mat_board",
			title: "板书",
			size: 512,
			sections: [{ title: "极限", line: 1 }],
			kind: "image",
			revision: "rev_board_1",
			needsReview: true,
		};
		const notice = "> 待核对：以下内容由本机 Tesseract OCR 自动识别，可能存在错字、缺字或公式误读。";
		const body = "# 极限\n导数表示瞬时变化率。";
		let serverMaterial = boardBase;
		let serverText = `${notice}\n\n${body}`;
		const patchBodies: Array<Record<string, unknown>> = [];
		const patchContentTypes: Array<string | null> = [];
		const modelCalls: string[] = [];
		const navigated: string[] = [];
		let patchCount = 0;

		globalThis.fetch = makeDefaultFetch({
			materials: [boardBase],
			texts: { mat_board: serverText },
			onRequest: async (url, init) => {
				const method = (init?.method ?? "GET").toUpperCase();
				if (url === "/api/huoran/materials" && method === "PATCH") {
					patchCount += 1;
					patchContentTypes.push(new Headers(init?.headers).get("content-type"));
					const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
					patchBodies.push(payload);
					const savedText = String(payload.text ?? "");
					serverMaterial = {
						...boardBase,
						revision: `rev_board_${patchCount + 1}`,
						needsReview: false,
						sections: [{ title: "极限", line: 1 }],
					};
					serverText = savedText;
					return Response.json({ material: serverMaterial, text: savedText });
				}
				if (url.startsWith("/api/huoran/materials?id=mat_board")) {
					return Response.json({ material: serverMaterial, text: serverText });
				}
				if (url === "/api/chats" && method === "POST") {
					const payload = JSON.parse(String(init?.body ?? "{}")) as { title: string };
					modelCalls.push(payload.title);
					return Response.json({ id: `chat_review_${modelCalls.length}`, title: payload.title });
				}
				if (url === "/api/huoran/learning" || url.startsWith("/api/huoran/materials/outline")) {
					modelCalls.push(url);
					return Response.json({ error: "待核对资料不应请求模型" }, { status: 400 });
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

		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "板书");
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /导数表示瞬时变化率/);
		assert.match(document.querySelector('[data-testid="material-review-notice"]')!.textContent!, /Tesseract OCR/);
		assert.match(document.querySelector('[data-testid="material-review-badge"]')!.textContent!, /待核对/);
		assert.match(document.querySelector('[data-testid="material-review-banner"]')!.textContent!, /核对文字/);
		assert.equal(
			document.querySelector<HTMLAnchorElement>('[data-testid="material-download-link"]')!.getAttribute("href"),
			"/api/huoran/materials?id=mat_board&original=1",
		);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-create-course-btn"]')!.disabled, true);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-explain-btn"]')!.disabled, true);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-practice-btn"]')!.disabled, true);

		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-testid="material-create-course-btn"]')!.click();
			document.querySelector<HTMLButtonElement>('[data-testid="material-explain-btn"]')!.click();
			document.querySelector<HTMLButtonElement>('[data-testid="material-practice-btn"]')!.click();
		});
		await flush(10);
		assert.equal(modelCalls.length, 0);

		// 选中原文可查看，但出题/讲解按钮在核对前保持禁用且不发请求。
		await clickTestId("material-pick-line-4");
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-selection-explain-btn"]')!.disabled, true);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-selection-practice-btn"]')!.disabled, true);
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-testid="material-selection-explain-btn"]')!.click();
			document.querySelector<HTMLButtonElement>('[data-testid="material-selection-practice-btn"]')!.click();
		});
		await flush(10);
		assert.equal(modelCalls.length, 0);
		await clickTestId("material-selection-clear-btn");

		// 打开核对编辑区：不把服务端待核对提示写回；取消不发 PATCH。
		await clickTestId("material-review-start-btn");
		assert.equal(document.querySelector('[data-testid="material-lines-container"]'), null);
		const editor = document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!;
		await setInputValue(editor, "临时修改");
		await clickTestId("material-review-cancel-btn");
		await flush(10);
		assert.equal(patchBodies.length, 0);
		assert.equal(document.querySelector('[data-testid="material-review-editor"]'), null);
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /导数表示瞬时变化率/);

		// 再次打开后直接确认：发送的是去掉了首行提示与分隔空行的正文。
		await clickTestId("material-review-start-btn");
		await clickTestId("material-review-confirm-btn");
		await flush(25);

		assert.equal(patchBodies.length, 1);
		assert.equal(patchContentTypes[0], "application/json");
		assert.deepEqual(Object.keys(patchBodies[0]!).sort(), ["id", "revision", "text"]);
		assert.deepEqual(patchBodies[0], { id: "mat_board", revision: "rev_board_1", text: body });
		assert.equal(patchBodies[0]!.text, body);
		assert.equal(String(patchBodies[0]!.text).includes("待核对"), false);
		assert.equal(document.querySelector('[data-testid="material-review-editor"]'), null);
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /导数表示瞬时变化率/);
		assert.equal(document.querySelector('[data-testid="material-review-badge"]'), null);
		assert.equal(document.querySelector('[data-testid="material-review-banner"]'), null);
		assert.equal(
			document.querySelector<HTMLAnchorElement>('[data-testid="material-download-link"]')!.getAttribute("href"),
			"/api/huoran/materials?id=mat_board&original=1",
		);
		assert.ok(document.querySelector('[data-testid="material-review-edit-btn"]'));
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-create-course-btn"]')!.disabled, false);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-explain-btn"]')!.disabled, false);

		// 确认后原本的行定位仍可用。
		const lineInput = document.querySelector<HTMLInputElement>('[data-testid="material-line-input"]')!;
		await setInputValue(lineInput, "2");
		await submitFormOf(lineInput);
		assert.equal(document.querySelector('[data-line="2"]')?.getAttribute("data-highlighted"), "true");
		assert.equal(replacedUrls.at(-1), "/materials?id=mat_board&line=2");

		// 解除拦截后讲解使用已确认正文，不包含待核对提示。
		await clickTestId("material-explain-btn");
		await flush(20);
		assert.equal(modelCalls.length, 1);
		assert.match(modelCalls[0]!, /导数表示瞬时变化率/);
		assert.equal(modelCalls[0]!.includes("待核对"), false);
		assert.ok(navigated[0]?.startsWith("/chat/chat_review_"));

		// 已核对后仍可再次修改，PATCH 使用服务端返回的新 revision。
		await clickTestId("material-review-edit-btn");
		const reedit = document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!;
		const secondText = "# 极限\n导数表示瞬时变化率（再次修改）。";
		await setInputValue(reedit, secondText);
		await clickTestId("material-review-confirm-btn");
		await flush(25);
		assert.equal(patchBodies.length, 2);
		assert.deepEqual(patchBodies[1], { id: "mat_board", revision: "rev_board_2", text: secondText });
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /再次修改/);
		assert.ok(document.querySelector('[data-testid="material-review-edit-btn"]'));
	});

	it("PATCH 409 提示另一个窗口已更新并保留改稿，显式读取最新版后仍需再次确认才覆盖", async () => {
		const board: MaterialItem = {
			id: "mat_board",
			title: "板书",
			size: 512,
			sections: [{ title: "极限", line: 1 }],
			kind: "image",
			revision: "rev_board_1",
			needsReview: true,
		};
		const notice = "> 待核对：以下内容由本机 Tesseract OCR 自动识别。";
		let serverMaterial = board;
		let serverText = `${notice}\n\n旧正文`;
		const patchBodies: Array<Record<string, unknown>> = [];
		let detailGets = 0;

		globalThis.fetch = makeDefaultFetch({
			materials: [board],
			texts: { mat_board: serverText },
			onRequest: async (url, init) => {
				const method = (init?.method ?? "GET").toUpperCase();
				if (url.startsWith("/api/huoran/materials?id=mat_board")) {
					detailGets += 1;
					return Response.json({ material: serverMaterial, text: serverText });
				}
				if (url === "/api/huoran/materials" && method === "PATCH") {
					const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
					patchBodies.push(payload);
					if (patchBodies.length === 1) {
						serverMaterial = {
							...board,
							revision: "rev_board_9",
							needsReview: false,
							sections: [{ title: "最新版", line: 1 }],
						};
						serverText = "另一个窗口确认后的最新正文";
						return Response.json({ error: "revision mismatch" }, { status: 409 });
					}
					const savedText = String(payload.text ?? "");
					serverMaterial = {
						...board,
						revision: "rev_board_10",
						needsReview: false,
						sections: [{ title: "最新版", line: 1 }],
					};
					serverText = savedText;
					return Response.json({ material: serverMaterial, text: savedText });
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
		const initialDetailGets = detailGets;
		await clickTestId("material-review-start-btn");
		const editor = document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!;
		await setInputValue(editor, "我的改稿必须保留");
		await clickTestId("material-review-confirm-btn");
		await flush(20);

		assert.equal(patchBodies.length, 1);
		assert.deepEqual(patchBodies[0], { id: "mat_board", revision: "rev_board_1", text: "我的改稿必须保留" });
		const errorBox = document.querySelector('[data-testid="material-review-error"]')!;
		assert.match(errorBox.textContent!, /另一个窗口已更新/);
		assert.match(errorBox.textContent!, /改稿已保留/);
		assert.equal(errorBox.getAttribute("data-conflict"), "true");
		assert.equal(document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!.value, "我的改稿必须保留");
		assert.match(document.querySelector('[data-testid="material-review-badge"]')!.textContent!, /待核对/);
		await flush(20);
		assert.equal(patchBodies.length, 1, "409 不得自动重试或静默覆盖");

		// 显式读取最新版只更新基线与 revision，仍保留改稿，等待学生再次确认。
		await clickTestId("material-review-reload-btn");
		await flush(20);
		assert.ok(detailGets > initialDetailGets);
		assert.equal(document.querySelector('[data-testid="material-review-error"]'), null);
		assert.match(document.querySelector('[data-testid="material-review-status"]')!.textContent!, /改稿仍保留/);
		assert.equal(document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!.value, "我的改稿必须保留");
		assert.ok(document.querySelector('[data-testid="material-review-editor"]'));
		assert.equal(patchBodies.length, 1);

		await clickTestId("material-review-confirm-btn");
		await flush(25);
		assert.equal(patchBodies.length, 2);
		assert.deepEqual(patchBodies[1], { id: "mat_board", revision: "rev_board_9", text: "我的改稿必须保留" });
		assert.equal(document.querySelector('[data-testid="material-review-editor"]'), null);
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /我的改稿必须保留/);
		assert.equal(document.querySelector('[data-testid="material-review-banner"]'), null);
		assert.ok(document.querySelector('[data-testid="material-review-edit-btn"]'));
	});

	it("核对保存失败或网络异常保留改稿且不覆盖正文，重试成功后才解除拦截", async () => {
		const board: MaterialItem = {
			id: "mat_board",
			title: "板书",
			size: 512,
			sections: [{ title: "极限", line: 1 }],
			kind: "image",
			revision: "rev_board_err",
			needsReview: true,
		};
		const notice = "> 待核对：以下内容由本机 Tesseract OCR 自动识别。";
		const patchBodies: Array<Record<string, unknown>> = [];
		let attempt = 0;

		globalThis.fetch = makeDefaultFetch({
			materials: [board],
			texts: { mat_board: `${notice}\n\n原始正文` },
			onRequest: async (url, init) => {
				const method = (init?.method ?? "GET").toUpperCase();
				if (url === "/api/huoran/materials" && method === "PATCH") {
					attempt += 1;
					const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
					patchBodies.push(payload);
					if (attempt === 1) {
						return Response.json({ error: "保存暂时不可用" }, { status: 500 });
					}
					if (attempt === 2) {
						throw new Error("network down");
					}
					const savedText = String(payload.text ?? "");
					return Response.json({
						material: { ...board, revision: "rev_board_ok", needsReview: false },
						text: savedText,
					});
				}
				if (url.startsWith("/api/huoran/materials?id=mat_board")) {
					return Response.json({ material: board, text: `${notice}\n\n原始正文` });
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
		await clickTestId("material-review-start-btn");
		await setInputValue(
			document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!,
			"错误后保留的改稿",
		);

		await clickTestId("material-review-confirm-btn");
		await flush(20);
		assert.match(document.querySelector('[data-testid="material-review-error"]')!.textContent!, /保存暂时不可用/);
		assert.match(document.querySelector('[data-testid="material-review-error"]')!.textContent!, /改稿已保留/);
		assert.equal(document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!.value, "错误后保留的改稿");
		assert.match(document.querySelector('[data-testid="material-review-badge"]')!.textContent!, /待核对/);

		await clickTestId("material-review-confirm-btn");
		await flush(20);
		assert.match(document.querySelector('[data-testid="material-review-error"]')!.textContent!, /网络异常/);
		assert.equal(document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!.value, "错误后保留的改稿");
		assert.equal(patchBodies.length, 2);
		assert.deepEqual(patchBodies[1], patchBodies[0]);

		await clickTestId("material-review-confirm-btn");
		await flush(25);
		assert.equal(patchBodies.length, 3);
		assert.deepEqual(patchBodies[2], { id: "mat_board", revision: "rev_board_err", text: "错误后保留的改稿" });
		assert.equal(document.querySelector('[data-testid="material-review-editor"]'), null);
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /错误后保留的改稿/);
		assert.equal(document.querySelector('[data-testid="material-review-badge"]'), null);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-explain-btn"]')!.disabled, false);
	});

	it("切换资料时各草稿按资料隔离保留，迟到的核对成功响应不覆盖当前阅读", async () => {
		const board: MaterialItem = {
			id: "mat_board",
			title: "板书",
			size: 512,
			sections: [{ title: "极限", line: 1 }],
			kind: "image",
			revision: "rev_board_a1",
			needsReview: true,
		};
		const calc = SAMPLE_MATERIALS[0]!;
		const notice = "> 待核对：以下内容由本机 Tesseract OCR 自动识别。";
		let serverBoard = board;
		let serverBoardText = `${notice}\n\n板书正文`;
		const patchBodies: Array<Record<string, unknown>> = [];
		let resolvePatch!: (response: Response) => void;

		globalThis.fetch = makeDefaultFetch({
			materials: [board, calc],
			texts: { "mat-calc": CALC_TEXT, mat_board: serverBoardText },
			onRequest: async (url, init) => {
				const method = (init?.method ?? "GET").toUpperCase();
				if (url.startsWith("/api/huoran/materials?id=mat_board")) {
					return Response.json({ material: serverBoard, text: serverBoardText });
				}
				if (url.startsWith("/api/huoran/materials?id=mat-calc")) {
					return Response.json({ material: calc, text: CALC_TEXT });
				}
				if (url === "/api/huoran/materials" && method === "PATCH") {
					patchBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
					return new Promise<Response>((resolve) => {
						resolvePatch = resolve;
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
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "板书");
		await clickTestId("material-review-start-btn");
		await setInputValue(
			document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!,
			"A 的未保存改稿",
		);

		await clickTestId("material-item-mat-calc");
		await flush(25);
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, calc.title);
		assert.equal(document.querySelector('[data-testid="material-review-editor"]'), null);
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /导数衡量函数/);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-explain-btn"]')!.disabled, false);

		await clickTestId("material-item-mat_board");
		await flush(25);
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "板书");
		assert.ok(document.querySelector('[data-testid="material-review-editor"]'));

		await clickTestId("material-review-confirm-btn");
		await flush(5);
		assert.equal(patchBodies.length, 1);
		assert.deepEqual(
			patchBodies[0],
			{ id: "mat_board", revision: "rev_board_a1", text: "A 的未保存改稿" },
			"切回后应保留该资料自己的未保存改稿",
		);

		// 保存请求未返回时切到另一份资料，迟到响应不得覆盖当前阅读。
		await clickTestId("material-item-mat-calc");
		await flush(25);
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, calc.title);
		serverBoard = { ...board, revision: "rev_board_a2", needsReview: false };
		serverBoardText = "A 已确认的新正文";
		await act(async () => {
			resolvePatch(Response.json({ material: serverBoard, text: serverBoardText }));
			await new Promise((resolve) => setTimeout(resolve, 25));
		});
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, calc.title);
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /导数衡量函数/);
		assert.equal(document.querySelector('[data-testid="material-lines-container"]')!.textContent!.includes("A 已确认的新正文"), false);
		assert.equal(document.querySelector('[data-testid="material-review-editor"]'), null);

		await clickTestId("material-item-mat_board");
		await flush(25);
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "板书");
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /A 已确认的新正文/);
		assert.equal(document.querySelector('[data-testid="material-review-banner"]'), null);
		assert.ok(document.querySelector('[data-testid="material-review-edit-btn"]'));
	});

	it("只按 needsReview 字段判定待核对：已核对图片不因残留提示被拦截，待核对视频无提示行仍可核对", async () => {
		const reviewedImage: MaterialItem = {
			id: "mat_reviewed",
			title: "已核对板书",
			size: 512,
			sections: [{ title: "已核对", line: 1 }],
			kind: "image",
			revision: "rev_img_2",
			needsReview: false,
		};
		globalThis.fetch = makeDefaultFetch({
			materials: [reviewedImage],
			texts: { mat_reviewed: "> 待核对：旧提示\n\n# 已核对\n正文" },
		});
		await mount(
			<MaterialWorkspace
				initialConfigured
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		assert.equal(document.querySelector('[data-testid="material-review-badge"]'), null);
		assert.equal(document.querySelector('[data-testid="material-review-banner"]'), null);
		assert.equal(document.querySelector('[data-testid="material-review-notice"]'), null, "不得根据正文语句猜测待核对");
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-explain-btn"]')!.disabled, false);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-create-course-btn"]')!.disabled, false);
		assert.ok(document.querySelector('[data-testid="material-review-edit-btn"]'));
		await clickTestId("material-review-edit-btn");
		assert.ok(document.querySelector('[data-testid="material-review-textarea"]'));
		await clickTestId("material-review-cancel-btn");

		await act(async () => {
			root?.unmount();
		});
		root = undefined;
		host?.remove();

		const pendingVideo: MaterialItem = {
			id: "mat_pending_video",
			title: "语音转写",
			size: 2048,
			sections: [{ title: "老师讲解", line: 1 }],
			kind: "video",
			revision: "rev_v_1",
			needsReview: true,
		};
		const videoText = "[00:00:01,000 --> 00:00:02,000]\n老师讲解\n\n[00:00:03,000 --> 00:00:04,000]\n导数";
		globalThis.fetch = makeDefaultFetch({
			materials: [pendingVideo],
			texts: { mat_pending_video: videoText },
		});
		await mount(
			<MaterialWorkspace
				initialConfigured
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		assert.match(document.querySelector('[data-testid="material-review-badge"]')!.textContent!, /待核对/);
		assert.match(document.querySelector('[data-testid="material-review-banner"]')!.textContent!, /核对文字/);
		assert.equal(document.querySelector('[data-testid="material-review-notice"]'), null);
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /老师讲解/);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-explain-btn"]')!.disabled, true);
		await clickTestId("material-review-start-btn");
		assert.ok(document.querySelector('[data-testid="material-review-textarea"]'));
		await clickTestId("material-review-cancel-btn");
	});

	it("检索命中若指向待核对资料，讲解与出题仍被拦截且不发起聊天请求", async () => {
		const pending: MaterialItem = {
			id: "mat_pending_search",
			title: "待核对板书",
			size: 512,
			sections: [{ title: "极限", line: 1 }],
			kind: "image",
			revision: "rev_pending_1",
			needsReview: true,
		};
		const chatBodies: string[] = [];
		globalThis.fetch = makeDefaultFetch({
			materials: [pending],
			texts: { mat_pending_search: "> 待核对：OCR\n\n极限与导数" },
			onRequest: async (url, init) => {
				if (url.startsWith("/api/huoran/knowledge")) {
					return Response.json({
						query: "极限",
						results: [
							{
								id: "mat_pending_search#s0",
								title: "待核对板书 · 极限",
								statement: "极限与导数",
								excerpt: "极限与导数",
								citation: "待核对板书.md (L2)",
								score: 10,
								kind: "资料",
								sourceId: "mat_pending_search",
								lineStart: 2,
								lineEnd: 2,
							},
						],
					});
				}
				if (url === "/api/chats" && init?.method === "POST") {
					chatBodies.push(String(init.body));
					return Response.json({ id: "chat_should_not", title: "x" });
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
		await setInputValue(searchInput, "极限");
		await submitFormOf(searchInput);
		await flush(20);
		const result = document.querySelector('[data-testid="material-search-hit-0"]')!.closest("li")!;
		const explainBtn = [...result.querySelectorAll<HTMLButtonElement>("button")]
			.find((button) => button.textContent?.trim() === "讲解");
		const practiceBtn = [...result.querySelectorAll<HTMLButtonElement>("button")]
			.find((button) => button.textContent?.trim() === "出题");
		assert.ok(explainBtn);
		assert.ok(practiceBtn);
		await act(async () => {
			explainBtn.click();
			practiceBtn.click();
		});
		await flush(20);
		assert.equal(chatBodies.length, 0);
		assert.match(document.querySelector('[data-testid="material-chat-error"]')!.textContent!, /核对/);
	});

	it("拖放接受图片与视频，旧资料缺少 kind 时兼容推断，视频字幕提取不误标待核对", async () => {
		const dropped: string[] = [];
		const videoMaterial: MaterialItem = {
			id: "mat_video",
			title: "课堂录像",
			size: 2048,
			sections: [{ title: "函数极限", line: 2 }],
			kind: "video",
			revision: "rev_video_1",
			needsReview: false,
		};
		const legacyMaterial: MaterialItem = {
			id: "mat_legacy",
			title: "旧版讲义.pdf",
			size: 1024,
			sections: [{ title: "绪论", line: 1 }],
		};
		globalThis.fetch = makeDefaultFetch({
			materials: [videoMaterial, legacyMaterial],
			texts: {
				mat_video: "[00:00:01,000 --> 00:00:03,000]\n老师讲解极限\n\n[00:00:04,000 --> 00:00:06,000]\n导数",
				mat_legacy: "# 绪论\n旧资料内容",
			},
			onRequest: async (url, init) => {
				if (url === "/api/huoran/materials" && init?.method === "POST") {
					const form = init.body as FormData;
					const file = form.get("file") as File | null;
					assert.ok(file);
					dropped.push(file.name);
					const id = `mat_drop_${dropped.length}`;
					return Response.json({
						material: { id, title: file.name.replace(/\.\w+$/, ""), size: 1024, sections: [] },
						text: `已提取 ${file.name}`,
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
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, "课堂录像");
		assert.ok(document.querySelector('[data-testid="material-reader"] [data-material-kind="video"]'));
		assert.equal(document.querySelector('[data-testid="material-review-badge"]'), null, "视频内嵌字幕提取不标待核对");
		assert.equal(document.querySelector('[data-testid="material-review-banner"]'), null);
		assert.ok(document.querySelector('[data-testid="material-review-edit-btn"]'), "已核对视频仍可再次修改文字");
		// 旧资料无 kind：按标题后缀兼容推断为 PDF，不报错。
		assert.ok(document.querySelector('[data-testid="material-item-mat_legacy"] [data-material-kind="pdf"]'));

		const dropzone = document.querySelector<HTMLElement>('[data-testid="material-dropzone"]')!;
		await act(async () => {
			dropzone.dispatchEvent(Object.assign(new dom.window.Event("drop", { bubbles: true, cancelable: true }), {
				dataTransfer: {
					files: [
						new File(["webp"], "板书.webp", { type: "image/webp" }),
						new File(["mov"], "讲解.mov", { type: "video/quicktime" }),
						new File(["gif"], "动图.gif", { type: "image/gif" }),
					],
				},
			}));
			await new Promise((resolve) => setTimeout(resolve, 35));
		});
		assert.deepEqual(dropped, ["板书.webp", "讲解.mov"]);
		const errorText = document.querySelector('[data-testid="material-upload-error"]')!.textContent ?? "";
		assert.match(errorText, /动图\.gif/);
		assert.match(errorText, /格式不支持/);

		// 全部为不支持格式时给出当前支持的格式范围（含图片与视频）。
		await act(async () => {
			dropzone.dispatchEvent(Object.assign(new dom.window.Event("drop", { bubbles: true, cancelable: true }), {
				dataTransfer: { files: [new File(["gif"], "动图.gif", { type: "image/gif" })] },
			}));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		const rejectedText = document.querySelector('[data-testid="material-upload-error"]')!.textContent ?? "";
		assert.match(rejectedText, /暂不支持 动图\.gif/);
		assert.match(rejectedText, /PNG\/JPG\/JPEG\/WEBP/);
		assert.match(rejectedText, /MP4\/MOV\/WebM\/MKV/);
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

	it("按地址 revision 匹配时高亮原文并保留版本跳行；同一资料返回旧版本地址时不误高亮旧行", async () => {
		const material: MaterialItem = { ...SAMPLE_MATERIALS[0]!, revision: "rev_calc_2" };
		globalThis.fetch = makeDefaultFetch({
			materials: [material],
			texts: { "mat-calc": CALC_TEXT },
		});
		await mount(
			<MaterialWorkspace
				initialConfigured
				initialLocation={{ id: "mat-calc", line: 3, revision: "rev_calc_2" }}
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		assert.equal(document.querySelector('[data-line="3"]')?.getAttribute("data-highlighted"), "true");
		assert.equal(document.querySelector('[data-testid="material-revision-notice"]'), null);

		const lineInput = document.querySelector<HTMLInputElement>('[data-testid="material-line-input"]')!;
		await setInputValue(lineInput, "4");
		await submitFormOf(lineInput);
		assert.equal(document.querySelector('[data-line="4"]')?.getAttribute("data-highlighted"), "true");
		assert.equal(replacedUrls.at(-1), "/materials?id=mat-calc&line=4&revision=rev_calc_2");

		const previousSearch = dom.window.location.search;
		try {
			dom.window.location.search = "?id=mat-calc&line=6&revision=rev_calc_1";
			await act(async () => {
				dom.window.dispatchEvent(new dom.window.Event("popstate"));
				await new Promise((resolve) => setTimeout(resolve, 15));
			});
			assert.ok(document.querySelector('[data-testid="material-revision-notice"]'), "返回旧版本地址应提示版本变化");
			assert.equal(document.querySelectorAll('[data-highlighted="true"]').length, 0, "不得高亮旧版本行号");
			assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /拉格朗日中值定理/);
		} finally {
			dom.window.location.search = previousSearch;
		}
	});

	it("直达旧 revision 的地址时清楚说明资料已更新，不高亮旧行且仍展示当前正确原文", async () => {
		const material: MaterialItem = { ...SAMPLE_MATERIALS[0]!, revision: "rev_calc_new" };
		globalThis.fetch = makeDefaultFetch({
			materials: [material],
			texts: { "mat-calc": CALC_TEXT },
		});
		await mount(
			<MaterialWorkspace
				initialConfigured
				initialLocation={{ id: "mat-calc", line: 3, revision: "rev_calc_old" }}
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		const notice = document.querySelector<HTMLElement>('[data-testid="material-revision-notice"]');
		assert.ok(notice, "校对版本已变时必须清楚提示");
		assert.match(notice.textContent ?? "", /已更新/);
		assert.match(notice.textContent ?? "", /旧版本/);
		assert.match(notice.textContent ?? "", /停止高亮/);
		assert.notEqual(document.querySelector('[data-line="3"]')?.getAttribute("data-highlighted"), "true");
		assert.equal(document.querySelectorAll('[data-highlighted="true"]').length, 0, "不得按旧行号高亮当前正文");
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent!, /导数衡量函数/);
		assert.equal(replacedUrls.length, 0, "首次直达定位不得擅自改写带旧 revision 的地址");
	});

	it("普通文档通过详情顶层 sourceRevision 校验版本：刷新直达、跳行保留、前进后退正确且无媒体校对入口", async () => {
		const material: MaterialItem = { ...SAMPLE_MATERIALS[0]! };
		assert.equal(material.revision, undefined);
		globalThis.fetch = makeDefaultFetch({
			materials: [material],
			texts: { "mat-calc": CALC_TEXT },
			sourceRevisions: { "mat-calc": "rev_calc_2" },
		});
		await mount(
			<MaterialWorkspace
				initialConfigured
				initialLocation={{ id: "mat-calc", line: 3, revision: "rev_calc_2" }}
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		assert.equal(document.querySelector('[data-line="3"]')?.getAttribute("data-highlighted"), "true");
		assert.equal(document.querySelector('[data-testid="material-revision-notice"]'), null);
		for (const testId of ["material-review-edit-btn", "material-review-start-btn", "material-review-banner", "material-review-badge"]) {
			assert.equal(document.querySelector(`[data-testid="${testId}"]`), null, `普通文档不得出现媒体校对入口 ${testId}`);
		}

		const lineInput = document.querySelector<HTMLInputElement>('[data-testid="material-line-input"]')!;
		await setInputValue(lineInput, "4");
		await submitFormOf(lineInput);
		assert.equal(document.querySelector('[data-line="4"]')?.getAttribute("data-highlighted"), "true");
		assert.equal(replacedUrls.at(-1), "/materials?id=mat-calc&line=4&revision=rev_calc_2");

		const previousSearch = dom.window.location.search;
		try {
			dom.window.location.search = "?id=mat-calc&line=6&revision=rev_calc_1";
			await act(async () => {
				dom.window.dispatchEvent(new dom.window.Event("popstate"));
				await new Promise((resolve) => setTimeout(resolve, 15));
			});
			assert.ok(document.querySelector('[data-testid="material-revision-notice"]'), "后退到旧版本地址应提示版本变化");
			assert.equal(document.querySelectorAll('[data-highlighted="true"]').length, 0, "旧版本地址不得高亮行号");

			dom.window.location.search = "?id=mat-calc&line=6&revision=rev_calc_2";
			await act(async () => {
				dom.window.dispatchEvent(new dom.window.Event("popstate"));
				await new Promise((resolve) => setTimeout(resolve, 15));
			});
			assert.equal(document.querySelector('[data-testid="material-revision-notice"]'), null);
			assert.equal(document.querySelector('[data-line="6"]')?.getAttribute("data-highlighted"), "true");
		} finally {
			dom.window.location.search = previousSearch;
		}
	});

	it("普通文档缺少或非法 sourceRevision 时不信任带版本定位；媒体自身 revision 优先于顶层 sourceRevision", async () => {
		const normal: MaterialItem = { ...SAMPLE_MATERIALS[0]! };
		globalThis.fetch = makeDefaultFetch({
			materials: [normal],
			texts: { "mat-calc": CALC_TEXT },
		});
		await mount(
			<MaterialWorkspace
				initialConfigured
				initialLocation={{ id: "mat-calc", line: 3, revision: "rev_calc_2" }}
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		assert.ok(document.querySelector('[data-testid="material-revision-notice"]'), "缺少版本字段时旧地址必须提示过期");
		assert.equal(document.querySelectorAll('[data-highlighted="true"]').length, 0);

		await act(async () => {
			root?.unmount();
		});
		root = undefined;
		host?.remove();

		globalThis.fetch = makeDefaultFetch({
			materials: [normal],
			texts: { "mat-calc": CALC_TEXT },
			sourceRevisions: { "mat-calc": "   " },
		});
		await mount(
			<MaterialWorkspace
				initialConfigured
				initialLocation={{ id: "mat-calc", line: 3, revision: "rev_calc_2" }}
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		assert.ok(document.querySelector('[data-testid="material-revision-notice"]'), "非法空白版本不得建立信任");
		assert.equal(document.querySelectorAll('[data-highlighted="true"]').length, 0);

		await act(async () => {
			root?.unmount();
		});
		root = undefined;
		host?.remove();

		const media: MaterialItem = {
			id: "mat_media",
			title: "板书",
			size: 512,
			sections: [{ title: "极限", line: 1 }],
			kind: "image",
			revision: "rev_media_2",
			needsReview: false,
		};
		globalThis.fetch = makeDefaultFetch({
			materials: [media],
			texts: { mat_media: CALC_TEXT },
			sourceRevisions: { mat_media: "rev_source_old" },
		});
		await mount(
			<MaterialWorkspace
				initialConfigured
				initialLocation={{ id: "mat_media", line: 3, revision: "rev_media_2" }}
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		assert.equal(document.querySelector('[data-line="3"]')?.getAttribute("data-highlighted"), "true");
		assert.equal(document.querySelector('[data-testid="material-revision-notice"]'), null);

		const previousSearch = dom.window.location.search;
		try {
			dom.window.location.search = "?id=mat_media&line=6&revision=rev_source_old";
			await act(async () => {
				dom.window.dispatchEvent(new dom.window.Event("popstate"));
				await new Promise((resolve) => setTimeout(resolve, 15));
			});
			assert.ok(document.querySelector('[data-testid="material-revision-notice"]'), "顶层旧版本不得覆盖媒体自身 revision");
			assert.equal(document.querySelectorAll('[data-highlighted="true"]').length, 0);
		} finally {
			dom.window.location.search = previousSearch;
		}
	});

	it("媒体缺少 material.revision 时回退详情 sourceRevision，重新校对与保存后使用新版本", async () => {
		const board: MaterialItem = {
			id: "mat_board",
			title: "板书",
			size: 512,
			sections: [{ title: "极限", line: 1 }],
			kind: "image",
			needsReview: true,
		};
		const notice = "> 待核对：以下内容由本机 Tesseract OCR 自动识别。";
		let detailMaterial: MaterialItem = board;
		let detailText = `${notice}\n\n原始正文`;
		let detailSourceRevision = "rev_src_1";
		const patchBodies: Array<Record<string, unknown>> = [];
		let patchCalls = 0;

		globalThis.fetch = makeDefaultFetch({
			materials: [board],
			texts: { mat_board: detailText },
			onRequest: async (url, init) => {
				const method = (init?.method ?? "GET").toUpperCase();
				if (url.startsWith("/api/huoran/materials?id=mat_board")) {
					return Response.json({
						material: detailMaterial,
						text: detailText,
						sourceRevision: detailSourceRevision,
					});
				}
				if (url === "/api/huoran/materials" && method === "PATCH") {
					patchCalls += 1;
					const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
					patchBodies.push(payload);
					if (patchCalls === 1) {
						detailSourceRevision = "rev_src_2";
						detailText = `${notice}\n\n最新原文`;
						return Response.json({ error: "revision mismatch" }, { status: 409 });
					}
					detailText = String(payload.text ?? "");
					detailMaterial = { ...board, needsReview: false, revision: "rev_saved_3" };
					return Response.json({ material: detailMaterial, text: detailText });
				}
				return undefined;
			},
		});

		await mount(
			<MaterialWorkspace
				initialConfigured
				initialLocation={{ id: "mat_board", line: 1, revision: "rev_src_1" }}
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		assert.equal(document.querySelector('[data-testid="material-revision-notice"]'), null);
		assert.ok(document.querySelector('[data-testid="material-review-start-btn"]'));
		await clickTestId("material-review-start-btn");
		const editor = document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!;
		const editedText = "# 极限\n我的改稿";
		await setInputValue(editor, editedText);
		await clickTestId("material-review-confirm-btn");
		await flush(25);
		assert.deepEqual(patchBodies[0], { id: "mat_board", revision: "rev_src_1", text: editedText });

		await clickTestId("material-review-reload-btn");
		await flush(25);
		assert.match(document.querySelector('[data-testid="material-review-status"]')!.textContent!, /改稿仍保留/);
		assert.equal(document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!.value, editedText);

		await clickTestId("material-review-confirm-btn");
		await flush(25);
		assert.equal(patchBodies.length, 2);
		assert.deepEqual(patchBodies[1], { id: "mat_board", revision: "rev_src_2", text: editedText });
		assert.equal(document.querySelector('[data-testid="material-review-editor"]'), null);

		const lineInput = document.querySelector<HTMLInputElement>('[data-testid="material-line-input"]')!;
		await setInputValue(lineInput, "2");
		await submitFormOf(lineInput);
		assert.equal(replacedUrls.at(-1), "/materials?id=mat_board&line=2", "保存后旧版本不得继续保留在定位链接中");
	});

	it("在普通文档之间切换时各用自身 sourceRevision，不残留版本提示或媒体校对入口", async () => {
		const calc: MaterialItem = { ...SAMPLE_MATERIALS[0]! };
		const attn: MaterialItem = { ...SAMPLE_MATERIALS[1]! };
		globalThis.fetch = makeDefaultFetch({
			materials: [calc, attn],
			texts: { "mat-calc": CALC_TEXT, "mat-attn": ATTN_TEXT },
			sourceRevisions: { "mat-calc": "rev_calc_7", "mat-attn": "rev_attn_3" },
		});
		await mount(
			<MaterialWorkspace
				initialConfigured
				initialLocation={{ id: "mat-calc", line: 3, revision: "rev_calc_7" }}
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, calc.title);
		assert.equal(document.querySelector('[data-line="3"]')?.getAttribute("data-highlighted"), "true");
		assert.equal(document.querySelector('[data-testid="material-revision-notice"]'), null);

		await clickTestId("material-item-mat-attn");
		await flush(25);
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, attn.title);
		assert.equal(document.querySelector('[data-testid="material-revision-notice"]'), null);
		assert.equal(document.querySelector('[data-testid="material-review-edit-btn"]'), null);
		assert.equal(replacedUrls.at(-1), "/materials?id=mat-attn");

		await clickTestId("material-item-mat-calc");
		await flush(25);
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, calc.title);
		assert.equal(document.querySelector('[data-testid="material-revision-notice"]'), null);
		assert.equal(document.querySelector('[data-testid="material-review-edit-btn"]'), null);
		assert.equal(replacedUrls.at(-1), "/materials?id=mat-calc");
	});

	it("直达已删除资料时给出友好反馈且不擅自展示清单里的其他原文", async () => {
		const detailRequests: string[] = [];
		globalThis.fetch = makeDefaultFetch({
			materials: SAMPLE_MATERIALS,
			onRequest: async (url) => {
				if (url.startsWith("/api/huoran/materials?id=")) detailRequests.push(url);
				return undefined;
			},
		});
		await mount(
			<MaterialWorkspace
				initialConfigured
				initialLocation={{ id: "mat_deleted", line: 2, revision: "rev_deleted_1" }}
				modelSetupOverride={{ configured: true, zeroKeys: false }}
			/>,
		);
		const initialError = document.querySelector<HTMLElement>('[data-testid="material-initial-error"]');
		assert.ok(initialError, "被删除的直达资料应显示友好错误");
		assert.match(initialError.textContent ?? "", /无法打开原文/);
		assert.match(initialError.textContent ?? "", /可能已被删除/);
		assert.match(initialError.textContent ?? "", /未自动显示其他资料/);
		assert.equal(document.querySelector('[data-testid="material-active-title"]'), null);
		assert.equal(document.querySelector('[data-testid="material-lines-container"]'), null);
		assert.ok(document.querySelector('[data-testid="material-item-mat-calc"]'), "资料库清单仍展示其他资料但不自动打开");
		assert.deepEqual(detailRequests, ["/api/huoran/materials?id=mat_deleted"]);
		assert.equal(replacedUrls.length, 0);
	});

	it("扫描 PDF 首次提醒、核对前拦截模型与建课、原件下载对照、单次 PATCH 解锁并支持后续继续修订", async () => {
		const scanBase: MaterialItem = {
			id: "mat_scan_pdf",
			title: "线性代数扫描讲义.pdf",
			size: 40960,
			sections: [
				{ title: "特征值与特征向量", line: 4, page: 1 },
				{ title: "对角化条件", line: 7, page: 2 },
			],
			kind: "pdf",
			revision: "rev_scan_1",
			needsReview: true,
		};
		const notice = "> 待核对：扫描 PDF 文字由本机 OCR 识别，可能存在错字或公式误读。";
		const longFormula = "$$\\det(\\lambda I-A)=\\prod_{i=1}^{n}(\\lambda-\\lambda_i)=\\sum_{k=0}^{n}(-1)^k\\operatorname{tr}(\\Lambda^k A)\\lambda^{n-k}$$";
		const initialBody = [
			"--- Page 1 ---",
			"# 特征值与特征向量",
			longFormula,
			"--- Page 2 ---",
			"# 对角化条件",
			"矩阵 A 可对角化当且仅当存在 n 个线性无关的特征向量。",
		].join("\n");
		let serverMaterial: MaterialItem = scanBase;
		let serverText = `${notice}\n\n${initialBody}`;
		const patchBodies: Array<Record<string, unknown>> = [];
		const modelCalls: string[] = [];
		const navigated: string[] = [];
		let patchCount = 0;

		globalThis.fetch = makeDefaultFetch({
			materials: [scanBase],
			texts: { mat_scan_pdf: serverText },
			onRequest: async (url, init) => {
				const method = (init?.method ?? "GET").toUpperCase();
				if (url.startsWith("/api/huoran/materials?id=mat_scan_pdf")) {
					return Response.json({
						material: serverMaterial,
						text: serverText,
						sourceRevision: serverMaterial.revision,
					});
				}
				if (url === "/api/huoran/materials" && method === "PATCH") {
					patchCount += 1;
					const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
					patchBodies.push(payload);
					const savedText = String(payload.text ?? "");
					serverMaterial = {
						...scanBase,
						revision: `rev_scan_${patchCount + 1}`,
						needsReview: false,
						sections: [
							{ title: "特征值与特征向量", line: 2, page: 1 },
							{ title: "对角化条件", line: 5, page: 2 },
						],
					};
					serverText = savedText;
					return Response.json({ material: serverMaterial, text: savedText });
				}
				if (url.startsWith("/api/huoran/knowledge")) {
					return Response.json({
						query: "特征值",
						results: [
							{
								id: "mat_scan_pdf#s0",
								title: "线性代数扫描讲义.pdf · 特征值",
								statement: "特征值定义",
								excerpt: "特征值定义",
								citation: "线性代数扫描讲义.pdf p.1 (L4)",
								score: 10,
								kind: "资料",
								sourceId: "mat_scan_pdf",
								lineStart: 4,
								lineEnd: 4,
								page: 1,
							},
						],
					});
				}
				if (url === "/api/chats" && method === "POST") {
					const payload = JSON.parse(String(init?.body ?? "{}")) as { title: string };
					modelCalls.push(payload.title);
					return Response.json({ id: `chat_scan_${modelCalls.length}`, title: payload.title });
				}
				if (url === "/api/huoran/learning" || url.startsWith("/api/huoran/materials/outline")) {
					modelCalls.push(url);
					return Response.json({ error: "待核对扫描 PDF 不应请求模型或建课" }, { status: 400 });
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

		// 首次待核对提醒：简短提示识别可能有误、请下载原件对照、勿改 --- Page N ---，不混用图片/视频文案。
		assert.match(document.querySelector('[data-testid="material-review-badge"]')!.textContent ?? "", /待核对/);
		const banner = document.querySelector('[data-testid="material-review-banner"]')!;
		assert.match(banner.textContent ?? "", /识别文字可能有误/);
		assert.match(banner.textContent ?? "", /--- Page N ---/);
		assert.match(banner.textContent ?? "", /下载原件/);
		assert.equal((banner.textContent ?? "").includes("原图"), false);
		assert.equal((banner.textContent ?? "").includes("原视频"), false);
		assert.equal(
			document.querySelector<HTMLAnchorElement>('[data-testid="material-download-link"]')!.getAttribute("href"),
			"/api/huoran/materials?id=mat_scan_pdf&original=1",
		);

		// 长公式阅读行与移动端 44px 触控目标断言（兼容 320px 手机）。
		const formulaRowText = document.querySelector('[data-line="5"] div.overflow-x-auto');
		assert.ok(formulaRowText, "长公式所在正文行应具备局部横向滚动与折行约束，防止 320px 整页溢出");
		assert.match(formulaRowText!.className, /min-w-0/);
		assert.match(formulaRowText!.className, /break-words/);
		const startBtn = document.querySelector<HTMLButtonElement>('[data-testid="material-review-start-btn"]')!;
		assert.match(startBtn.className, /min-h-11/, "移动端核对按钮需满足 44px 触控热区");

		// 核对前禁止生成课程、讲解、出题（含选中文本与全库检索命中）。
		for (const testId of ["material-create-course-btn", "material-explain-btn", "material-practice-btn"]) {
			const btn = document.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!;
			assert.equal(btn.disabled, true, `${testId} 核对前必须禁用`);
			await act(async () => {
				btn.click();
			});
		}
		await clickTestId("material-pick-line-8");
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-selection-explain-btn"]')!.disabled, true);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-selection-practice-btn"]')!.disabled, true);
		await clickTestId("material-selection-clear-btn");

		await clickTestId("material-tab-search");
		const searchInput = document.querySelector<HTMLInputElement>('[data-testid="material-search-input"]')!;
		await setInputValue(searchInput, "特征值");
		await submitFormOf(searchInput);
		await flush(20);
		const hitItem = document.querySelector('[data-testid="material-search-hit-0"]')!.closest("li")!;
		const hitExplain = [...hitItem.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "讲解");
		assert.ok(hitExplain);
		await act(async () => {
			hitExplain.click();
		});
		await flush(15);
		assert.equal(modelCalls.length, 0, "核对前检索命中也不得向模型发请求");
		assert.match(document.querySelector('[data-testid="material-chat-error"]')!.textContent ?? "", /核对/);

		// 打开核对编辑区：剥离首行提示，保留 --- Page N ---，原件下载仍可用，提示勿改分隔行。
		await clickTestId("material-review-start-btn");
		const editorContainer = document.querySelector('[data-testid="material-review-editor"]')!;
		assert.match(editorContainer.textContent ?? "", /--- Page N ---/);
		assert.equal((editorContainer.textContent ?? "").includes("原图"), false);
		assert.equal((editorContainer.textContent ?? "").includes("原视频"), false);
		assert.equal(
			document.querySelector<HTMLAnchorElement>('[data-testid="material-download-link"]')!.getAttribute("href"),
			"/api/huoran/materials?id=mat_scan_pdf&original=1",
		);
		const textarea = document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!;
		assert.match(textarea.className, /w-full/);
		assert.match(textarea.className, /overflow-x-auto/);
		assert.match(document.querySelector<HTMLButtonElement>('[data-testid="material-review-confirm-btn"]')!.className, /min-h-11/);

		// 首次直接确认：验证进入编辑时已剥离首行待核对提示并完整保留分页分隔行与长公式。
		await clickTestId("material-review-confirm-btn");
		await flush(25);

		assert.equal(patchBodies.length, 1);
		assert.deepEqual(patchBodies[0], { id: "mat_scan_pdf", revision: "rev_scan_1", text: initialBody });
		assert.equal(String(patchBodies[0]!.text).includes("待核对"), false);
		assert.equal(document.querySelector('[data-testid="material-review-editor"]'), null);
		assert.equal(document.querySelector('[data-testid="material-review-badge"]'), null);
		assert.equal(document.querySelector('[data-testid="material-review-banner"]'), null);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-create-course-btn"]')!.disabled, false);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-explain-btn"]')!.disabled, false);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-practice-btn"]')!.disabled, false);
		assert.ok(document.querySelector('[data-testid="material-review-edit-btn"]'), "核对后应允许继续修订");

		// 核对后可以正常发起讲解，且不包含待核对提示。
		await clickTestId("material-explain-btn");
		await flush(20);
		assert.equal(modelCalls.length, 1);
		assert.equal(modelCalls[0]!.includes("待核对"), false);
		assert.ok(navigated[0]?.startsWith("/chat/chat_scan_"));

		// 核对后再次点击“修改文字”继续修订，编辑区仍提醒勿修改 --- Page N ---，提交携带新 revision。
		await clickTestId("material-review-edit-btn");
		assert.match(document.querySelector('[data-testid="material-review-editor"]')!.textContent ?? "", /--- Page N ---/);
		const secondEdited = initialBody.replace("存在 n 个线性无关的特征向量", "存在 n 个线性无关的特征向量（二次修订）");
		await setInputValue(
			document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!,
			secondEdited,
		);
		await clickTestId("material-review-confirm-btn");
		await flush(25);
		assert.equal(patchBodies.length, 2);
		assert.deepEqual(patchBodies[1], { id: "mat_scan_pdf", revision: "rev_scan_2", text: secondEdited });
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent ?? "", /二次修订/);
	});

	it("扫描 PDF 提交前拦截误删、调换、新增页眉并完整保留草稿，修正后放行且不污染图片流程", async () => {
		const scanPdf: MaterialItem = {
			id: "mat_scan_guard",
			title: "微积分扫描件.pdf",
			size: 20480,
			sections: [{ title: "第一页", line: 2, page: 1 }],
			kind: "pdf",
			revision: "rev_guard_1",
			needsReview: true,
		};
		const boardImage: MaterialItem = {
			id: "mat_img_plain",
			title: "板书照片",
			size: 1024,
			sections: [{ title: "板书", line: 1 }],
			kind: "image",
			revision: "rev_img_1",
			needsReview: true,
		};
		const scanText = [
			"--- Page 1 ---",
			"第一页微积分正文",
			"--- Page 2 ---",
			"第二页公式正文",
		].join("\n");
		const imageText = "--- Page 1 ---\n图片里碰巧出现的分隔行字样";
		const patchBodies: Array<Record<string, unknown>> = [];

		globalThis.fetch = makeDefaultFetch({
			materials: [scanPdf, boardImage],
			texts: {
				mat_scan_guard: scanText,
				mat_img_plain: imageText,
			},
			onRequest: async (url, init) => {
				if (url === "/api/huoran/materials" && init?.method === "PATCH") {
					const payload = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
					patchBodies.push(payload);
					const id = String(payload.id ?? "");
					const base = id === "mat_scan_guard" ? scanPdf : boardImage;
					return Response.json({
						material: { ...base, revision: `${String(payload.revision)}_next`, needsReview: false },
						text: String(payload.text ?? ""),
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
		await clickTestId("material-review-start-btn");
		const textarea = () => document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!;

		// 1) 误删 --- Page 2 ---：客户端阻止 PATCH，显示简短恢复提示，绝不修改草稿。
		const missingDraft = "--- Page 1 ---\n第一页已改正文\n第二页重要草稿绝不能丢";
		await setInputValue(textarea(), missingDraft);
		await clickTestId("material-review-confirm-btn");
		await flush(15);
		assert.equal(patchBodies.length, 0);
		assert.equal(textarea().value, missingDraft, "拦截提示不得破坏草稿");
		const missingErr = document.querySelector('[data-testid="material-review-error"]')!;
		assert.equal(missingErr.getAttribute("data-page-marker-error"), "true");
		assert.match(missingErr.textContent ?? "", /--- Page 2 ---/);
		assert.match(missingErr.textContent ?? "", /草稿已保留/);

		// 2) 调换页眉顺序：同样拦截并保留草稿。
		const swappedDraft = "--- Page 2 ---\n第二页草稿\n--- Page 1 ---\n第一页草稿";
		await setInputValue(textarea(), swappedDraft);
		await clickTestId("material-review-confirm-btn");
		await flush(15);
		assert.equal(patchBodies.length, 0);
		assert.equal(textarea().value, swappedDraft);
		assert.match(document.querySelector('[data-testid="material-review-error"]')!.textContent ?? "", /顺序/);

		// 3) 新增页眉 --- Page 3 ---：同样拦截并保留草稿。
		const extraDraft = "--- Page 1 ---\n第一页草稿\n--- Page 2 ---\n第二页草稿\n--- Page 3 ---\n多加一页";
		await setInputValue(textarea(), extraDraft);
		await clickTestId("material-review-confirm-btn");
		await flush(15);
		assert.equal(patchBodies.length, 0);
		assert.equal(textarea().value, extraDraft);
		assert.match(document.querySelector('[data-testid="material-review-error"]')!.textContent ?? "", /--- Page 3 ---/);

		// 4) 恢复原分隔行保留正文修改：错误自动清除并正常发 PATCH。
		const fixedDraft = "--- Page 1 ---\n第一页已改正文\n--- Page 2 ---\n第二页重要草稿绝不能丢";
		await setInputValue(textarea(), fixedDraft);
		assert.equal(document.querySelector('[data-testid="material-review-error"]'), null, "编辑文字后清除旧预检提示");
		await clickTestId("material-review-confirm-btn");
		await flush(25);
		assert.equal(patchBodies.length, 1);
		assert.deepEqual(patchBodies[0], { id: "mat_scan_guard", revision: "rev_guard_1", text: fixedDraft });

		// 5) 反例：切换到图片资料，删掉正文中的 --- Page 1 --- 不受 PDF 分页预检干扰。
		await clickTestId("material-item-mat_img_plain");
		await flush(20);
		await clickTestId("material-review-start-btn");
		await setInputValue(textarea(), "普通图片核对正文，删掉了分隔行字样");
		await clickTestId("material-review-confirm-btn");
		await flush(25);
		assert.equal(patchBodies.length, 2);
		assert.equal(patchBodies[1]!.id, "mat_img_plain");
	});

	it("扫描 PDF 复用 409 并发冲突处理并在读取最新版后同步基线分页，同列表普通 PDF 保持只读互不污染", async () => {
		const scanPdf: MaterialItem = {
			id: "mat_scan_409",
			title: "概率论扫描件.pdf",
			size: 16384,
			sections: [{ title: "随机变量", line: 2, page: 1 }],
			kind: "pdf",
			revision: "rev_scan_v1",
			needsReview: true,
		};
		const plainPdf: MaterialItem = {
			id: "mat_plain_ro",
			title: "普通概率论讲义.pdf",
			size: 12288,
			sections: [{ title: "古典概型", line: 2, page: 1 }],
		};
		let scanServerMaterial = scanPdf;
		let scanServerText = "--- Page 1 ---\n旧版第一页\n--- Page 2 ---\n旧版第二页";
		const patchBodies: Array<Record<string, unknown>> = [];

		globalThis.fetch = makeDefaultFetch({
			materials: [scanPdf, plainPdf],
			texts: {
				mat_scan_409: scanServerText,
				mat_plain_ro: "--- Page 1 ---\n普通 PDF 只读正文",
			},
			sourceRevisions: {
				mat_plain_ro: "rev_plain_readonly_1",
			},
			onRequest: async (url, init) => {
				const method = (init?.method ?? "GET").toUpperCase();
				if (url.startsWith("/api/huoran/materials?id=mat_scan_409")) {
					return Response.json({
						material: scanServerMaterial,
						text: scanServerText,
						sourceRevision: scanServerMaterial.revision,
					});
				}
				if (url === "/api/huoran/materials" && method === "PATCH") {
					const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
					patchBodies.push(payload);
					if (patchBodies.length === 1) {
						scanServerMaterial = { ...scanPdf, revision: "rev_scan_v9", needsReview: false };
						scanServerText = "--- Page 1 ---\n另一个窗口最新版一\n--- Page 2 ---\n另一个窗口最新版二";
						return Response.json({ error: "revision conflict" }, { status: 409 });
					}
					const nextText = String(payload.text ?? "");
					scanServerMaterial = { ...scanPdf, revision: "rev_scan_v10", needsReview: false };
					scanServerText = nextText;
					return Response.json({ material: scanServerMaterial, text: nextText });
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

		// 1) 切到普通 PDF：即使详情返回了顶层 sourceRevision，仍严格保持只读，不出现任何校对入口。
		await clickTestId("material-item-mat_plain_ro");
		await flush(25);
		assert.equal(document.querySelector('[data-testid="material-active-title"]')!.textContent, plainPdf.title);
		for (const testId of ["material-review-badge", "material-review-banner", "material-review-start-btn", "material-review-edit-btn"]) {
			assert.equal(document.querySelector(`[data-testid="${testId}"]`), null, `普通 PDF 不得出现 ${testId}`);
		}
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="material-explain-btn"]')!.disabled, false);

		// 2) 切回扫描 PDF，触发 409 冲突 -> 保留改稿 -> 读取最新版 -> 再次确认用新 revision 成功保存。
		await clickTestId("material-item-mat_scan_409");
		await flush(25);
		await clickTestId("material-review-start-btn");
		const myDraft = "--- Page 1 ---\n我的扫描件修订一\n--- Page 2 ---\n我的扫描件修订二";
		await setInputValue(
			document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!,
			myDraft,
		);
		await clickTestId("material-review-confirm-btn");
		await flush(25);
		assert.equal(patchBodies.length, 1);
		assert.deepEqual(patchBodies[0], { id: "mat_scan_409", revision: "rev_scan_v1", text: myDraft });
		const conflictErr = document.querySelector('[data-testid="material-review-error"]')!;
		assert.equal(conflictErr.getAttribute("data-conflict"), "true");
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!.value,
			myDraft,
		);

		await clickTestId("material-review-reload-btn");
		await flush(25);
		assert.equal(document.querySelector('[data-testid="material-review-error"]'), null);
		assert.match(document.querySelector('[data-testid="material-review-status"]')!.textContent ?? "", /改稿仍保留/);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="material-review-textarea"]')!.value,
			myDraft,
		);

		await clickTestId("material-review-confirm-btn");
		await flush(25);
		assert.equal(patchBodies.length, 2);
		assert.deepEqual(patchBodies[1], { id: "mat_scan_409", revision: "rev_scan_v9", text: myDraft });
		assert.equal(document.querySelector('[data-testid="material-review-editor"]'), null);
		assert.match(document.querySelector('[data-testid="material-lines-container"]')!.textContent ?? "", /我的扫描件修订二/);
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
				searchParams: Promise.resolve({
					id: "mat-calc",
					line: "6",
					revision: "rev_calc_2",
					q: "中值定理",
				}),
			});
			assert.equal((element.props as { active?: string }).active, "/materials");
			const children = React.Children.toArray((element.props as { children?: React.ReactNode }).children);
			const workspaceEl = children.find(
				(child) => React.isValidElement(child) && "initialLocation" in (child.props as Record<string, unknown>),
			) as React.ReactElement<{ initialLocation?: { id?: string; line?: number; revision?: string; q?: string } }> | undefined;
			assert.ok(workspaceEl, "页面应渲染 MaterialWorkspacePageClient");
			assert.deepEqual(workspaceEl.props.initialLocation, {
				id: "mat-calc",
				line: 6,
				page: undefined,
				revision: "rev_calc_2",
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
