import type { GradedAttempt, LearningExam } from "@/src/core";
import type { CompletedRecord, ReviewQueueItem } from "./review-model";

export type LearningExamAnswer = LearningExam["answers"][number];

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
