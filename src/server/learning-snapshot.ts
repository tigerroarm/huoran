import { planLearning } from "../core/learning-strategy.ts";
import { createDayKeyer, sevenLocalDayKeys } from "../core/study-stats.ts";
import type { GradedAttempt, LearningMistake, LearningSnapshot, PracticeQuestion } from "../core/learning.ts";
import type { LearningLedger, StoredQuestion } from "../store/learning.ts";
import { delayedMs } from "./learning-session.ts";

/** 发给未交卷学生的选项不包含答案、误区、解析或尚未领取的提示。 */
export function studentQuestion(q: StoredQuestion): PracticeQuestion {
	return { id: q.id, topicId: q.topicId, prompt: q.prompt, options: q.options,
		source: q.source, hasHint: q.hasHint, ...(q.citation && { citation: q.citation }) };
}

export interface SnapshotOptions { now: number; timeZone?: string; minutes?: number; courseId?: string }

export function learningSnapshot(store: LearningLedger, options: SnapshotOptions): LearningSnapshot {
	const { now, timeZone, courseId } = options;
	const day = createDayKeyer(timeZone);
	const date = day(now);
	const week = new Set(sevenLocalDayKeys(date));
	const courses = store.courses().filter(c => courseId === undefined || c.id === courseId);
	const minutes = options.minutes ?? courses[0]?.minutes ?? 25;
	const topics = store.topics(courseId);
	const byId = new Map(topics.map(topic => [topic.id, topic]));
	const questions = store.questions(courseId).map(studentQuestion);
	const attempts = store.attempts().filter(a => byId.has(a.topicId));
	const histories = Map.groupBy(attempts, a => a.questionId);
	const mistakes: LearningMistake[] = [];
	let correctedToday = 0;
	for (const question of questions) {
		const history = histories.get(question.id);
		if (!history) continue;
		const attempt = history.findLast(a => !a.correct);
		if (!attempt) continue;
		const topic = byId.get(question.topicId)!;
		const resolvedAt = topic.masteredAt && topic.masteredAt >= attempt.at ? topic.masteredAt : undefined;
		mistakes.push({ question, attempt, history, ...(resolvedAt && { resolvedAt }) });
		const corrected = history.find(a => a.at > attempt.at && a.assistance === "none" && a.correct);
		if (corrected && day(corrected.at) === date) correctedToday++;
	}
	mistakes.sort((a, b) => Number(Boolean(a.resolvedAt)) - Number(Boolean(b.resolvedAt)) || b.attempt.at - a.attempt.at);
	const first = store.firstMasteries().filter(entry => byId.has(entry.topicId) && week.has(day(entry.at)));
	let delayedCorrect = 0, delayedTotal = 0;
	const last = new Map<string, GradedAttempt>();
	for (const attempt of attempts) {
		const previous = last.get(attempt.topicId);
		if (attempt.assistance === "none" && previous?.correct && attempt.at - previous.at >= delayedMs) {
			delayedTotal++;
			if (attempt.correct) delayedCorrect++;
		}
		last.set(attempt.topicId, attempt);
	}
	const plan = planLearning({ courses, topics, questions, attempts, minutes, now, date });
	return {
		courses, topics, questions, mistakes, plan, minutes, date,
		stats: {
			masteredToday: first.filter(item => day(item.at) === date).length,
			masteredWeek: first.length, correctedToday,
			due: topics.filter(t => t.dueAt !== undefined && t.dueAt <= now).length,
			openErrors: mistakes.filter(m => !m.resolvedAt).length, delayedCorrect, delayedTotal,
		},
	};
}
