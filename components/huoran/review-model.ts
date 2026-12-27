import {
	LEARNING_STAGE_LABEL,
	type GradedAttempt,
	type LearningCourse,
	type LearningExam,
	type LearningSnapshot,
	type LearningTopic,
	type PracticeQuestion,
	type ReviewLearningSnapshot,
	type StudyTask,
} from "@/src/core";

export type ReviewMode = "review" | "exam";

export interface ReviewQuery {
	topic?: string;
	question?: string;
	mode?: ReviewMode;
	course?: string;
	/** 指定已交卷（或待恢复）的模拟考试编号，配合 mode=exam 恢复报告。 */
	exam?: string;
	minutes?: number;
}

export interface ReviewQueueItem {
	/** 队列内唯一键，用于追踪本轮作答记录与焦点切换。 */
	key: string;
	topicId: string;
	topicTitle: string;
	courseId?: string;
	courseTitle?: string;
	stageLabel?: string;
	kind: StudyTask["kind"] | "exam" | "redo" | "single";
	reason: string;
	minutes: number;
	/** 若该知识点暂无现成题目，则为 undefined，界面引导先 generate 再 start。 */
	question?: PracticeQuestion;
}

/**
 * 复习页消费的快照契约：新版 view=review 精简投影与旧版全量快照的公共字段。
 * 旧版 mistakes 仅保留空态判断兼容，复习页不会伪造、展示或改写错题历史。
 */
export type ReviewSnapshot = Omit<ReviewLearningSnapshot, "courseOptions"> & {
	courseOptions?: ReviewLearningSnapshot["courseOptions"];
	mistakes?: LearningSnapshot["mistakes"];
};

/** 课程筛选选项：优先生效服务端复习投影给出的全部在学课程，旧版全量快照按可见在学课程降级推导。 */
export function resolveReviewCourseOptions(
	snapshot: ReviewSnapshot,
): Pick<LearningCourse, "id" | "title">[] {
	if (Array.isArray(snapshot.courseOptions)) {
		return snapshot.courseOptions
			.filter((course) => typeof course?.id === "string" && course.id.trim().length > 0 && typeof course.title === "string")
			.map(({ id, title }) => ({ id, title }));
	}
	return snapshot.courses
		.filter((course) => course.archivedAt === undefined && course.id.trim().length > 0)
		.map(({ id, title }) => ({ id, title }));
}

/** 判断课程是否仍是一门可见的在学课程；空筛选不指向具体课程，始终视为有效。 */
export function isKnownReviewCourse(snapshot: ReviewSnapshot, courseId: string): boolean {
	const id = courseId.trim();
	if (!id) return true;
	return resolveReviewCourseOptions(snapshot).some((course) => course.id === id)
		|| snapshot.courses.some((course) => course.id === id && course.archivedAt === undefined);
}

export interface CompletedRecord {
	itemKey: string;
	question: PracticeQuestion;
	attempt: GradedAttempt;
}

export const DURATION_PRESETS = [5, 10, 20, 30] as const;

export const TASK_KIND_LABEL: Record<ReviewQueueItem["kind"], string> = {
	review: "复习",
	repair: "订正错题",
	learn: "开始学习",
	variant: "同类题再试",
	check: "抽查复习",
	exam: "模拟考试",
	redo: "重做错题",
	single: "单题练习",
};

export const ASSISTANCE_LABEL: Record<GradedAttempt["assistance"], string> = {
	none: "独立完成",
	hint: "使用过提示",
	solution: "查看过解法",
	repeat: "24 小时内重做",
};

/** 模拟考试始终绑定一门具体课程；显式指定但已归档/不存在的课程不得静默回退到另一门课开考。 */
export function resolveExamCourseId(snapshot: ReviewSnapshot, courseId: string): string | undefined {
	const requested = courseId.trim();
	if (requested) return isKnownReviewCourse(snapshot, requested) ? requested : undefined;
	return snapshot.courses.find((course) => course.archivedAt === undefined)?.id
		?? resolveReviewCourseOptions(snapshot)[0]?.id;
}

export const QUESTION_SOURCE_LABEL: Record<PracticeQuestion["source"], string> = {
	course: "课程题库",
	handbook: "讲义自测",
	chat: "对话练习",
	generated: "新生成的题",
};

/** 解析并清洗 URL 查询参数，保持与 /review?topic=&question=&mode=exam&course= 契约一致。 */
export function parseReviewQuery(raw: Record<string, string | string[] | undefined>): ReviewQuery {
	const first = (key: string): string | undefined => {
		const value = raw[key];
		const picked = Array.isArray(value) ? value[0] : value;
		return picked && picked.trim().length > 0 ? picked.trim() : undefined;
	};
	const rawMinutes = first("minutes");
	const parsedMinutes = rawMinutes ? Number.parseInt(rawMinutes, 10) : NaN;
	const mode = first("mode") === "exam" ? "exam" : "review";
	const exam = first("exam");
	return {
		topic: first("topic"),
		question: first("question"),
		mode,
		course: first("course"),
		minutes: Number.isFinite(parsedMinutes) && parsedMinutes > 0 ? parsedMinutes : undefined,
		// 仅在显式出现时返回，保持未带 exam 的既有路由对象形状不变。
		...(exam ? { exam } : {}),
	};
}

/** 将从 0 开始的选项索引转为 A/B/C/D 标签。 */
export function formatOptionLetter(index: number): string {
	if (index < 0) return "?";
	return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

/** 将 Unix 毫秒时间戳格式化为简明中文日期时间。 */
export function formatTimestamp(timestamp: number): string {
	if (!Number.isFinite(timestamp)) return "";
	try {
		return new Intl.DateTimeFormat("zh-CN", {
			month: "numeric",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
		}).format(new Date(timestamp));
	} catch {
		return new Date(timestamp).toISOString().slice(5, 16).replace("T", " ");
	}
}

/** 真空态判定：既无课程也无题目且无今日安排与错题，引导前往 /courses 或 /demo。 */
export function isTrulyEmptySnapshot(snapshot: ReviewSnapshot): boolean {
	return (
		snapshot.courses.length === 0
		&& snapshot.topics.length === 0
		&& snapshot.questions.length === 0
		&& snapshot.plan.length === 0
		&& (snapshot.mistakes?.length ?? 0) === 0
		&& resolveReviewCourseOptions(snapshot).length === 0
	);
}

function indexById<T extends { id: string }>(items: readonly T[]): Map<string, T> {
	return new Map(items.map((item) => [item.id, item]));
}

/**
 * 获取某门课程专属题库。
 * 约束：模拟考试必须严格限定在本课程所属知识点的题目范围内，不得混入其他课程题目。
 */
export function getCourseQuestions(snapshot: ReviewSnapshot, courseId: string): PracticeQuestion[] {
	const courseTopicIds = new Set(
		snapshot.topics.filter((topic) => topic.courseId === courseId).map((topic) => topic.id),
	);
	return snapshot.questions.filter((question) => courseTopicIds.has(question.topicId));
}

function makeQueueItem(
	key: string,
	topic: LearningTopic | undefined,
	course: LearningCourse | undefined,
	params: {
		topicId: string;
		fallbackTitle: string;
		kind: ReviewQueueItem["kind"];
		reason: string;
		minutes: number;
		question?: PracticeQuestion;
	},
): ReviewQueueItem {
	return {
		key,
		topicId: params.topicId,
		topicTitle: topic?.title ?? params.fallbackTitle,
		courseId: topic?.courseId ?? course?.id,
		courseTitle: course?.title,
		// 初学知识点用「新课」替代内部阶段名，避免和「开始学习」并排时像未开始状态。
		stageLabel: topic ? (topic.stage === "new" ? "新课" : LEARNING_STAGE_LABEL[topic.stage]) : undefined,
		kind: params.kind,
		reason: params.reason,
		minutes: params.minutes,
		question: params.question,
	};
}

/**
 * 根据快照与当前上下文构建可执行队列。
 * 优先级：
 * 1. 模拟考试模式：严格限定当前选定课程的题库；
 * 2. 指定单题 (?question=xxx)：优先放入该题；
 * 3. 指定知识点 (?topic=xxx)：列出该知识点题目，若暂无题则放置“待出题”条目；
 * 4. 默认今日安排：忠实呈现后端返回的 snapshot.plan。
 */
export function buildReviewQueue(
	snapshot: ReviewSnapshot,
	options: {
		mode: ReviewMode;
		courseId?: string;
		topicId?: string;
		questionId?: string;
	},
): ReviewQueueItem[] {
	const topicMap = indexById(snapshot.topics);
	const courseMap = indexById(snapshot.courses);
	const questionMap = indexById(snapshot.questions);

	if (options.mode === "exam") {
		const targetCourseId = options.courseId ?? snapshot.courses[0]?.id;
		if (!targetCourseId) return [];
		const course = courseMap.get(targetCourseId);
		const courseQuestions = getCourseQuestions(snapshot, targetCourseId);
		return courseQuestions.map((question, index) => {
			const topic = topicMap.get(question.topicId);
			return makeQueueItem(`exam:${question.id}`, topic, course, {
				topicId: question.topicId,
				fallbackTitle: `第 ${index + 1} 题`,
				kind: "exam",
				reason: `本课模拟测试 · 第 ${index + 1} 题`,
				minutes: 2,
				question,
			});
		});
	}

	if (options.questionId) {
		const focused = questionMap.get(options.questionId);
		const items: ReviewQueueItem[] = [];
		let focusedTaskIndex = -1;
		if (focused) {
			// 首页计划任务同时携带 topic + question 时沿用任务本身的原因与时长；
			// 独立 /review?question= 或缺少匹配计划任务时使用中性「单题练习」，
			// 不得把从未作答的新题误标为「订正错题」。
			if (options.topicId) {
				focusedTaskIndex = snapshot.plan.findIndex(
					(task) => task.topicId === options.topicId && task.questionId === focused.id,
				);
			}
			const focusedTask = focusedTaskIndex >= 0 ? snapshot.plan[focusedTaskIndex] : undefined;
			const topic = topicMap.get(focused.topicId);
			const course = topic ? courseMap.get(topic.courseId) : undefined;
			items.push(
				makeQueueItem(`question:${focused.id}`, topic, course, {
					topicId: focused.topicId,
					fallbackTitle: focusedTask?.title ?? "做这道题",
					kind: focusedTask?.kind ?? "single",
					reason: focusedTask?.reason || "先自己试一次，提交后会保存这次作答。",
					minutes: focusedTask?.minutes ?? 2,
					question: focused,
				}),
			);
		}
		// 其余今日安排作为可顺延执行的后续任务，跳过同一道题避免重复；
		// 指定课程时只保留该课程任务，避免跨课程串入队列。
		for (const [idx, task] of snapshot.plan.entries()) {
			if (idx === focusedTaskIndex) continue;
			if (focused && task.questionId === focused.id) continue;
			const topic = topicMap.get(task.topicId);
			if (options.courseId && topic && topic.courseId !== options.courseId) continue;
			const course = topic ? courseMap.get(topic.courseId) : undefined;
			const question = task.questionId
				? questionMap.get(task.questionId)
				: snapshot.questions.find((q) => q.topicId === task.topicId && q.id !== focused?.id);
			items.push(
				makeQueueItem(`plan:${task.topicId}:${task.questionId ?? idx}`, topic, course, {
					topicId: task.topicId,
					fallbackTitle: task.title,
					kind: task.kind,
					reason: task.reason,
					minutes: task.minutes,
					question,
				}),
			);
		}
		return items;
	}

	if (options.topicId) {
		const topic = topicMap.get(options.topicId);
		const course = topic ? courseMap.get(topic.courseId) : undefined;
		const topicQuestions = snapshot.questions.filter((q) => q.topicId === options.topicId);
		if (topicQuestions.length > 0) {
			return topicQuestions.map((question, index) =>
				makeQueueItem(`topic:${options.topicId}:${question.id}`, topic, course, {
					topicId: options.topicId!,
					fallbackTitle: topic?.title ?? "当前知识点",
					kind: index === 0 ? "review" : "check",
					reason: topic?.reason || "按这个知识点练几道题",
					minutes: 2,
					question,
				}),
			);
		}
		// 知识点存在（或路由直达）但题库暂无题：放入待出题队列项，便于一键生成
		return [
			makeQueueItem(`topic-empty:${options.topicId}`, topic, course, {
				topicId: options.topicId,
				fallbackTitle: topic?.title ?? "当前知识点",
				kind: "learn",
				reason: topic?.reason || "这个知识点还没有题目，可以先生成一道。",
				minutes: 3,
				question: undefined,
			}),
		];
	}

	// 默认模式：严格按后端返回的今日安排 plan 排布队列
	const usedQuestionIds = new Set<string>();
	return snapshot.plan
		.filter((task) => {
			if (!options.courseId) return true;
			const topic = topicMap.get(task.topicId);
			return !topic || topic.courseId === options.courseId;
		})
		.map((task, idx) => {
			const topic = topicMap.get(task.topicId);
			const course = topic ? courseMap.get(topic.courseId) : undefined;
			let question = task.questionId ? questionMap.get(task.questionId) : undefined;
			if (!question) {
				question = snapshot.questions.find(
					(candidate) => candidate.topicId === task.topicId && !usedQuestionIds.has(candidate.id),
				) ?? snapshot.questions.find((candidate) => candidate.topicId === task.topicId);
			}
			if (question) usedQuestionIds.add(question.id);
			return makeQueueItem(`plan:${task.topicId}:${task.questionId ?? idx}`, topic, course, {
				topicId: task.topicId,
				fallbackTitle: task.title,
				kind: task.kind,
				reason: task.reason,
				minutes: task.minutes,
				question,
			});
		});
}

/**
 * 按服务器 exam.questionIds 过滤快照并保持服务器给定顺序。
 * 缺失题目的编号直接跳过，绝不用其它题目补位或伪造答案；交卷报告也只认服务端 attempts。
 */
export function buildExamQueue(
	snapshot: ReviewSnapshot,
	questionIds: readonly string[],
): ReviewQueueItem[] {
	const topicMap = indexById(snapshot.topics);
	const courseMap = indexById(snapshot.courses);
	const questionMap = indexById(snapshot.questions);
	const items: ReviewQueueItem[] = [];
	questionIds.forEach((questionId, index) => {
		const question = questionMap.get(questionId);
		if (!question) return;
		const topic = topicMap.get(question.topicId);
		const course = topic ? courseMap.get(topic.courseId) : undefined;
		items.push(
			makeQueueItem(`exam:${question.id}`, topic, course, {
				topicId: question.topicId,
				fallbackTitle: `第 ${index + 1} 题`,
				kind: "exam",
				reason: `本课模拟测试 · 第 ${index + 1} 题`,
				minutes: 2,
				question,
			}),
		);
	});
	return items;
}

/** 将本轮答错的记录整理为新的错题重做队列。 */
export function buildRedoQueue(
	records: readonly CompletedRecord[],
	snapshot: ReviewSnapshot,
): ReviewQueueItem[] {
	const topicMap = indexById(snapshot.topics);
	const courseMap = indexById(snapshot.courses);
	const seen = new Set<string>();
	const items: ReviewQueueItem[] = [];
	for (const record of records) {
		if (record.attempt.correct) continue;
		if (seen.has(record.question.id)) continue;
		seen.add(record.question.id);
		const topic = topicMap.get(record.question.topicId);
		const course = topic ? courseMap.get(topic.courseId) : undefined;
		items.push(
			makeQueueItem(`redo:${record.question.id}:${record.attempt.id}`, topic, course, {
				topicId: record.question.topicId,
				fallbackTitle: topic?.title ?? "重做错题",
				kind: "redo",
				reason: record.attempt.error || "刚才答错了这道题，再自己试一次。",
				minutes: 2,
				question: record.question,
			}),
		);
	}
	return items;
}

/** 汇总一轮复习或一场模拟考试的结果。 */
export function summarizeCompletedRecords(records: readonly CompletedRecord[]) {
	const total = records.length;
	const correctCount = records.filter((item) => item.attempt.correct).length;
	const wrongRecords = records.filter((item) => !item.attempt.correct);
	const accuracy = total > 0 ? Math.round((correctCount / total) * 100) : 0;
	return { total, correctCount, wrongCount: wrongRecords.length, wrongRecords, accuracy };
}
