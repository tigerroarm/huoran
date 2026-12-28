import type { GradedAttempt, LearningExam } from "@/src/core";
import {
	getCourseQuestions,
	type CompletedRecord,
	type ReviewQueueItem,
	type ReviewSnapshot,
} from "./review-model";

export type LearningExamAnswer = LearningExam["answers"][number];

/** 单题未提交草稿：按 questionId 保留已选选项与解题思路，绝不随刷新清空。 */
export interface ExamDraft {
	choice: number | null;
	reasoning: string;
	guessed?: boolean;
}

/** 跨窗口 409 同步后，若某题已在别处锁定或交卷，则保留本窗口未提交原草稿供学生主动核对。 */
export interface ExamDraftConflict {
	questionId: string;
	draft: ExamDraft;
}

export const EMPTY_EXAM_DRAFT: ExamDraft = { choice: null, reasoning: "" };

export interface LearningExamHistoryItem {
	id: string;
	courseId: string;
	startedAt: number;
	submittedAt: number;
	total: number;
	answered: number;
	correct: number;
}

export interface LearningExamHistoryPage {
	exams: LearningExamHistoryItem[];
	nextOffset: number | null;
}

export const EXAM_HISTORY_PATH = "/api/huoran/learning/exams";
export const EXAM_HISTORY_PAGE_SIZE = 10;

/** 构造课程历次已交卷成绩分页地址，严格按后端约定的 courseId/offset/limit 参数顺序。 */
export function buildExamHistoryUrl(
	courseId: string,
	offset = 0,
	limit = EXAM_HISTORY_PAGE_SIZE,
): string {
	const safeOffset = Math.max(0, Math.trunc(offset));
	const safeLimit = Math.max(1, Math.trunc(limit));
	return `${EXAM_HISTORY_PATH}?courseId=${encodeURIComponent(courseId)}&offset=${safeOffset}&limit=${safeLimit}`;
}

/** 模拟考试可分享地址：进行中的考试不带 exam，已交卷恢复报告时带 exam。 */
export function buildExamReviewUrl(courseId: string, examId?: string | null): string {
	const parts = ["mode=exam"];
	if (courseId && courseId.trim().length > 0) parts.push(`course=${encodeURIComponent(courseId.trim())}`);
	if (examId && examId.trim().length > 0) parts.push(`exam=${encodeURIComponent(examId.trim())}`);
	return `/review?${parts.join("&")}`;
}

/**
 * 构造日常复习可分享地址：同步 course（选全部移除）与有效 minutes，
 * 始终清除上一门课的 topic、question、exam、mode，避免刷新回跳旧课或旧焦点。
 */
export function buildReviewUrl(courseId?: string | null, minutes?: number | null): string {
	const parts: string[] = [];
	const trimmed = courseId?.trim();
	if (trimmed) parts.push(`course=${encodeURIComponent(trimmed)}`);
	if (typeof minutes === "number" && Number.isFinite(minutes)) {
		const normalized = Math.trunc(minutes);
		if (normalized > 0) parts.push(`minutes=${normalized}`);
	}
	return parts.length > 0 ? `/review?${parts.join("&")}` : "/review";
}

/** 只替换地址栏，不触发服务端导航或重新挂载当前作答界面。 */
export function replaceReviewUrl(next: string): void {
	if (typeof window === "undefined" || !window.location || !window.history?.replaceState) return;
	try {
		const current = new URL(window.location.href);
		if (current.protocol !== "http:" && current.protocol !== "https:") return;
		if (`${current.pathname}${current.search}${current.hash}` === next) return;
		window.history.replaceState(null, "", next);
	} catch {
		// 受限或非标准地址环境下跳过同步，不影响考试本身。
	}
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function isExamHistoryItem(value: unknown): value is LearningExamHistoryItem {
	if (!value || typeof value !== "object") return false;
	const item = value as Record<string, unknown>;
	return (
		typeof item.id === "string"
		&& item.id.trim().length > 0
		&& typeof item.courseId === "string"
		&& item.courseId.trim().length > 0
		&& isFiniteNumber(item.startedAt)
		&& isFiniteNumber(item.submittedAt)
		&& isFiniteNumber(item.total)
		&& isFiniteNumber(item.answered)
		&& isFiniteNumber(item.correct)
	);
}

export function parseExamHistoryPage(raw: unknown): LearningExamHistoryPage {
	if (!raw || typeof raw !== "object") throw new Error("历次成绩返回格式异常，请稍后重试。");
	const body = raw as { exams?: unknown; nextOffset?: unknown };
	if (!Array.isArray(body.exams) || !body.exams.every(isExamHistoryItem)) {
		throw new Error("历次成绩返回格式异常，请稍后重试。");
	}
	if (
		body.nextOffset !== null
		&& (!isFiniteNumber(body.nextOffset) || !Number.isInteger(body.nextOffset) || body.nextOffset < 0)
	) {
		throw new Error("历次成绩返回格式异常，请稍后重试。");
	}
	return {
		exams: body.exams.map((item) => ({
			id: item.id,
			courseId: item.courseId,
			startedAt: item.startedAt,
			submittedAt: item.submittedAt,
			total: item.total,
			answered: item.answered,
			correct: item.correct,
		})),
		nextOffset: body.nextOffset as number | null,
	};
}

export async function fetchLearningExamHistory(input: {
	courseId: string;
	offset?: number;
	limit?: number;
	fetchImpl?: typeof fetch;
}): Promise<LearningExamHistoryPage> {
	const fetcher = input.fetchImpl ?? fetch;
	let response: Response;
	try {
		response = await fetcher(buildExamHistoryUrl(input.courseId, input.offset, input.limit), {
			method: "GET",
			cache: "no-store",
		});
	} catch (error) {
		if (error instanceof Error && error.message.trim().length > 0) throw error;
		throw new Error("网络连接失败，暂时无法读取历次成绩。");
	}
	if (!response.ok) {
		let message = "暂时无法读取历次成绩，请稍后重试。";
		try {
			const body = (await response.json()) as { error?: unknown };
			if (typeof body?.error === "string" && body.error.trim().length > 0) {
				message = body.error.trim();
			}
		} catch {
			// 非 JSON 错误体保留默认提示。
		}
		throw new Error(message);
	}
	let payload: unknown;
	try {
		payload = await response.json();
	} catch {
		throw new Error("历次成绩返回格式异常，请稍后重试。");
	}
	return parseExamHistoryPage(payload);
}

/** 从服务端试卷读取某题已保存的选择与思路；未保存返回 undefined。 */
export function findExamAnswer(
	exam: LearningExam | null | undefined,
	questionId: string,
): LearningExamAnswer | undefined {
	if (!exam) return undefined;
	return exam.answers.find((answer) => answer.questionId === questionId);
}

/** 恢复进度时定位第一道未答题；全部已答返回首题，交卷后的报告与索引无关。 */
export function firstUnansweredExamIndex(exam: Pick<LearningExam, "questionIds" | "answers">): number {
	const answered = new Set(exam.answers.map((answer) => answer.questionId));
	const index = exam.questionIds.findIndex((questionId) => !answered.has(questionId));
	return index >= 0 ? index : 0;
}

/**
 * 找下一道未答题：先向当前题之后找，再从头回绕。
 * 返回队列下标；全部题都已保存时返回 -1，由调用方走直接交卷。
 */
export function nextUnansweredExamIndex(
	queue: readonly ReviewQueueItem[],
	answeredQuestionIds: ReadonlySet<string>,
	fromIndex: number,
): number {
	const findInRange = (from: number, to: number) => {
		for (let index = from; index < to; index += 1) {
			const questionId = queue[index]?.question?.id;
			if (questionId && !answeredQuestionIds.has(questionId)) return index;
		}
		return -1;
	};
	const after = findInRange(fromIndex + 1, queue.length);
	if (after >= 0) return after;
	return findInRange(0, Math.min(fromIndex + 1, queue.length));
}

/**
 * 只用服务端真实 attempts 组装报告记录；未作答不创建占位 GradedAttempt，也不计为错题。
 * 同一题若出现多条 attempt，取时间更新的一条。
 */
export function buildExamRecords(
	queue: readonly ReviewQueueItem[],
	attempts: readonly GradedAttempt[] | undefined,
): CompletedRecord[] {
	if (!attempts || attempts.length === 0) return [];
	const latestByQuestionId = new Map<string, GradedAttempt>();
	for (const attempt of attempts) {
		const previous = latestByQuestionId.get(attempt.questionId);
		if (!previous || attempt.at >= previous.at) {
			latestByQuestionId.set(attempt.questionId, attempt);
		}
	}
	const records: CompletedRecord[] = [];
	for (const item of queue) {
		if (!item.question) continue;
		const attempt = latestByQuestionId.get(item.question.id);
		if (!attempt) continue;
		records.push({ itemKey: item.key, question: item.question, attempt });
	}
	return records;
}

/**
 * 合并 exam-save 响应。服务端返回的整卷优先，但保留已保存的其它答案，
 * 并把刚保存的本题答案补齐，避免后端只回传部分进度时客户端误判未保存。
 */
export function mergeSavedExamAnswer(
	current: LearningExam,
	returned: LearningExam | undefined,
	saved: LearningExamAnswer,
): LearningExam {
	const base = returned && returned.id === current.id ? returned : current;
	const merged = new Map<string, LearningExamAnswer>();
	for (const answer of current.answers) merged.set(answer.questionId, answer);
	for (const answer of base.answers ?? []) merged.set(answer.questionId, answer);
	merged.set(saved.questionId, saved);
	return {
		...current,
		...base,
		id: current.id,
		answers: [...merged.values()],
	};
}

/** 题目在 exam.questionIds 中是否缺少快照映射，用于刷新补拉完整快照。 */
export function hasMissingExamQuestions(
	snapshotQuestionIds: ReadonlySet<string>,
	exam: Pick<LearningExam, "questionIds">,
): boolean {
	return exam.questionIds.some((questionId) => !snapshotQuestionIds.has(questionId));
}

/** 判断某题是否存在学生已输入但尚未提交的选择或思路。 */
export function hasExamDraftContent(draft: ExamDraft | undefined): boolean {
	if (!draft) return false;
	return draft.choice !== null || draft.reasoning.trim().length > 0 || !!draft.guessed;
}

/**
 * 计算当前已加载题库中尚未纳入冻结空白卷的本课可用新题数量。
 * 约束：仅当试卷未交卷且零锁定答案时返回可更新新题数；存在锁定答案或已交卷一律返回 0；
 * 暂停题不属于可用新题，不能虚增更新提示里的题数。
 */
export function countPendingExamQuestions(
	snapshot: ReviewSnapshot,
	exam: Pick<LearningExam, "courseId" | "questionIds" | "answers" | "submittedAt"> | null | undefined,
): number {
	if (!exam || exam.submittedAt !== undefined || exam.answers.length > 0) return 0;
	const frozenIds = new Set(exam.questionIds);
	let pending = 0;
	for (const question of getCourseQuestions(snapshot, exam.courseId)) {
		if (!frozenIds.has(question.id)) pending += 1;
	}
	return pending;
}

function isDraftConflictingWithRecorded(
	draft: ExamDraft,
	recorded: { choice: number; reasoning?: string; guessed?: boolean },
): boolean {
	const localReasoning = draft.reasoning.trim();
	const serverReasoning = (recorded.reasoning ?? "").trim();
	const choiceDiffers = draft.choice !== null && draft.choice !== recorded.choice;
	const reasoningDiffers = localReasoning.length > 0 && localReasoning !== serverReasoning;
	return choiceDiffers || reasoningDiffers || !!draft.guessed !== !!recorded.guessed;
}

/**
 * 409 重取最新试卷后整理本地未提交草稿：
 * 1. 未交卷且该题仍未锁定 -> 保留为可编辑草稿，绝不清空或代替提交；
 * 2. 该题已在别处锁定且选择或思路不同 -> 转存到 conflicts 供学生对照原思路；
 * 3. 试卷已在别处交卷 -> 未作答题或与正式作答不一致的本地草稿均转存到 conflicts 供核对；
 * 4. 与服务端已落库答案完全一致 -> 无需重复冲突提示，直接清理草稿。
 */
export function reconcileExamDrafts(
	drafts: Record<string, ExamDraft>,
	latestExam: Pick<LearningExam, "answers" | "submittedAt" | "attempts">,
): {
	editableDrafts: Record<string, ExamDraft>;
	conflicts: Record<string, ExamDraftConflict>;
} {
	const editableDrafts: Record<string, ExamDraft> = {};
	const conflicts: Record<string, ExamDraftConflict> = {};
	const answersByQuestionId = new Map(
		latestExam.answers.map((answer) => [answer.questionId, answer]),
	);
	const attemptsByQuestionId = new Map<string, GradedAttempt>();
	for (const attempt of latestExam.attempts ?? []) {
		const previous = attemptsByQuestionId.get(attempt.questionId);
		if (!previous || attempt.at >= previous.at) {
			attemptsByQuestionId.set(attempt.questionId, attempt);
		}
	}
	const submitted = latestExam.submittedAt !== undefined;

	for (const [questionId, draft] of Object.entries(drafts)) {
		if (!hasExamDraftContent(draft)) continue;
		const normalizedDraft: ExamDraft = {
			choice: draft.choice,
			reasoning: draft.reasoning,
			...(draft.guessed && { guessed: true }),
		};
		const recorded = attemptsByQuestionId.get(questionId) ?? answersByQuestionId.get(questionId);
		if (submitted) {
			if (!recorded || isDraftConflictingWithRecorded(normalizedDraft, recorded)) {
				conflicts[questionId] = { questionId, draft: normalizedDraft };
			}
			continue;
		}
		if (!recorded) {
			editableDrafts[questionId] = normalizedDraft;
			continue;
		}
		if (isDraftConflictingWithRecorded(normalizedDraft, recorded)) {
			conflicts[questionId] = { questionId, draft: normalizedDraft };
		}
	}

	return { editableDrafts, conflicts };
}

/**
 * 刷新或重载试卷后定位当前题：优先停留在学生原本正在看的题目，
 * 若无法定位再退回第一道未答题，避免更新空白卷或同步冲突后把用户拉离当前草稿。
 */
export function resolveExamActiveIndex(
	exam: Pick<LearningExam, "questionIds" | "answers">,
	preferredQuestionId: string | undefined,
): number {
	if (preferredQuestionId) {
		const index = exam.questionIds.indexOf(preferredQuestionId);
		if (index >= 0) return index;
	}
	return firstUnansweredExamIndex(exam);
}
