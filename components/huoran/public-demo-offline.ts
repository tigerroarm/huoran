/**
 * 公开示范课离线保存浏览器模块（不依赖任何 UI/框架模块）。
 *
 * 关键约束：
 * - 仅在用户主动保存时注册 `/demo/sw.js`（scope `/demo`）；不注册个人版。
 * - 只抓取公开示范页白名单与同源构建静态资源白名单；拒绝重定向、非预期响应类型、
 *   缺少公开壳 DOM 的 HTML，以及未知查询串、外部地址、API、下载页、RSC 和 POST。
 * - 每次保存写入独立任务缓存，全部资源成功后才原子更新提交标识；失败只清理本次任务缓存，
 *   不破坏已提交的旧版本。
 * - SW 只做网络优先，网络请求失败时才回退到已提交快照；绝不在 fetch 中写入缓存。
 */

export const PUBLIC_DEMO_OFFLINE_SW_PATH = "/demo/sw.js";
export const PUBLIC_DEMO_OFFLINE_SW_SCOPE = "/demo";

export const PUBLIC_DEMO_OFFLINE_CACHE_PREFIX = "huoran-public-demo-offline-";
export const PUBLIC_DEMO_OFFLINE_META_CACHE = `${PUBLIC_DEMO_OFFLINE_CACHE_PREFIX}meta`;
export const PUBLIC_DEMO_OFFLINE_TASK_CACHE_PREFIX = `${PUBLIC_DEMO_OFFLINE_CACHE_PREFIX}task-`;
export const PUBLIC_DEMO_OFFLINE_COMMIT_PATH = "/__huoran_public_demo_offline__/commit";

/** 公开示范课真实页面白名单（含受支持查询串的精确形式）。 */
export const PUBLIC_DEMO_OFFLINE_PAGES = [
	"/demo",
	"/demo?step=predict",
	"/demo?step=explore",
	"/demo?step=practice",
	"/demo?step=summary",
	"/demo/lab",
	"/demo/lab?lesson=ohms-law",
	"/demo/lab?lesson=binary-search",
] as const;

/** 只允许 Next 构建产物与 public/fonts 下的同源静态文件。 */
export const PUBLIC_DEMO_OFFLINE_STATIC_PREFIXES = ["/_next/static/", "/fonts/"] as const;
export const PUBLIC_DEMO_OFFLINE_ASSET_EXTENSIONS = [
	"js",
	"mjs",
	"css",
	"woff2",
	"woff",
	"ttf",
	"otf",
	"png",
	"jpg",
	"jpeg",
	"webp",
	"svg",
] as const;

const MAX_PAGE_BYTES = 3 * 1024 * 1024;
const MAX_ASSET_BYTES = 12 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_ASSET_COUNT = 160;
const FETCH_CONCURRENCY = 4;
const OPERATION_LOCK_NAME = "huoran-public-demo-offline-operation";
const PUBLIC_SHELL_SELECTOR = '[data-testid="public-demo-shell"]';

type ResourceKind = "document" | "script" | "style" | "font" | "image";

interface OfflineCommit {
	version: 1;
	active: string;
	previous: string | null;
	savedAt: number;
}

const ALLOWED_CONTENT_TYPES: Record<ResourceKind, readonly string[]> = {
	document: ["text/html"],
	script: [
		"text/javascript",
		"application/javascript",
		"application/x-javascript",
		"text/ecmascript",
		"application/ecmascript",
	],
	style: ["text/css"],
	font: [
		"font/woff2",
		"font/woff",
		"font/ttf",
		"font/otf",
		"application/font-woff",
		"application/font-woff2",
		"application/x-font-woff",
		"application/x-font-ttf",
		"application/x-font-opentype",
	],
	image: ["image/png", "image/jpeg", "image/webp", "image/svg+xml", "image/x-icon", "image/vnd.microsoft.icon"],
};

const FONT_EXTENSIONS = new Set(["woff2", "woff", "ttf", "otf"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "svg"]);

let saveInFlight: Promise<void> | null = null;
let localOperationChain: Promise<void> = Promise.resolve();

function extensionOf(pathname: string): string {
	const slash = pathname.lastIndexOf("/");
	const name = slash >= 0 ? pathname.slice(slash + 1) : pathname;
	const dot = name.lastIndexOf(".");
	return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function assetKindForUrl(url: URL): ResourceKind | null {
	const ext = extensionOf(url.pathname);
	if (!ext) return null;
	if (ext === "js" || ext === "mjs") return "script";
	if (ext === "css") return "style";
	if (FONT_EXTENSIONS.has(ext)) return "font";
	if (IMAGE_EXTENSIONS.has(ext)) return "image";
	return null;
}

function hasAllowedDeploymentQuery(url: URL): boolean {
	if (url.search === "") return true;
	if (!url.search.startsWith("?dpl=")) return false;
	const value = url.search.slice("?dpl=".length);
	return value.length > 0 && value.length <= 256 && /^[A-Za-z0-9._-]+$/.test(value);
}

function isAllowedSameOriginAsset(url: URL, origin: string): boolean {
	if (url.origin !== origin || url.username || url.password || url.hash) return false;
	if (!hasAllowedDeploymentQuery(url)) return false;
	let rest: string | null = null;
	for (const prefix of PUBLIC_DEMO_OFFLINE_STATIC_PREFIXES) {
		if (url.pathname.startsWith(prefix)) {
			rest = url.pathname.slice(prefix.length);
			break;
		}
	}
	if (!rest || !/^[A-Za-z0-9._/-]+$/.test(rest)) return false;
	const segments = rest.split("/");
	if (segments.some((segment) => !segment || segment === "." || segment === "..")) return false;
	return assetKindForUrl(url) !== null;
}

function resolveAllowedAsset(raw: string | null | undefined, base: string, origin: string): URL | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	if (
		!trimmed ||
		trimmed.startsWith("#") ||
		trimmed.startsWith("data:") ||
		trimmed.startsWith("blob:") ||
		trimmed.startsWith("javascript:")
	) {
		return null;
	}
	let url: URL;
	try {
		url = new URL(trimmed, base);
	} catch {
		return null;
	}
	return isAllowedSameOriginAsset(url, origin) ? url : null;
}

function extractCssUrlValues(css: string): string[] {
	const values: string[] = [];
	const re = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/gi;
	let match: RegExpExecArray | null;
	while ((match = re.exec(css))) {
		const raw = match[1] ?? match[2] ?? match[3];
		if (raw) values.push(raw);
	}
	return values;
}

function unicodeRangeTouchesCjk(value: string): boolean {
	const re = /u\+([0-9a-f]{1,6})(?:-([0-9a-f]{1,6}))?/gi;
	let match: RegExpExecArray | null;
	while ((match = re.exec(value))) {
		const start = Number.parseInt(match[1] ?? "", 16);
		const end = match[2] ? Number.parseInt(match[2], 16) : start;
		if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
		if (start <= 0x9fff && end >= 0x2e80) return true;
		if (start <= 0x3ffff && end >= 0x20000) return true;
	}
	return false;
}

function isShardedCjkFontFace(block: string): boolean {
	const familyMatch = /font-family\s*:\s*([^;]+)/i.exec(block);
	const family = (familyMatch?.[1] ?? "")
		.toLowerCase()
		.replace(/['"_]+/g, " ")
		.trim();
	if (/noto\s*(sans|serif)\s*(sc|cjk)|source\s*han|pingfang|hiragino|yahei|songti|simsun|heiti/.test(family)) {
		return true;
	}
	const rangeMatch = /unicode-range\s*:\s*([^;]+)/i.exec(block);
	return rangeMatch ? unicodeRangeTouchesCjk(rangeMatch[1] ?? "") : false;
}

function collectCssAssetUrls(
	css: string,
	cssUrl: string,
	origin: string,
	out: Set<string>,
): void {
	const skipped = new Set<string>();
	const fontFaceRe = /@font-face\s*\{([^}]*)\}/gi;
	let match: RegExpExecArray | null;
	while ((match = fontFaceRe.exec(css))) {
		const block = match[1] ?? "";
		if (!isShardedCjkFontFace(block)) continue;
		for (const raw of extractCssUrlValues(block)) {
			const url = resolveAllowedAsset(raw, cssUrl, origin);
			if (url) skipped.add(url.href);
		}
	}
	for (const raw of extractCssUrlValues(css)) {
		const url = resolveAllowedAsset(raw, cssUrl, origin);
		if (url && !skipped.has(url.href)) out.add(url.href);
	}
}

function extractHtmlAssetUrls(doc: Document, pageUrl: URL, origin: string): string[] {
	const urls = new Set<string>();
	for (const script of Array.from(doc.querySelectorAll("script[src]"))) {
		const url = resolveAllowedAsset(script.getAttribute("src"), pageUrl.href, origin);
		if (url) urls.add(url.href);
	}
	for (const link of Array.from(doc.querySelectorAll("link[href]"))) {
		const relTokens = (link.getAttribute("rel") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
		if (!relTokens.some((token) => token === "stylesheet" || token === "preload" || token === "modulepreload")) {
			continue;
		}
		const url = resolveAllowedAsset(link.getAttribute("href"), pageUrl.href, origin);
		if (url) urls.add(url.href);
	}
	for (const style of Array.from(doc.querySelectorAll("style"))) {
		collectCssAssetUrls(style.textContent ?? "", pageUrl.href, origin, urls);
	}
	return Array.from(urls);
}

function parsePublicHtml(bytes: Uint8Array, pageUrl: URL): Document {
	if (typeof DOMParser === "undefined") {
		throw new Error("当前离线保存环境缺少 HTML 解析能力。");
	}
	const html = new TextDecoder("utf-8").decode(bytes);
	const doc = new DOMParser().parseFromString(html, "text/html");
	if (!doc || typeof doc.querySelector !== "function" || !doc.querySelector(PUBLIC_SHELL_SELECTOR)) {
		throw new Error(`公开示范页校验失败：${pageUrl.pathname}${pageUrl.search} 缺少公开壳。`);
	}
	return doc;
}

function describeUrl(url: URL): string {
	return `${url.pathname}${url.search}`;
}

function validateResponse(response: Response, url: URL, kind: ResourceKind): string {
	if (!response || response.status !== 200 || response.ok === false) {
		throw new Error(`离线保存失败：${describeUrl(url)} 返回 HTTP ${response?.status ?? "未知"}。`);
	}
	if (response.redirected) {
		throw new Error(`离线保存拒绝重定向：${describeUrl(url)}。`);
	}
	const type = response.type;
	if (type === "opaque" || type === "opaqueredirect" || type === "error") {
		throw new Error(`离线保存拒绝非透明响应：${describeUrl(url)}。`);
	}
	if (response.url) {
		let finalUrl: URL;
		try {
			finalUrl = new URL(response.url);
		} catch {
			throw new Error(`离线保存响应地址无效：${describeUrl(url)}。`);
		}
		if (finalUrl.href !== url.href) {
			throw new Error(`离线保存拒绝响应地址变化：${describeUrl(url)}。`);
		}
	}
	const contentType = response.headers.get("content-type") ?? "";
	const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
	if (!ALLOWED_CONTENT_TYPES[kind].includes(mediaType)) {
		throw new Error(`离线保存响应类型不符：${describeUrl(url)}（${mediaType || "缺少类型"}）。`);
	}
	return contentType;
}

async function readLimitedBytes(response: Response, url: URL, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
	const declaredLength = response.headers.get("content-length");
	if (declaredLength !== null) {
		const parsed = Number(declaredLength);
		if (Number.isFinite(parsed) && parsed > maxBytes) {
			throw new Error(`离线保存资源超出大小限制：${describeUrl(url)}。`);
		}
	}
	if (response.body && typeof response.body.getReader === "function") {
		const reader = response.body.getReader();
		const chunks: Uint8Array[] = [];
		let total = 0;
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				if (!value) continue;
				total += value.byteLength;
				if (total > maxBytes) {
					try {
						await reader.cancel();
					} catch {
						// 超限时取消失败不影响拒绝结果。
					}
					throw new Error(`离线保存资源超出大小限制：${describeUrl(url)}。`);
				}
				chunks.push(value);
			}
		} finally {
			try {
				reader.releaseLock?.();
			} catch {
				// 释放锁失败不掩盖原始错误。
			}
		}
		const bytes = new Uint8Array(total);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return bytes;
	}
	const buffer = await response.arrayBuffer();
	if (buffer.byteLength > maxBytes) {
		throw new Error(`离线保存资源超出大小限制：${describeUrl(url)}。`);
	}
	return new Uint8Array(buffer);
}

async function fetchVerified(
	url: URL,
	kind: ResourceKind,
	maxBytes: number,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; contentType: string }> {
	let response: Response;
	try {
		response = await fetch(url.href, {
			method: "GET",
			credentials: "same-origin",
			redirect: "error",
			cache: "no-store",
		});
	} catch {
		throw new Error(`离线保存失败：无法下载 ${describeUrl(url)}。`);
	}
	const contentType = validateResponse(response, url, kind);
	const bytes = await readLimitedBytes(response, url, maxBytes);
	return { bytes, contentType };
}

function buildCachedResponse(bytes: Uint8Array<ArrayBuffer>, contentType: string): Response {
	return new Response(bytes, {
		status: 200,
		statusText: "OK",
		headers: { "Content-Type": contentType },
	});
}

function createTaskId(): string {
	const cryptoObj = globalThis.crypto;
	if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
		return cryptoObj.randomUUID();
	}
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function currentOrigin(): string | null {
	const loc =
		typeof window !== "undefined"
			? window.location
			: typeof location !== "undefined"
				? location
				: null;
	return loc && typeof loc.origin === "string" && loc.origin !== "null" ? loc.origin : null;
}

function commitKey(origin: string): string {
	return `${origin}${PUBLIC_DEMO_OFFLINE_COMMIT_PATH}`;
}

async function readCommit(origin: string): Promise<OfflineCommit | null> {
	if (typeof caches === "undefined" || typeof caches.has !== "function") return null;
	if (!(await caches.has(PUBLIC_DEMO_OFFLINE_META_CACHE))) return null;
	const meta = await caches.open(PUBLIC_DEMO_OFFLINE_META_CACHE);
	const key = commitKey(origin);
	const response = await meta.match(key);
	if (!response) return null;
	try {
		const raw = (await response.json()) as Partial<OfflineCommit> | null;
		if (!raw || raw.version !== 1 || typeof raw.active !== "string") return null;
		if (!raw.active.startsWith(PUBLIC_DEMO_OFFLINE_TASK_CACHE_PREFIX)) return null;
		const previous =
			typeof raw.previous === "string" &&
			raw.previous !== raw.active &&
			raw.previous.startsWith(PUBLIC_DEMO_OFFLINE_TASK_CACHE_PREFIX)
				? raw.previous
				: null;
		return {
			version: 1,
			active: raw.active,
			previous,
			savedAt: typeof raw.savedAt === "number" ? raw.savedAt : 0,
		};
	} catch {
		return null;
	}
}

async function mapWithConcurrency<T>(
	items: readonly T[],
	limit: number,
	worker: (item: T) => Promise<void>,
): Promise<void> {
	let nextIndex = 0;
	let hasError = false;
	let firstError: unknown;
	const run = async () => {
		while (!hasError) {
			const index = nextIndex;
			nextIndex += 1;
			if (index >= items.length) return;
			try {
				await worker(items[index] as T);
			} catch (error) {
				if (!hasError) {
					hasError = true;
					firstError = error;
				}
				return;
			}
		}
	};
	const workerCount = Math.min(Math.max(1, limit), items.length);
	if (workerCount > 0) {
		await Promise.all(Array.from({ length: workerCount }, () => run()));
	}
	if (hasError) throw firstError;
}

function registrationScriptUrls(registration: ServiceWorkerRegistration): string[] {
	const candidate = registration as ServiceWorkerRegistration & { scriptURL?: unknown };
	const values = [
		registration.active?.scriptURL,
		registration.installing?.scriptURL,
		registration.waiting?.scriptURL,
		typeof candidate.scriptURL === "string" ? candidate.scriptURL : undefined,
	];
	return values.filter((value): value is string => typeof value === "string" && value.length > 0);
}

function isOwnRegistration(registration: ServiceWorkerRegistration, origin: string | null): boolean {
	const urls = registrationScriptUrls(registration);
	if (urls.length > 0) {
		return urls.some((raw) => {
			try {
				const url = new URL(raw);
				return (
					url.pathname === PUBLIC_DEMO_OFFLINE_SW_PATH &&
					(origin === null || url.origin === origin)
				);
			} catch {
				return false;
			}
		});
	}
	// 少数环境/测试注册对象不暴露 worker scriptURL，仅在缺少脚本信息时按精确 scope 识别，
	// 避免误注销其他作用域的 Service Worker。
	if (origin && typeof registration.scope === "string") {
		try {
			const scope = new URL(registration.scope);
			return (
				scope.origin === origin &&
				(scope.pathname === PUBLIC_DEMO_OFFLINE_SW_SCOPE ||
					scope.pathname === `${PUBLIC_DEMO_OFFLINE_SW_SCOPE}/`)
			);
		} catch {
			return false;
		}
	}
	return false;
}

async function listOwnRegistrations(
	origin: string | null,
): Promise<ServiceWorkerRegistration[] | null> {
	if (typeof navigator === "undefined" || !navigator.serviceWorker) return null;
	const container = navigator.serviceWorker;
	try {
		if (typeof container.getRegistrations === "function") {
			const regs = await container.getRegistrations();
			return regs.filter((registration) => isOwnRegistration(registration, origin));
		}
		if (typeof container.getRegistration === "function") {
			const registration = await container.getRegistration(PUBLIC_DEMO_OFFLINE_SW_SCOPE);
			return registration && isOwnRegistration(registration, origin) ? [registration] : [];
		}
	} catch {
		// 浏览器拒绝列举时只能视为无法核验，不把已保存内容误判为可用 SW。
		return null;
	}
	return null;
}

function withOperationLock<T>(task: () => Promise<T>): Promise<T> {
	const locks =
		typeof navigator !== "undefined"
			? (navigator as Navigator & { locks?: LockManager }).locks
			: undefined;
	if (locks && typeof locks.request === "function") {
		return locks.request(OPERATION_LOCK_NAME, { mode: "exclusive" }, () => task()) as Promise<T>;
	}
	const run = localOperationChain.then(task, task);
	localOperationChain = run.then(
		() => undefined,
		() => undefined,
	);
	return run;
}

async function cleanupStaleTaskCaches(keep: readonly string[]): Promise<void> {
	const keepSet = new Set(keep.filter((name) => name.startsWith(PUBLIC_DEMO_OFFLINE_TASK_CACHE_PREFIX)));
	try {
		const names = await caches.keys();
		await Promise.all(
			names
				.filter((name) => name.startsWith(PUBLIC_DEMO_OFFLINE_TASK_CACHE_PREFIX) && !keepSet.has(name))
				.map((name) => Promise.resolve(caches.delete(name)).catch(() => false)),
		);
	} catch {
		// 清理失败不影响已提交快照的可用性。
	}
}

async function performSave(): Promise<void> {
	const origin = currentOrigin();
	if (!origin) throw new Error("当前页面地址无效，无法保存离线示范课。");
	if (typeof navigator === "undefined" || !navigator.serviceWorker?.register) {
		throw new Error("当前浏览器不支持 Service Worker。");
	}
	await navigator.serviceWorker.register(PUBLIC_DEMO_OFFLINE_SW_PATH, {
		scope: PUBLIC_DEMO_OFFLINE_SW_SCOPE,
	});

	const existingCommit = await readCommit(origin);
	await cleanupStaleTaskCaches(
		[existingCommit?.active, existingCommit?.previous].filter((name): name is string => Boolean(name)),
	);

	const cacheName = `${PUBLIC_DEMO_OFFLINE_TASK_CACHE_PREFIX}${createTaskId()}`;
	const cache = await caches.open(cacheName);
	let committed = false;
	try {
		const assetKinds = new Map<string, ResourceKind>();
		const pendingAssets: string[] = [];
		let totalBytes = 0;

		const addAsset = (href: string) => {
			let url: URL;
			try {
				url = new URL(href);
			} catch {
				return;
			}
			if (!isAllowedSameOriginAsset(url, origin)) return;
			const kind = assetKindForUrl(url);
			if (!kind || assetKinds.has(url.href)) return;
			if (assetKinds.size >= MAX_ASSET_COUNT) {
				throw new Error("离线保存资源数量超出限制。");
			}
			assetKinds.set(url.href, kind);
			pendingAssets.push(url.href);
		};

		await mapWithConcurrency(
			PUBLIC_DEMO_OFFLINE_PAGES.map((pagePath) => new URL(pagePath, origin)),
			FETCH_CONCURRENCY,
			async (pageUrl) => {
				const { bytes, contentType } = await fetchVerified(pageUrl, "document", MAX_PAGE_BYTES);
				totalBytes += bytes.byteLength;
				if (totalBytes > MAX_TOTAL_BYTES) {
					throw new Error("离线保存内容总大小超出限制。");
				}
				const doc = parsePublicHtml(bytes, pageUrl);
				for (const href of extractHtmlAssetUrls(doc, pageUrl, origin)) addAsset(href);
				await cache.put(pageUrl.href, buildCachedResponse(bytes, contentType));
			},
		);

		while (pendingAssets.length > 0) {
			const batch = pendingAssets.splice(0, pendingAssets.length);
			await mapWithConcurrency(batch, FETCH_CONCURRENCY, async (href) => {
				const url = new URL(href);
				const kind = assetKinds.get(href) ?? assetKindForUrl(url);
				if (!kind) return;
				const { bytes, contentType } = await fetchVerified(url, kind, MAX_ASSET_BYTES);
				totalBytes += bytes.byteLength;
				if (totalBytes > MAX_TOTAL_BYTES) {
					throw new Error("离线保存内容总大小超出限制。");
				}
				await cache.put(href, buildCachedResponse(bytes, contentType));
				if (kind === "style") {
					const css = new TextDecoder("utf-8").decode(bytes);
					const discovered = new Set<string>();
					collectCssAssetUrls(css, href, origin, discovered);
					for (const asset of discovered) addAsset(asset);
				}
			});
		}

		const previousCommit = await readCommit(origin);
		const previous = previousCommit?.active ?? null;
		const meta = await caches.open(PUBLIC_DEMO_OFFLINE_META_CACHE);
		const commit: OfflineCommit = {
			version: 1,
			active: cacheName,
			previous,
			savedAt: Date.now(),
		};
		await meta.put(
			commitKey(origin),
			new Response(JSON.stringify(commit), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		);
		committed = true;
		await cleanupStaleTaskCaches([cacheName, previous].filter((name): name is string => Boolean(name)));
	} catch (error) {
		if (!committed) {
			try {
				await caches.delete(cacheName);
			} catch {
				// 清理本次失败任务缓存失败不掩盖原始错误。
			}
		}
		throw error;
	}
}

async function performClear(): Promise<void> {
	const origin = currentOrigin();
	const unregister = (async () => {
		const regs = await listOwnRegistrations(origin);
		if (!regs) return;
		await Promise.all(
			regs.map((registration) =>
				Promise.resolve(registration.unregister()).catch(() => false),
			),
		);
	})();
	const clearCaches = (async () => {
		if (typeof caches === "undefined" || typeof caches.keys !== "function") return;
		try {
			const names = await caches.keys();
			await Promise.all(
				names
					.filter((name) => name.startsWith(PUBLIC_DEMO_OFFLINE_CACHE_PREFIX))
					.map((name) => Promise.resolve(caches.delete(name)).catch(() => false)),
			);
		} catch {
			// 单个缓存清理失败时仍继续注销匹配的 SW。
		}
	})();
	await Promise.all([unregister, clearCaches]);
}

export function isDemoOfflineSupported(): boolean {
	try {
		if (typeof navigator === "undefined") return false;
		if (typeof caches === "undefined" || typeof caches.open !== "function" || typeof caches.keys !== "function") {
			return false;
		}
		if (typeof fetch !== "function" || typeof DOMParser === "undefined") return false;
		const sw = navigator.serviceWorker;
		if (!sw || typeof sw.register !== "function") return false;
		if (typeof window !== "undefined" && window.isSecureContext === false) return false;
		return true;
	} catch {
		return false;
	}
}

export async function demoOfflineStatus(): Promise<boolean> {
	if (!isDemoOfflineSupported()) return false;
	const origin = currentOrigin();
	if (!origin) return false;
	try {
		const regs = await listOwnRegistrations(origin);
		if (regs && regs.length === 0) return false;
		const commit = await readCommit(origin);
		if (!commit) return false;
		return await caches.has(commit.active);
	} catch {
		return false;
	}
}

export function saveDemoOffline(): Promise<void> {
	if (!isDemoOfflineSupported()) {
		return Promise.reject(new Error("当前浏览器不支持公开示范课离线保存。"));
	}
	if (saveInFlight) return saveInFlight;
	let run: Promise<void>;
	run = withOperationLock(() => performSave()).finally(() => {
		if (saveInFlight === run) saveInFlight = null;
	});
	saveInFlight = run;
	return run;
}

export function clearDemoOffline(): Promise<void> {
	return withOperationLock(() => performClear());
}
