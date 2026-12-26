import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import type { LearningCommand, LearningResult, LearningTopic, MaterialReference } from "../core/learning.ts";
import { learningGuidance } from "../core/learning-strategy.ts";
import { DAY_MS } from "../core/study-stats.ts";
import { LearningLedger, learningFile } from "../store/learning.ts";
import { addPracticeQuestion, createLearningCourse, emptyTopic, importCourse,
	isMaterialAnchorLine, materialLinePages, splitMaterialLines } from "./learning-courses.ts";
import { assertGeneratedMaterialCurrent, generatePracticeQuestion } from "./learning-generation.ts";
import { getExam, saveExamAnswer, startExam, submitExam } from "./learning-exam.ts";
import { materialRevision, readLearningMaterial } from "./learning-materials.ts";
import { actOnSession, getHelp, LearningError, recordReference, required, startPractice, submitPractice } from "./learning-session.ts";
import type { StoredQuestion } from "../store/learning.ts";
import type { ResolvedQuiz } from "./learning-quiz.ts";

export function withLedger<T>(work: (store: LearningLedger) => T, write = false): T {
	const store = new LearningLedger();
	try { return store.transaction(() => work(store), !write); }
	finally { store.close(); }
}

/** 历史用户首次访问前不创建空档案；损坏的证据库也不能阻止他们阅读讲义和提问。 */
export function learningOverview() {
	if (existsSync(learningFile())) {
		try {
			return withLedger(store => ({ topics: store.topics(), times: store.activitySince(Date.now() - 8 * DAY_MS) }));
		} catch { console.warn("[learning] 暂时无法读取答题记录。"); }
	}
	return { topics: [] as LearningTopic[], times: [] as number[] };
}

export function evidencePrompt(query: string, topics: LearningTopic[]) {
	return topics.length ? learningGuidance(topics, query) : "";
}

/** 查看原文只允许当前题已有的服务端定位；材料缺失、待核对或版本/行失效都拒绝记提示。 */
function resolveQuestionReference(question: StoredQuestion): MaterialReference {
	const ref = question.materialRef;
	if (!ref) throw new LearningError("这道题没有可查看的教材原文。", 409);
	const record = readLearningMaterial(ref.id);
	if (!record) throw new LearningError("这道题引用的资料已移除，无法查看原文。", 409);
	if (record.material.needsReview) throw new LearningError("这份资料尚未核对识别文字，暂时无法查看原文。", 409);
	const revision = materialRevision(record.material, record.text);
	const lines = splitMaterialLines(record.text);
	const pages = materialLinePages(lines);
	const page = ref.line >= 1 && ref.line <= lines.length ? pages[ref.line - 1] : undefined;
	const raw = ref.line >= 1 && ref.line <= lines.length ? lines[ref.line - 1] : undefined;
	if (ref.id !== record.material.id || ref.revision !== revision
		|| !Number.isSafeInteger(ref.line) || ref.line < 1 || ref.line > lines.length
		|| raw === undefined || !isMaterialAnchorLine(raw)
		|| (ref.page !== undefined && ref.page !== page)) {
		throw new LearningError("资料已更新，这道题的原文定位已过期，请重新开始练习。", 409);
	}
	return { id: ref.id, line: ref.line, ...(ref.page !== undefined ? { page: ref.page } : {}), revision: ref.revision };
}

export function runLocalCommand(store: LearningLedger, input: Exclude<LearningCommand, {action:"generate"}>, now: number): LearningResult {
	switch (input.action) {
		case "create":
			return { courseId: createLearningCourse(store, input.course, now).id };
		case "update": {
			const course = required(store.course(input.courseId), "找不到这门课程。");
			store.saveCourse({ ...course, title: input.title, goal: input.goal, examDate: input.examDate || undefined, minutes: input.minutes });
			return { courseId: course.id };
		}
		case "archive": {
			const course = required(store.course(input.courseId), "找不到这门课程。");
			// 重复归档保留首次时间，恢复则彻底去掉字段；两者均幂等。
			if (input.archived && course.archivedAt === undefined) store.saveCourse({ ...course, archivedAt: now });
			else if (!input.archived && course.archivedAt !== undefined) {
				const { archivedAt: _archivedAt, ...active } = course;
				store.saveCourse(active);
			}
			return { courseId: course.id };
		}
		case "import": return { courseId: importCourse(store, input.pack, now).id };
		case "understood": {
			const topic = required(store.topic(input.topicId), "找不到这个知识点。");
			if (topic.stage === "new") store.saveTopic({ ...topic, stage: "exploring", lastAt: now, reason: "已看懂讲解，下一步请独立试一道题。" });
			return { courseId: topic.courseId };
		}
		case "start": {
			const question = required(store.question(input.questionId), "这道题不存在。");
			return { sessionId: startPractice(store, question, now).id, questionId: question.id };
		}
		case "exam-start": return startExam(store, input.courseId, now);
		case "exam-save": return saveExamAnswer(store, input, now);
		case "exam-submit": return submitExam(store, input.examId, now);
		case "exam-get": return getExam(store, input.examId);
		case "reference": {
			const existing = store.attempt(input.sessionId);
			if (existing) throw new LearningError("这次作答已提交，请重新开始练习。", 409);
			const session = required(store.session(input.sessionId), "这次练习已结束，请重新开始。");
			const question = required(store.question(session.questionId), "练习题不存在。");
			return recordReference(store, session, resolveQuestionReference(question), now);
		}
		default: return actOnSession(store, input, now);
	}
}

export async function runLearningCommand(input: LearningCommand, signal: AbortSignal): Promise<LearningResult> {
	if (input.action !== "generate") return withLedger(store => runLocalCommand(store, input, Date.now()), true);
	const { course, topic, original } = withLedger(store => {
		const topic = required(store.topic(input.topicId), "找不到这个知识点。");
		const course = required(store.course(topic.courseId), "找不到这门课程。");
		const original = input.variantOf ? required(store.question(input.variantOf), "找不到原题。")
			: store.questions(course.id).findLast(q => q.topicId === topic.id);
		if (original && original.topicId !== topic.id) throw new LearningError("原题与知识点不匹配。");
		return { course, topic, original };
	});
	const question = await generatePracticeQuestion(course, topic, original?.prompt, signal);
	return withLedger(store => {
		if (course.sourceId) assertGeneratedMaterialCurrent(course.sourceId, question.materialRef);
		const existing = store.questions(course.id).find(q => q.prompt.normalize("NFKC") === question.prompt.normalize("NFKC"));
		if (existing) throw new LearningError("模型重复了已有题目，请换一道。", 409);
		return { questionId: addPracticeQuestion(store, topic.id, question, "generated").id };
	}, true);
}

/** 讲义与对话原题只收第一次提交，后续练习从复习页单独开题。 */
export function recordEmbeddedQuiz(store: LearningLedger, quiz: ResolvedQuiz, choice: number | null, reasoning: string | undefined, now: number) {
	let question = store.question(quiz.stableId);
	if (!question) {
		const courseId = quiz.source + "_" + quiz.sourceId;
		if (!store.course(courseId)) store.saveCourse({ id: courseId, title: quiz.courseTitle, goal: "", minutes: 25, createdAt: now });
		const topicId = createHash("sha256").update(JSON.stringify([courseId, quiz.topicTitle])).digest("hex");
		if (!store.topic(topicId)) store.saveTopic(emptyTopic(courseId, quiz.topicTitle, topicId));
		question = addPracticeQuestion(store, topicId, quiz.question, quiz.source, quiz.stableId);
	}
	const previous = store.attempts(question.topicId).find(a => a.questionId === question.id);
	if (previous && choice !== null) {
		if (previous.choice === choice) return { attempt: previous };
		// 卡片只收首答。重做必须走新的作答会话，不能把旧判分标在学生刚选的答案上。
		return { conflict: true as const, questionId: question.id };
	}
	const session = startPractice(store, question, now);
	if (choice === null) {
		getHelp(store, session, question, "solution", now);
		return { viewed: true };
	}
	return { attempt: submitPractice(store, session, question, { choice, reasoning }, now) };
}
