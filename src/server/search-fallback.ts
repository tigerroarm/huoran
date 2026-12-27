/**
 * 免费搜索的无密钥来源与后备链（DuckDuckGo Lite → Bing RSS → 中文维基百科）。
 *
 * 关键约束：
 * - 只访问写死的 HTTPS 公共端点，不读取/发送任何密钥或用户资料；结果链接只做
 *   协议与公共地址过滤，绝不自动跟随结果链接（页面抓取仍由 web_fetch 的
 *   public-only 连接策略负责）。
 * - 每个来源都有独立的超时、响应体字节上限和外部 AbortSignal；外部取消会立即
 *   终止整条后备链，不会被当作普通来源失败继续重试。
 * - 只有拿到非空结果才返回；来源失败或空结果会继续尝试下一个来源。全部来源
 *   都失败时抛出包含各来源原因的明确错误，绝不编造结果。
 * - 后备来源的结果在摘要中标注真实来源（Bing RSS / 中文维基百科），标题与摘要
 *   均来自响应原文并做空白归一化与长度限制。
 * - 可通过 LH_SEARCH_FALLBACK=off|0|false|no 禁用后备（只保留 DuckDuckGo），
 *   也可由调用方显式传入 fallback: false。
 */

import { isIP } from "node:net";
import { DOMParser, parseHTML } from "linkedom";
import { isPublicAddress } from "../agent/tools/safe-fetch.ts";
import { FREE_SEARCH_ENGINE, type SearchHit, type SearchProvider } from "../core/search.ts";

/** 与其它搜索适配器一致的注入 fetch 形状（测试完全离线注入桩）。 */
export type SearchFetch = (input: string, init: RequestInit) => Promise<Response>;

export interface SearchAdapterOptions {
	/** 调用方取消信号；一旦取消立即停止，不再尝试后续后备来源。 */
	signal?: AbortSignal;
	/** 测试用：覆盖单次来源请求超时；生产环境使用各来源默认值。 */
	timeoutMs?: number;
}

export interface FreeSearchOptions extends SearchAdapterOptions {
	/** false 时只走 DuckDuckGo；缺省读取 LH_SEARCH_FALLBACK。 */
	fallback?: boolean;
}

const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_SNIPPET_CHARS = 500;
const MAX_TITLE_CHARS = 300;
const DUCKDUCKGO_TIMEOUT_MS = 20_000;
const BING_TIMEOUT_MS = 10_000;
const WIKIPEDIA_TIMEOUT_MS = 8_000;
const USER_AGENT =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36";
const ACCEPT_LANGUAGE = "zh-CN,zh;q=0.9,en;q=0.8";

function compactText(value: string | null | undefined): string {
	return (value ?? "").replace(/\s+/g, " ").trim();
}

const ENGLISH_STOP_WORDS = new Set([
	"a", "an", "the", "and", "or", "of", "to", "in", "on", "at", "by", "for", "from",
	"with", "as", "is", "are", "am", "was", "were", "be", "been", "being", "it", "its",
	"this", "that", "these", "those", "which", "who", "whom", "whose", "what", "how", "why",
	"when", "where", "can", "could", "should", "would", "will", "shall", "may", "might", "do",
	"does", "did", "has", "have", "had", "into", "about", "than", "then", "not", "no", "also",
	"very", "if", "but", "so", "such", "some", "any", "all", "each", "every", "both", "more",
	"most", "other", "another", "only", "just", "too", "please", "s", "t", "d", "m", "re",
	"ve", "ll",
]);

const CHINESE_STOP_WORDS = new Set([
	"的", "了", "着", "过", "是", "在", "有", "和", "与", "或", "或者", "以及",
	"而", "而且", "但", "但是", "不过", "因为", "所以", "如果", "那么", "就",
	"都", "也", "很", "还", "又", "再", "被", "把", "给", "从", "到", "对",
	"对于", "关于", "为", "为了", "之", "其", "中", "里", "上", "下", "这",
	"那", "这个", "那个", "这些", "那些", "它", "他", "她", "我", "你", "您",
	"我们", "你们", "他们", "自己", "会", "能", "要", "需要", "应该", "可能",
	"已经", "正在", "一个", "一种", "一些", "什么", "为什么", "为何", "怎么",
	"怎样", "怎么样", "如何", "是否", "是不是", "有没有", "能不能", "可不可以",
	"可以", "请问", "请", "帮我", "告诉", "介绍", "解释", "说明", "一下",
	"哪个", "哪些", "哪里", "哪种", "多少", "吗", "呢", "啊", "吧", "呀", "嘛", "啦",
]);

const WORD_SEGMENTER = new Intl.Segmenter("zh-CN", { granularity: "word" });

function normalizeMatchText(value: string): string {
	return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** 查询词项：按空白/标点切分后做中文词切分，去掉中英文疑问/虚词，合并连续单字中文词元。 */
function queryMatchTerms(query: string): string[] {
	const terms: string[] = [];
	const seen = new Set<string>();
	const add = (term: string) => {
		if (!term || seen.has(term)) return;
		seen.add(term);
		terms.push(term);
	};
	for (const chunk of normalizeMatchText(query).split(/[\s\p{P}\p{S}]+/u)) {
		let pendingHan = "";
		const flushHan = () => {
			add(pendingHan);
			pendingHan = "";
		};
		for (const part of WORD_SEGMENTER.segment(chunk)) {
			const token = normalizeMatchText(part.segment);
			if (!part.isWordLike || !token || ENGLISH_STOP_WORDS.has(token) || CHINESE_STOP_WORDS.has(token) || !/[\p{L}\p{N}]/u.test(token)) {
				flushHan();
				continue;
			}
			if (/^\p{Script=Han}$/u.test(token)) {
				pendingHan += token;
				continue;
			}
			flushHan();
			add(token);
		}
		flushHan();
	}
	return terms;
}

function textContainsTerm(text: string, term: string): boolean {
	if (/^[a-z0-9]+$/.test(term)) {
		return new RegExp(`(?:^|[^a-z0-9])${term}(?:$|[^a-z0-9])`).test(text);
	}
	return text.includes(term);
}

/** 只看标题与摘要：合计覆盖严格多数；英文多词查询还要求标题至少覆盖 2 个核心词，URL 不作为证据。 */
function matchesQueryTerms(terms: string[], title: string, description: string): boolean {
	if (terms.length < 2) return true;
	const titleText = normalizeMatchText(title);
	const haystack = normalizeMatchText(`${title} ${description}`);
	const required = Math.floor(terms.length / 2) + 1;
	let covered = 0;
	let titleCovered = 0;
	for (const term of terms) {
		if (textContainsTerm(haystack, term)) covered++;
		if (textContainsTerm(titleText, term)) titleCovered++;
	}
	if (covered < required) return false;
	const englishOnly = terms.every((term) => /^[a-z0-9]+$/.test(term));
	return !englishOnly || terms.length < 3 || titleCovered >= 2;
}

function plainTextFromHtml(value: string): string {
	if (!value) return "";
	const { document } = parseHTML(`<html><body>${value}</body></html>`);
	for (const node of Array.from(document.querySelectorAll("script, style, noscript, template"))) node.remove();
	return compactText(document.body?.textContent ?? "");
}

function withSourceLabel(label: string, snippet: string): string {
	const body = compactText(snippet);
	const text = body ? `来源：${label} · ${body}` : `来源：${label}`;
	return text.slice(0, MAX_SNIPPET_CHARS);
}

function normalizeCount(count: number): number {
	return Math.min(20, Math.max(1, Number.isFinite(count) ? Math.floor(count) : 5));
}

function abortError(signal: AbortSignal): Error {
	const reason = signal.reason;
	if (reason instanceof Error) return reason;
	const error = new Error("搜索请求已取消");
	error.name = "AbortError";
	return error;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
	if (signal?.aborted) throw abortError(signal);
}

function errorMessage(error: unknown): string {
	if (error instanceof Error && error.message) return error.message.slice(0, 300);
	return String(error).slice(0, 300);
}

/** 英文来源名与后续中文之间保留空格，中文来源名直接相连。 */
function sourcePrefix(label: string): string {
	return /[A-Za-z0-9]$/.test(label) ? `${label} ` : label;
}

/** 竞速一个异步操作与取消信号，保证不响应 signal 的桩/连接也能及时退出。 */
function raceAbort<T>(
	operation: Promise<T>,
	signal: AbortSignal,
	external: AbortSignal | undefined,
	timeoutMessage: string,
): Promise<T> {
	if (signal.aborted) {
		void operation.catch(() => undefined);
		return Promise.reject(external?.aborted ? abortError(external) : new Error(timeoutMessage));
	}
	let listener: (() => void) | undefined;
	const aborted = new Promise<never>((_, reject) => {
		listener = () => reject(external?.aborted ? abortError(external) : new Error(timeoutMessage));
		signal.addEventListener("abort", listener, { once: true });
	});
	return Promise.race([operation, aborted]).finally(() => {
		if (listener) signal.removeEventListener("abort", listener);
	});
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

/** 读取有上限的响应文本；超限立即取消流并拒绝，绝不全量缓冲。 */
async function readBoundedText(
	response: Response,
	signal: AbortSignal,
	external: AbortSignal | undefined,
	label: string,
): Promise<string> {
	const declared = Number(response.headers.get("content-length") ?? "");
	if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
		void response.body?.cancel().catch(() => undefined);
		throw new Error(`${sourcePrefix(label)}搜索响应过大`);
	}
	if (!response.body) {
		const text = await raceAbort(response.text(), signal, external, `${sourcePrefix(label)}搜索超时`);
		if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) throw new Error(`${sourcePrefix(label)}搜索响应过大`);
		return text;
	}
	const reader = response.body.getReader();
	try {
		const chunks: Uint8Array[] = [];
		let total = 0;
		for (;;) {
			if (signal.aborted) throw external?.aborted ? abortError(external) : new Error(`${sourcePrefix(label)}搜索超时`);
			const { done, value } = await raceAbort(reader.read(), signal, external, `${sourcePrefix(label)}搜索超时`);
			if (done) break;
			total += value.byteLength;
			if (total > MAX_RESPONSE_BYTES) throw new Error(`${sourcePrefix(label)}搜索响应过大`);
			chunks.push(value);
		}
		return new TextDecoder().decode(concatChunks(chunks, total));
	} catch (error) {
		if (external?.aborted) throw abortError(external);
		if (signal.aborted) throw new Error(`${sourcePrefix(label)}搜索超时`);
		const prefix = sourcePrefix(label);
		if (error instanceof Error && error.message.startsWith(prefix)) throw error;
		const detail = error instanceof Error && error.message ? `：${error.message.slice(0, 160)}` : "";
		throw new Error(`${prefix}搜索请求失败${detail}`);
	} finally {
		void reader.cancel().catch(() => undefined);
		try {
			reader.releaseLock();
		} catch {
			/* 流已关闭或已释放 */
		}
	}
}

/** 统一的来源请求包装：写死 URL 由调用方提供，这里只负责超时/取消/读取。 */
async function withSourceResponse<T>(
	fetchFn: SearchFetch,
	url: string,
	init: RequestInit,
	options: { label: string; timeoutMs: number; signal?: AbortSignal },
	handle: (response: Response, readText: () => Promise<string>) => Promise<T>,
): Promise<T> {
	const external = options.signal;
	throwIfAborted(external);
	const timeout = AbortSignal.timeout(Math.max(1, options.timeoutMs));
	const signal = external ? AbortSignal.any([external, timeout]) : timeout;
	let response: Response;
	try {
		response = await raceAbort(
			Promise.resolve().then(() => fetchFn(url, { ...init, signal })),
			signal,
			external,
			`${sourcePrefix(options.label)}搜索超时`,
		);
	} catch (error) {
		if (external?.aborted) throw abortError(external);
		if (signal.aborted) throw new Error(`${sourcePrefix(options.label)}搜索超时`);
		const detail = error instanceof Error && error.message ? `：${error.message.slice(0, 160)}` : "";
		throw new Error(`${sourcePrefix(options.label)}搜索请求失败${detail}`);
	}
	return handle(response, async () => {
		const text = await readBoundedText(response, signal, external, options.label);
		throwIfAborted(external);
		return text;
	});
}

/**
 * 规范化结果链接：仅 http(s)、拒绝带凭据 URL、拒绝 localhost/私有/本地地址
 * （复用 safe-fetch 的公共地址策略，防止搜索响应把内网链接带进上下文）。
 */
export function normalizePublicResultUrl(raw: string | null | undefined, base?: string): string | null {
	if (!raw) return null;
	let target: URL;
	try {
		target = base ? new URL(raw, base) : new URL(raw);
	} catch {
		return null;
	}
	if (target.protocol !== "http:" && target.protocol !== "https:") return null;
	if (target.username || target.password) return null;
	const hostname = target.hostname.toLowerCase().replace(/\.$/, "");
	if (!hostname) return null;
	if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal")) return null;
	const ip = hostname.replace(/^\[|\]$/g, "");
	if (isIP(ip)) {
		if (!isPublicAddress(ip)) return null;
	} else if (!hostname.includes(".")) {
		// 单标签主机名属于本地/内网命名空间，不是公开网页结果。
		return null;
	}
	return target.toString();
}

/** DuckDuckGo Lite 的 /l/?uddg=… 跳转链接解码后同样经过公共链接过滤。 */
function duckDuckGoResultUrl(href: string | null): string | null {
	if (!href) return null;
	try {
		const absolute = new URL(href, "https://lite.duckduckgo.com/lite/");
		if (absolute.hostname === "duckduckgo.com" || absolute.hostname.endsWith(".duckduckgo.com")) {
			const redirect = absolute.searchParams.get("uddg");
			if (!redirect) return null;
			return normalizePublicResultUrl(redirect);
		}
		return normalizePublicResultUrl(absolute.toString());
	} catch {
		return null;
	}
}

/** Free, no-key web search through DuckDuckGo's Lite HTML endpoint.
 *  The adapter parses only result rows and never follows result links itself.
 *  A challenge page is reported as a clear, retryable failure rather than as
 *  an empty result set. */
export function duckDuckGoProvider(fetchFn: SearchFetch = fetch, options: SearchAdapterOptions = {}): SearchProvider {
	return {
		id: FREE_SEARCH_ENGINE.id,
		async search(query: string, count: number): Promise<SearchHit[]> {
			const url = new URL("https://lite.duckduckgo.com/lite/");
			url.searchParams.set("q", query);
			return withSourceResponse(
				fetchFn,
				url.toString(),
				{
					headers: {
						accept: "text/html,application/xhtml+xml",
						"accept-language": ACCEPT_LANGUAGE,
						"user-agent": USER_AGENT,
					},
				},
				{
					label: "DuckDuckGo",
					timeoutMs: options.timeoutMs ?? DUCKDUCKGO_TIMEOUT_MS,
					signal: options.signal,
				},
				async (resp, readText) => {
					if (!resp.ok) {
						void resp.body?.cancel().catch(() => undefined);
						throw new Error(`DuckDuckGo 搜索暂时不可用（${resp.status}）`);
					}
					const html = await readText();
					const { document } = parseHTML(html);
					if (document.querySelector(".anomaly-modal, #challenge-form")) {
						throw new Error("DuckDuckGo 暂时限制了自动搜索，请稍后重试");
					}
					const limit = normalizeCount(count);
					const hits: SearchHit[] = [];
					const seen = new Set<string>();
					for (const link of Array.from(document.querySelectorAll("a.result-link"))) {
						const resultUrl = duckDuckGoResultUrl(link.getAttribute("href"));
						if (!resultUrl || seen.has(resultUrl)) continue;
						let snippet = "";
						let next = link.closest("tr")?.nextElementSibling ?? null;
						while (next && !next.querySelector("a.result-link")) {
							const candidate = compactText(next.querySelector(".result-snippet")?.textContent);
							if (candidate) {
								snippet = candidate;
								break;
							}
							next = next.nextElementSibling;
						}
						seen.add(resultUrl);
						hits.push({
							title: compactText(link.textContent).slice(0, MAX_TITLE_CHARS) || resultUrl,
							url: resultUrl,
							snippet: snippet.slice(0, MAX_SNIPPET_CHARS),
						});
						if (hits.length >= limit) break;
					}
					return hits;
				},
			);
		},
	};
}

/** Bing RSS（公开、无需密钥）：解析 RSS item 的真实标题/链接/描述。 */
export function bingRssProvider(fetchFn: SearchFetch = fetch, options: SearchAdapterOptions = {}): SearchProvider {
	return {
		id: FREE_SEARCH_ENGINE.id,
		async search(query: string, count: number): Promise<SearchHit[]> {
			const url = new URL("https://www.bing.com/search");
			url.searchParams.set("format", "rss");
			url.searchParams.set("q", query);
			return withSourceResponse(
				fetchFn,
				url.toString(),
				{
					headers: {
						accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.1",
						"accept-language": ACCEPT_LANGUAGE,
						"user-agent": USER_AGENT,
					},
				},
				{
					label: "Bing RSS",
					timeoutMs: options.timeoutMs ?? BING_TIMEOUT_MS,
					signal: options.signal,
				},
				async (resp, readText) => {
					if (!resp.ok) {
						void resp.body?.cancel().catch(() => undefined);
						throw new Error(`Bing RSS 搜索暂时不可用（${resp.status}）`);
					}
					const xml = await readText();
					const document = new DOMParser().parseFromString(xml, "text/xml");
					const root = document.documentElement;
					if (!root || root.tagName.toLowerCase() !== "rss") throw new Error("Bing RSS 搜索响应无效");
					const limit = normalizeCount(count);
					const terms = queryMatchTerms(query);
					const hits: SearchHit[] = [];
					const seen = new Set<string>();
					for (const item of Array.from(document.querySelectorAll("item")) as Element[]) {
						const resultUrl = normalizePublicResultUrl(compactText(item.querySelector("link")?.textContent));
						if (!resultUrl || seen.has(resultUrl)) continue;
						const title = compactText(item.querySelector("title")?.textContent).slice(0, MAX_TITLE_CHARS) || resultUrl;
						const description = plainTextFromHtml(compactText(item.querySelector("description")?.textContent));
						if (!matchesQueryTerms(terms, title, description)) continue;
						seen.add(resultUrl);
						hits.push({ title, url: resultUrl, snippet: withSourceLabel("Bing RSS", description) });
						if (hits.length >= limit) break;
					}
					return hits;
				},
			);
		},
	};
}

/** 中文维基百科（公开 MediaWiki API）：把 searchmatch HTML 摘要还原为纯文本。 */
export function wikipediaProvider(fetchFn: SearchFetch = fetch, options: SearchAdapterOptions = {}): SearchProvider {
	return {
		id: FREE_SEARCH_ENGINE.id,
		async search(query: string, count: number): Promise<SearchHit[]> {
			const limit = normalizeCount(count);
			const url = new URL("https://zh.wikipedia.org/w/api.php");
			url.searchParams.set("action", "query");
			url.searchParams.set("list", "search");
			url.searchParams.set("srsearch", query);
			url.searchParams.set("srlimit", String(limit));
			url.searchParams.set("format", "json");
			url.searchParams.set("utf8", "1");
			return withSourceResponse(
				fetchFn,
				url.toString(),
				{
					headers: {
						accept: "application/json",
						"accept-language": ACCEPT_LANGUAGE,
						"user-agent": USER_AGENT,
					},
				},
				{
					label: "中文维基百科",
					timeoutMs: options.timeoutMs ?? WIKIPEDIA_TIMEOUT_MS,
					signal: options.signal,
				},
				async (resp, readText) => {
					if (!resp.ok) {
						void resp.body?.cancel().catch(() => undefined);
						throw new Error(`中文维基百科搜索暂时不可用（${resp.status}）`);
					}
					const text = await readText();
					let data: unknown;
					try {
						data = JSON.parse(text);
					} catch {
						throw new Error("中文维基百科搜索响应无效");
					}
					if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("中文维基百科搜索响应无效");
					const payload = data as { query?: unknown };
					if (!payload.query || typeof payload.query !== "object" || Array.isArray(payload.query)) {
						throw new Error("中文维基百科搜索响应无效");
					}
					const rows = (payload.query as { search?: unknown }).search;
					if (!Array.isArray(rows)) throw new Error("中文维基百科搜索响应无效");
					const hits: SearchHit[] = [];
					const seen = new Set<string>();
					for (const row of rows) {
						if (!row || typeof row !== "object") continue;
						const { title, snippet } = row as { title?: unknown; snippet?: unknown };
						if (typeof title !== "string" || !title.trim()) continue;
						const articleTitle = title.trim();
						const resultUrl = normalizePublicResultUrl(
							`https://zh.wikipedia.org/wiki/${encodeURIComponent(articleTitle.replace(/ /g, "_"))}`,
						);
						if (!resultUrl || seen.has(resultUrl)) continue;
						const snippetText = typeof snippet === "string" ? plainTextFromHtml(snippet) : "";
						seen.add(resultUrl);
						hits.push({
							title: articleTitle.slice(0, MAX_TITLE_CHARS),
							url: resultUrl,
							snippet: withSourceLabel("中文维基百科", snippetText),
						});
						if (hits.length >= limit) break;
					}
					return hits;
				},
			);
		},
	};
}

/** 默认启用后备；显式设置 LH_SEARCH_FALLBACK 为 off/0/false/no/disabled 时关闭。 */
export function searchFallbackEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
	const value = env.LH_SEARCH_FALLBACK?.trim().toLowerCase();
	if (!value) return true;
	return !["0", "false", "off", "no", "disabled", "disable"].includes(value);
}

/**
 * 免费引擎的对外提供器：保持 DuckDuckGo 首选，网络失败/限流/空记录时按顺序
 * 尝试 Bing RSS 与中文维基百科。禁用后备时行为与原来的 DuckDuckGo 适配器一致。
 */
export function freeSearchProvider(fetchFn: SearchFetch = fetch, options: FreeSearchOptions = {}): SearchProvider {
	const fallbackEnabled = options.fallback ?? searchFallbackEnabled();
	const adapterOptions: SearchAdapterOptions = { signal: options.signal, timeoutMs: options.timeoutMs };
	return {
		id: FREE_SEARCH_ENGINE.id,
		async search(query: string, count: number): Promise<SearchHit[]> {
			const limit = normalizeCount(count);
			if (!fallbackEnabled) return duckDuckGoProvider(fetchFn, adapterOptions).search(query, count);
			const sources: Array<{ label: string; provider: SearchProvider }> = [
				{ label: "DuckDuckGo", provider: duckDuckGoProvider(fetchFn, adapterOptions) },
				{ label: "Bing RSS", provider: bingRssProvider(fetchFn, adapterOptions) },
				{ label: "中文维基百科", provider: wikipediaProvider(fetchFn, adapterOptions) },
			];
			const failures: string[] = [];
			const emptySources: string[] = [];
			for (const source of sources) {
				throwIfAborted(options.signal);
				try {
					const hits = await source.provider.search(query, limit);
					throwIfAborted(options.signal);
					if (hits.length > 0) return hits.slice(0, limit);
					emptySources.push(source.label);
				} catch (error) {
					if (options.signal?.aborted) throw abortError(options.signal);
					failures.push(errorMessage(error));
				}
			}
			if (failures.length === 0) return [];
			const details = [...failures, ...emptySources.map((label) => `${sourcePrefix(label)}返回空结果`)];
			throw new Error(`免费搜索暂时不可用：${details.join("；")}`);
		},
	};
}
