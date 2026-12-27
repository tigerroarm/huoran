import assert from "node:assert/strict";
import { test } from "node:test";
import { expectedAssets } from "../lib/desktop-release-assets.ts";
import {
	createPublicDesktopReleaseReader,
	getPublicDesktopRelease,
	type DesktopRelease,
} from "../src/server/desktop-downloads.ts";

const LATEST_URL = "https://api.github.com/repos/tigerroarm/huoran/releases/latest";
const LIST_URL = "https://api.github.com/repos/tigerroarm/huoran/releases?per_page=100";
const VERSION = "1.2.3";
const TAG = `v${VERSION}`;
const SHA256 = "a".repeat(64);

type FetchCall = { url: string; init?: RequestInit };

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
	const calls: FetchCall[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		calls.push({ url, init });
		return handler(url, init);
	};
	return { fetcher, calls };
}

function healthyRelease(version = VERSION) {
	const expected = expectedAssets(version);
	return {
		tag_name: `v${version}`,
		draft: false,
		prerelease: false,
		published_at: "2026-10-13T09:37:13Z",
		assets: expected.files.map((name, index) => ({
			name,
			size: 100 + index,
			state: "uploaded",
			browser_download_url: `https://github.com/tigerroarm/huoran/releases/download/v${version}/${name}`,
			digest: name === expected.mac.dmg ? `sha256:${SHA256}` : null,
		})),
	};
}

function readerWith(
	fetcher: typeof fetch,
	overrides: Partial<Parameters<typeof createPublicDesktopReleaseReader>[0]> = {},
) {
	return createPublicDesktopReleaseReader({
		fetch: fetcher,
		isPublicDemo: () => true,
		now: () => 0,
		timeoutMs: 100,
		...overrides,
	});
}

test("available release validates all 11 assets and exposes direct official links", async () => {
	const payload = healthyRelease();
	const { fetcher, calls } = mockFetch((url) => {
		assert.equal(url, LATEST_URL);
		return Response.json(payload);
	});
	const result = await readerWith(fetcher).getPublicDesktopRelease();
	assert.equal(calls.length, 1);
	assert.equal(calls[0]!.init?.redirect, "error");
	assert.equal(calls[0]!.init?.credentials, "omit");
	const headers = new Headers(calls[0]!.init?.headers);
	assert.equal(headers.get("authorization"), null);
	assert.equal(headers.get("cookie"), null);
	assert.equal(headers.get("accept"), "application/vnd.github+json");
	assert.equal(result.status, "available");
	if (result.status !== "available") return;
	assert.equal(result.version, VERSION);
	const expected = expectedAssets(VERSION);
	const asset = (name: string, index: number) => ({
		name,
		size: 100 + index,
		url: `https://github.com/tigerroarm/huoran/releases/download/${TAG}/${name}`,
	});
	assert.deepEqual(result.downloads.mac, { ...asset(expected.mac.dmg, 0), sha256: SHA256 });
	assert.deepEqual(result.downloads.windows, asset(expected.win.exe, 2));
	assert.deepEqual(result.downloads.appImage, asset(expected.linux.appImage, 3));
	assert.deepEqual(result.downloads.deb, asset(expected.linux.deb, 4));
	assert.equal(Object.hasOwn(result.downloads.windows, "sha256"), false);
});

test("404 means unpublished only when the public release list proves there is no stable release", async () => {
	for (const list of [[], [{ prerelease: true, draft: false, tag_name: "v2.0.0-beta.1" }], [{ prerelease: true }]]) {
		const { fetcher, calls } = mockFetch((url) => {
			if (url === LATEST_URL) return new Response(null, { status: 404 });
			assert.equal(url, LIST_URL);
			return Response.json(list);
		});
		const result = await readerWith(fetcher).getPublicDesktopRelease();
		assert.deepEqual(result, { status: "unpublished" });
		assert.deepEqual(calls.map((call) => call.url), [LATEST_URL, LIST_URL]);
		assert.equal(calls[1]!.init?.redirect, "error");
	}
});

test("404 plus a stable list entry, list failure, HTTP failure, rate limit or malformed JSON is unavailable", async () => {
	const cases: Array<[string, typeof fetch]> = [
		["stable entry despite 404", mockFetch((url) => url === LATEST_URL
			? new Response(null, { status: 404 })
			: Response.json([{ prerelease: false, draft: false, tag_name: "v0.1.0" }])).fetcher],
		["404 then list 500", mockFetch((url) => new Response(null, { status: url === LATEST_URL ? 404 : 500 })).fetcher],
		["404 then malformed list", mockFetch((url) => url === LATEST_URL
			? new Response(null, { status: 404 })
			: Response.json({ message: "Not Found" })).fetcher],
		["latest 403 rate limit", mockFetch(() => Response.json({ message: "API rate limit exceeded" }, { status: 403 })).fetcher],
		["latest 500", mockFetch(() => new Response(null, { status: 500 })).fetcher],
		["latest invalid JSON", mockFetch(() => new Response("not-json", { status: 200 })).fetcher],
		["latest wrong structure", mockFetch(() => Response.json({ message: "Bad credentials" })).fetcher],
		["network failure", (async () => { throw new TypeError("offline"); }) as typeof fetch],
	];
	for (const [label, fetcher] of cases) {
		const result = await readerWith(fetcher).getPublicDesktopRelease();
		assert.deepEqual(result, { status: "unavailable" }, label);
	}
});

test("incomplete covers missing, duplicate, extra, unuploaded, invalid-size and malformed assets", async () => {
	const payload = healthyRelease();
	const expected = expectedAssets(VERSION);
	const mutations: Array<[string, (release: ReturnType<typeof healthyRelease>) => void]> = [
		["missing asset", (release) => { release.assets.pop(); }],
		["duplicate asset", (release) => { release.assets[release.assets.length - 1] = { ...release.assets[0]! }; }],
		["extra stale asset", (release) => {
			release.assets.push({
				name: "Huoran-0.1.0-x64-setup.exe",
				size: 5,
				state: "uploaded",
				browser_download_url: `https://github.com/tigerroarm/huoran/releases/download/${TAG}/Huoran-0.1.0-x64-setup.exe`,
				digest: null,
			});
		}],
		["state not uploaded", (release) => { release.assets[0]!.state = "starter"; }],
		["zero size", (release) => { release.assets[0]!.size = 0; }],
		["fractional size", (release) => { release.assets[0]!.size = 1.5; }],
		["missing asset object", (release) => { (release.assets as unknown[])[0] = null; }],
	];
	for (const [label, mutate] of mutations) {
		const release = structuredClone(payload);
		// 每个反例只破坏一个规则，其余字段保持健康。
		assert.ok(release.assets.length === expected.files.length);
		mutate(release);
		const { fetcher } = mockFetch(() => Response.json(release));
		assert.deepEqual(await readerWith(fetcher).getPublicDesktopRelease(), { status: "incomplete" }, label);
	}
});

test("asset URLs must exactly match the fixed official tag and filename", async () => {
	const expected = expectedAssets(VERSION);
	const fileName = expected.win.exe;
	const official = `https://github.com/tigerroarm/huoran/releases/download/${TAG}/${fileName}`;
	const badUrls = [
		"https://evil.example/Huoran-1.2.3-x64-setup.exe",
		official.replace("https://", "http://"),
		official.replace("tigerroarm/huoran", "attacker/huoran"),
		official.replace(TAG, "v9.9.9"),
		`${official}?download=1`,
		official.replace(fileName, "other.exe"),
		"",
		null,
	];
	for (const badUrl of badUrls) {
		const release = healthyRelease();
		const entry = release.assets.find((asset) => asset.name === fileName)!;
		(entry as { browser_download_url: unknown }).browser_download_url = badUrl;
		const { fetcher } = mockFetch(() => Response.json(release));
		assert.deepEqual(await readerWith(fetcher).getPublicDesktopRelease(), { status: "incomplete" }, String(badUrl));
	}
});

test("non-stable or non-formal releases are incomplete, not unpublished", async () => {
	const mutations: Array<[string, (release: ReturnType<typeof healthyRelease>) => void]> = [
		["draft", (release) => { release.draft = true; }],
		["prerelease", (release) => { release.prerelease = true; }],
		["missing v prefix", (release) => { release.tag_name = VERSION; }],
		["prerelease tag", (release) => { release.tag_name = `${TAG}-beta.1`; }],
		["incomplete version", (release) => { release.tag_name = "v1.2"; }],
		["missing published_at", (release) => { (release as { published_at?: unknown }).published_at = null; }],
		["empty published_at", (release) => { release.published_at = ""; }],
	];
	for (const [label, mutate] of mutations) {
		const release = healthyRelease();
		mutate(release);
		const { fetcher } = mockFetch(() => Response.json(release));
		assert.deepEqual(await readerWith(fetcher).getPublicDesktopRelease(), { status: "incomplete" }, label);
	}
});

test("a 404 and the confirmation request share the same deadline", async () => {
	const signals: Array<AbortSignal | undefined | null> = [];
	const reader = readerWith(async (_url, init) => {
		signals.push(init?.signal);
		if (signals.length === 1) return new Response(null, { status: 404 });
		return new Promise<Response>(() => {});
	}, { timeoutMs: 25 });
	assert.deepEqual(await reader.getPublicDesktopRelease(), { status: "unavailable" });
	assert.equal(signals.length, 2);
	assert.equal(signals[0], signals[1]);
	assert.equal(signals[0]?.aborted, true);
});

test("request timeout returns unavailable even if fetch ignores AbortSignal", async () => {
	let signal: AbortSignal | undefined;
	const fetcher: typeof fetch = async (_input, init) => {
		signal = init?.signal ?? undefined;
		return new Promise<Response>(() => {});
	};
	const started = Date.now();
	const result = await readerWith(fetcher, { timeoutMs: 25 }).getPublicDesktopRelease();
	assert.deepEqual(result, { status: "unavailable" });
	assert.equal(signal?.aborted, true);
	assert.ok(Date.now() - started < 1_000, "timeout must not wait for a mocked hanging fetch");
});

test("concurrent reads deduplicate and the bounded cache expires after its TTL", async () => {
	let calls = 0;
	const fetcher: typeof fetch = async () => {
		calls += 1;
		await new Promise((resolve) => setTimeout(resolve, 5));
		return Response.json(healthyRelease());
	};
	let clock = 1_000;
	const reader = readerWith(fetcher, { now: () => clock, timeoutMs: 500, cacheTtlMs: 100 });
	const results = await Promise.all(Array.from({ length: 50 }, () => reader.getPublicDesktopRelease()));
	assert.equal(calls, 1);
	for (const result of results) assert.equal(result.status, "available");
	assert.equal((await reader.getPublicDesktopRelease()).status, "available");
	assert.equal(calls, 1, "缓存有效期内不重复请求");
	clock += 101;
	assert.equal((await reader.getPublicDesktopRelease()).status, "available");
	assert.equal(calls, 2, "缓存过期后只刷新一次");
});

test("private mode returns unavailable without any outbound request", async () => {
	let calls = 0;
	const fetcher: typeof fetch = async () => {
		calls += 1;
		throw new Error("private mode must not fetch");
	};
	const reader = readerWith(fetcher, { isPublicDemo: () => false });
	assert.deepEqual(await reader.getPublicDesktopRelease(), { status: "unavailable" });
	assert.equal(calls, 0);

	const keys = ["LH_PUBLIC_DEMO", "VERCEL", "VERCEL_ENV"] as const;
	const savedEnv = keys.map((key) => [key, process.env[key]] as const);
	const originalFetch = globalThis.fetch;
	for (const key of keys) delete process.env[key];
	globalThis.fetch = (async () => {
		calls += 1;
		throw new Error("default private mode must not fetch");
	}) as typeof fetch;
	try {
		assert.deepEqual(await getPublicDesktopRelease(), { status: "unavailable" });
		assert.equal(calls, 0);
	} finally {
		globalThis.fetch = originalFetch;
		for (const [key, value] of savedEnv) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
});

test("default getter honors public demo env and caches the latest release response", async () => {
	const keys = ["LH_PUBLIC_DEMO", "VERCEL", "VERCEL_ENV"] as const;
	const savedEnv = keys.map((key) => [key, process.env[key]] as const);
	const originalFetch = globalThis.fetch;
	let calls = 0;
	for (const key of keys) delete process.env[key];
	process.env.LH_PUBLIC_DEMO = "1";
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		calls += 1;
		assert.equal(typeof input, "string");
		assert.equal(input, LATEST_URL);
		return Response.json(healthyRelease());
	}) as typeof fetch;
	try {
		const first: DesktopRelease = await getPublicDesktopRelease();
		const second = await getPublicDesktopRelease();
		assert.equal(first.status, "available");
		assert.deepEqual(second, first);
		assert.equal(calls, 1);
	} finally {
		globalThis.fetch = originalFetch;
		for (const [key, value] of savedEnv) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
});
