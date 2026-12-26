/**
 * Local model-server discovery for the first-connection flow (manual trigger
 * only). Probes the two fixed loopback targets — Ollama on 11434 and LM
 * Studio on 1234 — through their standard model-list endpoints and returns
 * only service names, OpenAI-compatible base URLs, and model ids. No keys are
 * read or forwarded; discovery never touches arbitrary hosts or user input.
 */

import { readBoundedJson } from "./custom-provider-body.ts";
import { desktopAPIAuthorized, subscriptionRequestOrigin } from "./desktop-access.ts";

export interface LocalDiscoveredService {
	name: string;
	baseUrl: string;
	models: string[];
}

export interface LocalModelsResponse {
	services: LocalDiscoveredService[];
}

interface LocalServiceTarget {
	name: string;
	/** Complete OpenAI-compatible base URL accepted by /api/custom-provider. */
	baseUrl: string;
	/** Fixed standard model-list endpoints (tried in order within one timeout). */
	probeUrls: readonly string[];
}

/** Fixed allow-list: never derived from request input. Both servers implement
 *  OpenAI-compatible /v1/models; the native list endpoint is a bounded fallback. */
export const LOCAL_MODEL_TARGETS: readonly LocalServiceTarget[] = [
	{
		name: "Ollama",
		baseUrl: "http://127.0.0.1:11434/v1",
		probeUrls: ["http://127.0.0.1:11434/v1/models", "http://127.0.0.1:11434/api/tags"],
	},
	{
		name: "LM Studio",
		baseUrl: "http://127.0.0.1:1234/v1",
		probeUrls: ["http://127.0.0.1:1234/v1/models", "http://127.0.0.1:1234/api/v0/models"],
	},
];

export const LOCAL_DISCOVERY_TIMEOUT_MS = 1_500;
/** Response bodies are bounded far below the provider-probe allowance: local
 *  model lists are small, and a stuck/malicious local server must not buffer
 *  unbounded content. */
export const LOCAL_DISCOVERY_MAX_BODY_BYTES = 256 * 1024;
const MAX_MODELS_PER_SERVICE = 1_000;
const DISCOVERY_HEADERS = {
	"Cache-Control": "no-store",
	"Referrer-Policy": "no-referrer",
	"X-Content-Type-Options": "nosniff",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Loopback request hosts only: a LAN/remote browser or reverse-proxied
 *  domain must not trigger probes of the server machine's localhost. */
function isLoopbackHost(host: string): boolean {
	let hostname: string;
	try {
		hostname = new URL(`http://${host}`).hostname.toLowerCase();
	} catch {
		return false;
	}
	if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
	const bare = hostname.replace(/^\[|\]$/g, "");
	if (bare === "::1") return true;
	return /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(bare) && bare.split(".").every((part) => Number(part) <= 255);
}

/** Route gate: desktop capability, or a local same-origin browser request.
 *  Public demo, hosted deployments and remote/non-loopback hosts are refused. */
export function localDiscoveryRefusal(
	request: Request,
	env: Record<string, string | undefined> = process.env,
): string | undefined {
	if (env.LH_DEMO_SEED === "1") return "Local model discovery is unavailable in the public demo.";
	if (env.VERCEL === "1" || env.VERCEL === "true" || Boolean(env.VERCEL_ENV)) return "Local model discovery is unavailable on hosted deployments.";
	const desktop = env.LH_DESKTOP_SERVER === "1" || Boolean(env.LH_DESKTOP_API_SECRET);
	if (desktop) {
		return desktopAPIAuthorized(request.headers, env)
			? undefined
			: "Local model discovery requires the trusted desktop window.";
	}
	const host = request.headers.get("host") ?? new URL(request.url).host;
	if (!isLoopbackHost(host)) return "Local model discovery is only available from this computer.";
	const origin = subscriptionRequestOrigin(request);
	if (!origin) return "Local model discovery requires a local same-origin request.";
	const site = request.headers.get("sec-fetch-site");
	if (site && site !== "same-origin") return "Local model discovery requires a same-origin request.";
	const suppliedOrigin = request.headers.get("origin");
	if (suppliedOrigin && suppliedOrigin !== origin) return "Local model discovery requires a same-origin request.";
	return undefined;
}

/** Pull model ids from the common list shapes: OpenAI {data}, Ollama
 *  {models}, or a bare array; each row may be a string or an object with
 *  id/name/model. Null means the shape was not a model list. */
function extractModelIds(body: unknown): string[] | null {
	let rows: unknown[];
	if (Array.isArray(body)) rows = body;
	else if (isRecord(body) && Array.isArray(body.data)) rows = body.data;
	else if (isRecord(body) && Array.isArray(body.models)) rows = body.models;
	else return null;
	const ids: string[] = [];
	const seen = new Set<string>();
	for (const row of rows) {
		let raw: unknown;
		if (typeof row === "string") raw = row;
		else if (isRecord(row)) raw = typeof row.id === "string" ? row.id : typeof row.name === "string" ? row.name : row.model;
		if (typeof raw !== "string") continue;
		const id = raw.trim();
		if (!id || seen.has(id)) continue;
		seen.add(id);
		ids.push(id);
		if (ids.length >= MAX_MODELS_PER_SERVICE) break;
	}
	return ids.sort((left, right) => left.localeCompare(right));
}

type ProbeResult =
	| { kind: "ok"; models: string[] }
	| { kind: "retry" }
	| { kind: "stop" };

async function probeUrl(
	fetchImpl: typeof fetch,
	url: string,
	signal: AbortSignal,
): Promise<ProbeResult> {
	const res = await fetchImpl(url, {
		method: "GET",
		headers: { accept: "application/json" },
		redirect: "manual",
		signal,
	});
	if (res.status >= 300 && res.status < 400) {
		await res.body?.cancel().catch(() => undefined);
		return { kind: "stop" };
	}
	if (!res.ok) {
		await res.body?.cancel().catch(() => undefined);
		return { kind: "retry" };
	}
	try {
		const models = extractModelIds(await readBoundedJson(res, LOCAL_DISCOVERY_MAX_BODY_BYTES));
		return models === null ? { kind: "retry" } : { kind: "ok", models };
	} catch {
		return { kind: "stop" };
	}
}

async function probeTarget(
	target: LocalServiceTarget,
	fetchImpl: typeof fetch,
	timeoutMs: number,
): Promise<LocalDiscoveredService | null> {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<null>((resolve) => {
		timer = setTimeout(() => {
			controller.abort();
			resolve(null);
		}, timeoutMs);
	});
	const work = (async (): Promise<LocalDiscoveredService | null> => {
		for (const url of target.probeUrls) {
			if (controller.signal.aborted) return null;
			try {
				const result = await probeUrl(fetchImpl, url, controller.signal);
				if (result.kind === "ok") return { name: target.name, baseUrl: target.baseUrl, models: result.models };
				if (result.kind === "stop") return null;
			} catch {
				// Unreachable or aborted endpoint: try the next standard list path
				// within the same bounded service timeout.
			}
		}
		return null;
	})();
	try {
		return await Promise.race([work, timeout]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

/** Run the manual local discovery probes in parallel with one bounded timeout
 *  per service and bounded response bodies; every failure is omitted honestly. */
export async function discoverLocalModels(options: {
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
} = {}): Promise<LocalModelsResponse> {
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	const timeoutMs = options.timeoutMs ?? LOCAL_DISCOVERY_TIMEOUT_MS;
	const results = await Promise.all(
		LOCAL_MODEL_TARGETS.map((target) => probeTarget(target, fetchImpl, timeoutMs)),
	);
	return { services: results.filter((service): service is LocalDiscoveredService => service !== null) };
}

/** GET /api/huoran/local-models — manual discovery endpoint. */
export async function localModelsGet(request: Request): Promise<Response> {
	const refusal = localDiscoveryRefusal(request);
	if (refusal) {
		return Response.json({ error: refusal }, { status: 403, headers: DISCOVERY_HEADERS });
	}
	return Response.json(await discoverLocalModels(), { headers: DISCOVERY_HEADERS });
}
