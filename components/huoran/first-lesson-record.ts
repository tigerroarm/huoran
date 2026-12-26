import {
	DEMO_STORAGE_KEY,
	computeDemoSummary,
	readLocalDemoState,
	type StorageLike,
} from "./demo-lesson-state";

/**
 * 本机首课计时（纯函数与 localStorage 读写，无 React/服务端依赖）。
 *
 * 数据契约：
 * - 独立存于当前浏览器 localStorage 的一个小记录，永不发 API，不采集答案、身份、草稿或题目；
 * - `openedAt` = 本浏览器首次真实可见挂载私人版首页或直接打开示范课的时间；
 * - `startedAt` = 示范课首次真实可见的时间；
 * - `completedAt` = 三道主练习题全部提交（无论正误）的首次时间；
 * - 任一字段一经写入永不覆盖；重练、刷新、URL 直达摘要或旧版进度都不得改写或补造首时间；
 * - 导出严格只含 `{format, version, openedAt, startedAt, completedAt}`，UTC 毫秒；
 *   记录不完整、被篡改、旧历史或时钟回退时明确不导出。
 */

export const FIRST_LESSON_FORMAT = "huoran-first-lesson" as const;
export const FIRST_LESSON_VERSION = 1 as const;
export const FIRST_LESSON_STORAGE_KEY = "huoran:demo:first-lesson:v1";
export const FIRST_LESSON_EXPORT_FILENAME = "huoran-first-lesson.json";

/** 系统时钟轻微抖动容忍窗口；仅用于读取时识别明显来自未来的被篡改时间。 */
const LAST_ACCEPTABLE_CLOCK_SKEW_MS = 5 * 60 * 1000;
const ALLOWED_RECORD_KEYS = new Set([
	"format",
	"version",
	"openedAt",
	"startedAt",
	"completedAt",
	"invalidated",
]);

export interface FirstLessonRecord {
	format: typeof FIRST_LESSON_FORMAT;
	version: typeof FIRST_LESSON_VERSION;
	openedAt: number;
	startedAt: number | null;
	completedAt: number | null;
	/** 仅在检测到系统时间回退时落盘，读取时视为不可核验且永不导出。 */
	invalidated?: "clock_rollback";
}

export interface FirstLessonExport {
	format: typeof FIRST_LESSON_FORMAT;
	version: typeof FIRST_LESSON_VERSION;
	openedAt: number;
	startedAt: number;
	completedAt: number | null;
}

export type FirstLessonInvalidReason = "corrupt" | "clock_rollback";

export type FirstLessonParseResult =
	| { status: "empty" }
	| { status: "valid"; record: FirstLessonRecord }
	| { status: "invalid"; reason: FirstLessonInvalidReason };

export type FirstLessonReadResult =
	| { status: "valid"; record: FirstLessonRecord }
	| { status: "invalid"; reason: FirstLessonInvalidReason }
	| { status: "legacy" }
	| { status: "empty" }
	| { status: "unavailable" };

export type FirstLessonRecordStatus = "opened" | "started" | "completed";

function isValidTimestamp(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function hasFutureTimestamp(record: Pick<FirstLessonRecord, "openedAt" | "startedAt" | "completedAt">, now: number): boolean {
	const limit = now + LAST_ACCEPTABLE_CLOCK_SKEW_MS;
	return (
		record.openedAt > limit ||
		(record.startedAt !== null && record.startedAt > limit) ||
		(record.completedAt !== null && record.completedAt > limit)
	);
}

/** 解析并严格校验本机记录；缺失、损坏、被篡改或时间顺序异常都分开报告。 */
export function parseFirstLessonRecord(
	raw: string | null | undefined,
	now?: number,
): FirstLessonParseResult {
	if (raw === null || raw === undefined) return { status: "empty" };
	if (typeof raw !== "string" || !raw.trim()) return { status: "invalid", reason: "corrupt" };

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return { status: "invalid", reason: "corrupt" };
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		return { status: "invalid", reason: "corrupt" };
	}
	const candidate = parsed as Record<string, unknown>;
	for (const key of Object.keys(candidate)) {
		if (!ALLOWED_RECORD_KEYS.has(key)) return { status: "invalid", reason: "corrupt" };
	}
	if (candidate.format !== FIRST_LESSON_FORMAT || candidate.version !== FIRST_LESSON_VERSION) {
		return { status: "invalid", reason: "corrupt" };
	}

	const openedAt = candidate.openedAt;
	if (!isValidTimestamp(openedAt)) return { status: "invalid", reason: "corrupt" };
	const startedAt = candidate.startedAt;
	if (startedAt !== null && !isValidTimestamp(startedAt)) {
		return { status: "invalid", reason: "corrupt" };
	}
	const completedAt = candidate.completedAt;
	if (completedAt !== null && !isValidTimestamp(completedAt)) {
		return { status: "invalid", reason: "corrupt" };
	}
	if (startedAt !== null && startedAt < openedAt) {
		return { status: "invalid", reason: "corrupt" };
	}
	if (completedAt !== null && (startedAt === null || completedAt < startedAt)) {
		return { status: "invalid", reason: "corrupt" };
	}

	if (candidate.invalidated !== undefined) {
		if (candidate.invalidated === "clock_rollback") {
			return { status: "invalid", reason: "clock_rollback" };
		}
		return { status: "invalid", reason: "corrupt" };
	}

	const record: FirstLessonRecord = {
		format: FIRST_LESSON_FORMAT,
		version: FIRST_LESSON_VERSION,
		openedAt,
		startedAt: startedAt as number | null,
		completedAt: completedAt as number | null,
	};
	if (typeof now === "number" && Number.isFinite(now) && hasFutureTimestamp(record, now)) {
		return { status: "invalid", reason: "clock_rollback" };
	}
	return { status: "valid", record };
}

export function firstLessonRecordStatus(record: FirstLessonRecord): FirstLessonRecordStatus {
	if (record.completedAt !== null) return "completed";
	if (record.startedAt !== null) return "started";
	return "opened";
}

/** 仅当记录完整、顺序合法且未被标记异常时才生成严格导出对象。 */
export function toFirstLessonExport(
	record: FirstLessonRecord | null | undefined,
	now?: number,
): FirstLessonExport | null {
	if (!record) return null;
	if (record.invalidated) return null;
	if (record.format !== FIRST_LESSON_FORMAT || record.version !== FIRST_LESSON_VERSION) return null;
	if (!isValidTimestamp(record.openedAt)) return null;
	if (record.startedAt === null || !isValidTimestamp(record.startedAt)) return null;
	if (record.startedAt < record.openedAt) return null;
	if (
		record.completedAt !== null &&
		(!isValidTimestamp(record.completedAt) || record.completedAt < record.startedAt)
	) {
		return null;
	}
	if (
		typeof now === "number" &&
		Number.isFinite(now) &&
		hasFutureTimestamp(record, now)
	) {
		return null;
	}
	return {
		format: FIRST_LESSON_FORMAT,
		version: FIRST_LESSON_VERSION,
		openedAt: record.openedAt,
		startedAt: record.startedAt,
		completedAt: record.completedAt,
	};
}

export function applyFirstLessonOpened(
	record: FirstLessonRecord | null,
	now: number,
): FirstLessonRecord | null {
	if (!isValidTimestamp(now)) return record;
	if (record) return record;
	return {
		format: FIRST_LESSON_FORMAT,
		version: FIRST_LESSON_VERSION,
		openedAt: now,
		startedAt: null,
		completedAt: null,
	};
}

export function applyFirstLessonStarted(
	record: FirstLessonRecord | null,
	now: number,
): FirstLessonRecord | null {
	if (!isValidTimestamp(now)) return record;
	if (!record) {
		return {
			format: FIRST_LESSON_FORMAT,
			version: FIRST_LESSON_VERSION,
			openedAt: now,
			startedAt: now,
			completedAt: null,
		};
	}
	if (record.invalidated || record.startedAt !== null || record.completedAt !== null) return record;
	if (now < record.openedAt) {
		return { ...record, invalidated: "clock_rollback" };
	}
	return { ...record, startedAt: now };
}

export function applyFirstLessonCompleted(
	record: FirstLessonRecord | null,
	now: number,
): FirstLessonRecord | null {
	if (!isValidTimestamp(now) || !record) return record;
	if (record.invalidated || record.completedAt !== null || record.startedAt === null) return record;
	if (now < record.startedAt) {
		return { ...record, invalidated: "clock_rollback" };
	}
	return { ...record, completedAt: now };
}

/**
 * 旧版本只写入了示范课进度键而没有首课计时记录：存在任何旧的示范进度都保守视为旧历史，
 * 不把其中已提交的题目当作新的首次完成。
 */
export function hasLegacyDemoProgress(storage: StorageLike | null | undefined): boolean {
	if (!storage) return false;
	const raw = storage.getItem(DEMO_STORAGE_KEY);
	if (raw === null) return false;
	// 复用现有状态读取与摘要逻辑识别旧版练习，避免本模块重复解析其结构。
	const state = readLocalDemoState(storage);
	const summary = computeDemoSummary(state);
	return summary.submittedCount > 0 || state.currentStep !== "predict" || raw.trim().length > 0;
}

export function readFirstLessonStorage(
	storage: StorageLike | null | undefined,
	now?: number,
): FirstLessonReadResult {
	if (!storage) return { status: "unavailable" };
	try {
		const raw = storage.getItem(FIRST_LESSON_STORAGE_KEY);
		const parsed = parseFirstLessonRecord(raw, now);
		if (parsed.status !== "empty") return parsed;
		return hasLegacyDemoProgress(storage) ? { status: "legacy" } : { status: "empty" };
	} catch {
		return { status: "unavailable" };
	}
}

function writeFirstLessonRecord(
	storage: StorageLike | null | undefined,
	record: FirstLessonRecord,
): boolean {
	if (!storage) return false;
	try {
		storage.setItem(FIRST_LESSON_STORAGE_KEY, JSON.stringify(record));
		return true;
	} catch {
		return false;
	}
}

/** 首次真实可见打开（首页或直接打开示范课）只写入一次 openedAt。 */
export function recordFirstLessonOpened(
	storage: StorageLike | null | undefined,
	now: number,
): FirstLessonReadResult {
	const current = readFirstLessonStorage(storage, now);
	if (current.status !== "empty") return current;
	const next = applyFirstLessonOpened(null, now);
	if (!next) return { status: "unavailable" };
	if (!writeFirstLessonRecord(storage, next)) return { status: "unavailable" };
	return { status: "valid", record: next };
}

/** 示范课真实可见时补记 startedAt；直接打开示范课时与 openedAt 同为当前时刻。 */
export function recordFirstLessonStarted(
	storage: StorageLike | null | undefined,
	now: number,
): FirstLessonReadResult {
	const current = readFirstLessonStorage(storage, now);
	if (current.status === "unavailable" || current.status === "invalid" || current.status === "legacy") {
		return current;
	}
	const previous = current.status === "valid" ? current.record : null;
	const next = applyFirstLessonStarted(previous, now);
	if (!next) return current;
	if (previous && next === previous) return current;
	if (!writeFirstLessonRecord(storage, next)) return { status: "unavailable" };
	if (next.invalidated) return { status: "invalid", reason: "clock_rollback" };
	return { status: "valid", record: next };
}

/** 三道主练习题全部提交后只补记一次 completedAt；无有效开始记录时不凭空补造。 */
export function recordFirstLessonCompleted(
	storage: StorageLike | null | undefined,
	now: number,
): FirstLessonReadResult {
	const current = readFirstLessonStorage(storage, now);
	if (current.status !== "valid") return current;
	const next = applyFirstLessonCompleted(current.record, now);
	if (!next || next === current.record) return current;
	if (!writeFirstLessonRecord(storage, next)) return { status: "unavailable" };
	if (next.invalidated) return { status: "invalid", reason: "clock_rollback" };
	return { status: "valid", record: next };
}

export function clearFirstLessonRecord(storage: StorageLike | null | undefined): boolean {
	if (!storage) return false;
	try {
		storage.removeItem(FIRST_LESSON_STORAGE_KEY);
		return true;
	} catch {
		return false;
	}
}

export function getFirstLessonStorage(): StorageLike | null {
	if (typeof window === "undefined") return null;
	try {
		if (window.localStorage) return window.localStorage;
	} catch {
		return null;
	}
	// 极简测试 DOM 可能只注入全局 localStorage；真实浏览器两者相同。
	try {
		return typeof localStorage === "undefined" ? null : localStorage;
	} catch {
		return null;
	}
}

/** 首课耗时展示：短中文、不依赖整段等宽字体。 */
export function formatFirstLessonDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return "不到 1 秒";
	const totalSeconds = Math.floor(ms / 1000);
	if (totalSeconds < 1) return "不到 1 秒";
	if (totalSeconds < 60) return `${totalSeconds} 秒`;
	const totalMinutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	if (totalMinutes < 60) {
		return seconds > 0 ? `${totalMinutes} 分 ${seconds} 秒` : `${totalMinutes} 分`;
	}
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
}
