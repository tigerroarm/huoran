import { randomUUID } from "node:crypto";
import scheduler from "../../plugins/flashcards/src/scheduler.cjs";
import type { GradedAttempt, LearningCommand, LearningResult, LearningTopic } from "../core/learning.ts";
import { assessLearning, LEARNING_DELAYED_REVIEW_DAYS } from "../core/learning-strategy.ts";
import { DAY_MS } from "../core/study-stats.ts";
import type { LearningLedger, StoredQuestion, StoredSession } from "../store/learning.ts";

export class LearningError extends Error {
	constructor(message: string, readonly status = 400) { super(message); }
}

export function required<T>(item: T | undefined, message: string): T {
	if (item === undefined) throw new LearningError(message, 404);
	return item;
}

export const delayedMs = LEARNING_DELAYED_REVIEW_DAYS * DAY_MS;

/** 同一道题跨标签页复用未交卷的作答。刚看过解析再打开题目，不能清掉辅助标记。 */
export function startPractice(store: LearningLedger, question: StoredQuestion, now: number): StoredSession {
	const pending = store.openSession(question.id);
	if (pending && now - pending.started < DAY_MS) return pending;
	const recent = store.attempts(question.topicId).some(attempt => attempt.questionId === question.id && now - attempt.at < DAY_MS);
	if (pending) store.expire(pending.id);
	const session: StoredSession = {
		id: randomUUID(), questionId: question.id, started: now,
		assistance: recent ? "solution" : "none",
	};
	store.saveSession(session);
	return session;
}

export function getHelp(store: LearningLedger, session: StoredSession, question: StoredQuestion, action: "hint" | "solution", now: number): LearningResult {
	if (action === "hint" && !question.hint) throw new LearningError("本题暂时没有提示。");
	// 重新点提示不能把已展示的解答降为轻提示。按最近一次查看时间重新计时。
	const assistance = action === "solution" || session.assistance === "solution" ? "solution" : "hint";
	store.saveSession({ ...session, started: now, assistance });
	return action === "hint" ? { hint: question.hint } : { solution: { answer: question.answer, explanation: question.explanation } };
}

function classify(history: GradedAttempt[], question: StoredQuestion, now: number, topic: LearningTopic): GradedAttempt["kind"] {
	const last = history.findLast(a => a.assistance === "none" && a.correct);
	if (!last) return "practice";
	if (topic.stage === "transfer" && now - (topic.transferAt ?? last.at) >= delayedMs) return "review";
	if (topic.stage === "mastered" && now - last.at >= delayedMs) return "review";
	// 不能把同一道题的重试算成迁移，也不能在最近一次失误后沿用失误前的证据。
	const sinceError = history.slice(history.findLastIndex(a => !a.correct) + 1);
	const independent = sinceError.filter(a => a.correct && a.assistance === "none");
	if (independent.length && !independent.some(a => a.questionId === question.id)) return "variant";
	return "practice";
}

/** 必须在同一写事务内完成判题、状态迁移和调度，网络请求在事务外执行。 */
export function submitPractice(store: LearningLedger, session: StoredSession, question: StoredQuestion,
	input: Pick<Extract<LearningCommand, {action:"answer"}>, "choice" | "reasoning">, now: number): GradedAttempt {
	if (!Number.isInteger(input.choice) || input.choice < 0 || input.choice >= question.options.length) {
		throw new LearningError("请选择这道题中的一个选项。");
	}
	const topic = required(store.topic(question.topicId), "知识点不存在。");
	const history = store.attempts(topic.id);
	const correct = input.choice === question.answer;
	const attempt: GradedAttempt = {
		id: session.id, topicId: topic.id, questionId: question.id, at: now,
		choice: input.choice, answer: question.answer, correct,
		assistance: session.assistance, kind: classify(history, question, now, topic),
		...(input.reasoning?.trim() ? { reasoning: input.reasoning.trim() } : {}),
		explanation: question.explanation,
		...(!correct ? { error: question.errors?.[input.choice] || "所选答案与题目给出的解法不符。" } : {}),
	};
	const next = assessLearning(topic, [...history, attempt]);
	const justMastered = next.stage === "mastered" && topic.stage !== "mastered";
	store.submit(attempt, justMastered);
	const previous = store.schedule(topic.id) ?? scheduler.createSchedule(now);
	// 看完答案当天再做，只记录本次作答，不让重复点击推远原来的复习日期。
	if (!correct || session.assistance === "none" || !topic.dueAt) {
		const rating = !correct ? 1 : session.assistance === "none" ? 3 : 2;
		const schedule = scheduler.rate(previous, rating, now);
		store.saveSchedule(topic.id, schedule);
		next.dueAt = next.stage === "transfer" ? (next.transferAt ?? now) + delayedMs : schedule.due;
	}
	store.saveTopic(next);
	return attempt;
}

export function actOnSession(store: LearningLedger, input: Extract<LearningCommand, {sessionId:string}>, now: number): LearningResult {
	const existing = store.attempt(input.sessionId);
	if (existing) {
		if (input.action === "answer" && existing.choice === input.choice) return { attempt: existing };
		throw new LearningError("这次作答已提交，请重新开始练习。", 409);
	}
	const session = required(store.session(input.sessionId), "这次练习已结束，请重新开始。");
	const question = required(store.question(session.questionId), "练习题不存在。");
	if (input.action === "answer") return { attempt: submitPractice(store, session, question, input, now) };
	return getHelp(store, session, question, input.action, now);
}
