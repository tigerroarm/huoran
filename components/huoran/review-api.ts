import type { LearningCommand, LearningResult, LearningSnapshot, ReviewLearningSnapshot } from "@/src/core";

export const LEARNING_API_PATH = "/api/huoran/learning";

/** 模拟考试命令契约（与后端扩展的 LearningCommand 结构一致）。 */
export type ExamLearningCommand =
	| { action: "exam-start"; courseId: string }
	| { action: "exam-refresh"; examId: string }
	| {
		action: "exam-save";
		examId: string;
		questionId: string;
		choice: number;
		reasoning?: string;
		expectedQuestionCount?: number;
	}
	| { action: "exam-submit"; examId: string; expectedQuestionCount?: number }
	/**
	 * openReport 仅表示"学生明确打开了已交卷报告"；服务端只对已交卷整份报告里实际已答题记录查看，
	 * 未交卷一律忽略。同步/轮询/冲突检查等无意图读取绝不能带它。
	 */
	| { action: "exam-get"; examId: string; openReport?: true };

/** 学生手动暂停/恢复单题；相同状态重复提交保持幂等，不触发模型调用。 */
export type PauseQuestionCommand = {
	action: "pause-question";
	questionId: string;
	paused: boolean;
};

/** 暂停命令仅回传题目编号与当前暂停状态，不返回题干、解析或掌握证据。 */
export interface PauseQuestionResult {
	questionId: string;
	paused: boolean;
}

export type ReviewLearningCommand = LearningCommand | ExamLearningCommand | PauseQuestionCommand;

/** 兼容合并前 core 尚未声明 paused 的返回类型；暂停命令校验后只返回 questionId 与 paused。 */
export type ReviewLearningResult = LearningResult & { paused?: boolean };

/** 服务端结构化冲突码：当前题的共享未提交会话已在其他窗口结束或提交。 */
export const SESSION_CLOSED_CONFLICT_CODE = "session_closed";

/** 服务端结构化冲突码：模拟试卷题数、锁定状态或交卷状态已在其他窗口变化。 */
export const EXAM_CHANGED_CONFLICT_CODE = "exam_changed";

export class LearningApiError extends Error {
	readonly status: number;
	readonly code?: string;

	constructor(message: string, status = 500, code?: string) {
		super(message);
		this.name = "LearningApiError";
		this.status = status;
		if (code !== undefined) this.code = code;
	}
}

/** 仅依据 HTTP 409 与结构化 code 识别已结束会话冲突，绝不靠正则猜错误文案。 */
export function isSessionClosedConflict(error: unknown): error is LearningApiError {
	return error instanceof LearningApiError
		&& error.status === 409
		&& error.code === SESSION_CLOSED_CONFLICT_CODE;
}

/** 仅依据 HTTP 409 与结构化 code 识别模拟试卷已变化冲突，绝不依赖猜测后端中文文案。 */
export function isExamChangedConflict(error: unknown): error is LearningApiError {
	return error instanceof LearningApiError
		&& error.status === 409
		&& error.code === EXAM_CHANGED_CONFLICT_CODE;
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

async function readErrorDetail(
	response: Response,
	fallback: string,
): Promise<{ message: string; code?: string }> {
	try {
		const body = (await response.json()) as { error?: unknown; code?: unknown };
		const message = typeof body?.error === "string" && body.error.trim().length > 0
			? body.error.trim()
			: fallback;
		const code = typeof body?.code === "string" && body.code.trim().length > 0
			? body.code.trim()
			: undefined;
		return code ? { message, code } : { message };
	} catch {
		// 非 JSON 错误体直接回退到默认提示
	}
	return { message: fallback };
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
		const detail = await readErrorDetail(response, "暂时无法读取学习进度，请稍后重试。");
		throw new LearningApiError(detail.message, response.status, detail.code);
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
export function sendLearningCommand(
	command: PauseQuestionCommand,
	fetchImpl?: typeof fetch,
): Promise<PauseQuestionResult>;
export function sendLearningCommand(
	command: ReviewLearningCommand,
	fetchImpl?: typeof fetch,
): Promise<ReviewLearningResult>;
export async function sendLearningCommand(
	command: ReviewLearningCommand,
	fetchImpl: typeof fetch = fetch,
): Promise<ReviewLearningResult | PauseQuestionResult> {
	const response = await fetchImpl(LEARNING_API_PATH, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(command),
	});
	if (!response.ok) {
		const detail = await readErrorDetail(response, "操作未能完成，请稍后重试。");
		throw new LearningApiError(detail.message, response.status, detail.code);
	}
	const payload = (await response.json()) as ReviewLearningResult | PauseQuestionResult;
	if (command.action === "pause-question") {
		const result = payload as Partial<PauseQuestionResult>;
		if (
			typeof result?.questionId !== "string"
			|| result.questionId.trim().length === 0
			|| typeof result.paused !== "boolean"
		) {
			throw new LearningApiError("暂停状态返回格式异常，请稍后重试。", 502);
		}
		return { questionId: result.questionId, paused: result.paused };
	}
	return payload as ReviewLearningResult;
}

/** 幂等暂停或恢复一道题；失败时沿用统一异常，不吞掉错误。 */
export async function setQuestionPaused(
	questionId: string,
	paused: boolean,
	fetchImpl: typeof fetch = fetch,
): Promise<PauseQuestionResult> {
	return sendLearningCommand({ action: "pause-question", questionId, paused }, fetchImpl);
}

/**
 * 模拟考试动作：空白卷更新、逐题保存、交卷与读取进度都走同一 POST 契约，不提前创建判题记录。
 * 兼容旧命令调用：未传 expectedQuestionCount 时保持原有请求体字段不变。
 */
export async function startLearningExam(
	courseId: string,
	fetchImpl: typeof fetch = fetch,
): Promise<LearningResult> {
	return sendLearningCommand({ action: "exam-start", courseId }, fetchImpl);
}

/** 仅在当前空白卷零锁定答案时由学生主动触发，同 examId 只追加新题、不变时幂等。 */
export async function refreshLearningExam(
	examId: string,
	fetchImpl: typeof fetch = fetch,
): Promise<LearningResult> {
	return sendLearningCommand({ action: "exam-refresh", examId }, fetchImpl);
}

export async function saveLearningExamAnswer(
	input: {
		examId: string;
		questionId: string;
		choice: number;
		reasoning?: string;
		expectedQuestionCount?: number;
	},
	fetchImpl: typeof fetch = fetch,
): Promise<LearningResult> {
	const command: Extract<ExamLearningCommand, { action: "exam-save" }> = {
		action: "exam-save",
		examId: input.examId,
		questionId: input.questionId,
		choice: input.choice,
		...(input.reasoning !== undefined ? { reasoning: input.reasoning } : {}),
		...(input.expectedQuestionCount !== undefined
			? { expectedQuestionCount: input.expectedQuestionCount }
			: {}),
	};
	return sendLearningCommand(command, fetchImpl);
}

export async function submitLearningExam(
	examId: string,
	fetchImpl: typeof fetch = fetch,
	options?: { expectedQuestionCount?: number },
): Promise<LearningResult> {
	const command: Extract<ExamLearningCommand, { action: "exam-submit" }> = {
		action: "exam-submit",
		examId,
		...(options?.expectedQuestionCount !== undefined
			? { expectedQuestionCount: options.expectedQuestionCount }
			: {}),
	};
	return sendLearningCommand(command, fetchImpl);
}

export async function fetchLearningExam(
	examId: string,
	fetchImpl: typeof fetch = fetch,
	options?: { openReport?: boolean },
): Promise<LearningResult> {
	return sendLearningCommand(
		{ action: "exam-get", examId, ...(options?.openReport === true ? { openReport: true as const } : {}) },
		fetchImpl,
	);
}
