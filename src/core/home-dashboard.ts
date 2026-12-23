import type { LearnerMemory, LearnerMemoryEntry } from "./learner-memory.ts";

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
	messageTimestamps?: readonly number[];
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
	/** UTC calendar date key YYYY-MM-DD */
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

const DAY_MS = 24 * 60 * 60 * 1000;

function parseTimestamp(value: string | number | undefined): number | null {
	if (typeof value === "number") {
		return Number.isFinite(value) && value > 0 ? value : null;
	}
	if (typeof value === "string" && value.trim()) {
		const ms = Date.parse(value);
		return Number.isFinite(ms) && ms > 0 ? ms : null;
	}
	return null;
}

export function toUtcDayKey(ms: number): string {
	return new Date(ms).toISOString().slice(0, 10);
}

function shortDayLabel(dateKey: string): string {
	return `${dateKey.slice(5, 7)}/${dateKey.slice(8, 10)}`;
}

function buildWindow(endDayMs: number, dayCounts: Map<string, number>): RhythmDayBucket[] {
	const endUtcMidnight = Date.UTC(
		new Date(endDayMs).getUTCFullYear(),
		new Date(endDayMs).getUTCMonth(),
		new Date(endDayMs).getUTCDate(),
	);
	const buckets: RhythmDayBucket[] = [];
	for (let offset = 6; offset >= 0; offset--) {
		const dateKey = toUtcDayKey(endUtcMidnight - offset * DAY_MS);
		buckets.push({
			dateKey,
			label: shortDayLabel(dateKey),
			count: dayCounts.get(dateKey) ?? 0,
		});
	}
	return buckets;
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
}

/**
 * Pure, strictly honest dashboard aggregator derived exclusively from stored
 * records and timestamps. Never fabricates study hours, streaks, or mastery.
 */
export function buildHomeDashboard(input: BuildHomeDashboardInput): HomeDashboardData {
	const nowMs = (input.now ?? new Date()).getTime();
	const dayCounts = new Map<string, number>();
	let latestEventMs: number | null = null;

	const recordEvent = (raw: string | number | undefined) => {
		const ms = parseTimestamp(raw);
		if (ms === null || ms > nowMs + DAY_MS) return;
		const key = toUtcDayKey(ms);
		dayCounts.set(key, (dayCounts.get(key) ?? 0) + 1);
		if (latestEventMs === null || ms > latestEventMs) latestEventMs = ms;
	};

	for (const chat of input.chats) {
		const msgTimes = chat.messageTimestamps ?? [];
		const turnTimes = chat.turnTimestamps ?? [];
		if (msgTimes.length > 0 || turnTimes.length > 0) {
			for (const ts of msgTimes) recordEvent(ts);
			for (const ts of turnTimes) recordEvent(ts);
		} else {
			recordEvent(chat.updatedAt);
		}
	}

	for (const entry of input.memory.entries) {
		recordEvent(entry.createdAt);
		if (entry.updatedAt !== entry.createdAt) {
			recordEvent(entry.updatedAt);
		}
	}

	for (const hb of input.handbooks) {
		recordEvent(hb.createdAt);
		if (hb.updatedAt !== hb.createdAt) {
			recordEvent(hb.updatedAt);
		}
		for (const chapterTs of hb.chapterUpdatedAts ?? []) {
			recordEvent(chapterTs);
		}
	}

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

	const allStuck = input.memory.entries.filter(isStuckEntry);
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

	const strengthCount = input.memory.entries.filter((e) => e.kind === "strength").length;

	const currentBuckets = buildWindow(nowMs, dayCounts);
	const currentTotal = currentBuckets.reduce((sum, b) => sum + b.count, 0);

	let days = currentBuckets;
	let totalEvents = currentTotal;
	let windowLabel = "近 7 日活跃";
	let isRecentWindow = true;

	if (currentTotal === 0 && latestEventMs !== null) {
		days = buildWindow(latestEventMs, dayCounts);
		totalEvents = days.reduce((sum, b) => sum + b.count, 0);
		windowLabel = "最近活跃 7 日";
		isRecentWindow = false;
	}

	return {
		recentCanvases,
		stuckPoints,
		counts: {
			totalSessions: input.chats.length,
			stuckCount: allStuck.length,
			strengthCount,
			handbookCount: input.handbooks.length,
			graphNodeCount: Math.max(0, input.graphNodeCount ?? 0),
			activeDaysCount: dayCounts.size,
		},
		rhythm: {
			windowLabel,
			days,
			totalEvents,
			isRecentWindow,
		},
	};
}

/** Detect study_ui and visual tool calls from raw stored chat messages. */
export function inspectChatVisualFlags(messages: readonly unknown[]): {
	hasStudyUi: boolean;
	hasVisual: boolean;
	messageTimestamps: number[];
} {
	let hasStudyUi = false;
	let hasVisual = false;
	const messageTimestamps: number[] = [];

	for (const raw of messages) {
		if (!raw || typeof raw !== "object") continue;
		const msg = raw as { role?: unknown; timestamp?: unknown; content?: unknown };
		if (typeof msg.timestamp === "number" && Number.isFinite(msg.timestamp) && msg.timestamp > 0) {
			messageTimestamps.push(msg.timestamp);
		}
		if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
		for (const part of msg.content) {
			if (!part || typeof part !== "object") continue;
			const block = part as { type?: unknown; name?: unknown };
			if (block.type === "toolCall" && typeof block.name === "string") {
				if (block.name === "study_ui") {
					hasStudyUi = true;
					hasVisual = true;
				} else if (/svg|mermaid|plot|chart|diagram|visual|graph/i.test(block.name)) {
					hasVisual = true;
				}
			}
		}
	}

	return { hasStudyUi, hasVisual, messageTimestamps };
}
