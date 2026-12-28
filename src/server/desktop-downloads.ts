import { expectedAssets } from "../../lib/desktop-release-assets.ts";
import type { DesktopAsset, DesktopRelease } from "../core/desktop-downloads.ts";
import { isPublicDemo } from "./public-demo.ts";

export type { DesktopAsset, DesktopRelease } from "../core/desktop-downloads.ts";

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
async function requestGitHubJson(fetcher: typeof fetch, url: string, signal: AbortSignal): Promise<GitHubJsonResponse> {
	const response = await fetcher(url, {
		method: "GET",
		cache: "no-store",
		credentials: "omit",
		redirect: "error",
		headers: { Accept: "application/vnd.github+json" },
		signal,
	});
	if (response.status !== 200) {
		if (response.body) await response.body.cancel().catch(() => undefined);
		return { status: response.status };
	}
	return { status: 200, body: await response.json() };
}

/** 仅在正式版不存在时检查单独的预览渠道，不将普通预发布或草稿当作可下载版本。 */
function classifyReleaseList(body: unknown): DesktopRelease {
	if (!Array.isArray(body)) return { status: "unavailable" };
	if (body.length === 0) return { status: "unpublished" };
	const onlyPrereleases = body.every((entry) =>
		isRecord(entry) && entry.prerelease === true && (entry.draft === undefined || entry.draft === false),
	);
	if (!onlyPrereleases) return { status: "unavailable" };
	const preview = body.find(entry => isRecord(entry) && typeof entry.tag_name === "string" && entry.tag_name.startsWith("preview-"));
	return preview ? classifyRelease(preview, "preview") : { status: "unpublished" };
}

function validateAssets(
	rawAssets: unknown[],
	tagName: string,
	files: string[],
): Map<string, DesktopAsset> | undefined {
	const expectedNames = new Set(files);
	const seen = new Set<string>();
	const byName = new Map<string, DesktopAsset>();
	for (const raw of rawAssets) {
		if (!isRecord(raw)) return undefined;
		const { name, size, state, browser_download_url: downloadUrl, digest } = raw;
		if (typeof name !== "string" || name === "" || seen.has(name) || !expectedNames.has(name)) return undefined;
		seen.add(name);
		if (state !== "uploaded") return undefined;
		if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) return undefined;
		const url = officialAssetUrl(tagName, name);
		// 必须与固定官方地址逐字一致，拒绝其他域名、仓库、tag、路径或查询串。
		if (downloadUrl !== url) return undefined;
		const sha256 = sha256FromDigest(digest);
		byName.set(name, { name, size, url, ...(sha256 === undefined ? {} : { sha256 }) });
	}
	if (seen.size !== files.length) return undefined;
	for (const name of files) {
		if (!byName.has(name)) return undefined;
	}
	return byName;
}

function classifyRelease(body: unknown, channel: "stable" | "preview"): DesktopRelease {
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
	const preview = channel === "preview";
	const prefix = preview ? "preview-" : "v";
	const version = tagName.slice(prefix.length);
	if (draft || prerelease !== preview || !tagName.startsWith(prefix) || !FORMAL_STABLE_TAG.test(`v${version}`)) {
		return { status: "incomplete" };
	}
	if (typeof publishedAt !== "string" || publishedAt.trim() === "" || Number.isNaN(Date.parse(publishedAt))) {
		return { status: "incomplete" };
	}
	const expected = expectedAssets(version);
	// 预览版不包含自动更新源。正式版仍须完整匹配 11 项发布清单。
	const files = preview
		? [expected.mac.dmg, expected.win.exe, expected.linux.appImage, expected.linux.deb, "SHA256SUMS.txt"]
		: expected.files;
	const byName = validateAssets(assets, tagName, files);
	if (!byName) return { status: "incomplete" };
	if (preview && files.some(name => !byName.get(name)?.sha256)) return { status: "incomplete" };
	const asset = (name: string): DesktopAsset => byName.get(name)!;
	return {
		status: "available",
		version,
		...(preview ? { preview: { releaseUrl: `https://github.com/${GITHUB_REPOSITORY}/releases/tag/${tagName}` } } : {}),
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
	// 首次查询与 404 后的确认共用一个截止时间，避免网络不佳时等待两个超时周期。
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<DesktopRelease>(resolve => {
		timer = setTimeout(() => {
			controller.abort();
			resolve({ status: "unavailable" });
		}, timeoutMs);
	});
	const read = async (): Promise<DesktopRelease> => {
		const latest = await requestGitHubJson(fetcher, LATEST_RELEASE_URL, controller.signal);
		if (latest.status === 404 && !controller.signal.aborted) {
			const list = await requestGitHubJson(fetcher, RELEASES_LIST_URL, controller.signal);
			return list.status === 200 ? classifyReleaseList(list.body) : { status: "unavailable" };
		}
		return latest.status === 200 ? classifyRelease(latest.body, "stable") : { status: "unavailable" };
	};
	try {
		return await Promise.race([read(), timeout]);
	} catch {
		// 网络错误、限流或非法 JSON 都不能当作「尚未发布」。
		return { status: "unavailable" };
	} finally {
		if (timer !== undefined) clearTimeout(timer);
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
