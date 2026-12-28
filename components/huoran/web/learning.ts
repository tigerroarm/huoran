import {
	calculusCourse, binarySearchCourse, ohmsLawCourse, type CoursePack, type PackQuestion,
	assessLearning, LEARNING_DELAYED_REVIEW_DAYS, planLearning, questionEvidenceKey,
	isLearningReviewDue, type GradedAttempt, type LearningTopic,
} from "@/src/core";
import type { Message } from "./model";

export const builtins = [calculusCourse, ohmsLawCourse, binarySearchCourse];
export type Question = PackQuestion & { id: string; topicId: string };
export type StudyData = {
	chats: { id: string; messages: Message[] }[];
	materials: { id: string; name: string; text: string }[];
	courses: { id: string; createdAt: number; pack: CoursePack }[];
	attempts: GradedAttempt[];
	hints: Record<string, number>;
};
export const empty: StudyData = { chats: [], materials: [], courses: [], attempts: [], hints: {} };
const DAY = 86400000;

export function studyOverview(data: StudyData, now: number, minutes: number) {
	const questions: Question[] = [];
	const topics: LearningTopic[] = [];
	const keys = new Map<string, string>();
	const courses = data.courses.map(({ id, createdAt, pack }) => {
		for (const [index, topic] of pack.topics.entries()) {
			const topicId = id + "/" + index;
			for (const [i, q] of topic.questions.entries()) {
				const question = { ...q, id: topicId + "/" + i, topicId };
				questions.push(question);
				keys.set(question.id, questionEvidenceKey(q));
			}
			const state = assessLearning({
				id: topicId, courseId: id, title: topic.title, stage: "new", reason: "", attempts: 0,
				independentCorrect: 0, activeErrors: 0,
				prerequisites: (topic.prerequisites ?? []).map(title => id + "/" + pack.topics.findIndex(t => t.title === title)),
			}, data.attempts, keys);
			// masteredAt 记录首次掌握时间，后续独立复习通过要重新排期。
			const since = state.masteredAt ? data.attempts.findLast(a => a.topicId === topicId && a.kind === "review" && a.correct && a.assistance === "none")?.at ?? state.masteredAt : state.transferAt;
			if (since) state.dueAt = since + LEARNING_DELAYED_REVIEW_DAYS * DAY;
			topics.push(state);
		}
		return { id, createdAt, title: pack.title, goal: pack.goal ?? "", minutes };
	});
	const date = new Date(now);
	const today = new Date(now - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
	const plan = planLearning({ courses, topics, questions, attempts: data.attempts, questionKeys: keys, now, minutes, date: today });
	const mistakes = new Map<string, GradedAttempt>();
	for (const a of data.attempts) {
		if (!a.correct) mistakes.set(a.questionId, a);
		else if (a.assistance === "none" && topics.find(t => t.id === a.topicId)?.stage === "mastered") mistakes.delete(a.questionId);
	}
	return { courses, topics, questions, plan, mistakes, keys };
}

export function grade(data: StudyData, q: Question, topic: LearningTopic, choice: number, guessed: boolean, reasoning: string): GradedAttempt {
	const at = Date.now();
	const repeated = data.attempts.some(a => a.questionId === q.id && at - a.at < DAY);
	const hint = at - (data.hints[q.id] ?? 0) < DAY;
	return {
		id: crypto.randomUUID(), at, questionId: q.id, topicId: q.topicId, choice, guessed, reasoning,
		correct: q.answer === choice, answer: q.answer, explanation: q.explanation, error: q.errors?.[choice],
		assistance: hint ? "hint" : repeated ? "repeat" : guessed ? "guess" : "none",
		kind: isLearningReviewDue(topic, at) ? "review" : topic.independentCorrect ? "variant" : "practice",
	};
}
