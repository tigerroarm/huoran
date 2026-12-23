/**
 * 学习记忆的共享契约。
 *
 * 这里存的是“怎样教这个人更合适”的稳定事实，不是聊天记录，也不是
 * 知识点评分。模型每轮只读到这份压缩后的画像；原始对话仍然留在
 * LearnHarness 自己的记录和知识图谱里。
 */

export const MEMORY_VERSION = 1 as const;

export type LearnerMemoryKind =
	| "goal"
	| "preference"
	| "strength"
	| "weakness"
	| "misconception"
	| "episode";

export const LEARNER_MEMORY_KINDS: readonly LearnerMemoryKind[] = [
	"goal",
	"preference",
	"strength",
	"weakness",
	"misconception",
	"episode",
];

export interface LearnerMemoryEntry {
	id: string;
	kind: LearnerMemoryKind;
	title: string;
	detail: string;
	/** 0–1：模型对这条记忆的把握。低于 0.35 的条目不会进入提示词。 */
	confidence: number;
	createdAt: string;
	updatedAt: string;
	sourceChatId?: string;
	tags?: string[];
}

export interface LearnerProfile {
	/** 学生愿意提供的称呼；留空时用“你”。 */
	name?: string;
	/** 高中、大学、考研等。 */
	stage?: string;
	/** 地区或教材版本，例如“人教版”“上海高考”。 */
	region?: string;
	/** 近期的考试或学习目标。 */
	examGoal?: string;
}

export interface LearnerMemory {
	version: typeof MEMORY_VERSION;
	updatedAt: string;
	profile: LearnerProfile;
	entries: LearnerMemoryEntry[];
}

export const MEMORY_KIND_LABEL: Record<LearnerMemoryKind, string> = {
	goal: "目标",
	preference: "讲法偏好",
	strength: "已经会了",
	weakness: "薄弱点",
	misconception: "易错点",
	episode: "最近学过",
};

const MAX_ENTRIES = 120;
const MAX_TITLE = 80;
const MAX_DETAIL = 1200;

export function emptyLearnerMemory(now = new Date().toISOString()): LearnerMemory {
	return { version: MEMORY_VERSION, updatedAt: now, profile: {}, entries: [] };
}

function text(value: unknown, max: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.replace(/\s+/g, " ").trim();
	return trimmed ? trimmed.slice(0, max) : undefined;
}

function isKind(value: unknown): value is LearnerMemoryKind {
	return typeof value === "string" && (LEARNER_MEMORY_KINDS as readonly string[]).includes(value);
}

function numberInRange(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value)
		? Math.min(1, Math.max(0, value))
		: fallback;
}

function normalizeEntry(raw: unknown): LearnerMemoryEntry | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const item = raw as Record<string, unknown>;
	const title = text(item.title, MAX_TITLE);
	const detail = text(item.detail ?? item.body ?? item.text, MAX_DETAIL);
	if (!title || !detail) return undefined;
	const now = new Date().toISOString();
	const kind = isKind(item.kind) ? item.kind : "episode";
	const createdAt = typeof item.createdAt === "string" && !Number.isNaN(Date.parse(item.createdAt))
		? item.createdAt : now;
	const updatedAt = typeof item.updatedAt === "string" && !Number.isNaN(Date.parse(item.updatedAt))
		? item.updatedAt : createdAt;
	const tags = Array.isArray(item.tags)
		? item.tags.map((tag) => text(tag, 24)).filter((tag): tag is string => Boolean(tag)).slice(0, 8)
		: undefined;
	return {
		id: typeof item.id === "string" && /^mem_[A-Za-z0-9_-]+$/.test(item.id) ? item.id : `mem_${crypto.randomUUID().slice(0, 12)}`,
		kind,
		title,
		detail,
		confidence: numberInRange(item.confidence, 0.65),
		createdAt,
		updatedAt,
		sourceChatId: typeof item.sourceChatId === "string" ? item.sourceChatId : undefined,
		...(tags && tags.length > 0 ? { tags } : {}),
	};
}

/** 读取边界：坏字段丢掉，好字段留下；绝不因一条坏记录丢掉整个档案。 */
export function normalizeLearnerMemory(raw: unknown): LearnerMemory {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyLearnerMemory();
	const root = raw as Record<string, unknown>;
	const profileRaw = root.profile && typeof root.profile === "object" && !Array.isArray(root.profile)
		? root.profile as Record<string, unknown> : {};
	const profile: LearnerProfile = {
		name: text(profileRaw.name, 40),
		stage: text(profileRaw.stage, 40),
		region: text(profileRaw.region, 60),
		examGoal: text(profileRaw.examGoal, 120),
	};
	const entries = Array.isArray(root.entries)
		? root.entries.map(normalizeEntry).filter((entry): entry is LearnerMemoryEntry => entry !== undefined).slice(-MAX_ENTRIES)
		: [];
	return {
		version: MEMORY_VERSION,
		updatedAt: typeof root.updatedAt === "string" && !Number.isNaN(Date.parse(root.updatedAt))
			? root.updatedAt : new Date().toISOString(),
		profile: Object.fromEntries(Object.entries(profile).filter(([, value]) => value !== undefined)) as LearnerProfile,
		entries,
	};
}

function fingerprint(entry: Pick<LearnerMemoryEntry, "kind" | "title">): string {
	return `${entry.kind}:${entry.title.toLowerCase().replace(/[\s，。！？、,.!?：:；;]/g, "")}`;
}

/** 同类同题的条目合并，保留更新时间；相似标题不做猜测式合并。 */
export function upsertMemoryEntry(
	memory: LearnerMemory,
	incoming: Omit<LearnerMemoryEntry, "id" | "createdAt" | "updatedAt"> & Partial<Pick<LearnerMemoryEntry, "id" | "createdAt" | "updatedAt">>,
	now = new Date().toISOString(),
): LearnerMemory {
	const entry: LearnerMemoryEntry = {
		...incoming,
		id: incoming.id ?? `mem_${crypto.randomUUID().slice(0, 12)}`,
		createdAt: incoming.createdAt ?? now,
		updatedAt: now,
		title: incoming.title.slice(0, MAX_TITLE),
		detail: incoming.detail.slice(0, MAX_DETAIL),
		confidence: Math.min(1, Math.max(0, incoming.confidence)),
	};
	const key = fingerprint(entry);
	const existingIndex = memory.entries.findIndex((item) => fingerprint(item) === key);
	const entries = existingIndex >= 0
		? memory.entries.map((item, index) => {
			if (index !== existingIndex) return item;
			const sameDetail = item.detail === entry.detail;
			// An unconfirmed suggestion is not evidence against a confirmed memory.
			// Keep the original claim, confidence, timestamp and source together.
			if (entry.confidence < 0.35 && item.confidence >= 0.35) return item;
			// Identical claims can retain their strongest evidence (including its source).
			if (sameDetail && (entry.confidence < item.confidence || (entry.confidence === item.confidence && item.sourceChatId && !entry.sourceChatId))) return item;
			// A changed claim must not inherit the old claim's confidence or provenance.
			return { ...item, detail: entry.detail, confidence: entry.confidence, updatedAt: now, tags: entry.tags ?? (sameDetail ? item.tags : undefined), sourceChatId: entry.sourceChatId };
		})
		: [...memory.entries, entry];
	return {
		...memory,
		updatedAt: now,
		entries: entries
			.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
			.slice(0, MAX_ENTRIES),
	};
}

export function memoryCountByKind(memory: LearnerMemory, kind: LearnerMemoryKind): number {
	return memory.entries.filter((entry) => entry.kind === kind).length;
}

/**
 * 每轮注入模型的画像。按优先级取：当前目标、纠正过的误解、薄弱点、
 * 讲法偏好，再补最近的经历。控制总长度，避免把上下文挤满。
 */
export function learnerMemoryContext(memory: LearnerMemory): string {
	if (memory.entries.length === 0 && Object.keys(memory.profile).length === 0) return "";
	const priority: LearnerMemoryKind[] = ["goal", "misconception", "weakness", "preference", "strength", "episode"];
	const groups = priority.flatMap((kind) => {
		const entries = memory.entries
			.filter((entry) => entry.kind === kind && entry.confidence >= 0.35)
			.slice(0, kind === "episode" ? 4 : 6);
		if (entries.length === 0) return [];
		return [`【${MEMORY_KIND_LABEL[kind]}】\n${entries.map((entry) => `- ${entry.title}：${entry.detail}`).join("\n")}`];
	});
	const profile = [
		memory.profile.name ? `称呼：${memory.profile.name}` : "",
		memory.profile.stage ? `学段：${memory.profile.stage}` : "",
		memory.profile.region ? `地区/教材：${memory.profile.region}` : "",
		memory.profile.examGoal ? `近期目标：${memory.profile.examGoal}` : "",
	].filter(Boolean).join("；");
	return [
		"# 学习记忆（只用来调整讲法，不要逐条复述给学生）",
		profile ? `【基本信息】${profile}` : "",
		...groups,
		"使用原则：先补记忆里明确记过的易错点；不要因为记过某条就把学生当成已经掌握；如果学生这次的说法和记忆冲突，以这次为准，并调用 remember_learner 更新。",
	].filter(Boolean).join("\n\n").slice(0, 8000);
}
