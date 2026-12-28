import { isLearningReviewDue } from "../core/learning.ts";
import { normalizeLearningPrompt } from "../core/learning-equivalence.ts";
import { planLearning, planLearningWithFocus } from "../core/learning-strategy.ts";
import { createDayKeyer, sevenLocalDayKeys } from "../core/study-stats.ts";
import { planningAssistance } from "./learning-session.ts";
import type { HomeLearningSnapshot, LearningMistake, LearningSnapshot, LearningTopic, PlanningAttempt, PlanningQuestion, PracticeQuestion, ReviewLearningSnapshot } from "../core/learning.ts";
import type { LearningLedger, StoredQuestion } from "../store/learning.ts";

/** 发给未交卷学生的选项不包含答案、误区、错因标签、解析或尚未领取的提示。 */
export function studentQuestion(q: StoredQuestion): PracticeQuestion {
	return { id: q.id, topicId: q.topicId, prompt: q.prompt, options: q.options,
		source: q.source, hasHint: q.hasHint, ...(q.citation && { citation: q.citation }),
		...(q.materialRef && { materialRef: { ...q.materialRef } }),
		...(q.pausedAt !== undefined && { pausedAt: q.pausedAt }) };
}

export interface SnapshotOptions {
	now: number;
	timeZone?: string;
	/** 学生明确告知的当地日期只用于排课，作答到期时间与统计仍取系统时钟。 */
	planningDate?: string;
	minutes?: number;
	courseId?: string;
	scope?: "active" | "archived" | "all";
	/** 仅复习投影使用：优先返回该知识点的带题专练任务。 */
	focusTopicId?: string;
}

/** 归档只过滤可见投影；历史统计仍统计该课程的完整证据，避免归档抹掉已产生的数字。 */
function scopeContext(store: LearningLedger, options: SnapshotOptions) {
	const scope = options.scope ?? "active";
	const { courseId } = options;
	const allCourses = store.courses();
	const courses = allCourses.filter(course => (courseId === undefined || course.id === courseId)
		&& (scope === "all" || (scope === "archived") === (course.archivedAt !== undefined)));
	const allTopics = store.topics(courseId);
	const visibleCourseIds = new Set(courses.map(course => course.id));
	// 显式指定被当前 scope 隐藏的课程时不返回它的任何统计，避免绕过归档投影。
	const historyCourseIds = new Set((courseId === undefined ? allCourses : courses).map(course => course.id));
	return {
		courses,
		topics: allTopics.filter(topic => visibleCourseIds.has(topic.courseId)),
		historyTopics: allTopics.filter(topic => historyCourseIds.has(topic.courseId)),
		// 课程切换清单只列在学课程，不受 courseId 或 scope 筛选影响。
		courseOptions: allCourses.filter(course => course.archivedAt === undefined)
			.map(({ id, title }) => ({ id, title })),
	};
}

function collectMistakes<T extends Pick<PlanningAttempt, "questionId" | "topicId" | "at" | "correct">>(
	topics: readonly LearningTopic[],
	questions: readonly Pick<PlanningQuestion, "id" | "topicId">[],
	attempts: readonly T[],
	resolvedAtByQuestion: ReadonlyMap<string, number>,
): Map<string, { attempt: T; history: T[]; resolvedAt?: number }> {
	const byId = new Map(topics.map(topic => [topic.id, topic]));
	const histories = Map.groupBy(attempts, attempt => attempt.questionId);
	const errors = new Map<string, { attempt: T; history: T[]; resolvedAt?: number }>();
	for (const question of questions) {
		const history = histories.get(question.id);
		if (!history) continue;
		const attempt = history.findLast(entry => !entry.correct);
		if (!attempt) continue;
		const topic = byId.get(question.topicId);
		if (!topic) continue;
		const resolvedAt = resolvedAtByQuestion.get(question.id);
		errors.set(question.id, { attempt, history, ...(resolvedAt !== undefined && { resolvedAt }) });
	}
	return errors;
}

/** 只在完整错题快照里匹配。先排除所有已接触的题干，再按题库顺序为每个知识点选一题。
 * 即使旧题被暂停、重排了选项或换了干扰项，相同题干也不作为另一道新题推荐。 */
function suggestPractice(store: LearningLedger, mistakes: LearningMistake[], questions: PracticeQuestion[],
	attempts: readonly PlanningAttempt[], activeCourses: Set<string>, topics: LearningTopic[]) {
	const eligible = new Set(topics.filter(t => activeCourses.has(t.courseId)).map(t => t.id));
	const targets = new Set(mistakes.filter(m => m.question.pausedAt === undefined && m.resolvedAt === undefined
		&& eligible.has(m.question.topicId)).map(m => m.question.topicId));
	if (!targets.size) return;
	const seen = store.practiceReservations();
	for (const attempt of attempts) seen.add(attempt.questionId);
	const seenPrompts = new Set<string>();
	const promptKey = (q: PracticeQuestion) => q.topicId + "\u0000" + normalizeLearningPrompt(q.prompt);
	for (const q of questions) {
		if (targets.has(q.topicId) && seen.has(q.id)) seenPrompts.add(promptKey(q));
	}
	const picks = new Map<string, string>();
	for (const q of questions) {
		if (!targets.has(q.topicId) || picks.has(q.topicId) || q.pausedAt !== undefined || seen.has(q.id)) continue;
		if (!seenPrompts.has(promptKey(q))) picks.set(q.topicId, q.id);
	}
	for (const m of mistakes) {
		const id = picks.get(m.question.topicId);
		if (id && m.question.pausedAt === undefined && m.resolvedAt === undefined) m.practiceQuestionId = id;
	}
}

function summary<T extends PlanningAttempt>(store: LearningLedger, options: SnapshotOptions,
	context: ReturnType<typeof scopeContext>, questions: PlanningQuestion[], attempts: T[],
	historyQuestions: PlanningQuestion[], historyAttempts: T[], resolvedAtByQuestion: ReadonlyMap<string, number>,
	focusTopicId?: string) {
	const { now, timeZone } = options;
	const { courses, topics, historyTopics } = context;
	const day = createDayKeyer(timeZone);
	const date = day(now);
	const week = new Set(sevenLocalDayKeys(date));
	const activeCourses = courses.filter(course => course.archivedAt === undefined);
	const activeCourseIds = new Set(activeCourses.map(course => course.id));
	const activeTopics = topics.filter(topic => activeCourseIds.has(topic.courseId));
	const activeTopicIds = new Set(activeTopics.map(topic => topic.id));
	const minutes = options.minutes ?? activeCourses[0]?.minutes ?? courses[0]?.minutes ?? 25;
	const byId = new Map(topics.map(topic => [topic.id, topic]));
	const errors = collectMistakes(topics, questions, attempts, resolvedAtByQuestion);
	const openErrorsByCourse = new Map<string, number>();
	let openErrors = 0;
	for (const question of questions) {
		const mistake = errors.get(question.id);
		if (!mistake || mistake.resolvedAt) continue;
		openErrors++;
		const topic = byId.get(question.topicId)!;
		openErrorsByCourse.set(topic.courseId, (openErrorsByCourse.get(topic.courseId) ?? 0) + 1);
	}
	// 今日订正与延迟复习属于历史学习活动，归档后仍按完整记录统计。
	const historyHistories = Map.groupBy(historyAttempts, a => a.questionId);
	let correctedToday = 0;
	for (const question of historyQuestions) {
		const history = historyHistories.get(question.id);
		if (!history) continue;
		const wrong = history.findLast(a => !a.correct);
		if (!wrong) continue;
		const corrected = history.find(a => a.at > wrong.at && a.assistance === "none" && a.correct);
		if (corrected && day(corrected.at) === date) correctedToday++;
	}
	const historyTopicIds = new Set(historyTopics.map(topic => topic.id));
	const first = store.firstMasteries().filter(entry => historyTopicIds.has(entry.topicId) && week.has(day(entry.at)));
	let delayedCorrect = 0, delayedTotal = 0;
	for (const attempt of historyAttempts) {
		if (attempt.assistance === "none" && attempt.kind === "review") {
			delayedTotal++;
			if (attempt.correct) delayedCorrect++;
		}
	}
	// 学习计划只为在学课程安排任务，归档课程即使通过 scope=all 读取也不产生任务。
	const planningInput = {
		courses: activeCourses,
		topics: activeTopics,
		questions: questions.filter(question => activeTopicIds.has(question.topicId)),
		attempts: attempts.filter(attempt => activeTopicIds.has(attempt.topicId)),
		...planningAssistance(store, now),
		fullyPausedTopicIds: store.fullyPausedTopicIds(options.courseId),
		questionKeys: store.questionEvidenceKeys(options.courseId),
		minutes, now, date: options.planningDate ?? date,
	};
	const policy = store.policy();
	const planned = focusTopicId === undefined
		? { plan: planLearning(planningInput, policy) }
		: planLearningWithFocus(planningInput, focusTopicId, policy);
	return {
		courses, topics, errors, openErrorsByCourse, plan: planned.plan, minutes, date,
		...(planned.focusTask && { focusTask: planned.focusTask }),
		stats: {
			masteredToday: first.filter(item => day(item.at) === date).length,
			masteredWeek: first.length, correctedToday,
			due: activeTopics.filter(t => isLearningReviewDue(t, now)).length,
			openErrors, delayedCorrect, delayedTotal,
		},
	};
}

export function homeLearningSnapshot(store: LearningLedger, options: SnapshotOptions): HomeLearningSnapshot {
	const context = scopeContext(store, options);
	const index = store.questionIndex(options.courseId);
	const attempts = store.attemptIndex(options.courseId);
	const resolvedAtByQuestion = store.resolvedErrorTimes(options.courseId);
	const visibleTopicIds = new Set(context.topics.map(topic => topic.id));
	const historyTopicIds = new Set(context.historyTopics.map(topic => topic.id));
	const { errors: _errors, openErrorsByCourse, ...progress } = summary(store, options, context,
		index.filter(question => visibleTopicIds.has(question.topicId)),
		attempts.filter(attempt => visibleTopicIds.has(attempt.topicId)),
		index.filter(question => historyTopicIds.has(question.topicId)),
		attempts.filter(attempt => historyTopicIds.has(attempt.topicId)), resolvedAtByQuestion);
	const hasArchivedHistory = options.courseId === undefined && context.historyTopics.some(t => !visibleTopicIds.has(t.id));
	return { ...progress, openErrorsByCourse: Object.fromEntries(openErrorsByCourse),
		...(hasArchivedHistory && { hasArchivedHistory: true }) };
}

export function reviewLearningSnapshot(store: LearningLedger, options: SnapshotOptions): ReviewLearningSnapshot {
	const context = scopeContext(store, options);
	const index = store.questionIndex(options.courseId);
	const attempts = store.attemptIndex(options.courseId);
	const resolvedAtByQuestion = store.resolvedErrorTimes(options.courseId);
	const visibleTopicIds = new Set(context.topics.map(topic => topic.id));
	const historyTopicIds = new Set(context.historyTopics.map(topic => topic.id));
	const questions = store.questionsForTopics([...visibleTopicIds]).map(studentQuestion);
	const { errors: _errors, openErrorsByCourse: _counts, ...progress } = summary(store, options, context,
		index.filter(question => visibleTopicIds.has(question.topicId)),
		attempts.filter(attempt => visibleTopicIds.has(attempt.topicId)),
		index.filter(question => historyTopicIds.has(question.topicId)),
		attempts.filter(attempt => historyTopicIds.has(attempt.topicId)), resolvedAtByQuestion,
		options.focusTopicId);
	if (options.focusTopicId !== undefined) {
		// 只允许活跃课程、当前范围内知识点，且题目必须真实存在于投影中并处于可用状态。
		const focusTask = progress.focusTask;
		const target = context.topics.find(topic => topic.id === options.focusTopicId);
		const targetCourse = target ? context.courses.find(course => course.id === target.courseId) : undefined;
		const question = focusTask?.questionId
			? questions.find(item => item.id === focusTask.questionId)
			: undefined;
		if (!focusTask || !target || targetCourse?.archivedAt !== undefined || focusTask.topicId !== target.id
			|| !question || question.topicId !== target.id || question.pausedAt !== undefined) {
			delete progress.focusTask;
		}
	}
	return { ...progress, questions, courseOptions: context.courseOptions };
}

export function learningSnapshot(store: LearningLedger, options: SnapshotOptions): LearningSnapshot {
	const context = scopeContext(store, options);
	const stored = store.questions(options.courseId);
	const attempts = store.courseAttempts(options.courseId);
	const resolvedAtByQuestion = store.resolvedErrorTimes(options.courseId);
	const visibleTopicIds = new Set(context.topics.map(topic => topic.id));
	const historyTopicIds = new Set(context.historyTopics.map(topic => topic.id));
	const questions = stored.filter(question => visibleTopicIds.has(question.topicId)).map(studentQuestion);
	const historyQuestions = stored.filter(question => historyTopicIds.has(question.topicId));
	const pausedIds = new Set(stored.filter(question => question.pausedAt !== undefined).map(question => question.id));
	const activeQuestion = (question: { pausedAt?: number }) => question.pausedAt === undefined;
	const visibleAttempts = attempts.filter(attempt => visibleTopicIds.has(attempt.topicId));
	const historyAttempts = attempts.filter(attempt => historyTopicIds.has(attempt.topicId));
	const { errors: _errors, openErrorsByCourse: _counts, ...progress } = summary(store, options, context,
		questions.filter(activeQuestion),
		visibleAttempts.filter(attempt => !pausedIds.has(attempt.questionId)),
		historyQuestions.filter(activeQuestion),
		historyAttempts.filter(attempt => !pausedIds.has(attempt.questionId)), resolvedAtByQuestion);
	// 错题本保留暂停题的历史与查看入口，暂停只影响统计、排课和有效证据。
	const mistakes: LearningMistake[] = [];
	const mistakeMap = collectMistakes(context.topics, questions, visibleAttempts, resolvedAtByQuestion);
	for (const question of questions) {
		const mistake = mistakeMap.get(question.id);
		if (mistake) mistakes.push({ question, ...mistake });
	}
	if (mistakes.length) suggestPractice(store, mistakes, questions, visibleAttempts,
		new Set(context.courseOptions.map(course => course.id)), context.topics);
	mistakes.sort((a, b) => Number(Boolean(a.resolvedAt)) - Number(Boolean(b.resolvedAt)) || b.attempt.at - a.attempt.at);
	return { ...progress, questions, mistakes };
}
