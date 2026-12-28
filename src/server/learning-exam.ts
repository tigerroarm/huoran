import { randomUUID } from "node:crypto";
import type { GradedAttempt, LearningCommand, LearningExam, LearningResult } from "../core/learning.ts";
import type { LearningLedger, StoredExam } from "../store/learning.ts";
import { buildAttempt, inheritedAssistance, LearningError, replayTopic, required } from "./learning-session.ts";

type ExamSaveInput = Extract<LearningCommand, { action: "exam-save" }>;

/** 旧窗口拿旧题数锁题或交卷时，先于其它校验识别卷面已变化，避免写入错卷证据。 */
function assertExpectedQuestionCount(exam: LearningExam | StoredExam, expected: number | undefined) {
	if (expected !== undefined && expected !== exam.questionIds.length) {
		throw new LearningError("试卷题目已更新，请重新读取试卷后再操作。", 409, "exam_changed");
	}
}

/** 交卷前只下发冻结题号与已锁定选择，绝不携带正误、解答、attempts 或错误归因。 */
function examView(exam: LearningExam): LearningExam {
	const view: LearningExam = {
		id: exam.id,
		courseId: exam.courseId,
		startedAt: exam.startedAt,
		questionIds: [...exam.questionIds],
		answers: exam.answers.map(answer => ({
			questionId: answer.questionId,
			choice: answer.choice,
			...(answer.guessed && { guessed: true }),
			...(answer.reasoning !== undefined ? { reasoning: answer.reasoning } : {}),
		})),
	};
	if (exam.submittedAt === undefined) return view;
	view.submittedAt = exam.submittedAt;
	view.attempts = (exam.attempts ?? []).map(attempt => ({ ...attempt }));
	return view;
}

function examResult(exam: LearningExam): LearningResult {
	return { exam: examView(exam) };
}

/** 迟交重放可能校正历史作答类别，事后批阅会补上思路评语；读取已交卷报告时以作答表为准。 */
function reconcileExam(store: LearningLedger, exam: StoredExam): StoredExam {
	if (!exam.attempts?.length) return exam;
	let changed = false;
	const attempts = exam.attempts.map(snapshot => {
		const current = store.attempt(snapshot.id);
		if (!current) return snapshot;
		const beforeReview = snapshot.reasoningReview;
		const afterReview = current.reasoningReview;
		const sameReview = beforeReview === afterReview
			|| (beforeReview !== undefined && afterReview !== undefined
				&& beforeReview.judgment === afterReview.judgment
				&& beforeReview.feedback === afterReview.feedback
				&& beforeReview.nextStep === afterReview.nextStep);
		const sameKind = current.kind === snapshot.kind;
		if (sameKind && sameReview) return snapshot;
		changed = true;
		const merged = { ...snapshot, kind: current.kind };
		if (afterReview) merged.reasoningReview = { ...afterReview };
		else delete merged.reasoningReview;
		return merged;
	});
	return changed ? { ...exam, attempts } : exam;
}

/** 同一课程存在未交卷试卷时恢复同一份，否则按题库原始顺序冻结题目列表。 */
export function startExam(store: LearningLedger, courseId: string, now: number): LearningResult {
	const course = required(store.course(courseId), "找不到这门课程。");
	const active = store.activeExam(course.id);
	if (active) return examResult(active);
	const allQuestions = store.questions(course.id);
	const activeQuestions = allQuestions.filter(question => question.pausedAt === undefined);
	const questionIds = activeQuestions.map(question => question.id);
	if (questionIds.length === 0) {
		throw new LearningError(allQuestions.length > 0
			? "这门课程的题目都已暂停，恢复后才能开始模拟考试。"
			: "这门课程还没有题目，无法开始模拟考试。", allQuestions.length > 0 ? 409 : 400);
	}
	const exam: LearningExam = { id: randomUUID(), courseId: course.id, startedAt: now, questionIds, answers: [] };
	store.saveExam(exam);
	return examResult(exam);
}

/** 逐题保存并锁定；相同重放幂等，已锁定的不同选择或交卷后修改均拒绝。 */
export function saveExamAnswer(store: LearningLedger, input: ExamSaveInput, now: number): LearningResult {
	const exam = required(store.exam(input.examId), "找不到这场模拟考试。");
	assertExpectedQuestionCount(exam, input.expectedQuestionCount);
	if (exam.submittedAt !== undefined) throw new LearningError("这场模拟考试已交卷，不能再修改作答。", 409);
	if (!exam.questionIds.includes(input.questionId)) throw new LearningError("这道题不在本次模拟试卷中。");
	const question = required(store.question(input.questionId), "这道题不存在。");
	if (!Number.isInteger(input.choice) || input.choice < 0 || input.choice >= question.options.length) {
		throw new LearningError("请选择这道题中的一个选项。");
	}
	const reasoning = input.reasoning?.trim() || undefined;
	const existing = exam.answers.find(answer => answer.questionId === input.questionId);
	if (existing) {
		if (existing.choice === input.choice && existing.reasoning === reasoning && !!existing.guessed === !!input.guessed) return examResult(exam);
		throw new LearningError("这道题已经锁定，不能修改作答。", 409);
	}
	const updated: StoredExam = {
		...exam,
		answers: [...exam.answers, {
			questionId: input.questionId,
			choice: input.choice,
			...(input.guessed && { guessed: true }),
			lockedAt: now,
			assistance: inheritedAssistance(store, question, now),
			...(reasoning !== undefined ? { reasoning } : {}),
		}],
	};
	store.saveExam(updated);
	return examResult(updated);
}

export function getExam(store: LearningLedger, examId: string, now: number, openReport = false): LearningResult {
	const exam = reconcileExam(store, required(store.exam(examId), "找不到这场模拟考试。"));
	// 仅在明确打开已交卷报告时为该卷实际作答题记录看答案证据；默认查询、未交卷卷面与未答题均不写。
	if (openReport && exam.submittedAt !== undefined) {
		for (const answer of exam.answers) store.recordQuestionView(answer.questionId, "solution", now);
	}
	return examResult(exam);
}

/**
 * 仅未交卷且零锁定答案的试卷可按最新题库刷新：保留原编号、原题序与原开始时间，只在末尾追加新增题。
 * 已锁定或已交卷说明其它窗口已进入作答，按并发冲突拒绝；题库无变化时原样返回且不写库。
 */
export function refreshExam(store: LearningLedger, examId: string, _now?: number): LearningResult {
	const exam = required(store.exam(examId), "找不到这场模拟考试。");
	if (exam.submittedAt !== undefined || exam.answers.length > 0) {
		throw new LearningError("这场模拟考试已有锁定作答或已交卷，无法刷新试卷。", 409, "exam_changed");
	}
	const course = required(store.course(exam.courseId), "找不到这门课程。");
	const currentIds = store.questions(course.id)
		.filter(question => question.pausedAt === undefined)
		.map(question => question.id);
	const frozen = new Set(exam.questionIds);
	const appended = currentIds.filter(questionId => !frozen.has(questionId));
	if (appended.length === 0) return examResult(exam);
	const updated: StoredExam = { ...exam, questionIds: [...exam.questionIds, ...appended] };
	store.saveExam(updated);
	return examResult(updated);
}

/** 交卷只触发批改。按锁定时间记分，同毫秒按卷面题序，避免拖延交卷换来延迟复习。 */
export function submitExam(store: LearningLedger, examId: string, now: number, expectedQuestionCount?: number): LearningResult {
	const exam = required(store.exam(examId), "找不到这场模拟考试。");
	assertExpectedQuestionCount(exam, expectedQuestionCount);
	if (exam.submittedAt !== undefined) return examResult(reconcileExam(store, exam));
	const answers = new Map(exam.answers.map(answer => [answer.questionId, answer]));
	if (!exam.questionIds.some(questionId => answers.has(questionId))) {
		throw new LearningError("请至少作答一道题后再交卷。");
	}
	const attempts: GradedAttempt[] = [];
	const affectedTopics = new Set<string>();
	const lockedAt = (id: string) => answers.get(id)?.lockedAt ?? exam.startedAt;
	// 缺少历史辅助快照的旧试卷才需要题史，同一 topic 最多读一次。
	const histories = new Map<string, GradedAttempt[]>();
	const historyFor = (topicId: string) => {
		let history = histories.get(topicId);
		if (!history) {
			history = store.attempts(topicId);
			histories.set(topicId, history);
		}
		return history;
	};
	for (const questionId of [...exam.questionIds].sort((a, b) => lockedAt(a) - lockedAt(b))) {
		const answer = answers.get(questionId);
		if (!answer) continue;
		const question = required(store.question(questionId), "这场模拟考试的题目缺失，暂时无法批改。");
		const topic = required(store.topic(question.topicId), "知识点不存在。");
		const at = lockedAt(questionId);
		const session = {
			id: randomUUID(), questionId, started: at,
			assistance: answer.assistance ?? inheritedAssistance(store, question, at, historyFor(topic.id)),
			batch: exam.id,
		};
		// 使用独立已关闭会话，既复用原判题/调度机制，也不占用普通练习的未交卷会话槽位。
		store.saveClosedSession(session);
		// 先写占位类别；全部作答落库后每 topic 只按锁定时间单次重放，统一校正类别与首掌握。
		const attempt = buildAttempt(topic, session, question, answer, at, "practice");
		store.submit(attempt, false);
		// 暂停题只留在卷面。恢复时会按本次锁定时间重放。
		if (question.pausedAt === undefined) affectedTopics.add(topic.id);
		attempts.push(attempt);
	}
	for (const topicId of affectedTopics) replayTopic(store, topicId);
	const order = new Map(exam.questionIds.map((id, index) => [id, index]));
	const graded = attempts.map(attempt => store.attempt(attempt.id) ?? attempt)
		.sort((a, b) => order.get(a.questionId)! - order.get(b.questionId)!);
	const submitted: LearningExam = { ...exam, submittedAt: now, attempts: graded };
	store.saveExam(submitted);
	return examResult(submitted);
}
