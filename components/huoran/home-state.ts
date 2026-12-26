import {
	type HomeDashboardData,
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

export type LearningFetchState =
	| { status: "loading" }
	| { status: "ready"; snapshot: LearningSnapshot }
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
	priorityTasks: StudyTask[];
	openMistakeCount: number;
}

export interface ModelEntryDescriptor {
	label: string;
	ready: boolean;
	testId?: "setup-cta-keys" | "setup-cta";
}

export const TIME_BUDGET_OPTIONS = [15, 30, 45, 60] as const;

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

/** 运行时校验 LearningSnapshot 关键结构，防止接口异常或非预期响应误渲染。 */
export function isLearningSnapshot(raw: unknown): raw is LearningSnapshot {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
	const obj = raw as Record<string, unknown>;
	if (
		!Array.isArray(obj.courses)
		|| !Array.isArray(obj.topics)
		|| !Array.isArray(obj.questions)
		|| !Array.isArray(obj.mistakes)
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
	);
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

export function buildLearningApiUrl(timeZone?: string | null, minutes?: number | null): string {
	const params = new URLSearchParams();
	if (timeZone && timeZone.trim()) params.set("timeZone", timeZone.trim());
	if (typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0) {
		params.set("minutes", String(Math.round(minutes)));
	}
	const qs = params.toString();
	return qs ? `/api/huoran/learning?${qs}` : "/api/huoran/learning";
}

export function buildDashboardApiUrl(timeZone?: string | null): string {
	const params = new URLSearchParams();
	if (timeZone && timeZone.trim()) params.set("timeZone", timeZone.trim());
	const qs = params.toString();
	return qs ? `/api/huoran/dashboard?${qs}` : "/api/huoran/dashboard";
}

export function reviewTopicHref(topicId: string): string {
	return `/review?topic=${encodeURIComponent(topicId)}`;
}

export function examSimulationHref(courseId: string): string {
	return `/review?mode=exam&course=${encodeURIComponent(courseId)}`;
}

/**
 * 选取最近一场尚未过期的考试课程（daysLeft >= 0）。
 * 过期考试不进入考试倒计时状态，避免出现负天数误导。
 */
export function selectActiveExam(
	snapshot: LearningSnapshot,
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
	const topicIdSet = new Set(courseTopics.map((t) => t.id));
	const totalTopics = courseTopics.length;
	const masteredTopics = courseTopics.filter((t) => t.stage === "mastered").length;
	const progressPct = totalTopics > 0 ? Math.round((masteredTopics / totalTopics) * 100) : null;
	const dueCount = courseTopics.filter(
		(t) => (typeof t.dueAt === "number" && t.dueAt <= nowMs) || t.activeErrors > 0,
	).length;
	const courseOpenErrors = snapshot.mistakes.filter(
		(m) => !m.resolvedAt && topicIdSet.has(m.question.topicId),
	).length;
	return {
		course: picked.course,
		daysLeft: picked.daysLeft,
		totalTopics,
		masteredTopics,
		progressPct,
		dueCount,
		openErrors: courseOpenErrors > 0 ? courseOpenErrors : snapshot.stats.openErrors,
	};
}

/** 选出到期或仍有未解错题的知识点，按待纠错优先、到期最早排序。 */
export function selectDueTopics(
	snapshot: LearningSnapshot,
	nowMs: number = Date.now(),
): LearningTopic[] {
	return snapshot.topics
		.filter((t) => t.activeErrors > 0 || (typeof t.dueAt === "number" && t.dueAt <= nowMs))
		.sort((a, b) => {
			if (a.activeErrors !== b.activeErrors) return b.activeErrors - a.activeErrors;
			const aDue = typeof a.dueAt === "number" ? a.dueAt : Number.MAX_SAFE_INTEGER;
			const bDue = typeof b.dueAt === "number" ? b.dueAt : Number.MAX_SAFE_INTEGER;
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
			priorityTasks: [],
			openMistakeCount: 0,
		};
	}

	const { snapshot } = learning;
	const unresolvedMistakes = snapshot.mistakes.filter((m) => !m.resolvedAt).length;
	const openMistakeCount = Math.max(snapshot.stats.openErrors, unresolvedMistakes);
	const hasLearningActivity = snapshot.courses.length > 0
		|| snapshot.topics.length > 0
		|| snapshot.plan.length > 0
		|| snapshot.mistakes.length > 0
		|| snapshot.stats.due > 0
		|| openMistakeCount > 0
		|| snapshot.stats.masteredWeek > 0;

	const activeExam = selectActiveExam(snapshot, nowMs);
	const dueTopics = selectDueTopics(snapshot, nowMs);

	let priorityTasks: StudyTask[];
	if (activeExam) {
		const examTopicIds = new Set(
			snapshot.topics.filter((t) => t.courseId === activeExam.course.id).map((t) => t.id),
		);
		const courseTasks = snapshot.plan.filter((task) => examTopicIds.has(task.topicId));
		const otherTasks = snapshot.plan.filter((task) => !examTopicIds.has(task.topicId));
		priorityTasks = [...courseTasks, ...otherTasks].slice(0, 3);
	} else {
		priorityTasks = snapshot.plan.slice(0, 4);
	}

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
		priorityTasks,
		openMistakeCount,
	};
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

export function mapSpeechErrorMessage(errorCode: string | undefined): string {
	switch (errorCode) {
		case "not-allowed":
		case "service-not-allowed":
			return "未获得麦克风或语音识别权限，请在浏览器设置中允许后再试。";
		case "audio-capture":
			return "未检测到可用的麦克风设备。";
		case "no-speech":
			return "没有识别到语音内容，请再试一次。";
		case "aborted":
			return "";
		default:
			return "本机语音识别暂时不可用，可直接输入文字或开始学习后再试。";
	}
}
