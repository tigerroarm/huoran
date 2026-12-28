/**
 * 免费搜索后备链的离线回归：固定 URL 形状、RSS/MediaWiki 解析、公共链接过滤、
 * 响应大小/超时/取消、启用/禁用回退与失败聚合。所有 fetch 都是进程内桩，绝不联网。
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { SEARCH_ENGINES } from "../src/core/search.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-search-fallback-"));
const savedFallback = process.env.LH_SEARCH_FALLBACK;
process.env.LH_DATA_DIR = path.join(dir, "data");
process.env.LH_AUTH_FILE = path.join(dir, "auth.json");
delete process.env.LH_SEARCH_FALLBACK;
for (const { envVar } of SEARCH_ENGINES) delete process.env[envVar];

const {
	bingRssProvider,
	duckDuckGoProvider,
	freeSearchProvider,
	normalizePublicResultUrl,
	searchFallbackEnabled,
	searchProvider,
	wikipediaProvider,
} = await import("../src/server/search.ts");

const realFetch = globalThis.fetch;
after(() => {
	globalThis.fetch = realFetch;
	if (savedFallback === undefined) delete process.env.LH_SEARCH_FALLBACK;
	else process.env.LH_SEARCH_FALLBACK = savedFallback;
	for (const { envVar } of SEARCH_ENGINES) delete process.env[envVar];
	fs.rmSync(dir, { recursive: true, force: true });
});

type FetchStub = (input: string, init: RequestInit) => Promise<Response>;

function staleDuckDuckGoHtml(): string {
	const url = encodeURIComponent("https://example.com/ddg");
	return `<html><body><table><tr><td><a class="result-link" href="//duckduckgo.com/l/?uddg=${url}">DDG result</a></td></tr><tr><td class="result-snippet">primary snippet</td></tr></table></body></html>`;
}

function bingRssXml(items: Array<{ title?: string; link?: string; description?: string }>): string {
	const body = items.map((item) => `<item>${item.title === undefined ? "" : `<title>${item.title}</title>`}${item.link === undefined ? "" : `<link>${item.link}</link>`}${item.description === undefined ? "" : `<description>${item.description}</description>`}</item>`).join("");
	return `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>Bing</title>${body}</channel></rss>`;
}

function wikiJson(rows: unknown): string {
	return JSON.stringify({ batchcomplete: true, query: { search: rows } });
}

function routeFetch(routes: Record<string, () => Promise<Response> | Response>) {
	const calls: string[] = [];
	const fn: FetchStub = async (input, _init) => {
		const host = new URL(input).hostname;
		calls.push(host);
		const route = routes[host];
		if (!route) throw new Error(`unexpected request to ${host}`);
		return route();
	};
	return { fn, calls };
}

function deferredResponse() {
	let resolve!: (response: Response) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<Response>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

describe("normalizePublicResultUrl (只放行公开 http(s) 结果)", () => {
	it("keeps public http(s) URLs and rejects unsafe schemes, credentials and local/private hosts", () => {
		assert.equal(normalizePublicResultUrl("https://example.com/a path"), "https://example.com/a%20path");
		assert.equal(normalizePublicResultUrl("http://example.org/b"), "http://example.org/b");
		assert.equal(normalizePublicResultUrl("https://93.184.216.34/x"), "https://93.184.216.34/x");
		assert.equal(normalizePublicResultUrl("/relative", "https://example.com/base"), "https://example.com/relative");
		assert.equal(normalizePublicResultUrl("/relative"), null);
		for (const value of [
			null,
			"",
			"javascript:alert(1)",
			"file:///tmp/private",
			"ftp://example.com/file",
			"data:text/html,hi",
			"https://user:pass@example.com/",
			"http://localhost/private",
			"http://foo.localhost/private",
			"http://printer.local/private",
			"http://intranet/private",
			"http://127.0.0.1/private",
			"http://10.1.2.3/private",
			"http://192.168.1.1/private",
			"http://169.254.169.254/latest/meta-data",
			"http://[::1]/private",
			"http://[fc00::1]/private",
		]) {
			assert.equal(normalizePublicResultUrl(value), null, String(value));
		}
	});
});

describe("bingRssProvider (Bing RSS 公开搜索)", () => {
	it("requests the fixed RSS endpoint and returns real titles/snippets with source labels", async () => {
		const xml = bingRssXml([
			{ title: "A &amp; B", link: "https://example.com/a?x=1&amp;y=2", description: "<![CDATA[<p>Test query: Hello <b>world</b> &amp; more</p>]]>" },
			{ title: "<![CDATA[Second & Title]]>", link: "https://example.org/b", description: "Plain test query summary" },
			{ title: "Unsafe test query", link: "javascript:alert(1)", description: "test query must drop" },
			{ title: "Private test query", link: "http://127.0.0.1/secret", description: "test query must drop" },
			{ title: "Duplicate test query", link: "https://example.com/a?x=1&amp;y=2", description: "test query duplicate" },
			{ link: "https://example.net/no-title", description: "test query no title" },
			{ title: "Bad scheme test query", link: "ftp://example.net/file", description: "test query must drop" },
			{ title: "Relative test query", link: "/relative", description: "test query must drop" },
		]);
		let calls = 0;
		const provider = bingRssProvider(async (input, init) => {
			calls++;
			const url = new URL(input);
			assert.equal(url.origin, "https://www.bing.com");
			assert.equal(url.pathname, "/search");
			assert.equal(url.searchParams.get("format"), "rss");
			assert.equal(url.searchParams.get("q"), "test query");
			assert.equal(init.method, undefined);
			assert.match(String((init.headers as Record<string, string>).accept), /rss/);
			assert.ok(init.signal);
			return new Response(xml, { status: 200 });
		});
		const hits = await provider.search("test query", 5);
		assert.deepEqual(hits, [
			{ title: "A & B", url: "https://example.com/a?x=1&y=2", snippet: "来源：Bing RSS · Test query: Hello world & more" },
			{ title: "Second & Title", url: "https://example.org/b", snippet: "来源：Bing RSS · Plain test query summary" },
			{ title: "https://example.net/no-title", url: "https://example.net/no-title", snippet: "来源：Bing RSS · test query no title" },
		]);
		assert.equal(calls, 1);
		assert.equal((await provider.search("test query", 1)).length, 1);
	});

	it("rejects HTTP failures, malformed/non-RSS responses and oversized bodies without echoing bodies", async () => {
		for (const status of [429, 503]) {
			const provider = bingRssProvider(async () => new Response("secret-body", { status }));
			await assert.rejects(provider.search("q", 5), (error: Error) => error.message.includes(`Bing RSS 搜索暂时不可用（${status}）`) && !error.message.includes("secret-body"));
		}
		for (const bad of ["<html><body>captcha</body></html>", "not xml", '<feed xmlns="http://www.w3.org/2005/Atom"></feed>']) {
			const provider = bingRssProvider(async () => new Response(bad));
			await assert.rejects(provider.search("q", 5), /Bing RSS 搜索响应无效/);
		}
		const oversized = bingRssProvider(async () => new Response(`<rss>${"x".repeat(600 * 1024)}</rss>`));
		await assert.rejects(oversized.search("q", 5), /Bing RSS 搜索响应过大/);
	});

	it("honors abort, timeout and the requested count clamp", async () => {
		const aborted = new AbortController();
		aborted.abort();
		let called = 0;
		const preAborted = bingRssProvider(async () => {
			called++;
			return new Response(bingRssXml([]));
		}, { signal: aborted.signal });
		await assert.rejects(preAborted.search("q", 5), { name: "AbortError" });
		assert.equal(called, 0);

		const controller = new AbortController();
		const pending = deferredResponse();
		const hanging = bingRssProvider(async () => pending.promise, { signal: controller.signal });
		setTimeout(() => controller.abort(), 10);
		await assert.rejects(hanging.search("q", 5), { name: "AbortError" });

		const timed = bingRssProvider(async () => new Promise<Response>(() => {}), { timeoutMs: 10 });
		await assert.rejects(timed.search("q", 5), /Bing RSS 搜索超时/);

		const provider = bingRssProvider(async () => new Response(bingRssXml([
			{ title: "One", link: "https://example.com/1" },
			{ title: "Two", link: "https://example.com/2" },
			{ title: "Three", link: "https://example.com/3" },
		])));
		assert.equal((await provider.search("q", 2.8)).length, 2);
		assert.equal((await provider.search("q", 0)).length, 1);
		assert.equal((await provider.search("q", 200)).length, 3);
		assert.equal((await provider.search("q", Number.NaN)).length, 3);
	});

	it("drops 3-word English results covering only one term and keeps strict-majority title/snippet matches", async () => {
		const provider = bingRssProvider(async () => new Response(bingRssXml([
			{ title: "Binary number", link: "https://example.com/binary", description: "binary basics" },
			{ title: "Binary tree", link: "https://example.com/binary-tree", description: "more binary notes" },
			{ title: "Binary search", link: "https://example.com/a", description: "an algorithm for sorted arrays" },
			{ title: "Optimization notes", link: "https://example.com/binary-search-algorithm", description: "overview" },
			{ title: "ＢＩＮＡＲＹ ＳＥＡＲＣＨ", link: "https://example.com/fullwidth", description: "ALGORITHM" },
			{ title: "Unrelated news", link: "https://example.com/news", description: "company update" },
		])));
		const hits = await provider.search("binary search algorithm", 5);
		assert.deepEqual(hits.map((hit) => hit.url), [
			"https://example.com/a",
			"https://example.com/fullwidth",
		]);
		assert.equal(hits[0]?.snippet, "来源：Bing RSS · an algorithm for sorted arrays");
		assert.equal((await provider.search("binary search algorithm", 1)).length, 1);
	});

	it("filters Bing dictionary pages whose title only matches one English term in raw RSS shape", async () => {
		const provider = bingRssProvider(async () => new Response(bingRssXml([
			{
				title: "binary - 搜索 词典",
				link: "https://global.bing.com/dict/search?q=binary&amp;FORM=BDVSP6&amp;cc=cn",
				description: "Binary tree is often used as a binary search tree...",
			},
			{
				title: "Binary Search",
				link: "https://example.org/search",
				description: "An algorithm for sorted arrays.",
			},
		])));
		const hits = await provider.search("binary search algorithm", 5);
		assert.deepEqual(hits.map((hit) => hit.title), ["Binary Search"]);
		assert.equal(hits[0]?.url, "https://example.org/search");
	});

	it("requires strict majorities for 2-word and 4-word queries", async () => {
		const twoWords = bingRssProvider(async () => new Response(bingRssXml([
			{ title: "Binary number", link: "https://example.com/binary", description: "basics" },
			{ title: "Search engine", link: "https://example.com/search", description: "overview" },
			{ title: "Binary search", link: "https://example.com/both", description: "overview" },
		])));
		assert.deepEqual((await twoWords.search("binary search", 5)).map((hit) => hit.url), ["https://example.com/both"]);

		const fourWords = bingRssProvider(async () => new Response(bingRssXml([
			{ title: "Attention mechanism", link: "https://example.com/two", description: "paper" },
			{ title: "Attention mechanism transformer", link: "https://example.com/three", description: "paper" },
		])));
		assert.deepEqual((await fourWords.search("attention mechanism transformer model", 5)).map((hit) => hit.url), ["https://example.com/three"]);
	});

	it("drops space-separated Chinese off-topic results and keeps relevant title/snippet matches", async () => {
		const encodedUrl = `https://example.com/${encodeURIComponent("欧姆定律 电阻")}`;
		const provider = bingRssProvider(async () => new Response(bingRssXml([
			{ title: "钉钉发布新版本", link: "https://example.com/news", description: "钉钉新闻与办公功能" },
			{ title: "欧姆定律", link: "https://example.com/ohm", description: "电阻、电流与电压的关系" },
			{ title: "电阻", link: "https://example.com/resistance", description: "欧姆定律与电流的关系" },
			{ title: "电学基础", link: encodedUrl, description: "相关条目" },
		])));
		const hits = await provider.search("欧姆定律 电阻", 5);
		assert.deepEqual(hits.map((hit) => hit.title), ["欧姆定律", "电阻"]);
	});

	it("segments Chinese natural questions and keeps relevant JavaScript closure pages", async () => {
		const provider = bingRssProvider(async () => new Response(bingRssXml([
			{ title: "为 - 搜索 词典", link: "https://global.bing.com/dict/search?q=%E4%B8%BA&amp;FORM=BDVSP6&amp;cc=cn", description: "为的例句与释义" },
			{ title: "JavaScript 闭包", link: "https://example.com/js-closure", description: "闭包是函数与其词法环境的组合" },
			{ title: "JavaScript 教程", link: "https://example.com/js", description: "介绍作用域与闭包的用法" },
		])));
		const hits = await provider.search("为什么 JavaScript 会有闭包", 5);
		assert.deepEqual(hits.map((hit) => hit.title), ["JavaScript 闭包", "JavaScript 教程"]);
	});

	it("keeps single-term queries compatible with existing stub results", async () => {
		const provider = bingRssProvider(async () => new Response(bingRssXml([
			{ title: "Unrelated page", link: "https://example.com/unrelated", description: "nothing in common" },
			{ title: "Another page", link: "https://example.org/other" },
		])));
		assert.equal((await provider.search("query", 5)).length, 2);
	});
});

describe("wikipediaProvider (中文维基百科公开 API)", () => {
	it("queries the fixed MediaWiki endpoint, strips searchmatch markup and labels the source", async () => {
		let calls = 0;
		const srlimits: string[] = [];
		const provider = wikipediaProvider(async (input, init) => {
			calls++;
			const url = new URL(input);
			assert.equal(url.origin, "https://zh.wikipedia.org");
			assert.equal(url.pathname, "/w/api.php");
			assert.equal(url.searchParams.get("action"), "query");
			assert.equal(url.searchParams.get("list"), "search");
			assert.equal(url.searchParams.get("srsearch"), "量子 力学");
			srlimits.push(url.searchParams.get("srlimit") ?? "");
			assert.equal(url.searchParams.get("format"), "json");
			assert.equal(init.method, undefined);
			assert.match(String((init.headers as Record<string, string>).accept), /json/);
			assert.ok(init.signal);
			return new Response(wikiJson([
				{ title: "量子力学", snippet: '<span class="searchmatch">量子</span> 力学的 &amp; 描述' },
				{ title: " ", snippet: "must drop" },
				{ title: 42, snippet: "must drop" },
				{ title: "量子力学", snippet: "duplicate" },
				{ title: "双缝实验", snippet: 123 },
				null,
			]));
		});
		const hits = await provider.search("量子 力学", 5);
		assert.deepEqual(hits, [
			{
				title: "量子力学",
				url: `https://zh.wikipedia.org/wiki/${encodeURIComponent("量子力学")}`,
				snippet: "来源：中文维基百科 · 量子 力学的 & 描述",
			},
			{
				title: "双缝实验",
				url: `https://zh.wikipedia.org/wiki/${encodeURIComponent("双缝实验")}`,
				snippet: "来源：中文维基百科",
			},
		]);
		assert.equal(calls, 1);
		assert.equal((await provider.search("量子 力学", 1)).length, 1);
		assert.deepEqual(srlimits, ["5", "1"]);
	});

	it("rejects HTTP failures, malformed envelopes, oversized bodies, aborts and timeouts", async () => {
		for (const status of [429, 500]) {
			const provider = wikipediaProvider(async () => new Response("secret-body", { status }));
			await assert.rejects(provider.search("q", 5), (error: Error) => error.message.includes(`中文维基百科搜索暂时不可用（${status}）`) && !error.message.includes("secret-body"));
		}
		for (const invalid of ["not json", "{}", "[]", JSON.stringify({ query: { search: null } }), JSON.stringify({ error: "secret-body" })]) {
			const provider = wikipediaProvider(async () => new Response(invalid));
			await assert.rejects(provider.search("q", 5), /中文维基百科搜索响应无效/);
		}
		const oversized = wikipediaProvider(async () => new Response("x".repeat(600 * 1024)));
		await assert.rejects(oversized.search("q", 5), /中文维基百科搜索响应过大/);

		const controller = new AbortController();
		controller.abort();
		const preAborted = wikipediaProvider(async () => new Response(wikiJson([])), { signal: controller.signal });
		await assert.rejects(preAborted.search("q", 5), { name: "AbortError" });

		const timed = wikipediaProvider(async () => new Promise<Response>(() => {}), { timeoutMs: 10 });
		await assert.rejects(timed.search("q", 5), /中文维基百科搜索超时/);
	});
});

describe("freeSearchProvider (DuckDuckGo 首选 + 无密钥后备链)", () => {
	it("keeps DuckDuckGo first and does not contact fallbacks when it returns hits", async () => {
		const { fn, calls } = routeFetch({
			"lite.duckduckgo.com": () => new Response(staleDuckDuckGoHtml()),
		});
		const hits = await freeSearchProvider(fn, { fallback: true }).search("query", 5);
		assert.deepEqual(hits, [{ title: "DDG result", url: "https://example.com/ddg", snippet: "primary snippet" }]);
		assert.deepEqual(calls, ["lite.duckduckgo.com"]);
	});

	it("falls back to Bing RSS on DuckDuckGo rate limits, network errors and empty results", async () => {
		const bingXml = bingRssXml([{ title: "Bing hit", link: "https://example.com/bing", description: "real description" }]);
		for (const ddg of [
			() => new Response("limited", { status: 429 }),
			() => Promise.reject(new Error("network down")),
			() => new Response("<html><body>no results</body></html>"),
		]) {
			const { fn, calls } = routeFetch({
				"lite.duckduckgo.com": ddg,
				"www.bing.com": () => new Response(bingXml),
			});
			const hits = await freeSearchProvider(fn, { fallback: true }).search("query", 5);
			assert.deepEqual(hits, [{ title: "Bing hit", url: "https://example.com/bing", snippet: "来源：Bing RSS · real description" }]);
			assert.deepEqual(calls, ["lite.duckduckgo.com", "www.bing.com"]);
		}
	});

	it("continues to Chinese Wikipedia when DuckDuckGo and Bing RSS fail or return empty", async () => {
		const { fn, calls } = routeFetch({
			"lite.duckduckgo.com": () => new Response('<div class="anomaly-modal">challenge</div>', { status: 202 }),
			"www.bing.com": () => new Response(bingRssXml([])),
			"zh.wikipedia.org": () => new Response(wikiJson([{ title: "光合作用", snippet: "<b>光能</b> 转化为化学能" }])),
		});
		const hits = await freeSearchProvider(fn, { fallback: true }).search("query", 5);
		assert.deepEqual(hits, [{
			title: "光合作用",
			url: `https://zh.wikipedia.org/wiki/${encodeURIComponent("光合作用")}`,
			snippet: "来源：中文维基百科 · 光能 转化为化学能",
		}]);
		assert.deepEqual(calls, ["lite.duckduckgo.com", "www.bing.com", "zh.wikipedia.org"]);
	});

	it("skips irrelevant Bing RSS rows and continues to Wikipedia instead of returning off-topic pages", async () => {
		const { fn, calls } = routeFetch({
			"lite.duckduckgo.com": () => new Response("limited", { status: 429 }),
			"www.bing.com": () => new Response(bingRssXml([{ title: "Binary number", link: "https://example.com/binary", description: "binary basics" }])),
			"zh.wikipedia.org": () => new Response(wikiJson([{ title: "二分搜索", snippet: "binary search algorithm" }])),
		});
		const hits = await freeSearchProvider(fn, { fallback: true }).search("binary search algorithm", 5);
		assert.deepEqual(hits, [{
			title: "二分搜索",
			url: `https://zh.wikipedia.org/wiki/${encodeURIComponent("二分搜索")}`,
			snippet: "来源：中文维基百科 · binary search algorithm",
		}]);
		assert.deepEqual(calls, ["lite.duckduckgo.com", "www.bing.com", "zh.wikipedia.org"]);
	});

	it("reports unavailable when Bing only returns irrelevant rows and later sources are empty", async () => {
		const { fn, calls } = routeFetch({
			"lite.duckduckgo.com": () => new Response("limited", { status: 429 }),
			"www.bing.com": () => new Response(bingRssXml([{ title: "Binary number", link: "https://example.com/binary", description: "binary basics" }])),
			"zh.wikipedia.org": () => new Response(wikiJson([])),
		});
		await assert.rejects(freeSearchProvider(fn, { fallback: true }).search("binary search algorithm", 5), (error: Error) => {
			assert.match(error.message, /DuckDuckGo 搜索暂时不可用（429）/);
			assert.match(error.message, /Bing RSS 返回空结果/);
			assert.match(error.message, /中文维基百科返回空结果/);
			assert.ok(!error.message.includes("Binary number"));
			return true;
		});
		assert.deepEqual(calls, ["lite.duckduckgo.com", "www.bing.com", "zh.wikipedia.org"]);
	});

	it("returns empty only when every source succeeded with no rows", async () => {
		const { fn, calls } = routeFetch({
			"lite.duckduckgo.com": () => new Response("<html><body></body></html>"),
			"www.bing.com": () => new Response(bingRssXml([])),
			"zh.wikipedia.org": () => new Response(wikiJson([])),
		});
		assert.deepEqual(await freeSearchProvider(fn, { fallback: true }).search("q", 5), []);
		assert.deepEqual(calls, ["lite.duckduckgo.com", "www.bing.com", "zh.wikipedia.org"]);
	});

	it("reports an explicit aggregate failure when no source returns rows and at least one failed", async () => {
		const allFailed = routeFetch({
			"lite.duckduckgo.com": () => new Response("limited", { status: 429 }),
			"www.bing.com": () => new Response("down", { status: 503 }),
			"zh.wikipedia.org": () => new Response("down", { status: 500 }),
		});
		await assert.rejects(freeSearchProvider(allFailed.fn, { fallback: true }).search("q", 5), (error: Error) => {
			assert.match(error.message, /免费搜索暂时不可用/);
			assert.match(error.message, /DuckDuckGo 搜索暂时不可用（429）/);
			assert.match(error.message, /Bing RSS 搜索暂时不可用（503）/);
			assert.match(error.message, /中文维基百科搜索暂时不可用（500）/);
			assert.ok(!error.message.includes("limited"));
			return true;
		});

		const partial = routeFetch({
			"lite.duckduckgo.com": () => new Response("limited", { status: 429 }),
			"www.bing.com": () => new Response(bingRssXml([])),
			"zh.wikipedia.org": () => new Response(wikiJson([])),
		});
		await assert.rejects(freeSearchProvider(partial.fn, { fallback: true }).search("q", 5), (error: Error) => {
			assert.match(error.message, /DuckDuckGo 搜索暂时不可用（429）/);
			assert.match(error.message, /Bing RSS 返回空结果/);
			assert.match(error.message, /中文维基百科返回空结果/);
			return true;
		});
	});

	it("can disable fallback by option or LH_SEARCH_FALLBACK, preserving DuckDuckGo failures", async () => {
		assert.equal(searchFallbackEnabled({}), true);
		for (const value of ["1", "on", "true", "keep"]) assert.equal(searchFallbackEnabled({ LH_SEARCH_FALLBACK: value }), true, value);
		for (const value of ["0", "false", "off", "NO", "disabled", " disable "]) {
			assert.equal(searchFallbackEnabled({ LH_SEARCH_FALLBACK: value }), false, value);
		}

		const { fn, calls } = routeFetch({
			"lite.duckduckgo.com": () => new Response("limited", { status: 429 }),
			"www.bing.com": () => new Response(bingRssXml([{ title: "Should not run", link: "https://example.org/x" }])),
		});
		await assert.rejects(freeSearchProvider(fn, { fallback: false }).search("q", 5), /DuckDuckGo 搜索暂时不可用（429）/);
		assert.deepEqual(calls, ["lite.duckduckgo.com"]);

		const empty = routeFetch({ "lite.duckduckgo.com": () => new Response("<html></html>") });
		assert.deepEqual(await freeSearchProvider(empty.fn, { fallback: false }).search("q", 5), []);
		assert.deepEqual(empty.calls, ["lite.duckduckgo.com"]);

		try {
			process.env.LH_SEARCH_FALLBACK = "off";
			await assert.rejects(freeSearchProvider(fn).search("q", 5), /DuckDuckGo 搜索暂时不可用（429）/);
		} finally {
			if (savedFallback === undefined) delete process.env.LH_SEARCH_FALLBACK;
			else process.env.LH_SEARCH_FALLBACK = savedFallback;
		}
	});

	it("respects external abort across the chain and moves on after a per-source timeout", async () => {
		const aborted = new AbortController();
		const never = new Promise<Response>(() => {});
		const { fn, calls } = routeFetch({
			"lite.duckduckgo.com": () => never,
			"www.bing.com": () => new Response(bingRssXml([{ title: "Should not run", link: "https://example.org/x" }])),
		});
		setTimeout(() => aborted.abort(), 10);
		await assert.rejects(freeSearchProvider(fn, { fallback: true, signal: aborted.signal }).search("q", 5), { name: "AbortError" });
		assert.deepEqual(calls, ["lite.duckduckgo.com"]);

		const timedOut = routeFetch({
			"lite.duckduckgo.com": () => never,
			"www.bing.com": () => new Response(bingRssXml([{ title: "Fallback hit", link: "https://example.org/hit", description: "after timeout" }])),
		});
		const hits = await freeSearchProvider(timedOut.fn, { fallback: true, timeoutMs: 10 }).search("q", 5);
		assert.equal(hits[0]?.title, "Fallback hit");
		assert.deepEqual(timedOut.calls, ["lite.duckduckgo.com", "www.bing.com"]);
	});
});

describe("searchProvider wiring (免费引擎仍以 duckduckgo 身份工作)", () => {
	it("searchProvider's free branch uses the fallback chain and keeps the public id", async () => {
		const { fn, calls } = routeFetch({
			"lite.duckduckgo.com": () => new Response("limited", { status: 429 }),
			"www.bing.com": () => new Response(bingRssXml([{ title: "Wired query fallback", link: "https://example.org/wired" }])),
		});
		globalThis.fetch = fn as typeof fetch;
		try {
			const provider = searchProvider();
			assert.equal(provider?.id, "duckduckgo");
			const hits = await provider!.search("wired query", 5);
			assert.deepEqual(hits, [{ title: "Wired query fallback", url: "https://example.org/wired", snippet: "来源：Bing RSS" }]);
			assert.deepEqual(calls, ["lite.duckduckgo.com", "www.bing.com"]);
		} finally {
			globalThis.fetch = realFetch;
		}
	});
});
