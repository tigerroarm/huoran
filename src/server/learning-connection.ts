/**
 * 真实文字连接验证（仅用户显式点击触发）。
 *
 * 关键约束：
 * - 只读取已保存的 effectiveSettings().models.strong 与既有 pi 引擎，
 *   绝不接受客户端提供的 URL、密钥或模型；请求体必须是严格的空对象。
 * - 不触碰外部 CLI（claude-code）或订阅连接（chatgpt / 原生订阅），这些
 *   提供方在调用引擎前直接拒绝，避免隐式启动进程、刷新凭据或产生费用。
 * - 同时只允许一次验证；重复/并发请求直接返回 busy，不额外发起计费请求。
 *   锁放在 globalThis 上，Next 多个路由模块实例共享同一真相。
 * - 固定短提示、关闭重试、限制输出 token，并传播取消/超时信号；超时或
 *   断开时即使底层流不配合也会及时结束并释放锁。
 * - 返回给客户端的错误只包含固定中文文案与分类码，不透传供应商原始错误。
 */

import { normalizeContext, type AssistantMessageEvent, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { piEngineForSpec, type PiEngine, type ResolvedModelSpec } from "../agent/models.ts";
import { AUTH_PROVIDER_KEYS, CUSTOM_PROVIDER } from "../core/auth-keys.ts";
import { classifyModelFailure, MODEL_FAILURE_MESSAGES } from "../core/model-failure.ts";
import { CLAUDE_CODE_PROVIDER } from "../core/contracts/claude-code.ts";
import { NATIVE_SUBSCRIPTIONS } from "../core/contracts/subscriptions.ts";
import type { EffectiveSlot } from "../core/settings-resolution.ts";
import { readBoundedJson } from "./custom-provider-body.ts";
import { providerKeyPresent } from "./keys.ts";
import { isPublicDemo } from "./public-demo.ts";
import { effectiveSettings } from "./stores.ts";

/** 单次验证的硬超时；路由的 maxDuration 略高于它。 */
export const CONNECTION_CHECK_TIMEOUT_MS = 15_000;
/** 只要能证明模型能返回文字即可，远低于正常对话预算。 */
export const CONNECTION_CHECK_MAX_TOKENS = 64;

const REQUEST_BODY_LIMIT = 512;
const HANDSHAKE_SYSTEM_PROMPT = "You are a connection check. Reply only with OK.";
const HANDSHAKE_USER_PROMPT = "这是连接检查。请只回复 OK，不要输出其他内容。";
const NO_STORE_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } as const;

export type LearningConnectionErrorCode =
	| "invalid_request"
	| "public_demo"
	| "busy"
	| "not_configured"
	| "invalid_key"
	| "insufficient_balance"
	| "rate_limited"
	| "network_error"
	| "model_unavailable"
	| "timeout"
	| "cancelled"
	| "provider_error";

const ERROR_STATUS: Record<LearningConnectionErrorCode, number> = {
	invalid_request: 400,
	public_demo: 403,
	busy: 409,
	not_configured: 503,
	invalid_key: 401,
	insufficient_balance: 402,
	rate_limited: 429,
	network_error: 502,
	model_unavailable: 503,
	timeout: 504,
	cancelled: 499,
	provider_error: 502,
};

const ERROR_MESSAGES: Record<LearningConnectionErrorCode, string> = {
	invalid_request: "请求格式无效，连接验证只接受空的 JSON 对象。",
	public_demo: "公开示范环境不提供个人模型连接验证。",
	busy: "连接验证正在进行，请稍候再试。",
	not_configured: "尚未配置可用的文字模型或 API 密钥，请先在设置中完成配置。",
	invalid_key: "模型服务拒绝了当前 API 密钥，请检查密钥是否有效以及是否有权访问该模型。",
	insufficient_balance: MODEL_FAILURE_MESSAGES.quota,
	rate_limited: "模型服务请求过于频繁或已达到限频，请稍后重试。",
	network_error: "无法连接模型服务，请检查网络或服务地址后重试。",
	model_unavailable: "当前文字模型没有返回内容，请检查模型是否可用。",
	timeout: "连接验证超时，请检查网络后重试。",
	cancelled: "连接验证已取消。",
	provider_error: "模型服务返回了错误，请稍后重试。",
};

/** 允许直接使用 API 密钥或已保存自定义端点的提供方；其余提供方（含外部
 *  CLI、订阅账户与需要额外云凭据的内置提供方）不会在验证中被启动。 */
const KEY_PROVIDERS: ReadonlySet<string> = new Set([
	...AUTH_PROVIDER_KEYS.map((provider) => provider.id),
	CUSTOM_PROVIDER.id,
]);

const BLOCKED_EXTERNAL_PROVIDERS: ReadonlySet<string> = new Set([
	CLAUDE_CODE_PROVIDER,
	"chatgpt",
	...NATIVE_SUBSCRIPTIONS.map((provider) => provider.logicalId),
	// pi-ai 内置的订阅/OAuth 提供方，不属于应用的明文 API 密钥清单。
	"github-copilot",
	"openai-codex",
]);

export interface LearningConnectionDeps {
	/** 测试注入；生产读取公开示范环境门禁。 */
	publicDemo?: () => boolean;
	/** 测试注入；生产读取已保存的 strong 槽位。 */
	readStrong?: () => EffectiveSlot | null;
	/** 测试注入；生产沿用现有密钥就绪判断。 */
	keyPresent?: (provider: string) => boolean;
	/** 测试注入；生产使用既有 piEngineForSpec。 */
	engineForSpec?: (spec: ResolvedModelSpec) => PiEngine;
	timeoutMs?: number;
	now?: () => number;
}

type ResolvedDeps = Required<LearningConnectionDeps>;

type HandshakeResult =
	| { ok: true }
	| { ok: false; code: LearningConnectionErrorCode; error: string };

const productionDeps: ResolvedDeps = {
	publicDemo: () => isPublicDemo(),
	readStrong: () => effectiveSettings().models.strong,
	keyPresent: providerKeyPresent,
	// 用户主动点击的前台验证；不传订阅 lifecycle，也不走后台授权。
	engineForSpec: (spec) => piEngineForSpec(spec, false),
	timeoutMs: CONNECTION_CHECK_TIMEOUT_MS,
	now: () => performance.now(),
};

const STATE_KEY = Symbol.for("lh.learning-connection.state.v1");
interface ConnectionState {
	active: boolean;
}
const globalState = globalThis as typeof globalThis & { [STATE_KEY]?: ConnectionState };
function connectionState(): ConnectionState {
	return (globalState[STATE_KEY] ??= { active: false });
}

function responseFor(code: LearningConnectionErrorCode, error = ERROR_MESSAGES[code], status = ERROR_STATUS[code]): Response {
	return Response.json({ ok: false, code, error }, { status, headers: NO_STORE_HEADERS });
}

function failure(code: LearningConnectionErrorCode, error = ERROR_MESSAGES[code]): HandshakeResult {
	return { ok: false, code, error };
}

function resolveDeps(overrides: LearningConnectionDeps): ResolvedDeps {
	return {
		publicDemo: overrides.publicDemo ?? productionDeps.publicDemo,
		readStrong: overrides.readStrong ?? productionDeps.readStrong,
		keyPresent: overrides.keyPresent ?? productionDeps.keyPresent,
		engineForSpec: overrides.engineForSpec ?? productionDeps.engineForSpec,
		timeoutMs: overrides.timeoutMs ?? productionDeps.timeoutMs,
		now: overrides.now ?? productionDeps.now,
	};
}

/** 请求体必须是严格空对象；任何字段（尤其 URL/密钥/模型）都拒绝，避免客户端
 * 把验证引向任意目标。字节上限同时挡住超大请求体。 */
async function isStrictEmptyObjectBody(request: Request): Promise<boolean> {
	try {
		const body = await readBoundedJson(request, REQUEST_BODY_LIMIT);
		if (!body || typeof body !== "object" || Array.isArray(body)) return false;
		const proto = Object.getPrototypeOf(body);
		if (proto !== Object.prototype && proto !== null) return false;
		return Object.keys(body as Record<string, unknown>).length === 0;
	} catch {
		return false;
	}
}

function rawErrorText(error: unknown): string {
	if (typeof error === "string") return error;
	if (error instanceof Error) {
		let text = error.message ?? "";
		let cause: unknown = (error as { cause?: unknown }).cause;
		for (let depth = 0; depth < 4 && cause !== undefined; depth++) {
			if (cause instanceof Error) {
				text += ` ${cause.message ?? ""} ${String((cause as { code?: unknown }).code ?? "")}`;
				cause = (cause as { cause?: unknown }).cause;
			} else {
				text += ` ${String(cause)}`;
				break;
			}
		}
		return text;
	}
	if (error && typeof error === "object") {
		try {
			return JSON.stringify(error);
		} catch {
			return "";
		}
	}
	return error === undefined ? "" : String(error);
}

/** 按固定顺序把供应商错误映射到对外分类；原始文本只用于内部分类，绝不回传。 */
function classifyError(error: unknown, status?: number): HandshakeResult {
	// 优先使用 HTTP 状态与服务商结构化信号。保留连接验证原有的 code 和状态码。
	switch (classifyModelFailure(error, status)) {
		case "quota": return failure("insufficient_balance");
		case "rate_limit": return failure("rate_limited");
		case "auth": return failure("invalid_key");
		case "network": return failure("network_error");
		case "timeout": return failure("timeout");
		case "model_unconfigured": return failure("not_configured");
		case "model_unavailable": return failure("model_unavailable", MODEL_FAILURE_MESSAGES.model_unavailable);
		case "too_large": return failure("model_unavailable");
	}
	if (status !== undefined && status >= 500) return failure("network_error", MODEL_FAILURE_MESSAGES.provider_error);
	const text = rawErrorText(error).toLowerCase();
	if (/no api key|not configured|missing[\s\S]{0,30}(api )?key|api key[\s\S]{0,30}missing/.test(text)) return failure("not_configured");
	if (text.includes("gousagelimiterror") || /insufficient[_\s-]?quota|insufficient[_\s-]?balance|insufficient[_\s-]?credit|credit balance|out of credits|payment required|\bbilling\b|\b402\b|余额|欠费/.test(text)) return failure("insufficient_balance");
	if (/\b429\b|rate[\s_-]?limit|too many requests|resource_exhausted|requests? per (?:minute|second)|限频|频率/.test(text)) return failure("rate_limited");
	if (/\b401\b|\b403\b|unauthorized|invalid[\s_-]?api[\s_-]?key|incorrect api key|authentication|forbidden|invalid[\s_-]?token|permission denied|expired/.test(text)) return failure("invalid_key");
	if (/timeout|timed out|etimedout|deadline exceeded/.test(text)) return failure("timeout");
	if (/model[\s\S]{0,80}(?:not found|does not exist|unavailable|not available|not supported|unsupported|unknown|disabled|deprecated)|no such model|unknown model|invalid model|catalog has no model|model_not_found|\b404\b|context (?:length|window)|maximum context|too many tokens/.test(text)) return failure("model_unavailable");
	if (/fetch failed|network|econnrefused|econnreset|enotfound|eai_again|ehostunreach|enetunreach|socket|connection (?:error|closed|reset|refused)|no such host|internal server error|service unavailable|bad gateway|gateway timeout|\btls\b|\bssl\b|certificate|\bdns\b|\b5\d{2}\b/.test(text)) return failure("network_error");
	return failure("provider_error");
}

function messageHasText(message: unknown): boolean {
	const content = (message as { content?: unknown } | null)?.content;
	if (!Array.isArray(content)) return false;
	return content.some((block) => {
		const value = block as { type?: unknown; text?: unknown } | null;
		return value?.type === "text" && typeof value.text === "string" && value.text.trim().length > 0;
	});
}

function nextWithAbort(
	iterator: AsyncIterator<AssistantMessageEvent>,
	signal: AbortSignal,
): Promise<IteratorResult<AssistantMessageEvent>> {
	if (signal.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
	let onAbort!: () => void;
	const aborted = new Promise<never>((_resolve, reject) => {
		onAbort = () => reject(new DOMException("Aborted", "AbortError"));
		signal.addEventListener("abort", onAbort, { once: true });
	});
	return Promise.race([iterator.next(), aborted]).finally(() => {
		signal.removeEventListener("abort", onAbort);
	});
}

async function runHandshake(
	requestSignal: AbortSignal,
	strong: EffectiveSlot,
	deps: ResolvedDeps,
): Promise<HandshakeResult> {
	if (requestSignal.aborted) return failure("cancelled");
	const spec: ResolvedModelSpec = {
		provider: strong.provider,
		id: strong.id,
		...(strong.thinkingLevel !== undefined ? { thinkingLevel: strong.thinkingLevel } : {}),
	};
	let engine: PiEngine;
	try {
		engine = deps.engineForSpec(spec);
	} catch (error) {
		return classifyError(error);
	}
	// 防御性检查：引擎必须仍指向保存的模型，不能静默回退到其他目标。
	if (!engine || !engine.model || engine.model.provider !== strong.provider || engine.model.id !== strong.id) {
		return failure("model_unavailable");
	}
	if (requestSignal.aborted) return failure("cancelled");

	const controller = new AbortController();
	let timedOut = false;
	let iterator: AsyncIterator<AssistantMessageEvent> | undefined;
	let terminal: "done" | "error" | undefined;
	let status: number | undefined;
	let errorText = "";
	let hasText = false;
	const timeoutMs = Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0 ? deps.timeoutMs : CONNECTION_CHECK_TIMEOUT_MS;
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort();
	}, timeoutMs);
	const onRequestAbort = () => controller.abort();
	requestSignal.addEventListener("abort", onRequestAbort, { once: true });
	if (requestSignal.aborted) controller.abort();
	const options: SimpleStreamOptions = {
		signal: controller.signal,
		maxTokens: CONNECTION_CHECK_MAX_TOKENS,
		temperature: 0,
		maxRetries: 0,
		onResponse: response => {
			if (response?.status >= 400) status = response.status;
		},
		sessionId: `connection_check_${crypto.randomUUID()}`,
	};
	try {
		const stream = await engine.streamFn(
			engine.model,
			normalizeContext({
				systemPrompt: HANDSHAKE_SYSTEM_PROMPT,
				messages: [{ role: "user", content: HANDSHAKE_USER_PROMPT, timestamp: Date.now() }],
			}),
			options,
		);
		iterator = stream[Symbol.asyncIterator]();
		for (;;) {
			const next = await nextWithAbort(iterator, controller.signal);
			if (next.done) break;
			const event = next.value;
			if (event.type === "text_delta") {
				if (typeof event.delta === "string" && event.delta.trim()) hasText = true;
			} else if (event.type === "text_end") {
				if (typeof event.content === "string" && event.content.trim()) hasText = true;
			} else if (event.type === "done") {
				terminal = "done";
				if (messageHasText(event.message)) hasText = true;
				if (event.message?.stopReason === "error" || event.message?.stopReason === "aborted") {
					terminal = "error";
					errorText = event.message.errorMessage ?? "";
				}
				break;
			} else if (event.type === "error") {
				terminal = "error";
				errorText = event.error?.errorMessage ?? event.reason ?? "";
				break;
			}
		}
	} catch (error) {
		if (timedOut) return failure("timeout");
		if (requestSignal.aborted) return failure("cancelled");
		return classifyError(error, status);
	} finally {
		clearTimeout(timer);
		requestSignal.removeEventListener("abort", onRequestAbort);
		// 只有异常中止（超时/取消/提前退出）才主动关闭迭代器；正常终态由流自行结束。
		if (terminal === undefined && iterator?.return) {
			try {
				void Promise.resolve(iterator.return()).catch(() => undefined);
			} catch {
				/* 关闭是尽力而为 */
			}
		}
	}
	if (timedOut) return failure("timeout");
	if (requestSignal.aborted || controller.signal.aborted) return failure("cancelled");
	if (terminal === "error" || status !== undefined) return classifyError(errorText, status);
	if (terminal !== "done") return failure("network_error");
	if (!hasText) return failure("model_unavailable");
	return { ok: true };
}

/** 可注入依赖的核心入口（测试直接驱动；路由只暴露生产版本）。 */
export async function verifyLearningConnection(
	request: Request,
	overrides: LearningConnectionDeps = {},
): Promise<Response> {
	const deps = resolveDeps(overrides);
	if (deps.publicDemo()) return responseFor("public_demo");
	if (!(await isStrictEmptyObjectBody(request))) return responseFor("invalid_request");
	if (request.signal.aborted) return responseFor("cancelled");

	let strong: EffectiveSlot | null;
	try {
		strong = deps.readStrong();
	} catch {
		return responseFor("provider_error");
	}
	if (!strong) return responseFor("not_configured", "还没有连接文字模型，请先选择模型服务或本机模型。");
	if (!KEY_PROVIDERS.has(strong.provider)) {
		return responseFor(
			"model_unavailable",
			BLOCKED_EXTERNAL_PROVIDERS.has(strong.provider)
				? "文字模型使用了订阅账户或外部程序，暂时无法在这里验证。可以直接开始学习。"
				: "当前文字模型暂不支持连接验证，请检查所选服务。",
		);
	}
	let keyPresent = false;
	try {
		keyPresent = deps.keyPresent(strong.provider);
	} catch {
		return responseFor("provider_error");
	}
	if (!keyPresent) return responseFor("not_configured", "请先在设置中填写文字模型的 API 密钥或本机服务地址。");

	const lock = connectionState();
	// 先同步占锁再做任何异步工作，保证并发/重复点击不会启动第二次计费请求。
	if (lock.active) return responseFor("busy");
	lock.active = true;
	const startedAt = deps.now();
	try {
		const result = await runHandshake(request.signal, strong, deps);
		if (!result.ok) return responseFor(result.code, result.error);
		const elapsedMs = Math.max(0, Math.round(deps.now() - startedAt));
		return Response.json(
			{ ok: true, provider: strong.provider, model: strong.id, elapsedMs },
			{ headers: NO_STORE_HEADERS },
		);
	} catch {
		return responseFor("provider_error");
	} finally {
		lock.active = false;
	}
}

/** POST /api/huoran/connection 的生产入口。 */
export function learningConnectionPost(request: Request): Promise<Response> {
	return verifyLearningConnection(request);
}
