import { planLearning } from "../core/learning-strategy.ts";
import { createDayKeyer, sevenLocalDayKeys } from "../core/study-stats.ts";
import type { HomeLearningSnapshot, LearningMistake, LearningSnapshot, PlanningAttempt, PlanningQuestion, PracticeQuestion } from "../core/learning.ts";
import type { LearningLedger, StoredQuestion } from "../store/learning.ts";

/** 发给未交卷学生的选项不包含答案、误区、解析或尚未领取的提示。 */
export function studentQuestion(q: StoredQuestion): PracticeQuestion {
	return { id: q.id, topicId: q.topicId, prompt: q.prompt, options: q.options,
		source: q.source, hasHint: q.hasHint, ...(q.citation && { citation: q.citation }) };
}

export interface SnapshotOptions { now: number; timeZone?: string; minutes?: number; courseId?: string }

function summary<T extends PlanningAttempt>(store: LearningLedger, options: SnapshotOptions,
	questions: PlanningQuestion[], attempts: T[]) {
	const { now, timeZone, courseId } = options;
	const day = createDayKeyer(timeZone);
	const date = day(now);
	const week = new Set(sevenLocalDayKeys(date));
	const courses = store.courses().filter(c => courseId === undefined || c.id === courseId);
	const minutes = options.minutes ?? courses[0]?.minutes ?? 25;
	const topics = store.topics(courseId);
	const byId = new Map(topics.map(topic => [topic.id, topic]));
	const histories = Map.groupBy(attempts, a => a.questionId);
	const errors = new Map<string, { attempt: T; history: T[]; resolvedAt?: number }>();
	const openErrorsByCourse = new Map<string, number>();
	let openErrors = 0;
	let correctedToday = 0;
	for (const question of questions) {
		const history = histories.get(question.id);
		if (!history) continue;
		const attempt = history.findLast(a => !a.correct);
		if (!attempt) continue;
		const topic = byId.get(question.topicId)!;
		const resolvedAt = topic.masteredAt && topic.masteredAt >= attempt.at ? topic.masteredAt : undefined;
		errors.set(question.id, { attempt, history, ...(resolvedAt && { resolvedAt }) });
		if (!resolvedAt) {
			openErrors++;
			openErrorsByCourse.set(topic.courseId, (openErrorsByCourse.get(topic.courseId) ?? 0) + 1);
		}
		const corrected = history.find(a => a.at > attempt.at && a.assistance === "none" && a.correct);
		if (corrected && day(corrected.at) === date) correctedToday++;
	}
	const first = store.firstMasteries().filter(entry => byId.has(entry.topicId) && week.has(day(entry.at)));
	let delayedCorrect = 0, delayedTotal = 0;
	for (const attempt of attempts) {
		if (attempt.assistance === "none" && attempt.kind === "review") {
			delayedTotal++;
			if (attempt.correct) delayedCorrect++;
		}
	}
	const plan = planLearning({ courses, topics, questions, attempts, minutes, now, date });
	return {
		courses, topics, errors, openErrorsByCourse, plan, minutes, date,
		stats: {
			masteredToday: first.filter(item => day(item.at) === date).length,
			masteredWeek: first.length, correctedToday,
			due: topics.filter(t => t.dueAt !== undefined && t.dueAt <= now).length,
			openErrors, delayedCorrect, delayedTotal,
		},
	};
}

export function homeLearningSnapshot(store: LearningLedger, options: SnapshotOptions): HomeLearningSnapshot {
	const { errors: _errors, openErrorsByCourse, ...progress } = summary(store, options,
		store.questionIndex(options.courseId), store.attemptIndex(options.courseId));
	return { ...progress, openErrorsByCourse: Object.fromEntries(openErrorsByCourse) };
}

export function learningSnapshot(store: LearningLedger, options: SnapshotOptions): LearningSnapshot {
	const questions = store.questions(options.courseId).map(studentQuestion);
	const { errors, openErrorsByCourse: _counts, ...progress } = summary(store, options, questions, store.courseAttempts(options.courseId));
	const mistakes: LearningMistake[] = [];
	for (const question of questions) {
		const mistake = errors.get(question.id);
		if (mistake) mistakes.push({ question, ...mistake });
	}
	mistakes.sort((a, b) => Number(Boolean(a.resolvedAt)) - Number(Boolean(b.resolvedAt)) || b.attempt.at - a.attempt.at);
	return { ...progress, questions, mistakes };
}
