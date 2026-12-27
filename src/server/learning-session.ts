import { randomUUID } from "node:crypto";
import scheduler from "../../plugins/flashcards/src/scheduler.cjs";
import type { GradedAttempt, LearningCommand, LearningResult, LearningTopic, MaterialReference } from "../core/learning.ts";
import { LearningAccumulator, LEARNING_DELAYED_REVIEW_DAYS } from "../core/learning-strategy.ts";
import { DAY_MS } from "../core/study-stats.ts";
import type { LearningLedger, StoredQuestion, StoredSession } from "../store/learning.ts";

export class LearningError extends Error {
	constructor(message: string, readonly status = 400, readonly code?: "session_closed" | "exam_changed") { super(message); }
}

export function required<T>(item: T | undefined, message: string): T {
	if (item === undefined) throw new LearningError(message, 404);
	return item;
}

/** 暂停题不能再开始、作答、查看提示或引用原文；已提交的幂等读取在调用前处理。 */
export function assertQuestionActive(question: Pick<StoredQuestion, "pausedAt">): void {
	if (question.pausedAt !== undefined) throw new LearningError("这道题已暂停，恢复后才能继续。", 409);
}

export const delayedMs = LEARNING_DELAYED_REVIEW_DAYS * DAY_MS;

const ASSISTANCE_PRIORITY: Record<GradedAttempt["assistance"], number> = {
	none: 0, repeat: 1, hint: 2, solution: 3,
};

function strongestAssistance(a: GradedAttempt["assistance"], b: GradedAttempt["assistance"]) {
	return ASSISTANCE_PRIORITY[b] > ASSISTANCE_PRIORITY[a] ? b : a;
}

type EvidenceKeys = ReadonlyMap<string, string>;

/** 同一知识点内与当前题共享内容键的原题/卡片 ID；不同知识点即便题干相同也不合并。 */
function equivalentQuestionIds(question: StoredQuestion, keys: EvidenceKeys): string[] {
	const key = keys.get(question.id) ?? question.id;
	const ids: string[] = [];
	for (const [id, candidate] of keys) {
		if (candidate === key) ids.push(id);
	}
	if (!ids.includes(question.id)) ids.push(question.id);
	return ids;
}

/** 未交卷会话中主动看过的提示/解答不随 24h 过期；跨卡片同内容也不能洗成独立作答。 */
function openExplicitAssistance(store: LearningLedger, ids: readonly string[], now: number): GradedAttempt["assistance"] {
	let assistance: GradedAttempt["assistance"] = "none";
	for (const id of ids) {
		const pending = store.openSession(id);
		if (pending && pending.started <= now) assistance = strongestAssistance(assistance, sessionExplicitAssistance(pending));
	}
	return assistance;
}

/** 24h 内重做记 repeat；已有提示或看答案的证据不能降级为普通重做。 */
function recentAssistance(store: LearningLedger, question: StoredQuestion, now: number,
	history?: readonly GradedAttempt[], keys?: EvidenceKeys): GradedAttempt["assistance"] {
	const evidenceKeys = keys ?? store.ensureTopicEvidenceKeys(question.topicId).keys;
	const equivalentIds = new Set(equivalentQuestionIds(question, evidenceKeys));
	let assistance: GradedAttempt["assistance"] = "none";
	for (const attempt of history ?? store.attempts(question.topicId)) {
		if (!equivalentIds.has(attempt.questionId) || attempt.at > now || now - attempt.at >= DAY_MS) continue;
		assistance = strongestAssistance(assistance, attempt.assistance === "none" ? "repeat" : attempt.assistance);
	}
	// 考试锁定的题还没有分数，但从另一页再做同一内容已经属于重做。
	const courseId = store.topic(question.topicId)?.courseId;
	const locked = courseId
		? store.activeExam(courseId)?.answers.find(a => equivalentIds.has(a.questionId)
			&& a.lockedAt !== undefined && a.lockedAt <= now && now - a.lockedAt < DAY_MS)
		: undefined;
	if (locked) assistance = strongestAssistance(assistance, "repeat");
	// 错题本解法/历史与已交卷报告查看记录在独立表中；24h 内按当刻真实证据继承，过期后可独立。
	const viewed = store.recentEquivalentQuestionView([...equivalentIds], now, DAY_MS);
	if (viewed) assistance = strongestAssistance(assistance, viewed.assistance);
	// 交卷报告会揭示已作答题目的答案，重做窗口从真实提交时间起算；未作答或未提交的题不参与。
	if (courseId && assistance === "none") {
		const revealedAt = store.latestExamRevealAt(courseId, [...equivalentIds], now, DAY_MS);
		if (revealedAt !== undefined) assistance = "repeat";
	}
	return assistance;
}

/** 会话内主动看过的提示或解答不随等待时间失效；其余推导值须按当刻证据重判。 */
function sessionExplicitAssistance(session: StoredSession): GradedAttempt["assistance"] {
	if (session.viewed === false) return "none";
	return session.assistance === "hint" || session.assistance === "solution" ? session.assistance : "none";
}

function effectiveSessionAssistance(store: LearningLedger, question: StoredQuestion, session: StoredSession,
	now: number, history?: readonly GradedAttempt[], keys?: EvidenceKeys): GradedAttempt["assistance"] {
	const evidenceKeys = keys ?? store.ensureTopicEvidenceKeys(question.topicId).keys;
	const explicit = strongestAssistance(
		sessionExplicitAssistance(session),
		openExplicitAssistance(store, equivalentQuestionIds(question, evidenceKeys), now),
	);
	return strongestAssistance(explicit, recentAssistance(store, question, now, history, evidenceKeys));
}

/** 交卷判分前继承同一题仍有效的提示、看答案或近期练过证据，不能借模拟考洗成独立作答。 */
export function inheritedAssistance(store: LearningLedger, question: StoredQuestion, now: number,
	history?: readonly GradedAttempt[]): GradedAttempt["assistance"] {
	const keys = store.ensureTopicEvidenceKeys(question.topicId).keys;
	let assistance = recentAssistance(store, question, now, history, keys);
	const pending = openExplicitAssistance(store, equivalentQuestionIds(question, keys), now);
	// 未提交会话中的明确辅助不因超过 24h 失效；未来才产生的会话不能倒灌进过去。
	assistance = strongestAssistance(assistance, pending);
	return assistance;
}

/** 同一道题跨标签页复用未交卷的作答。刚看过解析再打开题目，不能清掉辅助标记。 */
export function startPractice(store: LearningLedger, question: StoredQuestion, now: number): StoredSession {
	assertQuestionActive(question);
	const { keys } = store.ensureTopicEvidenceKeys(question.topicId);
	const pending = store.openSession(question.id);
	if (pending && pending.started <= now && now - pending.started < DAY_MS) {
		const assistance = effectiveSessionAssistance(store, question, pending, now, undefined, keys);
		if (assistance === pending.assistance) return pending;
		const updated = { ...pending, assistance };
		store.saveSession(updated);
		return updated;
	}
	// 逾期的纯历史推导标记可以到期；但本次会话明确看过的提示/解答必须带入新的未交卷会话。
	const equivalentExplicit = openExplicitAssistance(store, equivalentQuestionIds(question, keys), now);
	const explicit = strongestAssistance(
		pending && pending.started <= now ? sessionExplicitAssistance(pending) : "none",
		equivalentExplicit,
	);
	const assistance = strongestAssistance(explicit, recentAssistance(store, question, now, undefined, keys));
	if (pending) store.expire(pending.id);
	const session: StoredSession = {
		id: randomUUID(), questionId: question.id, started: now, assistance,
		viewed: explicit !== "none",
	};
	store.saveSession(session);
	return session;
}

export function getHelp(store: LearningLedger, session: StoredSession, question: StoredQuestion, action: "hint" | "solution", now: number): LearningResult {
	assertQuestionActive(question);
	if (action === "hint" && !question.hint) throw new LearningError("本题暂时没有提示。");
	// 重新点提示不能把已展示的解答降为轻提示。按最近一次查看时间重新计时。
	const prior = effectiveSessionAssistance(store, question, session, now);
	const assistance = action === "solution" || prior === "solution" ? "solution" : "hint";
	store.saveSession({ ...session, started: now, assistance, viewed: true });
	return action === "hint" ? { hint: question.hint } : { solution: { answer: question.answer, explanation: question.explanation } };
}

/** 查看已核对的原文定位等同于获得提示；保留更强的看解答记录，且本会话内查看后不因等待失效。 */
export function recordReference(store: LearningLedger, session: StoredSession,
	materialRef: MaterialReference, now: number): LearningResult {
	const question = store.question(session.questionId);
	if (question) assertQuestionActive(question);
	const prior = question ? effectiveSessionAssistance(store, question, session, now) : sessionExplicitAssistance(session);
	const assistance = strongestAssistance(prior, "hint");
	store.saveSession({ ...session, started: now, assistance, viewed: true });
	return { materialRef: { ...materialRef } };
}

/** 生成一条判题记录；类别由调用方按服务端时序判定，或先写入占位类别等待统一重放。 */
export function buildAttempt(topic: LearningTopic, session: StoredSession, question: StoredQuestion,
	input: Pick<Extract<LearningCommand, {action:"answer"}>, "choice" | "reasoning">, at: number,
	kind: GradedAttempt["kind"]): GradedAttempt {
	if (!Number.isInteger(input.choice) || input.choice < 0 || input.choice >= question.options.length) {
		throw new LearningError("请选择这道题中的一个选项。");
	}
	const correct = input.choice === question.answer;
	const errorPattern = !correct ? question.errorPatterns?.[input.choice]?.trim() : undefined;
	return {
		id: session.id, topicId: topic.id, questionId: question.id, at,
		choice: input.choice, answer: question.answer, correct,
		assistance: session.assistance, kind,
		...(input.reasoning?.trim() ? { reasoning: input.reasoning.trim() } : {}),
		explanation: question.explanation,
		...(!correct ? {
			error: question.errors?.[input.choice] || "所选答案与题目给出的解法不符。",
			...(errorPattern ? { errorPattern } : {}),
		} : {}),
	};
}

/** 只按作答时间此前已有的证据判定类别，不读取任何更晚的作答。 */
export function attemptFor(topic: LearningTopic, history: GradedAttempt[], session: StoredSession, question: StoredQuestion,
	input: Pick<Extract<LearningCommand, {action:"answer"}>, "choice" | "reasoning">, at: number,
	questionKeys?: EvidenceKeys): GradedAttempt {
	const accumulator = new LearningAccumulator(topic, questionKeys);
	const before = history
		.filter(attempt => attempt.topicId === topic.id && attempt.at <= at)
		.sort((a, b) => a.at - b.at);
	for (const attempt of before) accumulator.append(attempt);
	return buildAttempt(topic, session, question, input, at, accumulator.classify(question.id, at));
}

/** 暂停后没有有效答题记录时，保留讲解进度，去掉答题产生的掌握与排期。 */
function resetTopicEvidence(store: LearningLedger, topic: LearningTopic): LearningTopic {
	store.syncMastered(topic.id, new Set());
	store.clearSchedule(topic.id);
	const { dueAt: _dueAt, ...retained } = topic;
	const reset = new LearningAccumulator(retained).snapshot();
	store.saveTopic(reset);
	return reset;
}

/**
 * 按作答时序重建单个知识点的派生状态：迟交插入会改变后续题的类别、证据、掌握标记和 FSRS 排期。
 * 输入已由数据库按 at,rowid 排序；单遍完成分类、评估、有效首掌握和 FSRS，不重复排序或扫前缀。
 * 只重写发生变化的类别与掌握标记；每次作答的选择、答案、时间、辅助强度和解析保持原样。
 */
export function replayTopic(store: LearningLedger, topicId: string, options: { deferBatch?: string } = {}): LearningTopic {
	const topic = required(store.topic(topicId), "知识点不存在。");
	const { keys } = store.ensureTopicEvidenceKeys(topicId);
	const paused = store.pausedQuestionIds();
	const stored = store.attempts(topicId).filter(attempt => !paused.has(attempt.questionId));
	if (stored.length === 0) return resetTopicEvidence(store, topic);

	// 一次交卷的作答作为原子批次：中间先对后错不能留下临时的首次掌握标记。
	const batches = store.attemptBatches(topicId);
	const batchOf = (attempt: GradedAttempt) => batches.get(attempt.id) ?? `attempt:${attempt.id}`;
	const lastByBatch = new Map<string, number>();
	stored.forEach((attempt, index) => lastByBatch.set(batchOf(attempt), index));
	const candidates = new Map<string, string>();
	const mastered = new Set<string>();

	// 初始去掉旧 dueAt，由单遍重放按真实时序重新推进 FSRS。
	const initial: LearningTopic = { ...topic };
	delete initial.dueAt;
	const accumulator = new LearningAccumulator(initial, keys);
	let schedule = scheduler.createSchedule(stored[0]!.at);
	let dueAt: number | undefined;

	stored.forEach((original, index) => {
		const batch = batchOf(original);
		const wasMastered = accumulator.stage === "mastered";
		const kind = accumulator.classify(original.questionId, original.at);
		const attempt = kind === original.kind ? original : { ...original, kind };
		if (attempt !== original) store.updateAttempt(attempt);
		const beforeDue = dueAt;
		accumulator.append(attempt);

		if (accumulator.stage === "mastered" && !wasMastered) candidates.set(batch, attempt.id);
		if (lastByBatch.get(batch) === index) {
			const candidate = candidates.get(batch);
			if (candidate && accumulator.stage === "mastered" && batch !== options.deferBatch) mastered.add(candidate);
			candidates.delete(batch);
		}

		if (!attempt.correct || attempt.assistance === "none" || beforeDue === undefined) {
			const rating = !attempt.correct ? 1 : attempt.assistance === "none" ? 3 : 2;
			schedule = scheduler.rate(schedule, rating, attempt.at);
			dueAt = accumulator.stage === "transfer"
				? (accumulator.transferAt ?? attempt.at) + delayedMs
				: schedule.due;
		}
	});

	store.syncMastered(topicId, mastered);
	store.saveSchedule(topicId, schedule);
	const current = accumulator.snapshot();
	if (dueAt !== undefined) current.dueAt = dueAt;
	store.saveTopic(current);
	return current;
}

/** 必须在同一写事务内完成判题、状态迁移和调度，网络请求在事务外执行。 */
export function submitPractice(store: LearningLedger, session: StoredSession, question: StoredQuestion,
	input: Pick<Extract<LearningCommand, {action:"answer"}>, "choice" | "reasoning">, now: number): GradedAttempt {
	assertQuestionActive(question);
	const topic = required(store.topic(question.topicId), "知识点不存在。");
	const { keys } = store.ensureTopicEvidenceKeys(topic.id);
	// 暂停题不再是学习证据：其它题继续作答时不能把暂停记录重新累计进掌握或排期。
	const paused = store.pausedQuestionIds();
	const history = store.attempts(topic.id).filter(attempt => !paused.has(attempt.questionId));
	// 单遍重放同时校正历史等价题目的类别与首掌握，保留每次原始选择、答案、时间和解析。
	const attempt = attemptFor(topic, history, session, question, input, now, keys);
	store.submit(attempt, false);
	replayTopic(store, topic.id);
	return store.attempt(attempt.id) ?? attempt;
}

/** 错题本只在服务端确认曾答错后记录查看：展开解法记 solution；历史含答对记 solution，
 * 仅含可排除的错误选项及错因时记 hint；不创建会话、不产生作答，也不发进度通知。 */
export function viewMistake(store: LearningLedger,
	input: Extract<LearningCommand, { action: "view-mistake" }>, now: number): LearningResult {
	const question = required(store.question(input.questionId), "这道题不存在。");
	const history = store.attempts(question.topicId)
		.filter(attempt => attempt.questionId === question.id && attempt.at <= now);
	if (!history.some(attempt => !attempt.correct)) {
		throw new LearningError("这道题还没有答错记录，请刷新错题本。", 409);
	}
	// 旧作答即使没有错因文字，历史里的错误选项也能帮学生排除一个答案。
	const showsAnswer = input.section === "solution" || history.some(attempt => attempt.correct);
	store.recordQuestionView(question.id, showsAnswer ? "solution" : "hint", now);
	return { viewed: true };
}

export function actOnSession(store: LearningLedger,
	input: Extract<LearningCommand, { action: "answer" | "hint" | "solution"; sessionId: string }>, now: number): LearningResult {
	const existing = store.attempt(input.sessionId);
	if (existing) {
		// 旧客户端重试只带选项。明确提交另一份思路时，不能把旧作答当作新思路的回执。
		if (input.action === "answer" && existing.choice === input.choice
			&& (input.reasoning === undefined || (existing.reasoning ?? "") === input.reasoning.trim())) return { attempt: existing };
		throw new LearningError("这次作答已提交，请重新开始练习。", 409, "session_closed");
	}
	const session = required(store.session(input.sessionId), "这次练习已结束，请重新开始。");
	const question = required(store.question(session.questionId), "练习题不存在。");
	assertQuestionActive(question);
	if (input.action === "answer") {
		const assistance = effectiveSessionAssistance(store, question, session, now);
		return { attempt: submitPractice(store, { ...session, assistance }, question, input, now) };
	}
	return getHelp(store, session, question, input.action, now);
}
