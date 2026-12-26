import type { LearningCommand, LearningResult, LearningSnapshot, ReviewLearningSnapshot } from "@/src/core";

export const LEARNING_API_PATH = "/api/huoran/learning";

/** 模拟考试命令契约（与后端扩展的 LearningCommand 结构一致）。 */
export type ExamLearningCommand =
	| { action: "exam-start"; courseId: string }
	| { action: "exam-save"; examId: string; questionId: string; choice: number; reasoning?: string }
	| { action: "exam-submit"; examId: string }
	| { action: "exam-get"; examId: string };

export type ReviewLearningCommand = LearningCommand | ExamLearningCommand;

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

function buildSnapshotParams(
	view: "review" | undefined,
	{ timeZone, minutes, courseId }: Pick<FetchSnapshotOptions, "timeZone" | "minutes" | "courseId">,
): URLSearchParams {
	const params = new URLSearchParams();
	if (view) params.set("view", view);
	params.set("timeZone", timeZone);
	params.set("minutes", String(minutes));
	if (courseId && courseId.trim().length > 0) {
		params.set("courseId", courseId.trim());
	}
	return params;
}

async function requestSnapshot<T>(
	params: URLSearchParams,
	{ signal, fetchImpl = fetch }: Pick<FetchSnapshotOptions, "signal" | "fetchImpl">,
): Promise<T> {
	const response = await fetchImpl(`${LEARNING_API_PATH}?${params.toString()}`, {
		method: "GET",
		cache: "no-store",
		signal,
	});
	if (!response.ok) {
		const message = await readErrorMessage(response, "暂时无法读取学习进度，请稍后重试。");
		throw new LearningApiError(message, response.status);
	}
	return (await response.json()) as T;
}

/**
 * 拉取完整学习快照（错题本等依赖错题历史的页面）。
 * 约定：GET /api/huoran/learning?timeZone=IANA&minutes=10&courseId=可选
 */
export async function fetchLearningSnapshot(input: FetchSnapshotOptions): Promise<LearningSnapshot> {
	return requestSnapshot<LearningSnapshot>(buildSnapshotParams(undefined, input), input);
}

/**
 * 拉取复习页精简投影（view=review）：保留题面、计划与统计，不下载错题历史与完整作答记录。
 * 课程筛选始终来自服务端 courseOptions，显式指定 courseId 时也不例外。
 */
export async function fetchReviewLearningSnapshot(
	input: FetchSnapshotOptions,
): Promise<ReviewLearningSnapshot> {
	return requestSnapshot<ReviewLearningSnapshot>(buildSnapshotParams("review", input), input);
}

/**
 * 提交真实学习动作（start / hint / solution / answer / generate 等）。
 * 约束：前端绝不提前拦截无密钥状态，确保已有题目零密钥即可作答；若需要调用模型生成新题而未配密钥，由服务端返回具体错误。
 */
export async function sendLearningCommand(
	command: ReviewLearningCommand,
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

/**
 * 模拟考试动作：逐题保存、交卷与读取进度都走同一 POST 契约，不提前创建判题记录。
 */
export async function startLearningExam(
	courseId: string,
	fetchImpl: typeof fetch = fetch,
): Promise<LearningResult> {
	return sendLearningCommand({ action: "exam-start", courseId }, fetchImpl);
}

export async function saveLearningExamAnswer(
	input: { examId: string; questionId: string; choice: number; reasoning?: string },
	fetchImpl: typeof fetch = fetch,
): Promise<LearningResult> {
	return sendLearningCommand({ action: "exam-save", ...input }, fetchImpl);
}

export async function submitLearningExam(
	examId: string,
	fetchImpl: typeof fetch = fetch,
): Promise<LearningResult> {
	return sendLearningCommand({ action: "exam-submit", examId }, fetchImpl);
}

export async function fetchLearningExam(
	examId: string,
	fetchImpl: typeof fetch = fetch,
): Promise<LearningResult> {
	return sendLearningCommand({ action: "exam-get", examId }, fetchImpl);
}
