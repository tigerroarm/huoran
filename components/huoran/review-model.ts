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
 * focusTask 由服务端在 view=review + focusTopicId 专练入口按需返回，用类型交叉兼容后端独立演进。
 */
export type ReviewSnapshot = Omit<ReviewLearningSnapshot, "courseOptions"> & {
	courseOptions?: ReviewLearningSnapshot["courseOptions"];
	mistakes?: LearningSnapshot["mistakes"];
	focusTask?: StudyTask;
};

/**
 * 仅在显式知识点专练（有 topic、无 question、非 exam）入口携带 focusTopicId，
 * 供服务端在知识点未进今日计划时补算真实任务；其他入口不附带或残留旧焦点。
 */
export function resolveReviewFocusTopicId(options: {
	mode: ReviewMode;
	topicId?: string;
	questionId?: string;
}): string | undefined {
	if (options.mode === "exam") return undefined;
	if (options.questionId && options.questionId.trim().length > 0) return undefined;
	const topicId = options.topicId?.trim();
	return topicId && topicId.length > 0 ? topicId : undefined;
}

/** pausedAt 只要存在即暂停（含 0）；undefined 才表示可进入练习与安排。 */
export function isQuestionPaused(
	question: Pick<PracticeQuestion, "pausedAt"> | null | undefined,
): boolean {
	return question?.pausedAt !== undefined;
}

/** 构造回课程处理暂停题的入口，课程页按 id 打开对应课程。 */
export function buildCourseRecoveryUrl(courseId?: string | null): string {
	const trimmed = courseId?.trim();
	return trimmed ? `/courses?id=${encodeURIComponent(trimmed)}` : "/courses";
}

export function resolveQuestionCourseId(
	snapshot: ReviewSnapshot,
	question: Pick<PracticeQuestion, "topicId"> | null | undefined,
): string | undefined {
	if (!question) return undefined;
	return snapshot.topics.find((topic) => topic.id === question.topicId)?.courseId;
}

export interface PausedQuestionScope {
	courseId?: string;
	topicId?: string;
	questionId?: string;
}

/** 查找当前视图范围内仍保留在快照中的暂停题，用于避免把只有暂停题的入口误判为空题。 */
export function findPausedQuestionsInScope(
	snapshot: ReviewSnapshot,
	scope: PausedQuestionScope = {},
): PracticeQuestion[] {
	const topicCourse = new Map(snapshot.topics.map((topic) => [topic.id, topic.courseId]));
	return snapshot.questions.filter((question) => {
		if (!isQuestionPaused(question)) return false;
		if (scope.questionId && question.id !== scope.questionId) return false;
		if (scope.topicId && question.topicId !== scope.topicId) return false;
		if (scope.courseId && topicCourse.get(question.topicId) !== scope.courseId) return false;
		return true;
	});
}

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
	guess: "猜的",
};

export function attemptLabel(attempt: GradedAttempt, assistance = attempt.assistance): string {
	if (!attempt.guessed || assistance === "guess") return ASSISTANCE_LABEL[assistance];
	return assistance === "none" ? ASSISTANCE_LABEL.guess : ASSISTANCE_LABEL[assistance] + " · 猜的";
}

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
 * 获取某门课程可用于新练习/新试卷的专属题库。
 * 约束：严格限定本课程知识点，且排除所有暂停题；冻结试卷使用 buildExamQueue，不受暂停过滤。
 */
export function getCourseQuestions(snapshot: ReviewSnapshot, courseId: string): PracticeQuestion[] {
	const courseTopicIds = new Set(
		snapshot.topics.filter((topic) => topic.courseId === courseId).map((topic) => topic.id),
	);
	return snapshot.questions.filter(
		(question) => courseTopicIds.has(question.topicId) && !isQuestionPaused(question),
	);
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

const VALID_STUDY_TASK_KINDS: ReadonlySet<StudyTask["kind"]> = new Set([
	"review",
	"repair",
	"learn",
	"variant",
	"check",
]);

function isStudyTaskKind(value: unknown): value is StudyTask["kind"] {
	return typeof value === "string" && VALID_STUDY_TASK_KINDS.has(value as StudyTask["kind"]);
}

interface ResolvedTopicFocusTask {
	task: StudyTask & { questionId: string };
	question: PracticeQuestion;
}

/**
 * 校验知识点专练下的服务端推荐任务（优先 plan，其次 focusTask）：
 * 必须同时满足同知识点、同课程且课程在学、题目存在且未暂停、任务字段完整合法，
 * 绝不凭文案猜测或采用失效/跨课/暂停推荐。
 */
function validateTopicFocusTask(
	rawTask: unknown,
	context: {
		topicId: string;
		courseId?: string;
		topic: LearningTopic | undefined;
		course: LearningCourse | undefined;
		questionMap: ReadonlyMap<string, PracticeQuestion>;
	},
): ResolvedTopicFocusTask | undefined {
	if (!rawTask || typeof rawTask !== "object" || Array.isArray(rawTask)) return undefined;
	if (!context.topic) return undefined;
	if (context.courseId && context.topic.courseId !== context.courseId) return undefined;
	if (!context.course || context.course.archivedAt !== undefined) return undefined;

	if (
		!("topicId" in rawTask)
		|| !("title" in rawTask)
		|| !("kind" in rawTask)
		|| !("reason" in rawTask)
		|| !("minutes" in rawTask)
		|| !("questionId" in rawTask)
	) {
		return undefined;
	}

	const { topicId, title, kind, reason, minutes, questionId } = rawTask;
	if (typeof topicId !== "string" || topicId !== context.topicId) return undefined;
	if (typeof title !== "string" || title.trim().length === 0) return undefined;
	if (!isStudyTaskKind(kind)) return undefined;
	if (typeof reason !== "string" || reason.trim().length === 0) return undefined;
	if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0) return undefined;
	if (typeof questionId !== "string" || questionId.trim().length === 0) return undefined;

	const question = context.questionMap.get(questionId);
	if (!question || question.topicId !== context.topicId || isQuestionPaused(question)) {
		return undefined;
	}

	return {
		task: {
			topicId,
			title: title.trim(),
			kind,
			reason: reason.trim(),
			minutes,
			questionId,
		},
		question,
	};
}

function resolveTopicFocusTask(
	snapshot: ReviewSnapshot,
	context: {
		topicId: string;
		courseId?: string;
		topic: LearningTopic | undefined;
		course: LearningCourse | undefined;
		questionMap: ReadonlyMap<string, PracticeQuestion>;
	},
): ResolvedTopicFocusTask | undefined {
	// 优先采用今日计划中匹配当前知识点且带有效题号的任务；未命中时再回退到服务端 focusTask。
	for (const task of snapshot.plan) {
		const resolved = validateTopicFocusTask(task, context);
		if (resolved) return resolved;
	}
	const focusTask = "focusTask" in snapshot ? snapshot.focusTask : undefined;
	return validateTopicFocusTask(focusTask, context);
}

/**
 * 根据快照与当前上下文构建可执行队列。
 * 优先级：
 * 1. 模拟考试模式：严格限定当前选定课程的可用题库（新试卷不含暂停题）；
 * 2. 指定单题 (?question=xxx)：优先放入该题；该题已暂停时返回空队列，绝不暗中换题；
 * 3. 指定知识点 (?topic=xxx)：列出该知识点可用题目；若 plan 或 focusTask 给出合法推荐题则置顶并沿用真实任务信息；仅有暂停题时返回空队列，不误判为待出题；
 * 4. 默认今日安排：忠实呈现后端返回的 snapshot.plan，但剔除暂停题及暂停题任务。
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
	const hasPausedTopicQuestion = (topicId: string) =>
		snapshot.questions.some((q) => q.topicId === topicId && isQuestionPaused(q));
	const availableTopicQuestions = (topicId: string) =>
		snapshot.questions.filter((q) => q.topicId === topicId && !isQuestionPaused(q));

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
		// 明确指定到暂停题：不渲染该题，也不拿其它计划题顶替，由页面提示回课程恢复。
		if (focused && isQuestionPaused(focused)) return [];
		const items: ReviewQueueItem[] = [];
		const usedQuestionIds = new Set<string>();
		const budgetMinutes =
			Number.isFinite(snapshot.minutes) && snapshot.minutes > 0 ? snapshot.minutes : undefined;
		let remainingMinutes = budgetMinutes;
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
			const focusedMinutes = focusedTask?.minutes ?? 2;
			const topic = topicMap.get(focused.topicId);
			const course = topic ? courseMap.get(topic.courseId) : undefined;
			items.push(
				makeQueueItem(`question:${focused.id}`, topic, course, {
					topicId: focused.topicId,
					fallbackTitle: focusedTask?.title ?? "做这道题",
					kind: focusedTask?.kind ?? "single",
					reason: focusedTask?.reason || "先自己试一次，提交后会保存这次作答。",
					minutes: focusedMinutes,
					question: focused,
				}),
			);
			usedQuestionIds.add(focused.id);
			if (remainingMinutes !== undefined) {
				const spent = Number.isFinite(focusedMinutes) && focusedMinutes > 0 ? focusedMinutes : 0;
				remainingMinutes = Math.max(0, remainingMinutes - spent);
			}
		}
		// 其余今日安排作为可顺延执行的后续任务，跳过重复题、排除暂停题，并按剩余预算裁剪（不修改原快照）；
		// 指定课程时只保留该课程任务，避免跨课程串入队列。
		for (const [idx, task] of snapshot.plan.entries()) {
			if (remainingMinutes !== undefined && remainingMinutes <= 0) break;
			if (idx === focusedTaskIndex) continue;
			if (focused && task.questionId === focused.id) continue;
			const topic = topicMap.get(task.topicId);
			if (options.courseId && topic && topic.courseId !== options.courseId) continue;
			let question: PracticeQuestion | undefined;
			if (task.questionId) {
				if (usedQuestionIds.has(task.questionId)) continue;
				const pinned = questionMap.get(task.questionId);
				if (pinned && isQuestionPaused(pinned)) continue;
				question = pinned;
			} else {
				const available = availableTopicQuestions(task.topicId);
				if (available.length === 0 && hasPausedTopicQuestion(task.topicId)) {
					continue;
				}
				if (available.length > 0) {
					question = available.find((q) => !usedQuestionIds.has(q.id));
					if (!question) continue;
				}
			}
			const taskMinutes = Number.isFinite(task.minutes) && task.minutes > 0 ? task.minutes : 0;
			const allocatedMinutes =
				remainingMinutes !== undefined ? Math.min(taskMinutes, remainingMinutes) : task.minutes;
			if (remainingMinutes !== undefined && allocatedMinutes <= 0) continue;
			const course = topic ? courseMap.get(topic.courseId) : undefined;
			if (question) usedQuestionIds.add(question.id);
			items.push(
				makeQueueItem(`plan:${task.topicId}:${task.questionId ?? idx}`, topic, course, {
					topicId: task.topicId,
					fallbackTitle: task.title,
					kind: task.kind,
					reason: task.reason,
					minutes: allocatedMinutes,
					question,
				}),
			);
			if (remainingMinutes !== undefined) {
				remainingMinutes = Math.max(0, remainingMinutes - allocatedMinutes);
			}
		}
		return items;
	}

	if (options.topicId) {
		const topic = topicMap.get(options.topicId);
		const course = topic ? courseMap.get(topic.courseId) : undefined;
		const topicQuestions = snapshot.questions.filter((q) => q.topicId === options.topicId);
		const activeTopicQuestions = topicQuestions.filter((q) => !isQuestionPaused(q));
		if (activeTopicQuestions.length > 0) {
			const recommended = resolveTopicFocusTask(snapshot, {
				topicId: options.topicId,
				courseId: options.courseId,
				topic,
				course,
				questionMap,
			});
			// 仅将服务端合法推荐题调到队首，其余可用题保持原相对顺序，确保可顺延继续练习。
			const orderedQuestions = recommended
				? [
					recommended.question,
					...activeTopicQuestions.filter((q) => q.id !== recommended.question.id),
				]
				: activeTopicQuestions;
			return orderedQuestions.map((question, index) => {
				if (index === 0 && recommended) {
					return makeQueueItem(`topic:${options.topicId}:${question.id}`, topic, course, {
						topicId: options.topicId!,
						fallbackTitle: topic?.title ?? recommended.task.title,
						kind: recommended.task.kind,
						reason: recommended.task.reason,
						minutes: recommended.task.minutes,
						question,
					});
				}
				return makeQueueItem(`topic:${options.topicId}:${question.id}`, topic, course, {
					topicId: options.topicId!,
					fallbackTitle: topic?.title ?? "当前知识点",
					kind: index === 0 ? "review" : "check",
					reason: topic?.reason || "按这个知识点练几道题",
					minutes: 2,
					question,
				});
			});
		}
		// 该知识点有题但全部暂停：不当作无题去诱导生成，页面按暂停态提示回课程恢复。
		if (topicQuestions.length > 0) return [];
		// 知识点存在（或路由直达）且题库确实无题：放入待出题队列项，便于一键生成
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

	// 默认模式：严格按后端返回的今日安排 plan 排布队列，剔除暂停题任务，不拿暂停题顶替。
	const usedQuestionIds = new Set<string>();
	const items: ReviewQueueItem[] = [];
	for (const [idx, task] of snapshot.plan.entries()) {
		if (options.courseId) {
			const taskTopic = topicMap.get(task.topicId);
			if (taskTopic && taskTopic.courseId !== options.courseId) continue;
		}
		const topic = topicMap.get(task.topicId);
		const course = topic ? courseMap.get(topic.courseId) : undefined;
		let question: PracticeQuestion | undefined;
		if (task.questionId) {
			const pinned = questionMap.get(task.questionId);
			if (pinned && isQuestionPaused(pinned)) continue;
			question = pinned;
		}
		if (!question) {
			const available = availableTopicQuestions(task.topicId);
			question = available.find((candidate) => !usedQuestionIds.has(candidate.id))
				?? available[0];
			if (!question && hasPausedTopicQuestion(task.topicId)) continue;
		}
		if (question) usedQuestionIds.add(question.id);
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

/**
 * 按服务器 exam.questionIds 过滤快照并保持服务器给定顺序。
 * 冻结试卷（含历史）照原样保留，即使题目后来暂停也继续显示与判分；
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

/**
 * 将本轮答错的记录整理为新的错题重做队列。
 * 可复做范围只认当前快照里仍存在且未暂停的题：缺题、空快照或已暂停都不生成复做项，
 * 避免按钮数量与真实可执行队列不一致。
 */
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
		// 只按当前快照的可用题复做：题库快照缺题或题目已暂停时直接跳过。
		const latestQuestion = snapshot.questions.find((q) => q.id === record.question.id);
		if (!latestQuestion || isQuestionPaused(latestQuestion)) continue;
		seen.add(latestQuestion.id);
		const topic = topicMap.get(latestQuestion.topicId);
		const course = topic ? courseMap.get(topic.courseId) : undefined;
		items.push(
			makeQueueItem(`redo:${latestQuestion.id}:${record.attempt.id}`, topic, course, {
				topicId: latestQuestion.topicId,
				fallbackTitle: topic?.title ?? "重做错题",
				kind: "redo",
				reason: record.attempt.error || "刚才答错了这道题，再自己试一次。",
				minutes: 2,
				question: latestQuestion,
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
