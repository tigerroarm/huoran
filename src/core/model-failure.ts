/** 模型响应只在内存里分类。不得把服务商原文、地址或认证信息带入学习记录。 */
export type ModelFailureCode =
	| "model_unconfigured" | "model_unavailable" | "timeout" | "auth" | "quota" | "rate_limit" | "network"
	| "stream_error" | "too_large" | "provider_error";

export const MODEL_FAILURE_MESSAGES: Record<ModelFailureCode, string> = {
	model_unconfigured: "请先在设置中连接文字模型，再重试。",
	model_unavailable: "找不到所选模型或接口，请核对模型名称和服务地址。",
	timeout: "模型响应超时，请稍后重试。",
	auth: "模型认证失败，请检查 API 密钥或登录状态后重试。",
	quota: "模型账户余额不足或额度已用尽。请核对账户余额，或等待额度恢复后重试。",
	rate_limit: "模型服务请求过于频繁，请稍后重试。",
	network: "连接模型服务失败，请检查网络后重试。",
	stream_error: "模型响应中断，请稍后重试。",
	too_large: "模型请求或返回内容超过长度限制，请缩小范围后重试；如上下文不足，可换用支持更长上下文的模型。",
	provider_error: "模型服务暂时不可用，请稍后重试。",
};

const QUOTA_CODE_PATTERNS = [
	"insufficient_quota",
	"quota_exceeded",
	"billing_hard_limit_reached",
	"billing_not_active",
	"insufficient_balance",
	"insufficient_credit",
	"out_of_credits",
	"payment_required",
	"balance_insufficient",
	"gousagelimiterror",
];

const AUTH_CODE_PATTERNS = [
	"unauthorized",
	"invalid_api_key",
	"incorrect_api_key",
	"authentication_error",
	"authentication_failed",
	"forbidden",
	"permission_denied",
];

const RATE_CODE_PATTERNS = [
	"rate_limit",
	"rate_limit_exceeded",
	"rate_limited",
	"too_many_requests",
	"throttled",
];

const NOT_CONFIGURED_CODE_PATTERNS = [
	"not_configured",
	"model_unconfigured",
	"provider_not_configured",
	"no_api_key",
	"missing_api_key",
];

const TIMEOUT_CODE_PATTERNS = ["timeout", "timed_out", "etimedout", "request_timeout"];
const NETWORK_CODE_PATTERNS = [
	"econnrefused",
	"econnreset",
	"enotfound",
	"eai_again",
	"enetunreach",
	"ehostunreach",
	"econnaborted",
	"epipe",
	"und_err_connect_timeout",
	"und_err_socket",
	"network_error",
	"fetch_error",
];

const NOT_CONFIGURED_MESSAGE = /\bprovider is not configured\b|\bno api key\b|\bapi key (?:is )?(?:missing|not (?:set|configured))\b|未配置.*(?:模型|密钥)|尚未配置.*(?:模型|密钥)|模型.*未配置/i;
const QUOTA_MESSAGE = /\binsufficient[_ ]quota\b|\bquota[_ ]exceeded\b|\bexceeded your current quota\b|\bbilling[_ ]hard[_ ]limit\b|\binsufficient[_ ]balance\b|\bpayment required\b|余额不足|额度(?:已)?用尽|账户欠费/i;
const AUTH_MESSAGE = /\bunauthorized\b|\binvalid api key\b|\bincorrect api key\b|\bauthentication (?:failed|error)\b|\bforbidden\b|\bpermission denied\b|认证失败|密钥无效|未授权/i;
const RATE_MESSAGE = /\brate[ _-]?limit(?:ed|ing)?\b|\btoo many requests\b|\bthrottl(?:ed|ing)\b|请求过于频繁|触发限流/i;
const TIMEOUT_MESSAGE = /\btimed? ?out\b|\btimeout\b|\betimedout\b|超时/i;
const TOO_LARGE_CODE_PATTERNS = ["exceed_context_size_error", "context_length_exceeded", "request_too_large"];
const TOO_LARGE_MESSAGE = /\b(?:payload|request entity|response|output) too large\b|\btoo large\b|\bmaximum context length\b|\bexceeds the available context size\b|"type"\s*:\s*"exceed_context_size_error"|内容过长|超出.*长度/i;
const NETWORK_MESSAGE = /\bfetch failed\b|\beconnrefused\b|\beconnreset\b|\benotfound\b|\beai_again\b|\bnetwork error\b|\bconnection (?:refused|reset|closed|error)\b|\bsocket hang up\b|\bgetaddrinfo\b|\bclient network socket disconnected\b|\btls\b|\bcertificate\b|网络(?:异常|错误|连接失败)|连接.*(?:失败|断开)/i;

function errorRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

function messageOf(value: unknown, depth = 0): string {
	if (depth > 3) return "";
	if (typeof value === "string") return value;
	const record = errorRecord(value);
	if (!record) return "";
	for (const key of ["errorMessage", "message", "error_description", "detail"]) {
		const candidate = record[key];
		if (typeof candidate === "string" && candidate.trim()) return candidate;
	}
	if (record.error !== undefined) {
		const nested = messageOf(record.error, depth + 1);
		if (nested) return nested;
	}
	if (record.cause !== undefined) {
		const nested = messageOf(record.cause, depth + 1);
		if (nested) return nested;
	}
	return "";
}

function statusFromValue(value: unknown, depth = 0): number | undefined {
	if (depth > 4) return undefined;
	const record = errorRecord(value);
	if (!record) return undefined;
	for (const key of ["status", "statusCode"]) {
		const candidate = record[key];
		if (typeof candidate === "number" && Number.isInteger(candidate) && candidate >= 100 && candidate <= 599) {
			return candidate;
		}
		if (typeof candidate === "string" && /^\d{3}$/.test(candidate)) return Number(candidate);
	}
	const metadata = errorRecord(record.$metadata);
	if (metadata && typeof metadata.httpStatusCode === "number") return metadata.httpStatusCode;
	const response = errorRecord(record.$response) ?? errorRecord(record.response);
	if (response && typeof response.status === "number") return response.status;
	if (response && typeof response.statusCode === "number") return response.statusCode;
	for (const key of ["error", "cause"]) {
		const nested = statusFromValue(record[key], depth + 1);
		if (nested !== undefined) return nested;
	}
	return undefined;
}

function statusFromText(text: string): number | undefined {
	if (!text) return undefined;
	const patterns = [
		/^\s*(?:[A-Za-z][\w .-]{0,48}\s*)?\((\d{3})\)\s*[:：-]/,
		/^\s*(?:\d{3}\s+)?(?:HTTP\s*)?(\d{3})\s*[:：-]\s/,
		/\b(?:HTTP|status(?:\s*code)?)\s*[:=]?\s*(\d{3})\b/i,
		/^\s*(401|402|403|404|408|413|429|500|502|503|504)\b/,
	];
	for (const pattern of patterns) {
		const match = pattern.exec(text);
		if (!match) continue;
		const value = Number(match[1]);
		if (Number.isInteger(value) && value >= 200 && value <= 599) return value;
	}
	return undefined;
}

function codesFromValue(value: unknown, depth = 0): string[] {
	if (depth > 4) return [];
	const record = errorRecord(value);
	if (!record) return [];
	const codes: string[] = [];
	for (const key of ["code", "type", "name", "errorCode"]) {
		const candidate = record[key];
		if (typeof candidate === "string" && candidate.trim()) codes.push(candidate);
		if (typeof candidate === "number" && Number.isInteger(candidate)) codes.push(String(candidate));
	}
	for (const key of ["error", "cause"]) {
		codes.push(...codesFromValue(record[key], depth + 1));
	}
	if (record.body !== undefined) {
		if (typeof record.body === "string") {
			try {
				codes.push(...codesFromValue(JSON.parse(record.body), depth + 1));
			} catch {
				// 非 JSON 响应体只用于受控关键词识别。
			}
		} else {
			codes.push(...codesFromValue(record.body, depth + 1));
		}
	}
	return codes;
}

function normalizedCodes(codes: readonly string[]): string[] {
	return codes.map((code) => code.trim().toLowerCase().replace(/[\s-]+/g, "_"));
}

function hasCodeSignal(codes: readonly string[], patterns: readonly string[]): boolean {
	return codes.some((code) => patterns.some((pattern) => code === pattern || code.startsWith(`${pattern}_`) || code.includes(pattern)));
}

function hasQuotaSignal(message: string, codes: readonly string[]): boolean {
	const text = message.toLowerCase();
	return hasCodeSignal(codes, QUOTA_CODE_PATTERNS) || QUOTA_MESSAGE.test(message)
		|| text.includes("gousagelimiterror") || text.includes("out of credits")
		|| text.includes("insufficient credit") || text.includes("credit balance too low");
}

function classifyFailureCode(input: {
	message: string;
	codes: readonly string[];
	status?: number;
	streamEvent: boolean;
}): ModelFailureCode {
	const message = input.message;
	const codes = normalizedCodes(input.codes);
	const status = input.status;

	if (status === 402) return "quota";
	if (status === 401 || status === 403) return "auth";
	if (status === 404) return "model_unavailable";
	if (status === 429) return hasQuotaSignal(message, codes) ? "quota" : "rate_limit";
	if (status === 408 || status === 504) return "timeout";
	if (status === 413) return "too_large";
	if (status !== undefined && status >= 500) return "provider_error";

	if (hasCodeSignal(codes, NOT_CONFIGURED_CODE_PATTERNS) || NOT_CONFIGURED_MESSAGE.test(message)) return "model_unconfigured";
	if (codes.includes("model_not_found")) return "model_unavailable";
	if (hasQuotaSignal(message, codes)) return "quota";
	if (hasCodeSignal(codes, AUTH_CODE_PATTERNS) || AUTH_MESSAGE.test(message)) return "auth";
	if (hasCodeSignal(codes, RATE_CODE_PATTERNS) || RATE_MESSAGE.test(message)) return "rate_limit";
	if (hasCodeSignal(codes, TIMEOUT_CODE_PATTERNS) || TIMEOUT_MESSAGE.test(message)) return "timeout";
	if (hasCodeSignal(codes, NETWORK_CODE_PATTERNS) || NETWORK_MESSAGE.test(message)) return "network";
	if (hasCodeSignal(codes, TOO_LARGE_CODE_PATTERNS) || TOO_LARGE_MESSAGE.test(message)) return "too_large";
	if (input.streamEvent && status === undefined) return "stream_error";
	return "provider_error";
}

export function classifyModelFailure(error: unknown, observedStatus?: number, streamEvent = false): ModelFailureCode {
	const message = messageOf(error);
	const status = observedStatus ?? statusFromValue(error) ?? statusFromText(message);
	return classifyFailureCode({ message, codes: codesFromValue(error), status, streamEvent });
}
