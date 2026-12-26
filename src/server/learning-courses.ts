import { randomUUID } from "node:crypto";
import { calculusCourse, parseCoursePack, type CoursePack, type PackQuestion } from "../core/course-pack.ts";
import type { LearningCourse, LearningCourseInput, LearningTopic, PracticeQuestion } from "../core/learning.ts";
import type { LearningLedger, StoredQuestion } from "../store/learning.ts";
import { LearningError, required } from "./learning-session.ts";

export function emptyTopic(courseId: string, title: string, id = String(randomUUID())): LearningTopic {
	return { id, courseId, title, stage: "new", attempts: 0, activeErrors: 0, independentCorrect: 0,
		reason: "还没有作答记录。", prerequisites: [] };
}

export function addPracticeQuestion(store: LearningLedger, topicId: string, question: PackQuestion,
	source: PracticeQuestion["source"], id = String(randomUUID())): StoredQuestion {
	const stored = { ...question, id, topicId, source, hasHint: Boolean(question.hint) };
	store.addQuestion(stored);
	return stored;
}

export function createLearningCourse(store: LearningLedger, input: LearningCourseInput, now: number, pack?: CoursePack): LearningCourse {
	const course: LearningCourse = { id: randomUUID(), title: input.title, goal: input.goal ?? "", minutes: input.minutes ?? 25,
		createdAt: now, ...(input.examDate && { examDate: input.examDate }), ...(input.sourceId && { sourceId: input.sourceId }) };
	const ids = new Map<string, string>();
	store.saveCourse(course);
	for (const [index, title] of input.topics.entries()) {
		if (ids.has(title)) throw new LearningError("请合并同名知识点后再保存。");
		const topic = emptyTopic(course.id, title);
		const item = pack?.topics[index];
		topic.prerequisites = item?.prerequisites?.map(name => required(ids.get(name), "请先导入前置知识点。")) ?? [];
		store.saveTopic(topic);
		ids.set(title, topic.id);
		for (const question of item?.questions ?? []) addPracticeQuestion(store, topic.id, question, "course");
	}
	return course;
}

export function importCourse(store: LearningLedger, raw: unknown, now: number): LearningCourse {
	let pack: CoursePack;
	try { pack = parseCoursePack(raw === "calculus" ? calculusCourse : raw); }
	catch (error) { throw new LearningError(error instanceof Error ? error.message : "课程包格式有误。"); }
	return createLearningCourse(store, { title: pack.title, goal: pack.goal, topics: pack.topics.map(t => t.title) }, now, pack);
}

/** 课程包只包含教学内容。避免用展开运算符把个人来源 ID 或未来增加的私有字段带进导出。 */
export function exportCourse(store: LearningLedger, courseId: string): CoursePack {
	const course = required(store.course(courseId), "找不到这门课程。");
	const topics = store.topics(courseId);
	const titles = new Map(topics.map(topic => [topic.id, topic.title]));
	const byTopic = Map.groupBy(store.questions(courseId), q => q.topicId);
	const data = { version: 1, title: course.title, ...(course.goal && { goal: course.goal }), topics: topics.map(topic => ({
		title: topic.title, prerequisites: topic.prerequisites.map(id => titles.get(id)),
		questions: (byTopic.get(topic.id) ?? []).map(q => ({
			prompt: q.prompt, options: q.options, answer: q.answer, explanation: q.explanation,
			...(q.hint && { hint: q.hint }), ...(q.errors && { errors: q.errors }),
			...(q.citation && { citation: q.citation }),
		})),
	})) };
	try { return parseCoursePack(data); }
	catch (error) { throw new LearningError(error instanceof Error ? error.message : "暂时无法分享这门课程。"); }
}
