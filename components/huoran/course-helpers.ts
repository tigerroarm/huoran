import {
	isLearningReviewDue,
	scheduledReviewAt,
	type LearningCourse,
	type LearningMistake,
	type LearningStage,
	type LearningTopic,
	type PracticeQuestion,
} from "@/src/core";

/**
 * 课程工作台的纯前端辅助逻辑。
 * 保持纯函数与浏览器安全，便于 UI 组件与测试共享同一套解析、汇总与路由规则。
 */

export const DEFAULT_DAILY_MINUTES = 25;
export const MIN_DAILY_MINUTES = 5;
export const MAX_DAILY_MINUTES = 480;

export interface CourseRelatedLink {
	href: string;
	label: string;
	key: "materials" | "handbooks" | "atlas" | "memory";
}

export const COURSE_RELATED_LINKS: readonly CourseRelatedLink[] = [
	{ key: "materials", href: "/materials", label: "资料库" },
	{ key: "handbooks", href: "/handbooks", label: "智能讲义" },
	{ key: "atlas", href: "/atlas", label: "知识地图" },
	{ key: "memory", href: "/memory", label: "学习记忆" },
];

export interface CourseSummary {
	totalTopics: number;
	masteredCount: number;
	dueCount: number;
	openErrorCount: number;
	questionCount: number;
	daysUntilExam: number | null;
}

/** pausedAt 是服务器时间戳：0 也代表已暂停，只有 undefined 才可用于练习。 */
export function isQuestionPaused(question: Pick<PracticeQuestion, "pausedAt">): boolean {
	return question.pausedAt !== undefined;
}

export interface CoursePracticeTopicGroup {
	topic: LearningTopic;
	questions: PracticeQuestion[];
	activeCount: number;
	pausedCount: number;
}

/** 管理区按知识点顺序保留全部题目（含已暂停题），题面与恢复入口都可见。 */
export function groupCoursePracticeQuestions(
	topics: readonly LearningTopic[],
	questions: readonly PracticeQuestion[],
): CoursePracticeTopicGroup[] {
	const byTopic = new Map<string, PracticeQuestion[]>();
	for (const question of questions) {
		const list = byTopic.get(question.topicId);
		if (list) list.push(question);
		else byTopic.set(question.topicId, [question]);
	}
	const groups: CoursePracticeTopicGroup[] = [];
	for (const topic of topics) {
		const topicQuestions = byTopic.get(topic.id);
		if (!topicQuestions || topicQuestions.length === 0) continue;
		const pausedCount = topicQuestions.filter((question) => isQuestionPaused(question)).length;
		groups.push({
			topic,
			questions: topicQuestions,
			activeCount: topicQuestions.length - pausedCount,
			pausedCount,
		});
	}
	return groups;
}

/** 按行拆出知识点标题：去除空白行，保留学习者输入的原始顺序与文字。 */
export function parseTopicsInput(raw: string): string[] {
	return raw
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

/** 校验并解析每日学习分钟数；非法时返回 null。 */
export function parseDailyMinutes(raw: string): number | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	const parsed = Number(trimmed);
	if (!Number.isInteger(parsed)) return null;
	if (parsed < MIN_DAILY_MINUTES || parsed > MAX_DAILY_MINUTES) return null;
	return parsed;
}

/** 获取浏览器当前 IANA 时区，异常环境下回退为 UTC。 */
export function detectTimeZone(): string {
	try {
		const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
		if (typeof tz === "string" && tz.trim().length > 0) return tz;
	} catch {
		// 某些受限运行时不支持 Intl 时区查询，安全回退。
	}
	return "UTC";
}

/** 构造学习快照读取地址；scope=all 时返回包含已归档课程的标准快照。 */
export function learningSnapshotUrl(timeZone: string, scope?: "all"): string {
	const base = `/api/huoran/learning?timeZone=${encodeURIComponent(timeZone)}`;
	return scope === "all" ? `${base}&scope=all` : base;
}

/** 构造课程包导出下载地址（GET /api/huoran/learning/pack?courseId=xxx）。 */
export function coursePackDownloadUrl(courseId: string): string {
	return `/api/huoran/learning/pack?courseId=${encodeURIComponent(courseId)}`;
}

/** 构造按知识点练习的跳转地址（/review?topic=xxx）。 */
export function topicReviewHref(topicId: string): string {
	return `/review?topic=${encodeURIComponent(topicId)}`;
}

/** 构造整门课程测验的跳转地址（/review?mode=exam&course=xxx）。 */
export function courseExamHref(courseId: string): string {
	return `/review?mode=exam&course=${encodeURIComponent(courseId)}`;
}

/** 已归档课程仍保留在 scope=all 快照中，以 archivedAt 时间戳标记。 */
export function isCourseArchived(course: Pick<LearningCourse, "archivedAt">): boolean {
	return typeof course.archivedAt === "number" && Number.isFinite(course.archivedAt);
}

/** 把快照课程拆成在学与已归档两组，保持服务端返回顺序。 */
export function splitCourses(courses: readonly LearningCourse[]): {
	active: LearningCourse[];
	archived: LearningCourse[];
} {
	const active: LearningCourse[] = [];
	const archived: LearningCourse[] = [];
	for (const course of courses) {
		if (isCourseArchived(course)) archived.push(course);
		else active.push(course);
	}
	return { active, archived };
}

/** 根据 URL/当前选中项解析课程 id：显式选择可为已归档，默认回退优先在学课程。 */
export function resolveSelectedCourseId(
	courses: readonly LearningCourse[],
	preferredId?: string | null,
	currentId?: string | null,
): string | null {
	if (courses.length === 0) return null;
	if (preferredId && courses.some((course) => course.id === preferredId)) return preferredId;
	if (currentId && courses.some((course) => course.id === currentId)) return currentId;
	return courses.find((course) => !isCourseArchived(course))?.id ?? courses[0]?.id ?? null;
}

/** 按学习者当地日历日期（YYYY-MM-DD）计算距考试日的天数差，避免跨时区偏差。 */
export function diffCalendarDays(fromDate: string, toDate: string): number | null {
	const parse = (value: string): number | null => {
		const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
		if (!match) return null;
		const year = Number(match[1]);
		const month = Number(match[2]);
		const day = Number(match[3]);
		const utc = Date.UTC(year, month - 1, day);
		const check = new Date(utc);
		if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
			return null;
		}
		return utc;
	};
	const start = parse(fromDate);
	const end = parse(toDate);
	if (start === null || end === null) return null;
	return Math.round((end - start) / 86_400_000);
}

/** 格式化考试倒计时说明（纯事实表达，不做焦虑营销文案）。 */
export function formatExamCountdown(examDate: string | undefined, todayDate: string): string {
	if (!examDate) return "未设考试日期";
	const days = diffCalendarDays(todayDate, examDate);
	if (days === null) return examDate;
	if (days === 0) return `${examDate}（今天）`;
	if (days > 0) return `${examDate}（还有 ${days} 天）`;
	return `${examDate}（已过 ${Math.abs(days)} 天）`;
}

/** 汇总单门课程的真实知识点、到期复习、未解错题与题库数量。 */
export function summarizeCourse(
	course: LearningCourse,
	topics: readonly LearningTopic[],
	questions: readonly PracticeQuestion[],
	mistakes: readonly LearningMistake[],
	todayDate: string,
	nowMs: number,
): CourseSummary {
	const courseTopics = topics.filter((topic) => topic.courseId === course.id);
	const topicIds = new Set(courseTopics.map((topic) => topic.id));
	const masteredCount = courseTopics.filter((topic) => topic.stage === "mastered").length;
	const dueCount = courseTopics.filter((topic) => isLearningReviewDue(topic, nowMs)).length;
	const topicErrors = courseTopics.reduce((sum, topic) => sum + topic.activeErrors, 0);
	const unresolved = mistakes.filter(
		(mistake) => !mistake.resolvedAt && topicIds.has(mistake.question.topicId),
	);
	const unresolvedMistakes = unresolved.filter(
		(mistake) => !isQuestionPaused(mistake.question),
	).length;
	// 后端已从 topic.activeErrors 排除暂停题；兼容尚未回填的投影时再扣除暂停错题。
	const pausedUnresolvedMistakes = unresolved.length - unresolvedMistakes;
	const openErrorCount = Math.max(
		Math.max(0, topicErrors - pausedUnresolvedMistakes),
		unresolvedMistakes,
	);
	const courseQuestions = questions.filter((question) => topicIds.has(question.topicId));
	const questionCount = courseQuestions.filter((question) => !isQuestionPaused(question)).length;
	const daysUntilExam = course.examDate ? diffCalendarDays(todayDate, course.examDate) : null;

	return {
		totalTopics: courseTopics.length,
		masteredCount,
		dueCount,
		openErrorCount,
		questionCount,
		daysUntilExam,
	};
}

/** 判断知识点当前是否已到真实延迟复习时间；初学阶段的短时练习与待订正错题不算到期复习。 */
export function isTopicDue(topic: LearningTopic, nowMs: number): boolean {
	return isLearningReviewDue(topic, nowMs);
}

/**
 * 知识点列表里的下一步动作文案。
 * FSRS 也会给初学阶段安排短时练习，不能把短时步骤显示成“复习到期”；
 * 短时阶段仍给出独立检查、变式检验或错题订正的下一步。
 */
export function topicNextStepLabel(
	topic: Pick<LearningTopic, "stage" | "dueAt" | "activeErrors">,
	nowMs: number,
): string {
	if (topic.activeErrors > 0) return "修复错题";
	if (isLearningReviewDue(topic, nowMs)) return "复习到期";
	if (topic.stage === "independent") return "变式检验";
	if (topic.stage === "exploring" || topic.stage === "guided") return "独立检查";
	return "进入练习";
}

/** 课程地图的今日计划未覆盖该知识点时，补充与阶段一致的真实下一步。 */
export function topicNextStepHint(
	topic: Pick<LearningTopic, "stage" | "dueAt" | "activeErrors">,
	nowMs: number,
): string {
	if (topic.activeErrors > 0) return "先独立订正错题，提示或看答案不算通过";
	if (isLearningReviewDue(topic, nowMs)) return "按到期安排完成一次独立延迟复习";
	if (topic.stage === "new") return "确认前置知识后开始学习，并用检查题验证";
	if (topic.stage === "exploring" || topic.stage === "guided") {
		return "用无提示的检查题独立完成一次";
	}
	if (topic.stage === "independent") return "用不同题目或变式题验证迁移";
	if (topic.stage === "transfer") {
		return scheduledReviewAt(topic) !== undefined
			? "等待到期后的独立延迟复习"
			: "安排至少 7 天后的独立延迟复习";
	}
	return "按到期时间复习即可";
}

/** 格式化服务器 Unix 毫秒时间戳为 YYYY-MM-DD（在指定时区下）。 */
export function formatShortDate(ms: number | undefined, timeZone: string): string | null {
	if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
	try {
		const parts = new Intl.DateTimeFormat("zh-CN", {
			timeZone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
		}).formatToParts(new Date(ms));
		const year = parts.find((p) => p.type === "year")?.value;
		const month = parts.find((p) => p.type === "month")?.value;
		const day = parts.find((p) => p.type === "day")?.value;
		if (year && month && day) return `${year}-${month}-${day}`;
	} catch {
		// 时区不可用时退回 ISO 日期前缀。
	}
	return new Date(ms).toISOString().slice(0, 10);
}

/** 将掌握阶段映射到语义色（图标与文字始终并存，不只靠颜色区分）。 */
export function stageTone(stage: LearningStage): { color: string; bg: string } {
	switch (stage) {
		case "mastered":
			return { color: "var(--semantic-mastered)", bg: "var(--semantic-mastered-bg)" };
		case "transfer":
		case "independent":
			return { color: "var(--accent-primary)", bg: "var(--bg-elevated)" };
		case "guided":
		case "exploring":
			return { color: "var(--text-primary)", bg: "var(--bg-elevated)" };
		case "new":
		default:
			return { color: "var(--text-secondary)", bg: "var(--bg-elevated)" };
	}
}

/** 从 /courses?id=xxx 中读取或同步课程 id，避免刷新后丢失选中态。 */
export function readCourseIdFromWindow(): string | null {
	if (typeof window === "undefined") return null;
	const id = new URLSearchParams(window.location.search).get("id");
	return id && id.trim().length > 0 ? id.trim() : null;
}

export function syncCourseIdToUrl(
	courseId: string | null,
	mode: "replace" | "push" = "replace",
): void {
	if (typeof window === "undefined" || !window.history) return;
	const update =
		mode === "push"
			? window.history.pushState ?? window.history.replaceState
			: window.history.replaceState;
	if (typeof update !== "function") return;
	try {
		const url = new URL(window.location.href);
		if (url.protocol !== "http:" && url.protocol !== "https:") return;
		if (courseId) {
			url.searchParams.set("id", courseId);
		} else {
			url.searchParams.delete("id");
		}
		const next = `${url.pathname}${url.search}${url.hash}`;
		if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
			// 用户切换课程写入历史记录，浏览器前进/后退可回到上一门课程。
			update.call(window.history, null, "", next);
		}
	} catch {
		// 非标准 URL 环境下忽略地址栏同步，不影响页面状态。
	}
}

/** 从失败的 fetch 响应中提取服务端 { error } 文案，绝不静默吞错。 */
export async function readApiError(response: Response, fallback: string): Promise<string> {
	try {
		const payload = (await response.json()) as { error?: unknown };
		if (typeof payload?.error === "string" && payload.error.trim().length > 0) {
			return payload.error.trim();
		}
	} catch {
		// 响应非 JSON 时使用回退错误提示。
	}
	return `${fallback}（状态码 ${response.status}）`;
}
