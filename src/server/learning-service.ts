import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import type { LearningCommand, LearningResult, LearningTopic, MaterialReference } from "../core/learning.ts";
import { normalizeLearningPrompt } from "../core/learning-equivalence.ts";
import { learningGuidance, markTopicUnderstood, type LearningCourseSummary } from "../core/learning-strategy.ts";
import { DAY_MS } from "../core/study-stats.ts";
import { LearningLedger, learningFile } from "../store/learning.ts";
import { addPracticeQuestion, continueBuiltinCourse, createLearningCourse, emptyTopic, importCourse,
	materialLinePages, splitMaterialLines } from "./learning-courses.ts";
import { assertGeneratedMaterialCurrent, generatePracticeQuestion, validMaterialReference } from "./learning-generation.ts";
import { getExam, refreshExam, saveExamAnswer, startExam, submitExam } from "./learning-exam.ts";
import { materialRevision, readLearningMaterial } from "./learning-materials.ts";
import { actOnSession, assertQuestionActive, getHelp, LearningError, recordReference, recordRequestedHint, replayTopic, required, startPractice, submitPractice, viewMistake } from "./learning-session.ts";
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
			return withLedger(store => {
				const courses = store.courses();
				// 课程只向调用方暴露 id/title；目标、题面、作答和内部档案字段不进入提示链路。
				return {
					topics: store.topics(),
					archivedCourses: new Set(courses.filter(course => course.archivedAt !== undefined).map(course => course.id)),
					inactiveCourses: courses.filter(course => course.archivedAt !== undefined).map(({ id, title }) => ({ id, title })),
					courses: courses
						.filter(course => course.archivedAt === undefined)
						.map(({ id, title }): LearningCourseSummary => ({ id, title })),
					times: store.activitySince(Date.now() - 8 * DAY_MS),
				};
			});
		} catch { console.warn("[learning] 暂时无法读取答题记录。"); }
	}
	return {
		topics: [] as LearningTopic[],
		archivedCourses: new Set<string>(),
		inactiveCourses: [] as LearningCourseSummary[],
		courses: [] as LearningCourseSummary[],
		times: [] as number[],
	};
}

/** 知识地图默认入口：只读选择最新在学且含知识点的课程；缺失或版本不匹配时返回 null，不创建不升级。 */
export function defaultAtlasCourseId(): string | null {
	const file = learningFile();
	if (!existsSync(file)) return null;
	let store: LearningLedger | undefined;
	try {
		store = new LearningLedger(file, { readOnly: true });
		return store.transaction(() => {
			const courseIdsWithTopics = new Set(store!.topics().map((topic) => topic.courseId));
			const course = store!.courses().find(
				(item) => item.archivedAt === undefined && courseIdsWithTopics.has(item.id),
			);
			return course?.id ?? null;
		}, true);
	} catch {
		return null;
	} finally {
		store?.close();
	}
}

export function evidencePrompt(query: string, topics: LearningTopic[], courses: readonly LearningCourseSummary[] = []) {
	return topics.length ? learningGuidance(topics, query, courses) : "";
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
	if (!validMaterialReference(ref, record.material.id, revision, lines, materialLinePages(lines))) {
		throw new LearningError("资料已更新，这道题的原文定位已过期，请重新开始练习。", 409);
	}
	return {
		id: ref.id,
		line: ref.line,
		...(ref.page !== undefined ? { page: ref.page } : {}),
		revision: ref.revision,
		...(ref.focus && { focus: { start: ref.focus.start, end: ref.focus.end } }),
	};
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
		case "continue-course": return continueBuiltinCourse(store, input.pack, now);
		case "understood": {
			const topic = required(store.topic(input.topicId), "找不到这个知识点。");
			if (topic.stage === "new") store.saveTopic(markTopicUnderstood(topic, now));
			return { courseId: topic.courseId };
		}
		case "pause-question": {
			const question = required(store.question(input.questionId), "这道题不存在。");
			const currentlyPaused = question.pausedAt !== undefined;
			if (currentlyPaused !== input.paused) {
				const changed = input.paused ? store.pauseQuestion(question.id, now) : store.resumeQuestion(question.id);
				// 只有确实改变状态且旧作答会参与证据时才重放；未答过的题暂停恢复不影响知识点。
				if (changed && store.hasAttemptsForQuestion(question.topicId, question.id)) replayTopic(store, question.topicId);
			}
			return { questionId: question.id, paused: input.paused };
		}
		case "start": {
			const question = required(store.question(input.questionId), "这道题不存在。");
			const session = startPractice(store, question, now);
			return { sessionId: session.id, questionId: question.id,
				...(session.assistance === "none" ? {} : { priorAssistance: session.assistance }) };
		}
		case "exam-start": return startExam(store, input.courseId, now);
		case "exam-save": return saveExamAnswer(store, input, now);
		case "exam-refresh": return refreshExam(store, input.examId, now);
		case "exam-submit": return submitExam(store, input.examId, now, input.expectedQuestionCount);
		case "exam-get": return getExam(store, input.examId, now, input.openReport === true);
		case "view-mistake": return viewMistake(store, input, now);
		case "reference": {
			const existing = store.attempt(input.sessionId);
			if (existing) throw new LearningError("这次作答已提交，请重新开始练习。", 409, "session_closed");
			const session = required(store.session(input.sessionId), "这次练习已结束，请重新开始。");
			const question = required(store.question(session.questionId), "练习题不存在。");
			assertQuestionActive(question);
			return recordReference(store, session, resolveQuestionReference(question), now);
		}
		default: return actOnSession(store, input, now);
	}
}

const GENERATION_LOCKS_KEY = Symbol.for("huoran.learning-service.generation-locks.v1");
const lockGlobal = globalThis as typeof globalThis & { [GENERATION_LOCKS_KEY]?: Set<string> };

/** 同一进程内多个 Next 入口模块副本共享；按学习空间与知识点隔离。 */
function acquireGenerationLock(topicId: string): (() => void) | undefined {
	const locks = (lockGlobal[GENERATION_LOCKS_KEY] ??= new Set<string>());
	// 包含学习空间路径，避免同一进程里的不同测试工作区或数据目录互相误伤。
	const key = JSON.stringify([learningFile(), topicId]);
	if (locks.has(key)) return undefined;
	locks.add(key);
	let active = true;
	return () => {
		if (!active) return;
		active = false;
		locks.delete(key);
	};
}

/** 找出该题最近记录且尚未独立订正的结构化错因标签；提示、看答案或 24 小时内重做都不算订正。 */
function uncorrectedErrorPattern(store: LearningLedger, question: StoredQuestion): string | undefined {
	let pattern: string | undefined;
	for (const attempt of store.attempts(question.topicId)) {
		if (attempt.questionId !== question.id) continue;
		if (!attempt.correct) {
			// 新选错的项未标注时，旧标签不足以解释这次选择。
			pattern = attempt.errorPattern?.trim() || undefined;
		} else if (attempt.assistance === "none") {
			pattern = undefined;
		}
	}
	return pattern;
}

/** 只允许学生明确选择已展示的自查建议。批阅结果和原题关系均取自档案，不接受前端提供的评语。 */
function variantFocus(store: LearningLedger, question: StoredQuestion | undefined, attemptId?: string) {
	if (!attemptId) {
		const errorPattern = question && uncorrectedErrorPattern(store, question);
		return errorPattern ? { errorPattern } : undefined;
	}
	if (!question) throw new LearningError("按自查建议练习需要指定原题。");
	const attempt = required(store.attempt(attemptId), "找不到这次作答。");
	if (attempt.questionId !== question.id || attempt.topicId !== question.topicId) {
		throw new LearningError("这次作答与原题不匹配。");
	}
	const review = attempt.reasoningReview;
	if (!attempt.correct || review?.judgment !== "concept" || !review.nextStep.trim()) {
		throw new LearningError("这次作答没有可用的概念自查建议，可以直接生成普通变式。", 409);
	}
	return { selfCheck: review.nextStep };
}

export async function runLearningCommand(input: LearningCommand, signal: AbortSignal): Promise<LearningResult> {
	if (input.action !== "generate") return withLedger(store => runLocalCommand(store, input, Date.now()), true);
	// 网络与最终入库前都持锁；不在 SQLite 事务中等待异步，所有退出路径统一释放。
	const release = acquireGenerationLock(input.topicId);
	if (!release) throw new LearningError("这个知识点正在生成新题，请稍候再试。", 409);
	try {
		const { course, topic, original, focus } = withLedger(store => {
			const topic = required(store.topic(input.topicId), "找不到这个知识点。");
			const course = required(store.course(topic.courseId), "找不到这门课程。");
			if (course.archivedAt !== undefined) throw new LearningError("课程已归档，无法生成新题。", 409);
			const activeQuestions = store.questions(course.id).filter(question => question.pausedAt === undefined);
			const original = input.variantOf
				? required(store.question(input.variantOf), "找不到原题。")
				: activeQuestions.find(q => q.topicId === topic.id && q.source !== "generated")
					?? activeQuestions.find(q => q.topicId === topic.id);
			if (original && original.pausedAt !== undefined) {
				throw new LearningError("这道题已暂停，恢复后才能生成变式。", 409);
			}
			if (original && original.topicId !== topic.id) throw new LearningError("原题与知识点不匹配。");
			const focus = variantFocus(store, input.variantOf ? original : undefined, input.selfCheckAttemptId);
			return { course, topic, original, focus };
		});
		const question = await generatePracticeQuestion(course, topic, original?.prompt, signal, focus);
		return withLedger(store => {
			const currentCourse = store.course(course.id);
			if (!currentCourse) throw new LearningError("课程已失效，无法保存新题。", 409);
			if (currentCourse.archivedAt !== undefined) throw new LearningError("课程已归档，无法保存新题。", 409);
			const currentTopic = store.topic(topic.id);
			if (!currentTopic || currentTopic.courseId !== currentCourse.id) {
				throw new LearningError("知识点已失效，无法保存新题。", 409);
			}
			if (original) {
				const currentOriginal = store.question(original.id);
				if (!currentOriginal) throw new LearningError("原题已失效，无法保存新题。", 409);
				if (currentOriginal.pausedAt !== undefined) {
					throw new LearningError("原题在出题期间已暂停，无法保存新题。", 409);
				}
			}
			if (currentCourse.sourceId) assertGeneratedMaterialCurrent(currentCourse.sourceId, question.materialRef);
			const promptKey = normalizeLearningPrompt(question.prompt);
			const existing = store.questions(currentCourse.id).find(q => normalizeLearningPrompt(q.prompt) === promptKey);
			if (existing) throw new LearningError("模型重复了已有题目，请换一道。", 409);
			return { questionId: addPracticeQuestion(store, currentTopic.id, question, "generated").id };
		}, true);
	} finally {
		release();
	}
}

/** 讲义与对话原题只收第一次提交，后续练习从复习页单独开题。 */
export function recordEmbeddedQuiz(store: LearningLedger, quiz: ResolvedQuiz, choice: number | null, reasoning: string | undefined, now: number, guessed = false, hintRequested = false) {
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
		if (previous.choice === choice && !!previous.guessed === guessed) return { attempt: previous };
		// 卡片只收首答。重做必须走新的作答会话，不能把旧判分标在学生刚选的答案上。
		return { conflict: true as const, questionId: question.id };
	}
	// 已提交的幂等重放仍可读；暂停题的新提交、提示或看答案一律拒绝。
	assertQuestionActive(question);
	const session = startPractice(store, question, now);
	if (choice === null) {
		if (hintRequested) recordRequestedHint(store, session, question, now);
		else getHelp(store, session, question, "solution", now);
		return { viewed: true };
	}
	return { attempt: submitPractice(store, session, question, { choice, reasoning, guessed }, now) };
}
