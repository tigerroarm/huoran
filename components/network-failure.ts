/**
 * 浏览器网络层失败的统一判定与提示。
 *
 * 只在 fetch 直接 reject 的捕获点打标（来源判定），避免用正则扫描服务端/模型错误文本；
 * 提示明确建议重连并先核对是否已送达，不推断请求一定未送达。
 */

export const NETWORK_FAILURE_GUIDANCE =
	"网络连接失败，请检查网络后重连；重试前先确认刚才的内容是否已送达。";
export const OFFLINE_FAILURE_GUIDANCE =
	"当前处于离线状态，请检查网络后重连；重试前先确认刚才的内容是否已送达。";

function browserOffline(): boolean {
	try {
		return typeof navigator !== "undefined" && navigator.onLine === false;
	} catch {
		return false;
	}
}

/** Abort 是主动取消，不是网络失败；保留原始错误交给既有取消路径。 */
function isAbortError(error: unknown, signal?: AbortSignal | null): boolean {
	if (signal?.aborted) return true;
	return !!error && typeof error === "object" && (error as { name?: unknown }).name === "AbortError";
}

/** 标记 fetch 调用本身抛出的传输失败，message 保留原始文本供内部诊断。 */
export class FetchNetworkFailure extends Error {
	readonly offline: boolean;

	constructor(cause: unknown, offline: boolean) {
		super(cause instanceof Error ? cause.message : String(cause), { cause });
		this.name = "FetchNetworkFailure";
		this.offline = offline;
	}
}

export function markFetchFailure(error: unknown, signal?: AbortSignal | null): unknown {
	if (isAbortError(error, signal)) return error;
	if (error instanceof FetchNetworkFailure) return error;
	return new FetchNetworkFailure(error, browserOffline());
}

export function isFetchNetworkFailure(error: unknown): error is FetchNetworkFailure {
	return error instanceof FetchNetworkFailure;
}

/** 仅对已打标的传输失败返回中文指引；其它错误返回 null，由调用方原样展示。 */
export function networkFailureGuidance(error: unknown): string | null {
	if (!isFetchNetworkFailure(error)) return null;
	return error.offline ? OFFLINE_FAILURE_GUIDANCE : NETWORK_FAILURE_GUIDANCE;
}

/** 把捕获到的错误转成界面文案：网络失败用指引，其余保留真实错误。 */
export function userFacingErrorMessage(error: unknown, fallback: string): string {
	const guidance = networkFailureGuidance(error);
	if (guidance) return guidance;
	if (error instanceof Error && error.message) return error.message;
	return fallback;
}
