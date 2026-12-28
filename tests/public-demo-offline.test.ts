import assert from "node:assert/strict";
import vm from "node:vm";
import { describe, it } from "node:test";
import { DOMParser } from "linkedom";
import {
	PUBLIC_DEMO_OFFLINE_CACHE_PREFIX,
	PUBLIC_DEMO_OFFLINE_COMMIT_PATH,
	PUBLIC_DEMO_OFFLINE_META_CACHE,
	PUBLIC_DEMO_OFFLINE_PAGES,
	PUBLIC_DEMO_OFFLINE_SW_PATH,
	PUBLIC_DEMO_OFFLINE_SW_SCOPE,
	clearDemoOffline,
	demoOfflineStatus,
	isDemoOfflineSupported,
	saveDemoOffline,
} from "../components/huoran/public-demo-offline.ts";
import { PUBLIC_DEMO_SW_SOURCE } from "../components/huoran/public-demo-sw.ts";
import { GET as getServiceWorkerRoute } from "../app/demo/sw.js/route.ts";

const ORIGIN = "https://demo.test";
const COMMIT_URL = `${ORIGIN}${PUBLIC_DEMO_OFFLINE_COMMIT_PATH}`;

interface StoredResponse {
	bytes: Uint8Array;
	status: number;
	headers: Record<string, string>;
}

class FakeCache {
	readonly entries = new Map<string, StoredResponse>();

	private key(input: RequestInfo | URL): string {
		if (typeof input === "string") return input;
		if (input instanceof URL) return input.href;
		return input.url;
	}

	async match(input: RequestInfo | URL): Promise<Response | undefined> {
		const entry = this.entries.get(this.key(input));
		if (!entry) return undefined;
		return new Response(entry.bytes.slice(), {
			status: entry.status,
			headers: entry.headers,
		});
	}

	async put(input: RequestInfo | URL, response: Response): Promise<void> {
		const clone = response.clone();
		const bytes = new Uint8Array(await clone.arrayBuffer());
		const headers: Record<string, string> = {};
		clone.headers.forEach((value, name) => {
			headers[name] = value;
		});
		this.entries.set(this.key(input), { bytes, status: clone.status, headers });
	}
}

class FakeCaches {
	readonly stores = new Map<string, FakeCache>();

	async open(name: string): Promise<FakeCache> {
		let cache = this.stores.get(name);
		if (!cache) {
			cache = new FakeCache();
			this.stores.set(name, cache);
		}
		return cache;
	}

	async has(name: string): Promise<boolean> {
		return this.stores.has(name);
	}

	async delete(name: string): Promise<boolean> {
		return this.stores.delete(name);
	}

	async keys(): Promise<string[]> {
		return Array.from(this.stores.keys());
	}

	async match(input: RequestInfo | URL): Promise<Response | undefined> {
		for (const cache of this.stores.values()) {
			const hit = await cache.match(input);
			if (hit) return hit;
		}
		return undefined;
	}
}

interface FakeRegistration {
	scriptURL?: string;
	scope: string;
	active?: { scriptURL: string };
	installing?: { scriptURL: string };
	waiting?: { scriptURL: string };
	unregister: () => Promise<boolean>;
}

class FakeServiceWorkerContainer {
	readonly registrations: FakeRegistration[] = [];
	readonly registerCalls: Array<{ url: string; options: { scope?: string } | undefined }> = [];

	async register(url: string, options?: { scope?: string }): Promise<FakeRegistration> {
		this.registerCalls.push({ url, options });
		const scriptURL = new URL(url, ORIGIN).href;
		const scope = new URL(options?.scope ?? "/", ORIGIN).href;
		let registration = this.registrations.find(
			(item) => item.scriptURL === scriptURL && item.scope === scope,
		);
		if (!registration) {
			registration = {
				scriptURL,
				scope,
				active: { scriptURL },
				unregister: async () => {
					const index = this.registrations.indexOf(registration!);
					if (index >= 0) this.registrations.splice(index, 1);
					return true;
				},
			};
			this.registrations.push(registration);
		}
		return registration;
	}

	async getRegistrations(): Promise<FakeRegistration[]> {
		return this.registrations.slice();
	}

	async getRegistration(scope?: string): Promise<FakeRegistration | undefined> {
		const target = new URL(scope ?? "/", ORIGIN).href;
		return this.registrations.find((item) => item.scope === target);
	}
}

interface FakeEnvironment {
	caches: FakeCaches;
	swContainer: FakeServiceWorkerContainer;
	fetchCalls: Array<{ url: string; init: RequestInit | undefined }>;
	responses: Map<string, () => Response | Promise<Response>>;
	storage: Map<string, string>;
	restore(): void;
}

function installFakeEnvironment(
	responses: Map<string, () => Response | Promise<Response>> = new Map(),
): FakeEnvironment {
	const fakeCaches = new FakeCaches();
	const swContainer = new FakeServiceWorkerContainer();
	const fetchCalls: Array<{ url: string; init: RequestInit | undefined }> = [];
	const storage = new Map<string, string>();
	const storageObject = {
		getItem: (key: string) => storage.get(key) ?? null,
		setItem: (key: string, value: string) => {
			storage.set(key, value);
		},
		removeItem: (key: string) => {
			storage.delete(key);
		},
	};
	const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		fetchCalls.push({ url, init });
		const factory = responses.get(url);
		if (!factory) throw new TypeError(`unexpected fetch ${url}`);
		return factory();
	};
	const windowObject = {
		location: new URL(`${ORIGIN}/demo`),
		isSecureContext: true,
		localStorage: storageObject,
	};
	const navigatorObject = { serviceWorker: swContainer };
	const globals: Record<string, unknown> = {
		window: windowObject,
		navigator: navigatorObject,
		caches: fakeCaches,
		fetch: fakeFetch,
		DOMParser,
		localStorage: storageObject,
	};
	const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	return {
		caches: fakeCaches,
		swContainer,
		fetchCalls,
		responses,
		storage,
		restore() {
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		},
	};
}

function htmlResponse(markup: string, headers: Record<string, string> = { "Content-Type": "text/html; charset=utf-8" }): Response {
	return new Response(markup, { status: 200, headers });
}

function assetResponse(contentType: string, body = "asset"): Response {
	return new Response(body, { status: 200, headers: { "Content-Type": contentType } });
}

function publicMarkup(pagePath: string): string {
	const more = pagePath.includes("/lab")
		? '<script src="/_next/static/chunks/lab.js?dpl=dpl_test"></script>'
		: "";
	return `<!doctype html><html lang="zh-CN"><head>
<link rel="stylesheet" href="/_next/static/css/app.css?dpl=dpl_test">
<link rel="preload" as="font" type="font/woff2" href="/_next/static/media/latin.woff2?dpl=dpl_test">
<script src="/_next/static/chunks/app.js?dpl=dpl_test"></script>${more}
<script src="https://external.test/evil.js"></script>
<script src="/api/secret.js"></script>
<script src="/demo/downloads"></script>
<script src="/other.js"></script>
</head><body><div data-testid="public-demo-shell">公开示范课</div></body></html>`;
}

const APP_CSS = `
@font-face { font-family: "Noto Sans SC"; src: url("/_next/static/media/noto-sans-sc.woff2") format("woff2"); unicode-range: U+4E00-9FFF; }
@font-face { font-family: "Mystery"; src: url("/_next/static/media/cjk-slice.woff2") format("woff2"); unicode-range: U+4E00-9FFF; }
@font-face { font-family: "Geist"; src: url("/fonts/geist-sans-variable.woff2") format("woff2"); }
@import url("/_next/static/css/extra.css");
body { background-image: url("https://external.test/bg.png"); }
`;

function createPublicResponses(): Map<string, () => Response | Promise<Response>> {
	const responses = new Map<string, () => Response | Promise<Response>>();
	for (const page of PUBLIC_DEMO_OFFLINE_PAGES) {
		responses.set(`${ORIGIN}${page}`, () => htmlResponse(publicMarkup(page)));
	}
	responses.set(`${ORIGIN}/_next/static/css/app.css?dpl=dpl_test`, () =>
		assetResponse("text/css", APP_CSS),
	);
	responses.set(`${ORIGIN}/_next/static/css/extra.css`, () =>
		assetResponse("text/css", `.hero { background: url("/_next/static/media/extra.svg"); }`),
	);
	responses.set(`${ORIGIN}/_next/static/media/extra.svg`, () =>
		assetResponse("image/svg+xml", "<svg></svg>"),
	);
	responses.set(`${ORIGIN}/_next/static/chunks/app.js?dpl=dpl_test`, () =>
		assetResponse("application/javascript", "console.log('app');"),
	);
	responses.set(`${ORIGIN}/_next/static/chunks/lab.js?dpl=dpl_test`, () =>
		assetResponse("application/javascript", "console.log('lab');"),
	);
	responses.set(`${ORIGIN}/_next/static/media/latin.woff2?dpl=dpl_test`, () =>
		assetResponse("font/woff2", "latin-font"),
	);
	responses.set(`${ORIGIN}/fonts/geist-sans-variable.woff2`, () =>
		assetResponse("font/woff2", "geist-font"),
	);
	return responses;
}

function metaCommitEntry(active: string, previous: string | null = null) {
	return new Response(JSON.stringify({ version: 1, active, previous, savedAt: 1 }), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}

function createFakeEvent(target: Record<string, unknown>) {
	let responded: Promise<Response> | undefined;
	const waitUntilPromises: Promise<unknown>[] = [];
	const event = {
		request: target.request,
		respondWith(value: Promise<Response> | Response) {
			responded = Promise.resolve(value);
		},
		waitUntil(value: Promise<unknown>) {
			waitUntilPromises.push(value);
		},
	};
	return {
		event,
		getResponded: () => responded,
		waitUntilPromises,
	};
}

function loadServiceWorker(caches: FakeCaches, fetchImpl: typeof fetch) {
	const listeners = new Map<string, (event: unknown) => void>();
	const selfObject = {
		location: new URL(`${ORIGIN}${PUBLIC_DEMO_OFFLINE_SW_PATH}`),
		skipWaiting: async () => undefined,
		clients: { claim: async () => undefined },
		addEventListener(type: string, listener: (event: unknown) => void) {
			listeners.set(type, listener);
		},
	};
	const context = {
		self: selfObject,
		caches,
		fetch: fetchImpl,
		URL,
		Response,
		Request,
		Headers,
		AbortController,
	};
	vm.runInNewContext(PUBLIC_DEMO_SW_SOURCE, context, { filename: "public-demo-sw.js" });
	return {
		dispatchFetch(request: Request | Record<string, unknown>) {
			const event = createFakeEvent({ request });
			listeners.get("fetch")?.(event.event);
			return event;
		},
	};
}

describe("公开示范课离线 Service Worker 路由与源码", () => {
	it("公开环境返回 JS、no-cache/no-store、scope 允许头与 CSP；私人环境拒绝提供", async () => {
		const saved = new Map<string, string | undefined>();
		for (const key of ["LH_PUBLIC_DEMO", "VERCEL", "VERCEL_ENV"]) {
			saved.set(key, process.env[key]);
			delete process.env[key];
		}
		try {
			const denied = await getServiceWorkerRoute();
			assert.equal(denied.status, 404);
			assert.equal(denied.headers.get("Service-Worker-Allowed"), null);
			assert.equal(denied.headers.get("Cache-Control"), "no-store");
			assert.doesNotMatch(await denied.text(), /addEventListener\("fetch"/);

			process.env.LH_PUBLIC_DEMO = "1";
			const response = await getServiceWorkerRoute();
			assert.equal(response.status, 200);
			assert.match(response.headers.get("Content-Type") ?? "", /^application\/javascript/);
			const cacheControl = response.headers.get("Cache-Control") ?? "";
			assert.match(cacheControl, /no-cache/);
			assert.match(cacheControl, /no-store/);
			assert.equal(response.headers.get("Service-Worker-Allowed"), "/demo");
			assert.match(response.headers.get("Content-Security-Policy") ?? "", /default-src 'self'/);
			assert.match(response.headers.get("Content-Security-Policy") ?? "", /script-src 'self'/);
			const body = await response.text();
			assert.equal(body, PUBLIC_DEMO_SW_SOURCE);
			assert.match(body, /addEventListener\("fetch"/);
		} finally {
			for (const [key, value] of saved) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}
	});

	it("SW 静态源码不包含 eval、外部地址或宽泛缓存写入", () => {
		assert.doesNotMatch(PUBLIC_DEMO_SW_SOURCE, /\beval\s*\(|new\s+Function|import\s*\(/);
		assert.doesNotMatch(PUBLIC_DEMO_SW_SOURCE, /cache\.addAll|cache\.put|caches\.put/);
		assert.doesNotMatch(PUBLIC_DEMO_SW_SOURCE, /https?:\/\//);
		assert.match(PUBLIC_DEMO_SW_SOURCE, /PUBLIC_DEMO_OFFLINE_PAGES|"\/demo\?step=summary"|"\/demo\/lab\?lesson=binary-search"/);
	});
});

describe("公开示范课离线保存浏览器模块", () => {
	it("不支持环境安全返回 false 且保存拒绝", async () => {
		const saved = Object.keys({ window: 0, navigator: 0, caches: 0, fetch: 0, DOMParser: 0 }).map(
			(key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
		);
		for (const key of ["window", "caches", "DOMParser"]) {
			Reflect.deleteProperty(globalThis, key);
		}
		try {
			assert.equal(isDemoOfflineSupported(), false);
			assert.equal(await demoOfflineStatus(), false);
			await assert.rejects(saveDemoOffline(), /不支持/);
			await clearDemoOffline();
		} finally {
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			}
		}
	});

	it("主动保存注册 /demo/sw.js 并只缓存白名单公开页、脚本、样式、本机字体和资源", async () => {
		const env = installFakeEnvironment(createPublicResponses());
		try {
			assert.equal(isDemoOfflineSupported(), true);
			assert.equal(await demoOfflineStatus(), false);
			assert.equal(env.swContainer.registerCalls.length, 0, "检查状态不得注册 SW");

			await Promise.all([saveDemoOffline(), saveDemoOffline()]);
			assert.deepEqual(env.swContainer.registerCalls, [
				{ url: PUBLIC_DEMO_OFFLINE_SW_PATH, options: { scope: PUBLIC_DEMO_OFFLINE_SW_SCOPE } },
			]);
			assert.equal(await demoOfflineStatus(), true);

			const fetchedUrls = env.fetchCalls.map((call) => call.url);
			for (const page of PUBLIC_DEMO_OFFLINE_PAGES) {
				assert.ok(fetchedUrls.includes(`${ORIGIN}${page}`), `应缓存公开页面 ${page}`);
			}
			assert.equal(new Set(fetchedUrls).size, fetchedUrls.length, "资源请求应按 URL 去重");
			assert.ok(fetchedUrls.includes(`${ORIGIN}/_next/static/chunks/app.js?dpl=dpl_test`));
			assert.ok(fetchedUrls.includes(`${ORIGIN}/_next/static/chunks/lab.js?dpl=dpl_test`));
			assert.ok(fetchedUrls.includes(`${ORIGIN}/_next/static/css/app.css?dpl=dpl_test`));
			assert.ok(fetchedUrls.includes(`${ORIGIN}/_next/static/css/extra.css`));
			assert.ok(fetchedUrls.includes(`${ORIGIN}/_next/static/media/extra.svg`));
			assert.ok(fetchedUrls.includes(`${ORIGIN}/_next/static/media/latin.woff2?dpl=dpl_test`));
			assert.ok(fetchedUrls.includes(`${ORIGIN}/fonts/geist-sans-variable.woff2`));

			for (const forbidden of [
				"https://external.test/evil.js",
				"https://external.test/bg.png",
				`${ORIGIN}/api/secret.js`,
				`${ORIGIN}/demo/downloads`,
				`${ORIGIN}/other.js`,
				`${ORIGIN}/_next/static/media/noto-sans-sc.woff2`,
				`${ORIGIN}/_next/static/media/cjk-slice.woff2`,
			]) {
				assert.equal(fetchedUrls.includes(forbidden), false, `不得请求 ${forbidden}`);
			}
			for (const call of env.fetchCalls) {
				assert.equal(call.init?.method, "GET");
				assert.equal(call.init?.redirect, "error");
				assert.equal(call.init?.cache, "no-store");
			}

			const taskCaches = Array.from(env.caches.stores.keys()).filter((name) =>
				name.startsWith(`${PUBLIC_DEMO_OFFLINE_CACHE_PREFIX}task-`),
			);
			assert.equal(taskCaches.length, 1);
			const taskCache = env.caches.stores.get(taskCaches[0]!);
			assert.ok(taskCache?.entries.has(`${ORIGIN}/_next/static/chunks/app.js?dpl=dpl_test`));
			assert.ok(taskCache?.entries.has(`${ORIGIN}/fonts/geist-sans-variable.woff2`));
			assert.equal(taskCache?.entries.has(`${ORIGIN}/_next/static/media/noto-sans-sc.woff2`), false);
			const meta = env.caches.stores.get(PUBLIC_DEMO_OFFLINE_META_CACHE);
			const metaResponse = await meta?.match(COMMIT_URL);
			const commit = await metaResponse?.json();
			assert.equal(commit.version, 1);
			assert.equal(commit.active, taskCaches[0]);
			assert.equal(commit.previous, null);
		} finally {
			env.restore();
		}
	});

	it("途中失败不改动旧快照并清理本次任务缓存", async () => {
		const env = installFakeEnvironment(createPublicResponses());
		try {
			await saveDemoOffline();
			const meta = env.caches.stores.get(PUBLIC_DEMO_OFFLINE_META_CACHE);
			const before = await (await meta!.match(COMMIT_URL))!.json();
			const cachesBefore = (await env.caches.keys()).sort();

			// 已有快照完好；新一次保存中资源返回错误类型后整体失败。
			env.responses.set(`${ORIGIN}/_next/static/chunks/app.js?dpl=dpl_test`, () =>
				assetResponse("text/html", "<html>not js</html>"),
			);
			await assert.rejects(saveDemoOffline(), /响应类型不符/);
			assert.equal(await demoOfflineStatus(), true);
			const after = await (await meta!.match(COMMIT_URL))!.json();
			assert.deepEqual(after, before);
			assert.deepEqual((await env.caches.keys()).sort(), cachesBefore);
		} finally {
			env.restore();
		}
	});

	it("拒绝缺少公开壳、重定向和超限响应，并清理失败任务", async () => {
		const cases: Array<{
			name: string;
			patch: (responses: Map<string, () => Response | Promise<Response>>) => void;
			expected: RegExp;
		}> = [
			{
				name: "缺少公开壳",
				patch: (responses) => {
					responses.set(`${ORIGIN}/demo`, () => htmlResponse("<html><body>private</body></html>"));
				},
				expected: /缺少公开壳/,
			},
			{
				name: "重定向响应",
				patch: (responses) => {
					responses.set(`${ORIGIN}/demo`, () => {
						const response = htmlResponse(publicMarkup("/demo"));
						Object.defineProperty(response, "redirected", { value: true });
						return response;
					});
				},
				expected: /拒绝重定向/,
			},
			{
				name: "响应类型错误",
				patch: (responses) => {
					responses.set(`${ORIGIN}/demo`, () => assetResponse("application/json", "{}"));
				},
				expected: /响应类型不符/,
			},
			{
				name: "声明体积超限",
				patch: (responses) => {
					responses.set(`${ORIGIN}/_next/static/chunks/app.js?dpl=dpl_test`, () =>
						new Response("x", {
							status: 200,
							headers: { "Content-Type": "application/javascript", "Content-Length": "999999999" },
						}),
					);
				},
				expected: /超出大小限制/,
			},
		];
		for (const testCase of cases) {
			const env = installFakeEnvironment(createPublicResponses());
			try {
				if (testCase.name === "声明体积超限") {
					// 先建立旧快照，再验证失败保存不破坏它。
					await saveDemoOffline();
				}
				testCase.patch(env.responses);
				await assert.rejects(saveDemoOffline(), testCase.expected, testCase.name);
				const taskCaches = Array.from(env.caches.stores.keys()).filter((name) =>
					name.startsWith(`${PUBLIC_DEMO_OFFLINE_CACHE_PREFIX}task-`),
				);
				assert.equal(taskCaches.length, testCase.name === "声明体积超限" ? 1 : 0, testCase.name);
				if (testCase.name !== "声明体积超限") {
					assert.equal(await demoOfflineStatus(), false);
				}
			} finally {
				env.restore();
			}
		}
	});

	it("多次保存切换新版并保留上一版，清理更旧任务缓存", async () => {
		const env = installFakeEnvironment(createPublicResponses());
		try {
			await saveDemoOffline();
			const meta = env.caches.stores.get(PUBLIC_DEMO_OFFLINE_META_CACHE);
			const first = await (await meta!.match(COMMIT_URL))!.json();
			await saveDemoOffline();
			const second = await (await meta!.match(COMMIT_URL))!.json();
			assert.notEqual(second.active, first.active);
			assert.equal(second.previous, first.active);
			assert.equal(env.caches.stores.has(first.active), true, "上一版在上一保留周期内可用");

			await saveDemoOffline();
			const third = await (await meta!.match(COMMIT_URL))!.json();
			assert.equal(third.previous, second.active);
			assert.equal(env.caches.stores.has(second.active), true);
			assert.equal(env.caches.stores.has(first.active), false, "更旧版本应被清理");
			assert.equal(env.caches.stores.has(third.active), true);
		} finally {
			env.restore();
		}
	});

	it("清除只注销 /demo 本应用 SW 与自有缓存，保留练习记录、其他 SW 和缓存", async () => {
		const env = installFakeEnvironment(createPublicResponses());
		try {
			env.storage.set("huoran:public-demo-progress", '{"step":"practice"}');
			const otherCache = await env.caches.open("unrelated-app-cache");
			await otherCache.put(`${ORIGIN}/unrelated`, new Response("keep"));
			let otherUnregistered = false;
			const otherRegistration: FakeRegistration = {
				scriptURL: `${ORIGIN}/sw.js`,
				scope: `${ORIGIN}/`,
				active: { scriptURL: `${ORIGIN}/sw.js` },
				unregister: async () => {
					otherUnregistered = true;
					return true;
				},
			};
			env.swContainer.registrations.push(otherRegistration);

			await saveDemoOffline();
			assert.equal(env.swContainer.registrations.length, 2);
			await clearDemoOffline();

			assert.equal(otherUnregistered, false);
			assert.equal(env.swContainer.registrations.includes(otherRegistration), true);
			assert.equal(
				env.swContainer.registrations.some((item) => item.scriptURL === `${ORIGIN}${PUBLIC_DEMO_OFFLINE_SW_PATH}`),
				false,
			);
			assert.equal(await env.caches.has("unrelated-app-cache"), true);
			const ownCaches = (await env.caches.keys()).filter((name) =>
				name.startsWith(PUBLIC_DEMO_OFFLINE_CACHE_PREFIX),
			);
			assert.deepEqual(ownCaches, []);
			assert.equal(await demoOfflineStatus(), false);
			assert.equal(env.storage.get("huoran:public-demo-progress"), '{"step":"practice"}');
			assert.equal(env.swContainer.registerCalls.length, 1, "清除不得重新注册 SW");
		} finally {
			env.restore();
		}
	});
});

describe("公开示范课 SW 网络优先与回退边界", () => {
	it("网络成功或 HTTP 错误时优先返回网络响应，只有 fetch 失败才回退已提交快照", async () => {
		const env = installFakeEnvironment();
		try {
			const taskCacheName = `${PUBLIC_DEMO_OFFLINE_CACHE_PREFIX}task-active`;
			const taskCache = await env.caches.open(taskCacheName);
			await taskCache.put(
				`${ORIGIN}/demo?step=practice`,
				htmlResponse("<html><body>cached page</body></html>"),
			);
			const previousName = `${PUBLIC_DEMO_OFFLINE_CACHE_PREFIX}task-previous`;
			const previous = await env.caches.open(previousName);
			await previous.put(
				`${ORIGIN}/_next/static/chunks/old.js?dpl=dpl_old`,
				assetResponse("application/javascript", "old chunk"),
			);
			const meta = await env.caches.open(PUBLIC_DEMO_OFFLINE_META_CACHE);
			await meta.put(COMMIT_URL, metaCommitEntry(taskCacheName, previousName));

			let networkMode: "ok" | "http-error" | "offline" = "ok";
			const fetched: string[] = [];
			const fetchImpl = (async (input: RequestInfo | URL) => {
				const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
				fetched.push(url);
				if (networkMode === "offline") throw new TypeError("offline");
				if (networkMode === "http-error") {
					return new Response("server error", { status: 503, headers: { "Content-Type": "text/plain" } });
				}
				return new Response("network page", { status: 200, headers: { "Content-Type": "text/html" } });
			}) as typeof fetch;
			const sw = loadServiceWorker(env.caches, fetchImpl);

			const networkEvent = sw.dispatchFetch(new Request(`${ORIGIN}/demo?step=practice`));
			const networkResponse = await networkEvent.getResponded();
			assert.equal(await networkResponse?.text(), "network page");
			assert.deepEqual(fetched, [`${ORIGIN}/demo?step=practice`]);

			networkMode = "http-error";
			const errorEvent = sw.dispatchFetch(new Request(`${ORIGIN}/demo?step=practice`));
			const errorResponse = await errorEvent.getResponded();
			assert.equal(errorResponse?.status, 503);
			assert.equal(await errorResponse?.text(), "server error");

			networkMode = "offline";
			const offlineEvent = sw.dispatchFetch(new Request(`${ORIGIN}/demo?step=practice`));
			const offlineResponse = await offlineEvent.getResponded();
			assert.equal(await offlineResponse?.text(), "<html><body>cached page</body></html>");

			const oldAssetEvent = sw.dispatchFetch(
				new Request(`${ORIGIN}/_next/static/chunks/old.js?dpl=dpl_old`),
			);
			const oldAssetResponse = await oldAssetEvent.getResponded();
			assert.equal(await oldAssetResponse?.text(), "old chunk");

			const missingAssetEvent = sw.dispatchFetch(
				new Request(`${ORIGIN}/_next/static/chunks/missing.js?dpl=dpl_missing`),
			);
			await assert.rejects(missingAssetEvent.getResponded()!, /offline/);
		} finally {
			env.restore();
		}
	});

	it("只拦截白名单 GET 资源，不拦截 POST、RSC、未知查询串、私有页、API、下载页与外部地址", async () => {
		const env = installFakeEnvironment();
		try {
			const taskCacheName = `${PUBLIC_DEMO_OFFLINE_CACHE_PREFIX}task-active`;
			const taskCache = await env.caches.open(taskCacheName);
			await taskCache.put(`${ORIGIN}/demo`, htmlResponse("<html>cached</html>"));
			await taskCache.put(
				`${ORIGIN}/_next/static/chunks/app.js?dpl=dpl_test`,
				assetResponse("application/javascript", "cached js"),
			);
			const meta = await env.caches.open(PUBLIC_DEMO_OFFLINE_META_CACHE);
			await meta.put(COMMIT_URL, metaCommitEntry(taskCacheName));
			const fetchImpl = (async () => {
				throw new TypeError("offline");
			}) as typeof fetch;
			const sw = loadServiceWorker(env.caches, fetchImpl);

			const bypassed: Request[] = [
				new Request(`${ORIGIN}/demo`, { method: "POST" }),
				new Request(`${ORIGIN}/demo`, { headers: { RSC: "1" } }),
				new Request(`${ORIGIN}/demo`, { headers: { "Next-Router-State-Tree": "fixture" } }),
				new Request(`${ORIGIN}/demo?step=unknown`),
				new Request(`${ORIGIN}/demo?step=practice&extra=1`),
				new Request(`${ORIGIN}/demo?step=practice&_rsc=abc`),
				new Request(`${ORIGIN}/demo/downloads`),
				new Request(`${ORIGIN}/api/settings`),
				new Request(`${ORIGIN}/settings`),
				new Request(`${ORIGIN}/_next/static/chunks/app.js?foo=bar`),
				new Request(`${ORIGIN}/_next/static/chunks/app.js?dpl=dpl_test&foo=1`),
				new Request("https://external.test/_next/static/chunks/app.js"),
			];
			const sameOriginAllowedRequest = new Request(`${ORIGIN}/_next/static/chunks/allowed.js`);
			const allowedEvent = sw.dispatchFetch(sameOriginAllowedRequest);
			assert.ok(allowedEvent.getResponded(), "合法静态资源应由 SW 接管");
			await assert.rejects(allowedEvent.getResponded()!, /offline/);

			for (const request of bypassed) {
				const event = sw.dispatchFetch(request);
				assert.equal(event.getResponded(), undefined, `不应拦截 ${String((request as Request).url ?? "")}`);
			}

			const allowedAsset = sw.dispatchFetch(
				new Request(`${ORIGIN}/_next/static/chunks/app.js?dpl=dpl_test`),
			);
			const cachedAsset = await allowedAsset.getResponded();
			assert.equal(await cachedAsset?.text(), "cached js");

			const allowedPage = sw.dispatchFetch(new Request(`${ORIGIN}/demo`));
			const cachedPage = await allowedPage.getResponded();
			assert.equal(await cachedPage?.text(), "<html>cached</html>");
		} finally {
			env.restore();
		}
	});
});
