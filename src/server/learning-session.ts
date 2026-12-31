import { randomUUID } from "node:crypto";
import scheduler from "../../plugins/flashcards/src/scheduler.cjs";
import type { GradedAttempt, LearningCommand, LearningResult, LearningTopic, MaterialReference } from "../core/learning.ts";
import { LearningAccumulator, LEARNING_DELAYED_REVIEW_DAYS } from "../core/learning-strategy.ts";
import { DAY_MS } from "../core/study-stats.ts";
import { replayTopic } from "../store/learning-replay.ts";
import type { LearningLedger, OpenSessionHelp, StoredQuestion, StoredSession } from "../store/learning.ts";

export { replayTopic };

export class LearningError extends Error {
	constructor(message: string, readonly status = 400, readonly code?: "session_closed" | "exam_changed" | "auth" | "model_unavailable") { super(message); }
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
	none: 0, guess: 0, repeat: 1, hint: 2, solution: 3,
};

function strongestAssistance(a: GradedAttempt["assistance"], b: GradedAttempt["assistance"]) {
	return ASSISTANCE_PRIORITY[b] > ASSISTANCE_PRIORITY[a] ? b : a;
}

type EvidenceKeys = ReadonlyMap<string, string>;

type AssistanceContext = {
	equivalentIds: string[];
	openSessions: OpenSessionHelp[];
};

/** 同一知识点内与当前题共享内容键的原题/卡片 ID；不同知识点即便题干相同也不合并。 */
function assistanceContext(store: LearningLedger, question: StoredQuestion): AssistanceContext {
	const equivalentIds = store.equivalentQuestionIds(question.topicId, question.id);
	return { equivalentIds, openSessions: store.openSessionHelp(equivalentIds) };
}

/** 显式查看时间独立于会话最后打开时间；旧档缺少该字段时回退到旧行为记录的 started。 */
function sessionViewTime(session: Pick<StoredSession, "viewedAt" | "started">): number {
	const viewedAt = session.viewedAt;
	return typeof viewedAt === "number" && Number.isFinite(viewedAt) ? viewedAt : session.started;
}

/**
 * 同一等价卡片/模拟考只从学生真实查看时起继承 24h。
 * 未交卷会话的长期显式辅助只属于本题会话，不能把其它卡片永久锁死；未来记录不能倒灌进过去。
 */
function openExplicitAssistance(sessions: readonly OpenSessionHelp[], now: number): GradedAttempt["assistance"] {
	let assistance: GradedAttempt["assistance"] = "none";
	for (const pending of sessions) {
		if (pending.started > now) continue;
		const explicit = sessionExplicitAssistance(pending);
		if (explicit === "none") continue;
		const viewedAt = sessionViewTime(pending);
		if (viewedAt > now || now - viewedAt >= DAY_MS) continue;
		assistance = strongestAssistance(assistance, explicit);
	}
	return assistance;
}

/** 24h 内重做记 repeat；已有提示或看答案的证据不能降级为普通重做。 */
function recentAssistance(store: LearningLedger, question: StoredQuestion, now: number,
	equivalentIds: readonly string[], history?: readonly GradedAttempt[]): GradedAttempt["assistance"] {
	const ids = new Set(equivalentIds);
	let assistance: GradedAttempt["assistance"] = "none";
	const attempts = history ?? store.recentTopicAttemptEvidence(question.topicId, equivalentIds, now, DAY_MS);
	for (const attempt of attempts) {
		if (!ids.has(attempt.questionId) || attempt.at > now || now - attempt.at >= DAY_MS) continue;
		if (attempt.assistance === undefined) continue;
		// 猜测只属于上一次作答，重做同题时仍按 24 小时规则处理。
		const prior = attempt.assistance;
		assistance = strongestAssistance(assistance, prior === "none" || prior === "guess" ? "repeat" : prior);
	}
	// 考试锁定的题还没有分数，但从另一页再做同一内容已经属于重做。
	const courseId = store.topic(question.topicId)?.courseId;
	if (courseId && store.hasRecentLockedExamAnswer(courseId, equivalentIds, now, DAY_MS)) {
		assistance = strongestAssistance(assistance, "repeat");
	}
	// 错题本解法/历史与已交卷报告查看记录在独立表中；24h 内按当刻真实证据继承，过期后可独立。
	const viewed = store.recentEquivalentQuestionView(equivalentIds, now, DAY_MS);
	if (viewed) assistance = strongestAssistance(assistance, viewed.assistance);
	// 交卷报告会揭示已作答题目的答案，重做窗口从真实提交时间起算；未作答或未提交的题不参与。
	if (courseId && assistance === "none") {
		const revealedAt = store.latestExamRevealAt(courseId, equivalentIds, now, DAY_MS);
		if (revealedAt !== undefined) assistance = "repeat";
	}
	return assistance;
}

/** 仅本会话学生主动看过的提示或解答长期保留；推导/继承值（viewed=false）必须按当刻证据重判。 */
function sessionExplicitAssistance(session: Pick<StoredSession, "viewed" | "viewedKind" | "assistance">): "none" | "hint" | "solution" {
	if (session.viewed === false) return "none";
	if (session.viewedKind) return session.viewedKind;
	return session.assistance === "hint" || session.assistance === "solution" ? session.assistance : "none";
}

/** 未交练习的明确帮助只约束原卡，等价卡仍按最后一次实际查看起算 24 小时。 */
export function planningAssistance(store: LearningLedger, now: number) {
	const questionViews = store.planningExposures(now, DAY_MS);
	const pendingHelpIds = new Set<string>();
	for (const session of store.openSessionHelp()) {
		if (session.started > now) continue;
		const assistance = sessionExplicitAssistance(session);
		if (assistance === "none") continue;
		pendingHelpIds.add(session.questionId);
		// 旧会话可能早于单独的查看记录表。
		const at = sessionViewTime(session);
		if (at <= now && now - at < DAY_MS) questionViews.set(session.questionId, { at, assistance });
	}
	return { questionViews, pendingHelpIds };
}

function effectiveSessionAssistance(store: LearningLedger, question: StoredQuestion, session: StoredSession,
	now: number, history?: readonly GradedAttempt[], context?: AssistanceContext): GradedAttempt["assistance"] {
	const { equivalentIds, openSessions } = context ?? assistanceContext(store, question);
	const explicit = strongestAssistance(
		sessionExplicitAssistance(session),
		openExplicitAssistance(openSessions, now),
	);
	return strongestAssistance(explicit, recentAssistance(store, question, now, equivalentIds, history));
}

/** 交卷判分前继承同内容 24h 内仍有效的提示、看答案、查看或近期练过证据，不能借模拟考洗成独立作答。 */
export function inheritedAssistance(store: LearningLedger, question: StoredQuestion, now: number,
	history?: readonly GradedAttempt[]): GradedAttempt["assistance"] {
	const { equivalentIds, openSessions } = assistanceContext(store, question);
	let assistance = recentAssistance(store, question, now, equivalentIds, history);
	const pending = openExplicitAssistance(openSessions, now);
	assistance = strongestAssistance(assistance, pending);
	return assistance;
}

/** 同一道题跨标签页复用未交卷的作答。刚看过解析再打开题目，不能清掉辅助标记。 */
export function startPractice(store: LearningLedger, question: StoredQuestion, now: number): StoredSession {
	assertQuestionActive(question);
	const pending = store.openSession(question.id);
	const context = assistanceContext(store, question);
	if (pending && pending.started <= now && now - pending.started < DAY_MS) {
		const assistance = effectiveSessionAssistance(store, question, pending, now, undefined, context);
		if (assistance === pending.assistance) return pending;
		// 兼容旧档：在更新临时强度前保存这张卡自己的帮助，避免跨窗口重开时混淆两者。
		const own = sessionExplicitAssistance(pending);
		const updated = { ...pending, assistance, viewed: own !== "none", ...(own !== "none" && { viewedKind: own }) };
		store.saveSession(updated);
		return updated;
	}
	// 逾期的纯历史推导标记可以到期；本题会话明确看过的提示/解答必须带入新会话且保留原查看时间。
	// 跨卡片继承只作为推导辅助，不能写成 viewed=true，否则会永久锁死其它卡片。
	const ownExplicit = pending && pending.started <= now ? sessionExplicitAssistance(pending) : "none";
	const assistance = strongestAssistance(
		strongestAssistance(ownExplicit, openExplicitAssistance(context.openSessions, now)),
		recentAssistance(store, question, now, context.equivalentIds),
	);
	if (pending) store.expire(pending.id);
	let viewedAt: number | undefined;
	if (pending && ownExplicit !== "none") {
		const previousViewAt = sessionViewTime(pending);
		viewedAt = previousViewAt <= now ? previousViewAt : pending.started;
	}
	const session: StoredSession = {
		id: randomUUID(), questionId: question.id, started: now, assistance,
		viewed: ownExplicit !== "none",
		...(ownExplicit !== "none" && { viewedKind: ownExplicit }),
		...(viewedAt !== undefined ? { viewedAt } : {}),
	};
	store.saveSession(session);
	return session;
}

function trackHelp(store: LearningLedger, session: StoredSession, action: "hint" | "solution", now: number) {
	// 只有本会话本人明确看过的解答才长期保留；继承的解答不能把点提示误写成永久解答。
	const ownSolution = sessionExplicitAssistance(session) === "solution";
	const assistance = action === "solution" || ownSolution ? "solution" : "hint";
	// 重新点提示不续期已展示过的解答查看时间；真正查看解答或提示时按当前时刻记录。
	const viewedAt = action === "hint" && ownSolution ? Math.min(sessionViewTime(session), now) : now;
	store.recordQuestionView(session.questionId, action, now);
	store.saveSession({ ...session, started: now, assistance, viewed: true, viewedKind: assistance, viewedAt });
}

/** Explicit external tutor hint request: no canned hint is returned, but
 * subsequent answers must not claim independent mastery. */
export function recordRequestedHint(store: LearningLedger, session: StoredSession, question: StoredQuestion, now: number): void {
	assertQuestionActive(question);
	trackHelp(store, session, "hint", now);
}

export function getHelp(store: LearningLedger, session: StoredSession, question: StoredQuestion, action: "hint" | "solution", now: number): LearningResult {
	assertQuestionActive(question);
	if (action === "hint" && !question.hint) throw new LearningError("本题暂时没有提示。");
	trackHelp(store, session, action, now);
	return action === "hint" ? { hint: question.hint } : { solution: { answer: question.answer, explanation: question.explanation } };
}

/** 查看已核对的原文定位等同于获得提示；只保留本会话明确的看解答记录，且查看后不因等待失效。 */
export function recordReference(store: LearningLedger, session: StoredSession,
	materialRef: MaterialReference, now: number): LearningResult {
	const question = store.question(session.questionId);
	if (question) assertQuestionActive(question);
	trackHelp(store, session, "hint", now);
	return { materialRef: { ...materialRef } };
}

const GENERIC_FEEDBACK = new Set(["无", "未知", "不确定", "不正确", "错误", "回答错误", "计算错误", "答案错误", "选择错误", "选项错误", "错误选项", "所选答案与题目给出的解法不符"]);

/** 只在交卷后补充新作答。完整短评才能聚合，不截断长解释，也不折叠数学上下标。 */
function selectedErrorPattern(question: StoredQuestion, choice: number): string | undefined {
	const supplied = question.errorPatterns?.[choice]?.trim();
	if (supplied) return supplied;
	if (question.source !== "generated") return undefined;
	const feedback = question.errors?.[choice]?.trim().replace(/\s+/g, " ").replace(/[。！!]+$/u, "").trim();
	if (!feedback || feedback.length > 60 || GENERIC_FEEDBACK.has(feedback)) return undefined;
	if (/\p{C}/u.test(feedback) || !/\p{Script=Han}/u.test(feedback)) return undefined;
	return feedback;
}

type SubmittedAnswer = Pick<Extract<LearningCommand, { action: "answer" }>, "choice" | "reasoning" | "guessed">;

/** 生成一条判题记录；类别由调用方按服务端时序判定，或先写入占位类别等待统一重放。 */
export function buildAttempt(topic: LearningTopic, session: StoredSession, question: StoredQuestion,
	input: SubmittedAnswer, at: number,
	kind: GradedAttempt["kind"]): GradedAttempt {
	if (!Number.isInteger(input.choice) || input.choice < 0 || input.choice >= question.options.length) {
		throw new LearningError("请选择这道题中的一个选项。");
	}
	const correct = input.choice === question.answer;
	const errorPattern = !correct ? selectedErrorPattern(question, input.choice) : undefined;
	return {
		id: session.id, topicId: topic.id, questionId: question.id, at,
		choice: input.choice, answer: question.answer, correct,
		assistance: input.guessed && session.assistance === "none" ? "guess" : session.assistance, kind,
		...(input.guessed && { guessed: true }),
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
	input: SubmittedAnswer, at: number,
	questionKeys?: EvidenceKeys): GradedAttempt {
	const accumulator = new LearningAccumulator(topic, questionKeys);
	const before = history
		.filter(attempt => attempt.topicId === topic.id && attempt.at <= at)
		.sort((a, b) => a.at - b.at);
	for (const attempt of before) accumulator.append(attempt);
	return buildAttempt(topic, session, question, input, at, accumulator.classify(question.id, at));
}

/** 必须在同一写事务内完成判题、状态迁移和调度，网络请求在事务外执行。 */
export function submitPractice(store: LearningLedger, session: StoredSession, question: StoredQuestion,
	input: SubmittedAnswer, now: number): GradedAttempt {
	assertQuestionActive(question);
	const topic = required(store.topic(question.topicId), "知识点不存在。");
	// 暂停题不再是学习证据：其它题继续作答时不能把暂停记录重新累计进掌握或排期。
	const paused = store.pausedQuestionIds();
	const keys = store.topicEvidenceKeys(topic.id);
	const history = store.attempts(topic.id).filter(attempt => !paused.has(attempt.questionId));
	// 允许学生在保存试卷后继续练习。迟交的答案只按当时已有的证据判定。
	const late = history.length > 0 && history.at(-1)!.at > now;
	if (late) {
		const attempt = attemptFor(topic, history, session, question, input, now, keys);
		store.submit(attempt, false);
		replayTopic(store, topic.id);
		return store.attempt(attempt.id) ?? attempt;
	}
	const accumulator = new LearningAccumulator(topic, keys);
	for (const previous of history) accumulator.append(previous);
	const attempt = buildAttempt(topic, session, question, input, now, accumulator.classify(question.id, now));
	accumulator.append(attempt);
	const next = accumulator.snapshot();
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
			&& !!existing.guessed === !!input.guessed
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
