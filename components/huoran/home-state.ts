import {
	isLearningReviewDue,
	scheduledReviewAt,
	type HomeDashboardData,
	type HomeLearningSnapshot as CoreHomeLearningSnapshot,
	type LearningCourse,
	type LearningSnapshot,
	type LearningTopic,
	type StudyTask,
} from "@/src/core";

/**
 * 首页三态（首次 / 回访 / 考试）的纯逻辑推导与契约守卫。
 * 所有判断严格基于服务端返回的真实数据，绝不在加载中、报错或缺失时伪造统计与空任务结论。
 */

export type HomeViewMode = "first" | "returning" | "exam";

/**
 * 首页精简快照契约由 core 公开定义；兼容透传服务端可选的 hasArchivedHistory 标记：
 * 全局 view=home 含隐藏归档历史时为 true，按 courseId 筛选后不带该字段。
 */
export type HomeLearningSnapshot = CoreHomeLearningSnapshot & {
	hasArchivedHistory?: boolean;
};

/** 兼容旧版全量快照；首页读取后统一归一化为精简结构再进入状态。 */
export type HomeSnapshot = HomeLearningSnapshot | LearningSnapshot;

export type LearningFetchState =
	| { status: "loading" }
	| { status: "ready"; snapshot: HomeSnapshot }
	| { status: "error"; message: string };

export interface ActiveExamSummary {
	course: LearningCourse;
	daysLeft: number;
	totalTopics: number;
	masteredTopics: number;
	progressPct: number | null;
	dueCount: number;
	openErrors: number;
}

export interface HomeViewModel {
	mode: HomeViewMode;
	hasDashboardActivity: boolean;
	hasLearningActivity: boolean;
	activeExam: ActiveExamSummary | null;
	dueTopics: LearningTopic[];
	/** 到期/待纠错知识点中，已出现在今日安排里的会被剔除，避免同一题在计划与易错列表重复出现。 */
	extraDueTopics: LearningTopic[];
	priorityTasks: StudyTask[];
	openMistakeCount: number;
}

export interface ModelEntryDescriptor {
	label: string;
	ready: boolean;
	testId?: "setup-cta-keys" | "setup-cta";
}

/** 首页底部统计只取真实学习快照与近 7 日活跃，不用全时会话数冒充学习次数。 */
export interface HomeStatsView {
	correctedToday: number;
	masteredWeek: number;
	due: number;
	masteredToday: number;
	delayedCorrect: number;
	delayedTotal: number;
	activeDays: number;
}

export const TIME_BUDGET_OPTIONS = [10, 15, 30, 45, 60] as const;

export const STUDY_TASK_KIND_LABEL: Record<StudyTask["kind"], string> = {
	review: "复习",
	repair: "纠错",
	learn: "新学",
	variant: "变式",
	check: "检验",
};

const DAY_MS = 24 * 60 * 60 * 1000;
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 解析严格 YYYY-MM-DD 日历日期为 UTC 零点毫秒；非法日期（如 2026-02-31）返回 null。 */
export function parseCalendarDateUtcMs(ymd: string | undefined): number | null {
	if (typeof ymd !== "string") return null;
	const match = YMD_RE.exec(ymd.trim());
	if (!match) return null;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (month < 1 || month > 12 || day < 1 || day > 31) return null;
	const utc = Date.UTC(year, month - 1, day);
	const check = new Date(utc);
	if (
		check.getUTCFullYear() !== year
		|| check.getUTCMonth() !== month - 1
		|| check.getUTCDate() !== day
	) {
		return null;
	}
	return utc;
}

/** 格式化本地日历日期为 YYYY-MM-DD，仅作为 snapshot.date 缺省时的兜底。 */
export function formatLocalCalendarDate(now: Date = new Date()): string {
	const y = now.getFullYear();
	const m = String(now.getMonth() + 1).padStart(2, "0");
	const d = String(now.getDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

/** 计算 examDate 相对 todayDate 的整天数；0 表示今日考试，负数表示已过期，非法返回 null。 */
export function computeExamCountdown(
	examDate: string | undefined,
	todayDate: string | undefined,
): number | null {
	const examMs = parseCalendarDateUtcMs(examDate);
	const todayMs = parseCalendarDateUtcMs(todayDate);
	if (examMs === null || todayMs === null) return null;
	return Math.round((examMs - todayMs) / DAY_MS);
}

function hasValidSnapshotBase(obj: Record<string, unknown>): boolean {
	if (
		!Array.isArray(obj.courses)
		|| !Array.isArray(obj.topics)
		|| !Array.isArray(obj.plan)
	) {
		return false;
	}
	if (typeof obj.minutes !== "number" || !Number.isFinite(obj.minutes)) return false;
	if (typeof obj.date !== "string" || !obj.date.trim()) return false;
	const stats = obj.stats as Record<string, unknown> | null | undefined;
	if (!stats || typeof stats !== "object" || Array.isArray(stats)) return false;
	return (
		typeof stats.due === "number"
		&& typeof stats.openErrors === "number"
		&& typeof stats.masteredToday === "number"
		&& typeof stats.masteredWeek === "number"
		&& typeof stats.correctedToday === "number"
		&& typeof stats.delayedCorrect === "number"
		&& typeof stats.delayedTotal === "number"
	);
}

function isOpenErrorsByCourse(raw: unknown): raw is Record<string, number> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
	return Object.values(raw as Record<string, unknown>).every(
		(value) => typeof value === "number" && Number.isFinite(value) && value >= 0,
	);
}

/** 运行时校验旧版全量 LearningSnapshot，保留对旧坏数据的拒绝能力。 */
export function isLearningSnapshot(raw: unknown): raw is LearningSnapshot {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
	const obj = raw as Record<string, unknown>;
	if (!Array.isArray(obj.questions) || !Array.isArray(obj.mistakes)) return false;
	return hasValidSnapshotBase(obj);
}

/** 校验首页精简快照：需要完整统计字段与合法的按课程未解错题映射，不要求题库/错题明细。 */
export function isHomeLearningSnapshot(raw: unknown): raw is HomeLearningSnapshot {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
	const obj = raw as Record<string, unknown>;
	if (!hasValidSnapshotBase(obj)) return false;
	// 归档历史标记为可选布尔值；非布尔脏值直接拒绝，避免误判为“无隐藏归档”而泄漏全局统计。
	if (obj.hasArchivedHistory !== undefined && typeof obj.hasArchivedHistory !== "boolean") {
		return false;
	}
	return isOpenErrorsByCourse(obj.openErrorsByCourse);
}

/** 暂停题保留历史与错题入口，但不计入首页活跃错题；pausedAt=0 同样是有效暂停时间戳。 */
function isActiveOpenMistake(mistake: LearningSnapshot["mistakes"][number]): boolean {
	return !mistake.resolvedAt && mistake.question.pausedAt === undefined;
}

/** 旧版全量快照按知识点所属课程统计未解错题，口径与服务端精简投影一致：跳过已订正与已暂停题。 */
function deriveOpenErrorsByCourse(
	snapshot: Pick<LearningSnapshot, "courses" | "topics" | "mistakes">,
): Record<string, number> {
	const topicCourse = new Map(snapshot.topics.map((topic) => [topic.id, topic.courseId]));
	const counts: Record<string, number> = {};
	for (const mistake of snapshot.mistakes) {
		if (!isActiveOpenMistake(mistake)) continue;
		const courseId = topicCourse.get(mistake.question.topicId);
		if (!courseId) continue;
		counts[courseId] = (counts[courseId] ?? 0) + 1;
	}
	return counts;
}

function pickHomeSnapshot(snapshot: HomeLearningSnapshot): HomeLearningSnapshot {
	return {
		courses: snapshot.courses,
		topics: snapshot.topics,
		plan: snapshot.plan,
		minutes: snapshot.minutes,
		date: snapshot.date,
		stats: snapshot.stats,
		openErrorsByCourse: { ...snapshot.openErrorsByCourse },
		// 仅在服务端显式返回布尔值时透传，缺省时保持不带字段，兼容旧接口与按 courseId 筛选后的快照。
		...(typeof snapshot.hasArchivedHistory === "boolean"
			? { hasArchivedHistory: snapshot.hasArchivedHistory }
			: {}),
	};
}

/**
 * 解析首页学习快照：优先接受精简接口响应；为旧版服务端全量响应保留兼容，
 * 归一化后只保留首页字段，不伪造完整题库。
 */
export function parseHomeLearningSnapshot(raw: unknown): HomeLearningSnapshot | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const obj = raw as Record<string, unknown>;
	if ("openErrorsByCourse" in obj) {
		return isHomeLearningSnapshot(raw) ? pickHomeSnapshot(raw) : null;
	}
	if (!isLearningSnapshot(raw)) return null;
	if (obj.hasArchivedHistory !== undefined && typeof obj.hasArchivedHistory !== "boolean") {
		return null;
	}
	return {
		courses: raw.courses,
		topics: raw.topics,
		plan: raw.plan,
		minutes: raw.minutes,
		date: raw.date,
		stats: raw.stats,
		openErrorsByCourse: deriveOpenErrorsByCourse(raw),
		...(typeof obj.hasArchivedHistory === "boolean"
			? { hasArchivedHistory: obj.hasArchivedHistory }
			: {}),
	};
}

function hasHomeOpenErrorsMap(snapshot: HomeSnapshot): snapshot is HomeLearningSnapshot {
	return "openErrorsByCourse" in snapshot
		&& Boolean(snapshot.openErrorsByCourse)
		&& typeof snapshot.openErrorsByCourse === "object"
		&& !Array.isArray(snapshot.openErrorsByCourse);
}

/** 读取某课程未解错题数：精简快照用 openErrorsByCourse，旧版全量快照按同一口径推导。 */
function openErrorsForCourse(snapshot: HomeSnapshot, courseId: string): number {
	if (hasHomeOpenErrorsMap(snapshot)) {
		const count = snapshot.openErrorsByCourse[courseId];
		return typeof count === "number" && Number.isFinite(count) ? count : 0;
	}
	if ("mistakes" in snapshot && Array.isArray(snapshot.mistakes)) {
		const topicIds = new Set(
			snapshot.topics.filter((topic) => topic.courseId === courseId).map((topic) => topic.id),
		);
		return snapshot.mistakes.filter(
			(mistake) => isActiveOpenMistake(mistake) && topicIds.has(mistake.question.topicId),
		).length;
	}
	return 0;
}

/** 校验本地时区刷新接口 GET /api/huoran/dashboard?timeZone=... 返回值。 */
export function parseDashboardRefreshPayload(
	raw: unknown,
): { dashboard: HomeDashboardData; profileName?: string } | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const obj = raw as Record<string, unknown>;
	const dash = obj.dashboard as Record<string, unknown> | null | undefined;
	if (!dash || typeof dash !== "object" || Array.isArray(dash)) return null;
	if (!Array.isArray(dash.recentCanvases) || !Array.isArray(dash.stuckPoints)) return null;
	const counts = dash.counts as Record<string, unknown> | null | undefined;
	const rhythm = dash.rhythm as Record<string, unknown> | null | undefined;
	if (!counts || typeof counts !== "object" || !rhythm || typeof rhythm !== "object") return null;
	if (typeof counts.totalSessions !== "number" || !Array.isArray(rhythm.days)) return null;
	return {
		dashboard: dash as unknown as HomeDashboardData,
		profileName: typeof obj.profileName === "string" && obj.profileName.trim() ? obj.profileName : undefined,
	};
}

/** 获取浏览器当前 IANA 时区标识，无法获取时返回 null。 */
export function detectLocalTimeZone(): string | null {
	try {
		const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
		return typeof tz === "string" && tz.trim().length > 0 ? tz.trim() : null;
	} catch {
		return null;
	}
}

export function buildLearningApiUrl(
	timeZone?: string | null,
	minutes?: number | null,
	courseId?: string | null,
): string {
	// 首页固定请求精简视图，避免把题库、思路、历史与答案送回浏览器。
	const params = new URLSearchParams({ view: "home" });
	if (timeZone && timeZone.trim()) params.set("timeZone", timeZone.trim());
	if (typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0) {
		params.set("minutes", String(Math.round(minutes)));
	}
	// 考试态只读取当前考试课程快照，避免统计、任务与错题串课。
	if (courseId && courseId.trim()) params.set("courseId", courseId.trim());
	return `/api/huoran/learning?${params.toString()}`;
}

/** 由真实学习快照与看板近 7 日活跃推导首页统计；加载或报错时返回 null，不伪造零值。 */
export function deriveHomeStats(
	dashboard: HomeDashboardData,
	learning: LearningFetchState,
): HomeStatsView | null {
	if (learning.status !== "ready") return null;
	const { stats } = learning.snapshot;
	return {
		correctedToday: stats.correctedToday,
		masteredWeek: stats.masteredWeek,
		due: stats.due,
		masteredToday: stats.masteredToday,
		delayedCorrect: stats.delayedCorrect,
		delayedTotal: stats.delayedTotal,
		activeDays: dashboard.counts.activeDaysCount,
	};
}

/**
 * 考试态快照若仍包含其他可见课程，或服务端标明全局统计混入了隐藏归档课程历史，
 * 均需按当前考试课程重新拉取后再展示统计；未携带 hasArchivedHistory 时保留原有逻辑。
 */
export function snapshotNeedsExamScope(
	snapshot: HomeSnapshot,
	activeExam: ActiveExamSummary | null,
): boolean {
	if (!activeExam) return false;
	if ("hasArchivedHistory" in snapshot && snapshot.hasArchivedHistory === true) return true;
	return snapshot.courses.some((course) => course.id !== activeExam.course.id);
}

/**
 * 校验按 courseId 拉取的考试课程快照确实已收窄到目标考试课：
 * 拒绝仍带 hasArchivedHistory、包含其他课程、或不含目标有效考试课的响应，
 * 避免服务端异常或并发归档时用污染/空课程快照覆盖首页状态。
 */
export function isScopedExamSnapshotValid(
	snapshot: HomeLearningSnapshot,
	courseId: string,
	nowMs: number = Date.now(),
): boolean {
	if (snapshot.hasArchivedHistory === true) return false;
	if (snapshot.courses.some((course) => course.id !== courseId)) return false;
	const scopedExam = selectActiveExam(snapshot, nowMs);
	if (!scopedExam || scopedExam.course.id !== courseId) return false;
	return !snapshotNeedsExamScope(snapshot, scopedExam);
}

export function buildDashboardApiUrl(timeZone?: string | null): string {
	const params = new URLSearchParams();
	if (timeZone && timeZone.trim()) params.set("timeZone", timeZone.trim());
	const qs = params.toString();
	return qs ? `/api/huoran/dashboard?${qs}` : "/api/huoran/dashboard";
}

export interface ReviewHrefOptions {
	questionId?: string;
	minutes?: number | null;
	courseId?: string | null;
}

function reviewMinutesParam(minutes?: number | null): string | null {
	if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0) return null;
	return String(Math.round(minutes));
}

/** 首页任务/知识点直达复习页：保留服务端指定的题目编号与实际时间预算。 */
export function reviewTopicHref(topicId: string, options?: ReviewHrefOptions): string {
	const parts = [`topic=${encodeURIComponent(topicId)}`];
	if (options?.questionId) parts.push(`question=${encodeURIComponent(options.questionId)}`);
	const minutes = reviewMinutesParam(options?.minutes);
	if (minutes) parts.push(`minutes=${minutes}`);
	const courseId = options?.courseId?.trim();
	if (courseId) parts.push(`course=${encodeURIComponent(courseId)}`);
	return `/review?${parts.join("&")}`;
}

/** 首页计划任务交接：任务有题时带上指定题号，无题时仍走知识点入口。 */
export function reviewTaskHref(
	task: Pick<StudyTask, "topicId" | "questionId">,
	minutes?: number | null,
	courseId?: string | null,
): string {
	return reviewTopicHref(task.topicId, {
		questionId: task.questionId,
		minutes,
		courseId,
	});
}

/** 首页「完整计划」进入今日完整安排，并带上当前时间预算与可选的课程范围。 */
export function reviewPlanHref(options?: { minutes?: number | null; courseId?: string | null }): string {
	const parts: string[] = [];
	const courseId = options?.courseId?.trim();
	if (courseId) parts.push(`course=${encodeURIComponent(courseId)}`);
	const minutes = reviewMinutesParam(options?.minutes);
	if (minutes) parts.push(`minutes=${minutes}`);
	return parts.length > 0 ? `/review?${parts.join("&")}` : "/review";
}

export function examSimulationHref(courseId: string, minutes?: number | null): string {
	const parts = ["mode=exam", `course=${encodeURIComponent(courseId)}`];
	const safeMinutes = reviewMinutesParam(minutes);
	if (safeMinutes) parts.push(`minutes=${safeMinutes}`);
	return `/review?${parts.join("&")}`;
}

/**
 * 选取最近一场尚未过期的考试课程（daysLeft >= 0）。
 * 过期考试不进入考试倒计时状态，避免出现负天数误导。
 */
export function selectActiveExam(
	snapshot: HomeSnapshot,
	nowMs: number = Date.now(),
): ActiveExamSummary | null {
	const today = parseCalendarDateUtcMs(snapshot.date) !== null
		? snapshot.date
		: formatLocalCalendarDate(new Date(nowMs));
	const candidates: { course: LearningCourse; daysLeft: number }[] = [];
	for (const course of snapshot.courses) {
		const daysLeft = computeExamCountdown(course.examDate, today);
		if (daysLeft !== null && daysLeft >= 0) {
			candidates.push({ course, daysLeft });
		}
	}
	if (candidates.length === 0) return null;
	candidates.sort((a, b) => a.daysLeft - b.daysLeft || a.course.createdAt - b.course.createdAt);
	const picked = candidates[0]!;
	const courseTopics = snapshot.topics.filter((t) => t.courseId === picked.course.id);
	const totalTopics = courseTopics.length;
	const masteredTopics = courseTopics.filter((t) => t.stage === "mastered").length;
	const progressPct = totalTopics > 0 ? Math.round((masteredTopics / totalTopics) * 100) : null;
	// “到期”只统计真实延迟复习；待订正错题在关注集合与错题入口单独统计，不混入到期数。
	const dueCount = courseTopics.filter((t) => isLearningReviewDue(t, nowMs)).length;
	return {
		course: picked.course,
		daysLeft: picked.daysLeft,
		totalTopics,
		masteredTopics,
		progressPct,
		dueCount,
		// 只取本课程独立的未解错题计数；绝不回落到全局 stats.openErrors，否则会串用其他课的错题数。
		openErrors: openErrorsForCourse(snapshot, picked.course.id),
	};
}

/** 选出真实到期复习或仍有未解错题的知识点，按待纠错优先、到期最早排序。 */
export function selectDueTopics(
	snapshot: HomeSnapshot,
	nowMs: number = Date.now(),
): LearningTopic[] {
	return snapshot.topics
		.filter((t) => t.activeErrors > 0 || isLearningReviewDue(t, nowMs))
		.sort((a, b) => {
			if (a.activeErrors !== b.activeErrors) return b.activeErrors - a.activeErrors;
			const aDue = scheduledReviewAt(a) ?? Number.MAX_SAFE_INTEGER;
			const bDue = scheduledReviewAt(b) ?? Number.MAX_SAFE_INTEGER;
			return aDue - bDue;
		});
}

/**
 * 推导首页真实三态：
 * 1. exam：存在未过期 examDate 的课程；
 * 2. returning：存在真实会话、卡点、讲义或学习计划/课程/错题记录；
 * 3. first：以上均无记录（加载中/报错时也不会伪造记录）。
 */
export function deriveHomeView(
	dashboard: HomeDashboardData,
	learning: LearningFetchState,
	nowMs: number = Date.now(),
): HomeViewModel {
	const hasDashboardActivity = dashboard.counts.totalSessions > 0
		|| dashboard.counts.stuckCount > 0
		|| dashboard.counts.handbookCount > 0
		|| dashboard.recentCanvases.length > 0
		|| dashboard.stuckPoints.length > 0;

	if (learning.status !== "ready") {
		return {
			mode: hasDashboardActivity ? "returning" : "first",
			hasDashboardActivity,
			hasLearningActivity: false,
			activeExam: null,
			dueTopics: [],
			extraDueTopics: [],
			priorityTasks: [],
			openMistakeCount: 0,
		};
	}

	const { snapshot } = learning;
	const activeExam = selectActiveExam(snapshot, nowMs);

	// 考试态下任务、到期知识点和错题全部限定在该考试课程内：
	// 其他课程的任务/错题/到期数绝不串入考试首屏。
	const examTopicIds = activeExam
		? new Set(snapshot.topics.filter((t) => t.courseId === activeExam.course.id).map((t) => t.id))
		: null;
	// 错题口径：考试态用本课程独立计数 openErrorsByCourse[courseId]，非考试态用 stats.openErrors。
	const openMistakeCount = activeExam ? activeExam.openErrors : snapshot.stats.openErrors;
	const hasCourseOpenErrors = hasHomeOpenErrorsMap(snapshot)
		&& Object.values(snapshot.openErrorsByCourse).some((count) => count > 0);
	const hasLegacyMistakes = "mistakes" in snapshot
		&& Array.isArray(snapshot.mistakes)
		&& snapshot.mistakes.some(isActiveOpenMistake);
	const hasLearningActivity = snapshot.courses.length > 0
		|| snapshot.topics.length > 0
		|| snapshot.plan.length > 0
		|| snapshot.stats.due > 0
		|| snapshot.stats.openErrors > 0
		|| snapshot.stats.masteredWeek > 0
		|| hasCourseOpenErrors
		|| hasLegacyMistakes;

	const dueTopics = selectDueTopics(snapshot, nowMs)
		.filter((t) => !examTopicIds || examTopicIds.has(t.id));

	const priorityTasks: StudyTask[] = examTopicIds
		? snapshot.plan.filter((task) => examTopicIds.has(task.topicId)).slice(0, 3)
		: snapshot.plan.slice(0, 4);
	const plannedTopicIds = new Set(priorityTasks.map((task) => task.topicId));
	const extraDueTopics = dueTopics.filter((t) => !plannedTopicIds.has(t.id));

	const mode: HomeViewMode = activeExam
		? "exam"
		: hasDashboardActivity || hasLearningActivity
			? "returning"
			: "first";

	return {
		mode,
		hasDashboardActivity,
		hasLearningActivity,
		activeExam,
		dueTopics,
		extraDueTopics,
		priorityTasks,
		openMistakeCount,
	};
}

/** 首屏示例提问池：按「问答/系统课/刷题」题型分开，每类 6 条，渲染时轮换其中 3 条。 */
export type StarterSuggestionKind = "teach" | "course" | "practice";

export const STARTER_SUGGESTIONS: Record<StarterSuggestionKind, readonly string[]> = {
	// `teach` 键沿用既有示例池契约，对应首页默认的“问答”模式。
	teach: [
		"矩阵乘法为什么没有交换律",
		"注意力机制 QKV 在算什么",
		"讲透拉格朗日中值定理",
		"梯度下降为什么会收敛",
		"楞次定律怎么判断电流方向",
		"条件概率和贝叶斯公式怎么区分",
	],
	course: [
		"带我系统学一遍导数与微分",
		"从零梳理概率论核心概念",
		"系统学习电磁感应定律",
		"完整讲解一元函数积分",
		"安排线性代数矩阵专题课",
		"从基础开始系统学化学平衡",
	],
	practice: [
		"三道电磁感应判断题",
		"两道函数单调性练习题",
		"三道链式法则自测题",
		"两道条件概率选择题",
		"三道矩阵乘法计算题",
		"两道极限求值自测题",
	],
};

/**
 * 纯函数轮换示例提问：同样的 (题型, rotation, 已有主题) 必得同样结果，保证 SSR 与首次客户端渲染一致。
 * rotation 由客户端挂载后按日期注入；已有主题标题与示例互相包含时剔除，避免推荐用户刚学过的内容。
 * 剔除后不足 3 条则退回完整池，保证始终展示 3 条。
 */
export function pickStarterSuggestions(
	kind: StarterSuggestionKind,
	rotation: number,
	knownTitles: readonly string[] = [],
	count = 3,
): string[] {
	const pool = STARTER_SUGGESTIONS[kind];
	const known = knownTitles.map((title) => title.trim()).filter((title) => title.length >= 2);
	const fresh = pool.filter((item) => !known.some((title) => item.includes(title) || title.includes(item)));
	const base = fresh.length >= count ? fresh : pool;
	const safeRotation = Number.isFinite(rotation) ? Math.trunc(rotation) : 0;
	const start = ((safeRotation % base.length) + base.length) % base.length;
	return Array.from({ length: Math.min(count, base.length) }, (_, i) => base[(start + i) % base.length]!);
}

/** 收敛后的唯一模型配置入口文案与状态；空态下纯中文便于字形核验。 */
export function describeModelEntry(
	configured: boolean,
	zeroKeys: boolean,
	strongModelLabel?: string,
): ModelEntryDescriptor {
	if (zeroKeys) {
		return { label: "未配置密钥", ready: false, testId: "setup-cta-keys" };
	}
	if (!configured) {
		return { label: "选择模型", ready: false, testId: "setup-cta" };
	}
	return { label: strongModelLabel ?? "主力模型已就绪", ready: true };
}

/** 浏览器原生 Web Speech API 最小接口子集，用于免密钥本机语音转写。 */
export interface BrowserSpeechRecognitionEvent {
	resultIndex?: number;
	results: ArrayLike<{
		isFinal?: boolean;
		0?: { transcript?: string };
	}>;
}

export interface BrowserSpeechRecognition {
	lang: string;
	/** Chrome 139+：要求识别在设备本地完成；不支持的浏览器会忽略该属性，因此仅在 available() 确认后才设置。 */
	processLocally?: boolean;
	continuous: boolean;
	interimResults: boolean;
	onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
	onerror: ((event: { error?: string }) => void) | null;
	onend: (() => void) | null;
	start(): void;
	stop(): void;
	abort(): void;
}

export type BrowserSpeechRecognitionCtor = new () => BrowserSpeechRecognition;

/** 检测真实本机浏览器语音识别能力（安全上下文下提供 SpeechRecognition / webkitSpeechRecognition）。 */
export function detectNativeSpeechRecognition(win: unknown = typeof window !== "undefined" ? window : undefined): BrowserSpeechRecognitionCtor | null {
	if (!win || typeof win !== "object") return null;
	const w = win as {
		isSecureContext?: unknown;
		SpeechRecognition?: unknown;
		webkitSpeechRecognition?: unknown;
	};
	if (w.isSecureContext === false) return null;
	const ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
	return typeof ctor === "function" ? (ctor as BrowserSpeechRecognitionCtor) : null;
}

export const SPEECH_LANG = "zh-CN";

/** local = 浏览器确认可在本机识别（processLocally）；network = 浏览器会把录音发给在线识别服务。 */
export type SpeechMode = "local" | "network";

export interface SpeechSupport {
	ctor: BrowserSpeechRecognitionCtor;
	mode: SpeechMode;
}

interface SpeechRecognitionStatics {
	available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string>;
}

/**
 * 判定语音识别方式。Chrome 的 webkitSpeechRecognition 默认把音频发到 Google 在线服务，
 * 只有静态 available({ processLocally: true }) 返回 "available"（语言包已就绪）才视为本机识别；
 * 其余（无该静态方法、需下载、探测失败）一律按联网处理，由界面明确告知并由用户主动同意。
 * 不承诺“离线识别”，也不假定任何浏览器支持 processLocally。
 */
export async function detectSpeechSupport(
	win: unknown = typeof window !== "undefined" ? window : undefined,
): Promise<SpeechSupport | null> {
	const ctor = detectNativeSpeechRecognition(win);
	if (!ctor) return null;
	const statics = ctor as unknown as SpeechRecognitionStatics;
	if (typeof statics.available === "function") {
		try {
			const status = await statics.available.call(ctor, { langs: [SPEECH_LANG], processLocally: true });
			if (status === "available") return { ctor, mode: "local" };
		} catch {
			/* 探测失败按联网处理，不假装可本机识别。 */
		}
	}
	return { ctor, mode: "network" };
}

export function mapSpeechErrorMessage(errorCode: string | undefined): string {
	switch (errorCode) {
		case "not-allowed":
		case "service-not-allowed":
			return "未获得麦克风或语音识别权限，请在浏览器设置中允许后再试。";
		case "audio-capture":
			return "未检测到可用的麦克风设备。";
		case "language-not-supported":
			return "当前语音识别没有可用的中文语言包，请直接输入文字。";
		case "network":
			return "联网语音识别没有连上，请检查网络，或直接输入文字。";
		case "no-speech":
			return "没有识别到语音内容，请再试一次。";
		case "aborted":
			return "";
		default:
			return "语音识别暂时不可用，可直接输入文字或开始学习后再试。";
	}
}
