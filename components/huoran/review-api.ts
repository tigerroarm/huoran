import type { LearningCommand, LearningResult, LearningSnapshot } from "@/src/core";

export const LEARNING_API_PATH = "/api/huoran/learning";

export class LearningApiError extends Error {
	readonly status: number;

	constructor(message: string, status = 500) {
		super(message);
		this.name = "LearningApiError";
		this.status = status;
	}
}

export interface FetchSnapshotOptions {
	timeZone: string;
	minutes: number;
	courseId?: string;
	signal?: AbortSignal;
	fetchImpl?: typeof fetch;
}

/** 读取浏览器所在 IANA 时区，服务端或极简测试环境安全回退到东八区。 */
export function resolveClientTimeZone(): string {
	try {
		const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
		if (tz && tz.trim().length > 0) return tz;
	} catch {
		// 忽略环境差异，回退至默认时区
	}
	return "Asia/Shanghai";
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
	try {
		const body = (await response.json()) as { error?: unknown };
		if (typeof body?.error === "string" && body.error.trim().length > 0) {
			return body.error.trim();
		}
	} catch {
		// 非 JSON 错误体直接回退到默认提示
	}
	return fallback;
}

/**
 * 拉取今日学习与错题快照。
 * 约定：GET /api/huoran/learning?timeZone=IANA&minutes=10&courseId=可选
 */
export async function fetchLearningSnapshot({
	timeZone,
	minutes,
	courseId,
	signal,
	fetchImpl = fetch,
}: FetchSnapshotOptions): Promise<LearningSnapshot> {
	const params = new URLSearchParams();
	params.set("timeZone", timeZone);
	params.set("minutes", String(minutes));
	if (courseId && courseId.trim().length > 0) {
		params.set("courseId", courseId.trim());
	}

	const response = await fetchImpl(`${LEARNING_API_PATH}?${params.toString()}`, {
		method: "GET",
		cache: "no-store",
		signal,
	});
	if (!response.ok) {
		const message = await readErrorMessage(response, "暂时无法读取学习进度，请稍后重试。");
		throw new LearningApiError(message, response.status);
	}
	return (await response.json()) as LearningSnapshot;
}

/**
 * 提交真实学习动作（start / hint / solution / answer / generate 等）。
 * 约束：前端绝不提前拦截无密钥状态，确保已有题目零密钥即可作答；若需要调用模型生成新题而未配密钥，由服务端返回具体错误。
 */
export async function sendLearningCommand(
	command: LearningCommand,
	fetchImpl: typeof fetch = fetch,
): Promise<LearningResult> {
	const response = await fetchImpl(LEARNING_API_PATH, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(command),
	});
	if (!response.ok) {
		const message = await readErrorMessage(response, "操作未能完成，请稍后重试。");
		throw new LearningApiError(message, response.status);
	}
	return (await response.json()) as LearningResult;
}
