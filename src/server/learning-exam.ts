import { randomUUID } from "node:crypto";
import type { GradedAttempt, LearningCommand, LearningExam, LearningResult } from "../core/learning.ts";
import type { LearningLedger, StoredExam } from "../store/learning.ts";
import { attemptFor, inheritedAssistance, LearningError, replayTopic, required } from "./learning-session.ts";

type ExamSaveInput = Extract<LearningCommand, { action: "exam-save" }>;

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

/** 同一课程存在未交卷试卷时恢复同一份，否则按题库原始顺序冻结题目列表。 */
export function startExam(store: LearningLedger, courseId: string, now: number): LearningResult {
	const course = required(store.course(courseId), "找不到这门课程。");
	const active = store.activeExam(course.id);
	if (active) return examResult(active);
	const questionIds = store.questions(course.id).map(question => question.id);
	if (questionIds.length === 0) throw new LearningError("这门课程还没有题目，无法开始模拟考试。");
	const exam: LearningExam = { id: randomUUID(), courseId: course.id, startedAt: now, questionIds, answers: [] };
	store.saveExam(exam);
	return examResult(exam);
}

/** 逐题保存并锁定；相同重放幂等，已锁定的不同选择或交卷后修改均拒绝。 */
export function saveExamAnswer(store: LearningLedger, input: ExamSaveInput, now: number): LearningResult {
	const exam = required(store.exam(input.examId), "找不到这场模拟考试。");
	if (exam.submittedAt !== undefined) throw new LearningError("这场模拟考试已交卷，不能再修改作答。", 409);
	if (!exam.questionIds.includes(input.questionId)) throw new LearningError("这道题不在本次模拟试卷中。");
	const question = required(store.question(input.questionId), "这道题不存在。");
	if (!Number.isInteger(input.choice) || input.choice < 0 || input.choice >= question.options.length) {
		throw new LearningError("请选择这道题中的一个选项。");
	}
	const reasoning = input.reasoning?.trim() || undefined;
	const existing = exam.answers.find(answer => answer.questionId === input.questionId);
	if (existing) {
		if (existing.choice === input.choice && existing.reasoning === reasoning) return examResult(exam);
		throw new LearningError("这道题已经锁定，不能修改作答。", 409);
	}
	const updated: StoredExam = {
		...exam,
		answers: [...exam.answers, {
			questionId: input.questionId,
			choice: input.choice,
			lockedAt: now,
			assistance: inheritedAssistance(store, question, now),
			...(reasoning !== undefined ? { reasoning } : {}),
		}],
	};
	store.saveExam(updated);
	return examResult(updated);
}

export function getExam(store: LearningLedger, examId: string): LearningResult {
	return examResult(required(store.exam(examId), "找不到这场模拟考试。"));
}

/** 交卷只触发批改。按锁定时间记分，同毫秒按卷面题序，避免拖延交卷换来延迟复习。 */
export function submitExam(store: LearningLedger, examId: string, now: number): LearningResult {
	const exam = required(store.exam(examId), "找不到这场模拟考试。");
	if (exam.submittedAt !== undefined) return examResult(exam);
	const answers = new Map(exam.answers.map(answer => [answer.questionId, answer]));
	if (!exam.questionIds.some(questionId => answers.has(questionId))) {
		throw new LearningError("请至少作答一道题后再交卷。");
	}
	const attempts: GradedAttempt[] = [];
	const affectedTopics = new Set<string>();
	const lockedAt = (id: string) => answers.get(id)?.lockedAt ?? exam.startedAt;
	for (const questionId of [...exam.questionIds].sort((a, b) => lockedAt(a) - lockedAt(b))) {
		const answer = answers.get(questionId);
		if (!answer) continue;
		const question = required(store.question(questionId), "这场模拟考试的题目缺失，暂时无法批改。");
		const topic = required(store.topic(question.topicId), "知识点不存在。");
		const at = lockedAt(questionId);
		const session = {
			id: randomUUID(), questionId, started: at,
			assistance: answer.assistance ?? inheritedAssistance(store, question, at),
			batch: exam.id,
		};
		// 使用独立已关闭会话，既复用原判题/调度机制，也不占用普通练习的未交卷会话槽位。
		store.saveClosedSession(session);
		const history = store.attempts(topic.id);
		const late = history.length > 0 && history.at(-1)!.at > at;
		const attempt = attemptFor(topic, history, session, question, answer, at);
		// 交卷内的中间态不直接落掌握标记；全部批改完再按最终时序统一重算。
		store.submit(attempt, false);
		affectedTopics.add(topic.id);
		if (late) replayTopic(store, topic.id, { deferBatch: exam.id });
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
