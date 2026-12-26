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

const ASSISTANCE_PRIORITY: Record<GradedAttempt["assistance"], number> = {
	none: 0, repeat: 1, hint: 2, solution: 3,
};

function strongestAssistance(a: GradedAttempt["assistance"], b: GradedAttempt["assistance"]) {
	return ASSISTANCE_PRIORITY[b] > ASSISTANCE_PRIORITY[a] ? b : a;
}

/** 24h 内重做记 repeat；已有提示或看答案的证据不能降级为普通重做。 */
function recentAssistance(store: LearningLedger, question: StoredQuestion, now: number): GradedAttempt["assistance"] {
	let assistance: GradedAttempt["assistance"] = "none";
	for (const attempt of store.attempts(question.topicId)) {
		if (attempt.questionId !== question.id || attempt.at > now || now - attempt.at >= DAY_MS) continue;
		assistance = strongestAssistance(assistance, attempt.assistance === "none" ? "repeat" : attempt.assistance);
	}
	// 考试锁定的题还没有分数，但从另一页再做同一题已经属于重做。
	const courseId = store.topic(question.topicId)?.courseId;
	const locked = courseId ? store.activeExam(courseId)?.answers.find(a => a.questionId === question.id) : undefined;
	if (locked?.lockedAt !== undefined && now - locked.lockedAt < DAY_MS) {
		assistance = strongestAssistance(assistance, "repeat");
	}
	return assistance;
}

/** 交卷判分前继承同一题仍有效的提示、看答案或近期练过证据，不能借模拟考洗成独立作答。 */
export function inheritedAssistance(store: LearningLedger, question: StoredQuestion, now: number): GradedAttempt["assistance"] {
	let assistance = recentAssistance(store, question, now);
	const pending = store.openSession(question.id);
	if (pending && now - pending.started < DAY_MS) {
		assistance = strongestAssistance(assistance, pending.assistance);
	}
	return assistance;
}

/** 同一道题跨标签页复用未交卷的作答。刚看过解析再打开题目，不能清掉辅助标记。 */
export function startPractice(store: LearningLedger, question: StoredQuestion, now: number): StoredSession {
	const pending = store.openSession(question.id);
	if (pending && now - pending.started < DAY_MS) return pending;
	const assistance = recentAssistance(store, question, now);
	if (pending) store.expire(pending.id);
	const session: StoredSession = {
		id: randomUUID(), questionId: question.id, started: now, assistance,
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

function classify(history: GradedAttempt[], questionId: string, now: number, topic: LearningTopic): GradedAttempt["kind"] {
	const last = history.findLast(a => a.assistance === "none" && a.correct);
	if (!last) return "practice";
	if (topic.stage === "transfer" && now - (topic.transferAt ?? last.at) >= delayedMs) return "review";
	if (topic.stage === "mastered" && now - last.at >= delayedMs) return "review";
	// 不能把同一道题的重试算成迁移，也不能在最近一次失误后沿用失误前的证据。
	const sinceError = history.slice(history.findLastIndex(a => !a.correct) + 1);
	const independent = sinceError.filter(a => a.correct && a.assistance === "none");
	if (independent.length && !independent.some(a => a.questionId === questionId)) return "variant";
	return "practice";
}

/** 只按作答时间此前已有的证据判定类别，不读取任何更晚的作答。 */
export function attemptFor(topic: LearningTopic, history: GradedAttempt[], session: StoredSession, question: StoredQuestion,
	input: Pick<Extract<LearningCommand, {action:"answer"}>, "choice" | "reasoning">, at: number): GradedAttempt {
	if (!Number.isInteger(input.choice) || input.choice < 0 || input.choice >= question.options.length) {
		throw new LearningError("请选择这道题中的一个选项。");
	}
	const before = history.filter(attempt => attempt.at <= at);
	const atAnswer = assessLearning(topic, before);
	const correct = input.choice === question.answer;
	return {
		id: session.id, topicId: topic.id, questionId: question.id, at,
		choice: input.choice, answer: question.answer, correct,
		assistance: session.assistance, kind: classify(before, question.id, at, atAnswer),
		...(input.reasoning?.trim() ? { reasoning: input.reasoning.trim() } : {}),
		explanation: question.explanation,
		...(!correct ? { error: question.errors?.[input.choice] || "所选答案与题目给出的解法不符。" } : {}),
	};
}

/**
 * 按作答时序重建单个知识点的派生状态：迟交插入会改变后续题的类别、证据、掌握标记和 FSRS 排期。
 * 只重写发生变化的类别与掌握标记；每次作答的选择、答案、时间、辅助强度和解析保持原样。
 */
export function replayTopic(store: LearningLedger, topicId: string, options: { deferBatch?: string } = {}): LearningTopic {
	const topic = required(store.topic(topicId), "知识点不存在。");
	const stored = store.attempts(topicId);
	if (stored.length === 0) return topic;

	const attempts: GradedAttempt[] = [];
	for (const original of stored) {
		const before = assessLearning(topic, attempts);
		const kind = classify(attempts, original.questionId, original.at, before);
		const attempt = kind === original.kind ? original : { ...original, kind };
		if (attempt !== original) store.updateAttempt(attempt);
		attempts.push(attempt);
	}

	// 一次交卷的作答作为原子批次：中间先对后错不能留下临时的首次掌握标记。
	const batches = store.attemptBatches(topicId);
	const batchOf = (attempt: GradedAttempt) => batches.get(attempt.id) ?? `attempt:${attempt.id}`;
	const lastByBatch = new Map<string, number>();
	attempts.forEach((attempt, index) => lastByBatch.set(batchOf(attempt), index));
	const candidates = new Map<string, string>();
	const mastered = new Set<string>();
	const prefix: GradedAttempt[] = [];
	let state = assessLearning(topic, []);
	attempts.forEach((attempt, index) => {
		const batch = batchOf(attempt);
		const before = state;
		prefix.push(attempt);
		state = assessLearning(topic, prefix);
		if (state.stage === "mastered" && before.stage !== "mastered") candidates.set(batch, attempt.id);
		if (lastByBatch.get(batch) === index) {
			const candidate = candidates.get(batch);
			if (candidate && state.stage === "mastered" && batch !== options.deferBatch) mastered.add(candidate);
			candidates.delete(batch);
		}
	});
	store.syncMastered(topicId, mastered);

	// 按锁定/作答时间推进 FSRS，使迟交新增掌握得到面向下一次复习的到期时间。
	let schedule = scheduler.createSchedule(attempts[0]!.at);
	const initial: LearningTopic = { ...topic };
	delete initial.dueAt;
	let current = initial;
	const replayPrefix: GradedAttempt[] = [];
	for (const attempt of attempts) {
		const beforeDue = current.dueAt;
		const next = assessLearning(current, [...replayPrefix, attempt]);
		if (!attempt.correct || attempt.assistance === "none" || beforeDue === undefined) {
			const rating = !attempt.correct ? 1 : attempt.assistance === "none" ? 3 : 2;
			schedule = scheduler.rate(schedule, rating, attempt.at);
			next.dueAt = next.stage === "transfer" ? (next.transferAt ?? attempt.at) + delayedMs : schedule.due;
		}
		current = next;
		replayPrefix.push(attempt);
	}
	store.saveSchedule(topicId, schedule);
	store.saveTopic(current);
	return current;
}

/** 必须在同一写事务内完成判题、状态迁移和调度，网络请求在事务外执行。 */
export function submitPractice(store: LearningLedger, session: StoredSession, question: StoredQuestion,
	input: Pick<Extract<LearningCommand, {action:"answer"}>, "choice" | "reasoning">, now: number): GradedAttempt {
	const topic = required(store.topic(question.topicId), "知识点不存在。");
	const history = store.attempts(topic.id);
	// 允许学生在保存试卷后继续练习。迟交的答案只按当时已有的证据判定。
	const late = history.length > 0 && history.at(-1)!.at > now;
	const attempt = attemptFor(topic, history, session, question, input, now);
	if (late) {
		store.submit(attempt, false);
		replayTopic(store, topic.id);
		return store.attempt(attempt.id) ?? attempt;
	}
	const next = assessLearning(topic, [...history, attempt]);
	const justMastered = next.stage === "mastered" && topic.stage !== "mastered";
	store.submit(attempt, justMastered);
	const previous = store.schedule(topic.id) ?? scheduler.createSchedule(now);
	// 看完答案当天再做，只记录本次作答，不让重复点击推远原来的复习日期。
	if (!attempt.correct || attempt.assistance === "none" || !topic.dueAt) {
		const rating = !attempt.correct ? 1 : attempt.assistance === "none" ? 3 : 2;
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
	if (input.action === "answer") {
		const assistance = strongestAssistance(session.assistance, recentAssistance(store, question, now));
		return { attempt: submitPractice(store, { ...session, assistance }, question, input, now) };
	}
	return getHelp(store, session, question, input.action, now);
}
