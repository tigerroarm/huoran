import {
	applyLearnerMemoryConflictMarkers,
	isLearnerMemoryEntryCurrent,
	type LearnerMemory,
	type LearnerMemoryEntry,
} from "./learner-memory.ts";
import { DAY_MS, createDayKeyer, inspectChatStudyFlags, parseTimestamp, sevenLocalDayKeys, utcDayKey } from "./study-stats.ts";

export interface DashboardChatInput {
	id: string;
	title: string;
	kind?: "teach" | "practice";
	createdAt: string;
	updatedAt: string;
	messageCount: number;
	phase?: string;
	hasStudyUi?: boolean;
	hasVisual?: boolean;
	pendingQuestion?: boolean;
	pendingProblem?: boolean;
	/** 已校验过的真实学习者用户消息时间（毫秒）；旧字段名保留兼容。 */
	messageTimestamps?: readonly number[];
	/** 兼容旧调用保留；模型回合用量不是学习活动，聚合时明确忽略。 */
	turnTimestamps?: readonly string[];
}

export interface DashboardHandbookInput {
	id: string;
	createdAt: string;
	updatedAt: string;
	chapterUpdatedAts?: readonly string[];
}

export interface RecentCanvasItem {
	id: string;
	title: string;
	kind: "teach" | "practice";
	updatedAt: string;
	messageCount: number;
	phase?: string;
	hasStudyUi: boolean;
	hasVisual: boolean;
	pendingQuestion: boolean;
	pendingProblem: boolean;
}

export interface StuckPointItem {
	id: string;
	kind: "misconception" | "weakness";
	title: string;
	detail: string;
	confidence: number;
	updatedAt: string;
	sourceChatId?: string;
}

export interface RhythmDayBucket {
	/** 用户时区的自然日键 YYYY-MM-DD */
	dateKey: string;
	/** Short display label, e.g. "12/06" */
	label: string;
	count: number;
}

export interface HomeDashboardData {
	recentCanvases: RecentCanvasItem[];
	stuckPoints: StuckPointItem[];
	counts: {
		totalSessions: number;
		stuckCount: number;
		strengthCount: number;
		handbookCount: number;
		graphNodeCount: number;
		activeDaysCount: number;
	};
	rhythm: {
		windowLabel: string;
		days: RhythmDayBucket[];
		totalEvents: number;
		isRecentWindow: boolean;
	};
}

function shortDayLabel(dateKey: string): string {
	return `${dateKey.slice(5, 7)}/${dateKey.slice(8, 10)}`;
}

export function toUtcDayKey(ms: number): string {
	return utcDayKey(ms);
}

function buildWindow(dayKeys: readonly string[], dayCounts: Map<string, number>): RhythmDayBucket[] {
	return dayKeys.map((dateKey) => ({
		dateKey,
		label: shortDayLabel(dateKey),
		count: dayCounts.get(dateKey) ?? 0,
	}));
}

function isStuckEntry(entry: LearnerMemoryEntry): entry is LearnerMemoryEntry & { kind: "misconception" | "weakness" } {
	return entry.kind === "misconception" || entry.kind === "weakness";
}

function clampConfidence(value: number): number {
	if (!Number.isFinite(value)) return 0;
	return Math.max(0, Math.min(1, value));
}

export interface BuildHomeDashboardInput {
	chats: readonly DashboardChatInput[];
	memory: LearnerMemory;
	handbooks: readonly DashboardHandbookInput[];
	graphNodeCount?: number;
	now?: Date;
	/** 用户 IANA 时区；缺省取系统时区。 */
	timeZone?: string;
	/** 主代理接入的有证据答题等额外用户动作时间（毫秒），与用户消息统一去重。 */
	activityTimestamps?: readonly number[];
}

/**
 * Pure, strictly honest dashboard aggregator derived exclusively from stored
 * records and timestamps. Never fabricates study hours, streaks, or mastery.
 * 活跃天数和活动总数只统计当前近 7 个本地自然日内的真实用户动作。
 */
export function buildHomeDashboard(input: BuildHomeDashboardInput): HomeDashboardData {
	const nowMs = (input.now ?? new Date()).getTime();
	const dayKeyOf = createDayKeyer(input.timeZone);
	const todayKey = dayKeyOf(nowMs);
	const windowKeys = sevenLocalDayKeys(todayKey);
	const dayCounts = new Map<string, number>(windowKeys.map((key) => [key, 0]));
	const seenEvents = new Set<number>();

	const recordEvent = (raw: string | number | undefined) => {
		const ms = parseTimestamp(raw);
		if (ms === null || ms > nowMs + DAY_MS) return;
		const key = dayKeyOf(ms);
		if (!dayCounts.has(key)) return;
		if (seenEvents.has(ms)) return;
		seenEvents.add(ms);
		dayCounts.set(key, (dayCounts.get(key) ?? 0) + 1);
	};

	for (const chat of input.chats) {
		// 空会话没有真实动作；有消息只认已验证的用户消息时间，turnTimestamps 是模型用量不算。
		if (!Number.isFinite(chat.messageCount) || chat.messageCount <= 0) continue;
		for (const ts of chat.messageTimestamps ?? []) recordEvent(ts);
	}
	for (const ts of input.activityTimestamps ?? []) recordEvent(ts);

	const sortedChats = [...input.chats].sort(
		(a, b) => (parseTimestamp(b.updatedAt) ?? 0) - (parseTimestamp(a.updatedAt) ?? 0),
	);

	const recentCanvases: RecentCanvasItem[] = sortedChats.slice(0, 3).map((chat) => ({
		id: chat.id,
		title: chat.title,
		kind: chat.kind === "practice" ? "practice" : "teach",
		updatedAt: chat.updatedAt,
		messageCount: Math.max(0, chat.messageCount),
		phase: chat.phase,
		hasStudyUi: Boolean(chat.hasStudyUi),
		hasVisual: Boolean(chat.hasVisual || chat.hasStudyUi),
		pendingQuestion: Boolean(chat.pendingQuestion),
		pendingProblem: Boolean(chat.pendingProblem),
	}));

	const activeEntries = applyLearnerMemoryConflictMarkers(input.memory.entries)
		.filter((entry) => isLearnerMemoryEntryCurrent(entry));
	const allStuck = activeEntries.filter(isStuckEntry);
	const stuckPoints: StuckPointItem[] = [...allStuck]
		.sort((a, b) => {
			const diff = clampConfidence(b.confidence) - clampConfidence(a.confidence);
			if (Math.abs(diff) > 0.001) return diff;
			return (parseTimestamp(b.updatedAt) ?? 0) - (parseTimestamp(a.updatedAt) ?? 0);
		})
		.slice(0, 3)
		.map((entry) => ({
			id: entry.id,
			kind: entry.kind,
			title: entry.title,
			detail: entry.detail,
			confidence: clampConfidence(entry.confidence),
			updatedAt: entry.updatedAt,
			sourceChatId: entry.sourceChatId,
		}));

	const strengthCount = activeEntries.filter((e) => e.kind === "strength").length;

	const days = buildWindow(windowKeys, dayCounts);
	const totalEvents = days.reduce((sum, b) => sum + b.count, 0);

	return {
		recentCanvases,
		stuckPoints,
		counts: {
			totalSessions: input.chats.length,
			stuckCount: allStuck.length,
			strengthCount,
			handbookCount: input.handbooks.length,
			graphNodeCount: Math.max(0, input.graphNodeCount ?? 0),
			activeDaysCount: days.filter((b) => b.count > 0).length,
		},
		rhythm: {
			windowLabel: "近 7 日活跃",
			days,
			totalEvents,
			isRecentWindow: true,
		},
	};
}

/** Detect study_ui and visual tool calls from raw stored chat messages. */
export function inspectChatVisualFlags(messages: readonly unknown[]): {
	hasStudyUi: boolean;
	hasVisual: boolean;
	messageTimestamps: number[];
} {
	return inspectChatStudyFlags(messages);
}
