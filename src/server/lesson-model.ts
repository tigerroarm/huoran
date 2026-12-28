import { normalizeContext, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { piEngineForSpec, type ResolvedModelSpec } from "../agent/models.ts";
import { classifyModelFailure, MODEL_FAILURE_MESSAGES, type ModelFailureCode } from "../core/model-failure.ts";
import { trackLessonUsage, type LessonUsageOperation } from "./lesson-usage.ts";

export class LessonModelError extends Error {
	constructor(readonly code: ModelFailureCode) {
		super(MODEL_FAILURE_MESSAGES[code]);
	}
}

export function lessonModelMessage(error: unknown): string {
	return error instanceof LessonModelError ? error.message : MODEL_FAILURE_MESSAGES[classifyModelFailure(error)];
}

function raceWithAbort<T>(
	promise: Promise<T>,
	signal: AbortSignal,
	onAbort: () => Error,
): Promise<T> {
	if (signal.aborted) {
		promise.catch(() => {});
		return Promise.reject(onAbort());
	}
	return new Promise<T>((resolve, reject) => {
		let settled = false;
		const finish = (action: () => void) => {
			if (settled) return;
			settled = true;
			signal.removeEventListener("abort", onAbortHandler);
			action();
		};
		const onAbortHandler = () => finish(() => reject(onAbort()));
		signal.addEventListener("abort", onAbortHandler, { once: true });
		promise.then(
			(value) => finish(() => resolve(value)),
			(error) => finish(() => reject(error)),
		);
	});
}

interface LessonRequest {
	spec: ResolvedModelSpec;
	operation: LessonUsageOperation;
	system: string;
	data: string;
	signal: AbortSignal;
	timeoutMs: number;
	maxChars: number;
	maxTokens?: number;
}

/** 一次明确请求只发起一次生成。响应不完整时，调用方不得解析或落盘已有片段。 */
export async function requestLessonText(request: LessonRequest): Promise<string> {
	const { signal, operation, spec } = request;
	signal.throwIfAborted();
	const stop = new AbortController();
	const combined = AbortSignal.any([signal, stop.signal]);
	let status: number | undefined;
	try {
		const engine = piEngineForSpec(spec, false);
		const usage = trackLessonUsage(operation, engine.model);
		try {
			const maxTokens = request.maxTokens ?? 4096;
			const options: SimpleStreamOptions = {
				sessionId: operation + "_" + crypto.randomUUID(),
				signal: combined,
				maxRetries: 0,
				maxTokens: Math.min(engine.model.maxTokens || maxTokens, maxTokens),
				timeoutMs: request.timeoutMs,
				onResponse: response => {
					if (response?.status >= 400) status = response.status;
				},
			};
			const stream = engine.streamFn(engine.model, normalizeContext({
				systemPrompt: request.system,
				messages: [{ role: "user", content: request.data, timestamp: Date.now() }],
			}), options);
			const iterator = stream[Symbol.asyncIterator]();
			let finished = false;
			let text = "";
			try {
				for (;;) {
					const next = await raceWithAbort(iterator.next(), combined, () => new DOMException("Aborted", "AbortError"));
					if (next.done) throw new LessonModelError("stream_error");
					const event = next.value;
					usage.observe(event);
					if (event.type === "text_delta") {
						text += event.delta;
						if (text.length > request.maxChars) throw new LessonModelError("too_large");
					} else if (event.type === "error") {
						throw new LessonModelError(classifyModelFailure(event.error, status, true));
					} else if (event.type === "done") {
						finished = true;
						signal.throwIfAborted();
						if (event.reason === "length") throw new LessonModelError("too_large");
						if (event.reason !== "stop") throw new LessonModelError("stream_error");
						return text;
					}
				}
			} finally {
				// 限额触发时同步停止网络读取。上游不响应取消也不能阻塞清锁。
				if (!finished) {
					stop.abort();
					try {
						void Promise.resolve(iterator.return?.()).catch(() => {});
					} catch { /* 不用关闭异常覆盖本次请求的真实失败原因。 */ }
				}
			}
		} finally {
			usage.finish();
		}
	} catch (error) {
		signal.throwIfAborted();
		if (error instanceof LessonModelError) throw error;
		throw new LessonModelError(classifyModelFailure(error, status));
	}
}
