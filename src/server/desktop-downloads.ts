import { expectedAssets, type ExpectedAssets } from "../../lib/desktop-release-assets.ts";
import { isPublicDemo } from "./public-demo.ts";

export type DesktopAsset = {
	name: string;
	size: number;
	url: string;
	sha256?: string;
};

export type DesktopRelease =
	| { status: "unpublished" | "unavailable" | "incomplete" }
	| {
		status: "available";
		version: string;
		downloads: {
			mac: DesktopAsset;
			windows: DesktopAsset;
			appImage: DesktopAsset;
			deb: DesktopAsset;
		};
	};

const GITHUB_REPOSITORY = "tigerroarm/huoran";
const LATEST_RELEASE_URL = `https://api.github.com/repos/${GITHUB_REPOSITORY}/releases/latest`;
const RELEASES_LIST_URL = `https://api.github.com/repos/${GITHUB_REPOSITORY}/releases?per_page=100`;
const OFFICIAL_DOWNLOAD_BASE = `https://github.com/${GITHUB_REPOSITORY}/releases/download`;
const REQUEST_TIMEOUT_MS = 3_000;
// 只保留一条缓存结果，并发调用共享同一个 in-flight 请求：既保证匿名额度
//（60 次/小时）不被页面访问耗尽，也避免无界缓存或模块加载时提前联网。
const CACHE_TTL_MS = 5 * 60_000;

const FORMAL_STABLE_TAG = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const SHA256_DIGEST = /^sha256:([0-9a-f]{64})$/i;

type GitHubJsonResponse = { status: number; body?: unknown };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function officialAssetUrl(tagName: string, name: string): string {
	return `${OFFICIAL_DOWNLOAD_BASE}/${tagName}/${name}`;
}

function sha256FromDigest(digest: unknown): string | undefined {
	if (typeof digest !== "string") return undefined;
	const match = SHA256_DIGEST.exec(digest);
	return match?.[1];
}

/** 只读固定 GitHub API URL：不带 token、不转发调用方请求头、禁重定向并限定总超时。 */
async function requestGitHubJson(
	fetcher: typeof fetch,
	url: string,
	timeoutMs: number,
): Promise<GitHubJsonResponse> {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			controller.abort();
			reject(new Error("GitHub API request timed out"));
		}, timeoutMs);
	});
	const request = (async (): Promise<GitHubJsonResponse> => {
		const response = await fetcher(url, {
			method: "GET",
			cache: "no-store",
			credentials: "omit",
			redirect: "error",
			headers: { Accept: "application/vnd.github+json" },
			signal: controller.signal,
		});
		if (response.status !== 200) {
			if (response.body) await response.body.cancel().catch(() => undefined);
			return { status: response.status };
		}
		return { status: 200, body: await response.json() };
	})();
	try {
		// 超时同时通过 Promise.race 兜底：即使 fetch 实现忽略 AbortSignal，
		// 公开下载页也不能被外网请求永久阻塞。
		return await Promise.race([request, timeout]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

/** 只有公开 releases 清单为空或全部是预发布时，404 才能确认尚未发版。 */
function classifyReleaseList(body: unknown): DesktopRelease {
	if (!Array.isArray(body)) return { status: "unavailable" };
	if (body.length === 0) return { status: "unpublished" };
	const onlyPrereleases = body.every((entry) =>
		isRecord(entry) && entry.prerelease === true && (entry.draft === undefined || entry.draft === false),
	);
	return onlyPrereleases ? { status: "unpublished" } : { status: "unavailable" };
}

function validateAssets(
	rawAssets: unknown[],
	tagName: string,
	expected: ExpectedAssets,
): Map<string, DesktopAsset> | undefined {
	const expectedNames = new Set(expected.files);
	const seen = new Set<string>();
	const byName = new Map<string, DesktopAsset>();
	for (const raw of rawAssets) {
		if (!isRecord(raw)) return undefined;
		const { name, size, state, browser_download_url: downloadUrl, digest } = raw;
		if (typeof name !== "string" || name === "" || seen.has(name) || !expectedNames.has(name)) return undefined;
		seen.add(name);
		if (state !== "uploaded") return undefined;
		if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) return undefined;
		const url = officialAssetUrl(tagName, name);
		// 必须与固定官方地址逐字一致，拒绝其他域名、仓库、tag、路径或查询串。
		if (downloadUrl !== url) return undefined;
		const sha256 = sha256FromDigest(digest);
		byName.set(name, { name, size, url, ...(sha256 === undefined ? {} : { sha256 }) });
	}
	if (seen.size !== expected.files.length) return undefined;
	for (const name of expected.files) {
		if (!byName.has(name)) return undefined;
	}
	return byName;
}

function classifyLatestRelease(body: unknown): DesktopRelease {
	if (!isRecord(body)) return { status: "unavailable" };
	const { tag_name: tagName, draft, prerelease, assets, published_at: publishedAt } = body;
	// API 顶层结构损坏属于上游不可用，不能当成“发布不完整”或“尚未发版”。
	if (
		typeof tagName !== "string" ||
		typeof draft !== "boolean" ||
		typeof prerelease !== "boolean" ||
		!Array.isArray(assets)
	) {
		return { status: "unavailable" };
	}
	// 已存在发布但不符合正式稳定版条件（草稿/预发布/非 vX.Y.Z）时归为不完整。
	if (draft || prerelease || !FORMAL_STABLE_TAG.test(tagName)) return { status: "incomplete" };
	if (typeof publishedAt !== "string" || publishedAt.trim() === "" || Number.isNaN(Date.parse(publishedAt))) {
		return { status: "incomplete" };
	}
	const version = tagName.slice(1);
	const expected = expectedAssets(version);
	const byName = validateAssets(assets, tagName, expected);
	if (!byName) return { status: "incomplete" };
	const asset = (name: string): DesktopAsset => byName.get(name)!;
	return {
		status: "available",
		version,
		downloads: {
			mac: asset(expected.mac.dmg),
			windows: asset(expected.win.exe),
			appImage: asset(expected.linux.appImage),
			deb: asset(expected.linux.deb),
		},
	};
}

async function loadPublicDesktopRelease(
	fetcher: typeof fetch | undefined,
	timeoutMs: number,
): Promise<DesktopRelease> {
	if (typeof fetcher !== "function") return { status: "unavailable" };
	try {
		const latest = await requestGitHubJson(fetcher, LATEST_RELEASE_URL, timeoutMs);
		if (latest.status === 404) {
			const list = await requestGitHubJson(fetcher, RELEASES_LIST_URL, timeoutMs);
			if (list.status !== 200) return { status: "unavailable" };
			return classifyReleaseList(list.body);
		}
		if (latest.status !== 200) return { status: "unavailable" };
		return classifyLatestRelease(latest.body);
	} catch {
		// 网络错误、超时、重定向与非法 JSON 都只能报不可用，绝不能误报未发布。
		return { status: "unavailable" };
	}
}

export type PublicDesktopReleaseReader = {
	getPublicDesktopRelease(): Promise<DesktopRelease>;
	clearCache(): void;
};

export type PublicDesktopReleaseReaderOptions = {
	fetch?: typeof fetch;
	isPublicDemo?: () => boolean;
	now?: () => number;
	timeoutMs?: number;
	cacheTtlMs?: number;
};

/** 可注入依赖的独立实例，便于测试缓存/超时/私有模式；生产使用下方默认单例。 */
export function createPublicDesktopReleaseReader(
	options: PublicDesktopReleaseReaderOptions = {},
): PublicDesktopReleaseReader {
	const fetcher = options.fetch ?? globalThis.fetch;
	const publicMode = options.isPublicDemo ?? (() => isPublicDemo());
	const now = options.now ?? Date.now;
	const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
	const cacheTtlMs = options.cacheTtlMs ?? CACHE_TTL_MS;

	let cached: { storedAt: number; value: DesktopRelease } | undefined;
	let pending: Promise<DesktopRelease> | undefined;
	let generation = 0;

	function clearCache(): void {
		generation += 1;
		cached = undefined;
		pending = undefined;
	}

	function getPublicDesktopRelease(): Promise<DesktopRelease> {
		if (!publicMode()) return Promise.resolve({ status: "unavailable" });
		if (cached !== undefined && now() - cached.storedAt < cacheTtlMs) {
			return Promise.resolve(cached.value);
		}
		if (pending !== undefined) return pending;
		const requestGeneration = generation;
		const request = loadPublicDesktopRelease(fetcher, timeoutMs)
			.then((value) => {
				if (generation === requestGeneration) cached = { storedAt: now(), value };
				return value;
			})
			.finally(() => {
				if (pending === request) pending = undefined;
			});
		pending = request;
		return request;
	}

	return { getPublicDesktopRelease, clearCache };
}

let defaultReader: PublicDesktopReleaseReader | undefined;
let defaultReaderFetch: typeof fetch | undefined;

export function getPublicDesktopRelease(): Promise<DesktopRelease> {
	// 默认实例按当前 fetch 引用隔离缓存：测试替换 fetch 后不会复用上一个 mock 的缓存。
	// 正常运行时 globalThis.fetch 引用稳定，因此仍共享同一份有界缓存与去重请求。
	const fetcher = globalThis.fetch;
	if (defaultReader === undefined || defaultReaderFetch !== fetcher) {
		defaultReaderFetch = fetcher;
		defaultReader = createPublicDesktopReleaseReader({ fetch: fetcher });
	}
	return defaultReader.getPublicDesktopRelease();
}
