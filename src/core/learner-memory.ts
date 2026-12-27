/**
 * 学习记忆的共享契约。
 *
 * 这里存的是“怎样教这个人更合适”的稳定事实，不是聊天记录，也不是
 * 知识点评分。模型每轮只读到按当前问题筛选后的压缩画像；原始对话
 * 仍然留在 LearnHarness 自己的记录和知识图谱里。
 *
 * 数据分两层：
 * - 顶层 entries 只保留每个概念的“当前状态”，供页面、模型和首页读取；
 * - 条目内的 history 保存被更新或冲突替换掉的旧结论，便于审计。
 * 删除条目或清空记忆会连同 history 一起删掉，不保留隐私数据。
 */

import type { LearningStage, LearningTopic } from "./learning.ts";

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

/**
 * 记忆来源。模型工具默认写 model；学习者手动编辑/确认写 learner；
 * 答题链路后续写入 answer（答对/答错证据）。
 */
export const LEARNER_MEMORY_SOURCES = ["model", "learner", "answer"] as const;
export type LearnerMemorySource = (typeof LEARNER_MEMORY_SOURCES)[number];

export type LearnerMemoryEvidenceOutcome = "correct" | "incorrect";

export interface LearnerMemoryEvidence {
	source: LearnerMemorySource;
	/** 答题证据的结果；学习者确认/模型观察不需要。 */
	outcome?: LearnerMemoryEvidenceOutcome;
	/** 可审计的证据摘要，例如哪道题、哪个会话。 */
	detail?: string;
	at?: string;
}

export type LearnerMemoryRevisionReason = "updated" | "conflict" | "merged";

/** 旧结论或未采纳结论的审计快照；不参与当前状态、首页统计和提示词筛选。 */
export interface LearnerMemoryRevision {
	id?: string;
	kind: LearnerMemoryKind;
	conceptId?: string;
	title: string;
	detail: string;
	confidence: number;
	createdAt: string;
	updatedAt: string;
	sourceChatId?: string;
	tags?: string[];
	source?: LearnerMemorySource;
	confirmedByLearner?: boolean;
	evidence?: LearnerMemoryEvidence;
	replacedAt?: string;
	replacedBy?: string;
	reason?: LearnerMemoryRevisionReason;
}

export interface LearnerMemoryPracticeSupersession {
	/** 结构化练习知识点 id；只有按 conceptId 或唯一精确标题关联时才填写。 */
	topicId: string;
	stage: LearningStage;
	/** 最近一次练习证据时间（Unix 毫秒，与 LearningTopic.lastAt 一致）。 */
	at: number;
	reason: string;
}

export interface LearnerMemoryEntry {
	id: string;
	kind: LearnerMemoryKind;
	/** 稳定概念标识；同一概念跨天更新/冲突消解优先用它，缺省按精确规范化标题匹配。 */
	conceptId?: string;
	title: string;
	detail: string;
	/** 0–1：模型对这条记忆的把握。低于 0.35 的条目不会进入提示词。 */
	confidence: number;
	createdAt: string;
	updatedAt: string;
	sourceChatId?: string;
	tags?: string[];
	source?: LearnerMemorySource;
	/** 学习者本人明确确认（手动编辑或明确说“我会了/就是这个”）。 */
	confirmedByLearner?: boolean;
	evidence?: LearnerMemoryEvidence;
	/** 被替换掉的历史结论；仅审计用，不代表当前状态。 */
	history?: LearnerMemoryRevision[];
	/**
	 * 只读视图派生：该结论已被更新的结构化练习证据推翻。
	 * 只在服务端读取视图时计算，不写入 memory.json，也不能由 HTTP 请求指定；
	 * 旧记录仍保留在 entries 里，学生仍可查看、修改或删除。
	 */
	supersededByPractice?: LearnerMemoryPracticeSupersession;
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

const MAX_TITLE = 80;
const MAX_DETAIL = 1200;
const MAX_CONCEPT_ID = 160;
const MAX_EVIDENCE_DETAIL = 400;
const MAX_TAGS = 8;
const MAX_TAG_LENGTH = 24;
const MAX_CONTEXT_BUDGET = 8000;
export const LEARNER_MEMORY_CONTEXT_BUDGET = MAX_CONTEXT_BUDGET;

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

function isSource(value: unknown): value is LearnerMemorySource {
	return typeof value === "string" && (LEARNER_MEMORY_SOURCES as readonly string[]).includes(value);
}

function numberInRange(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value)
		? Math.min(1, Math.max(0, value))
		: fallback;
}

function validDate(value: unknown): string | undefined {
	if (typeof value !== "string" || Number.isNaN(Date.parse(value))) return undefined;
	return value;
}

/** 归一化档案字段：只保留受支持的非空文本，未知字段与空值不落盘。 */
export function normalizeLearnerProfile(raw: unknown): LearnerProfile {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const profileRaw = raw as Record<string, unknown>;
	const profile: LearnerProfile = {
		name: text(profileRaw.name, 40),
		stage: text(profileRaw.stage, 40),
		region: text(profileRaw.region, 60),
		examGoal: text(profileRaw.examGoal, 120),
	};
	return Object.fromEntries(Object.entries(profile).filter(([, value]) => value !== undefined)) as LearnerProfile;
}

function timestampMs(value: unknown): number | undefined {
	if (typeof value !== "string") return undefined;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : undefined;
}

/**
 * 服务端负责生成写入时间：严格晚于当前快照里的任意时间戳，
 * 保证同一毫秒内的连续写入也会得到不同且递增的快照值。
 */
export function nextLearnerMemoryTimestamp(
	memory: Pick<LearnerMemory, "updatedAt" | "entries">,
	nowMs = Date.now(),
): string {
	let latest = timestampMs(memory.updatedAt);
	const consider = (value: unknown) => {
		const ms = timestampMs(value);
		if (ms === undefined) return;
		if (latest === undefined || ms > latest) latest = ms;
	};
	for (const entry of memory.entries) {
		consider(entry.createdAt);
		consider(entry.updatedAt);
		for (const revision of entry.history ?? []) {
			consider(revision.createdAt);
			consider(revision.updatedAt);
			consider(revision.replacedAt);
		}
	}
	const now = Number.isFinite(nowMs) ? nowMs : Date.now();
	const next = latest === undefined ? now : Math.max(now, latest + 1);
	return new Date(next).toISOString();
}

function normalizeTags(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const tags = value
		.map((tag) => text(tag, MAX_TAG_LENGTH))
		.filter((tag): tag is string => Boolean(tag))
		.slice(0, MAX_TAGS);
	return tags.length > 0 ? tags : undefined;
}

export function normalizeMemoryConceptId(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.normalize("NFKC").trim().replace(/\s+/g, " ");
	return trimmed ? trimmed.slice(0, MAX_CONCEPT_ID) : undefined;
}

function conceptIdKey(value: string): string {
	return value.normalize("NFKC").toLowerCase();
}

/**
 * 标题回退只做精确规范化（大小写、全半角、首尾标点/空白），不做语义猜测
 * 或子串匹配，避免把“加法交换律”和“加法结合律”这类不同知识点误合并。
 */
export function normalizeMemoryTitle(value: string): string {
	return value
		.normalize("NFKC")
		.trim()
		.replace(/\s+/g, " ")
		.toLowerCase()
		.replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "");
}

function titleKey(entry: Pick<LearnerMemoryEntry, "title">): string {
	return normalizeMemoryTitle(entry.title);
}

function normalizeEvidence(raw: unknown): LearnerMemoryEvidence | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const item = raw as Record<string, unknown>;
	const outcome: LearnerMemoryEvidenceOutcome | undefined =
		item.outcome === "correct" || item.outcome === "incorrect"
			? item.outcome
			: typeof item.correct === "boolean"
				? (item.correct ? "correct" : "incorrect")
				: undefined;
	const source = isSource(item.source)
		? item.source
		: outcome
			? "answer"
			: undefined;
	if (!source) return undefined;
	const detail = text(item.detail ?? item.note, MAX_EVIDENCE_DETAIL);
	const at = validDate(item.at);
	return {
		source,
		...(outcome ? { outcome } : {}),
		...(detail ? { detail } : {}),
		...(at ? { at } : {}),
	};
}

function normalizeRevision(raw: unknown, now: string): LearnerMemoryRevision | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const item = raw as Record<string, unknown>;
	const title = text(item.title, MAX_TITLE);
	const detail = text(item.detail ?? item.body ?? item.text, MAX_DETAIL);
	if (!title || !detail) return undefined;
	const createdAt = validDate(item.createdAt) ?? now;
	const updatedAt = validDate(item.updatedAt) ?? createdAt;
	const evidence = normalizeEvidence(item.evidence);
	const source = isSource(item.source) ? item.source : undefined;
	const confirmed = item.confirmedByLearner === true || source === "learner" ? true : undefined;
	const conceptId = normalizeMemoryConceptId(item.conceptId);
	const tags = normalizeTags(item.tags);
	const replacedAt = validDate(item.replacedAt);
	const reason: LearnerMemoryRevisionReason | undefined =
		item.reason === "updated" || item.reason === "conflict" || item.reason === "merged"
			? item.reason
			: undefined;
	return {
		...(typeof item.id === "string" && item.id.trim() ? { id: item.id.trim().slice(0, 80) } : {}),
		kind: isKind(item.kind) ? item.kind : "episode",
		...(conceptId ? { conceptId } : {}),
		title,
		detail,
		confidence: numberInRange(item.confidence, 0.65),
		createdAt,
		updatedAt,
		...(typeof item.sourceChatId === "string" && item.sourceChatId.trim() ? { sourceChatId: item.sourceChatId.trim() } : {}),
		...(tags ? { tags } : {}),
		...(source ? { source } : {}),
		...(confirmed ? { confirmedByLearner: true } : {}),
		...(evidence ? { evidence } : {}),
		...(replacedAt ? { replacedAt } : {}),
		...(typeof item.replacedBy === "string" && item.replacedBy.trim() ? { replacedBy: item.replacedBy.trim().slice(0, 80) } : {}),
		...(reason ? { reason } : {}),
	};
}

function normalizeEntry(raw: unknown, now: string): LearnerMemoryEntry | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const item = raw as Record<string, unknown>;
	const title = text(item.title, MAX_TITLE);
	const detail = text(item.detail ?? item.body ?? item.text, MAX_DETAIL);
	if (!title || !detail) return undefined;
	const kind = isKind(item.kind) ? item.kind : "episode";
	const createdAt = validDate(item.createdAt) ?? now;
	const updatedAt = validDate(item.updatedAt) ?? createdAt;
	const tags = normalizeTags(item.tags);
	const conceptId = normalizeMemoryConceptId(item.conceptId);
	const evidence = normalizeEvidence(item.evidence);
	const source = (isSource(item.source) ? item.source : undefined) ?? evidence?.source ?? (item.confirmedByLearner === true ? "learner" : "model");
	const confirmed = item.confirmedByLearner === true || source === "learner" ? true : undefined;
	const history = Array.isArray(item.history)
		? item.history
			.map((revision) => normalizeRevision(revision, now))
			.filter((revision): revision is LearnerMemoryRevision => revision !== undefined)
		: [];
	return {
		id: typeof item.id === "string" && /^mem_[A-Za-z0-9_-]+$/.test(item.id)
			? item.id
			: `mem_${crypto.randomUUID().slice(0, 12)}`,
		kind,
		...(conceptId ? { conceptId } : {}),
		title,
		detail,
		confidence: numberInRange(item.confidence, 0.65),
		createdAt,
		updatedAt,
		...(typeof item.sourceChatId === "string" && item.sourceChatId.trim() ? { sourceChatId: item.sourceChatId.trim() } : {}),
		...(tags ? { tags } : {}),
		source,
		...(confirmed ? { confirmedByLearner: true } : {}),
		...(evidence ? { evidence } : {}),
		...(history.length > 0 ? { history } : {}),
	};
}

export function isStuckMemoryKind(kind: LearnerMemoryKind): boolean {
	return kind === "weakness" || kind === "misconception";
}

/** 只有学习者确认或答题证据算已验证；模型观察/自报不算。 */
export function isVerifiedMemoryEntry(
	entry: Pick<LearnerMemoryEntry, "source" | "confirmedByLearner" | "evidence">,
): boolean {
	if (entry.confirmedByLearner === true) return true;
	if (entry.source === "learner" || entry.source === "answer") return true;
	if (entry.evidence?.source === "learner" || entry.evidence?.source === "answer") return true;
	return false;
}

/** 模型自报/推断的 strength 不能当作已验证掌握。 */
export function isVerifiedMastery(
	entry: Pick<LearnerMemoryEntry, "kind" | "source" | "confirmedByLearner" | "evidence">,
): boolean {
	return entry.kind === "strength" && isVerifiedMemoryEntry(entry);
}

function practiceSupersessionFor(
	entry: LearnerMemoryEntry,
	topic: LearningTopic,
): LearnerMemoryPracticeSupersession | undefined {
	const lastAt = topic.lastAt;
	if (!lastAt || topic.attempts <= 0) return undefined;
	// 学习者在练习证据之后亲手确认/修改的内容优先，不标成被练习推翻。
	const confirmedByLearner = entry.confirmedByLearner === true || entry.source === "learner" || entry.evidence?.source === "learner";
	if (confirmedByLearner) {
		const updatedAt = Date.parse(entry.updatedAt);
		if (Number.isFinite(updatedAt) && updatedAt > lastAt) return undefined;
	}
	const superseded = entry.kind === "strength"
		? topic.stage !== "mastered"
		: isStuckMemoryKind(entry.kind)
			? topic.stage === "mastered" || topic.stage === "transfer" || topic.stage === "independent"
			: false;
	if (!superseded) return undefined;
	return {
		topicId: topic.id,
		stage: topic.stage,
		at: lastAt,
		reason: text(topic.reason, 300) ?? "结构化练习证据已更新该知识点的掌握状态。",
	};
}

/**
 * 只读视图派生：为与结构化练习冲突的当前结论加 supersededByPractice 标记，
 * 并为“标题与唯一知识点精确一致但缺 conceptId”的旧记忆补上可复用 conceptId。
 * 只按 conceptId 或精确规范化标题唯一匹配，不语义猜测、不跨课程混用。
 */
export function annotateLearnerMemory(memory: LearnerMemory, topics: readonly LearningTopic[]): LearnerMemory {
	const byConceptId = new Map<string, LearningTopic>();
	const byTitle = new Map<string, LearningTopic[]>();
	for (const topic of topics) {
		const conceptKey = conceptIdKey(topic.id);
		if (!byConceptId.has(conceptKey)) byConceptId.set(conceptKey, topic);
		const title = normalizeMemoryTitle(topic.title);
		if (!title) continue;
		const list = byTitle.get(title);
		if (list) list.push(topic);
		else byTitle.set(title, [topic]);
	}
	const entries = memory.entries.map((entry): LearnerMemoryEntry => {
		const { supersededByPractice: _ignored, ...base } = entry;
		if (topics.length === 0) return base;
		const conceptTopic = base.conceptId ? byConceptId.get(conceptIdKey(base.conceptId)) : undefined;
		const titleMatches = byTitle.get(titleKey(base));
		// 同名知识点出现在多个课程/条目时保持不确定，不能按标题猜着跨课程混合。
		const titleTopic = titleMatches?.length === 1 ? titleMatches[0] : undefined;
		const topic = conceptTopic ?? titleTopic;
		if (!topic) return base;
		const next: LearnerMemoryEntry = base.conceptId ? { ...base } : { ...base, conceptId: topic.id };
		const supersession = practiceSupersessionFor(next, topic);
		if (supersession) next.supersededByPractice = supersession;
		return next;
	});
	return { ...memory, entries };
}

function withoutPracticeMarker(entry: LearnerMemoryEntry): LearnerMemoryEntry {
	if (!entry.supersededByPractice) return entry;
	const { supersededByPractice: _ignored, ...rest } = entry;
	return rest;
}

function evidenceRank(entry: Pick<LearnerMemoryEntry, "confirmedByLearner" | "evidence" | "source">): number {
	return isVerifiedMemoryEntry(entry) ? 2 : 1;
}

function archiveMemoryRevision(
	entry: LearnerMemoryEntry,
	replacedAt: string,
	replacedBy: string | undefined,
	reason: LearnerMemoryRevisionReason,
): LearnerMemoryRevision {
	return {
		id: entry.id,
		kind: entry.kind,
		...(entry.conceptId ? { conceptId: entry.conceptId } : {}),
		title: entry.title,
		detail: entry.detail,
		confidence: entry.confidence,
		createdAt: entry.createdAt,
		updatedAt: entry.updatedAt,
		...(entry.sourceChatId ? { sourceChatId: entry.sourceChatId } : {}),
		...(entry.tags && entry.tags.length > 0 ? { tags: entry.tags } : {}),
		...(entry.source ? { source: entry.source } : {}),
		...(entry.confirmedByLearner ? { confirmedByLearner: true } : {}),
		...(entry.evidence ? { evidence: entry.evidence } : {}),
		replacedAt,
		...(replacedBy ? { replacedBy } : {}),
		reason,
	};
}

/** 供 API 编辑路径把旧状态写入 history；不包含 entry 自己的 history。 */
export function createMemoryRevision(
	entry: LearnerMemoryEntry,
	replacedAt: string,
	reason: LearnerMemoryRevisionReason = "updated",
	replacedBy?: string,
): LearnerMemoryRevision {
	return archiveMemoryRevision(entry, replacedAt, replacedBy, reason);
}

function sameIdentity(existing: LearnerMemoryEntry, incoming: LearnerMemoryEntry): boolean {
	const existingConcept = existing.conceptId ? conceptIdKey(existing.conceptId) : undefined;
	const incomingConcept = incoming.conceptId ? conceptIdKey(incoming.conceptId) : undefined;
	if (existingConcept && incomingConcept) return existingConcept === incomingConcept;
	// 只有一方有 conceptId 时，仍允许用精确规范化标题回退；不同 conceptId 永不合并。
	return titleKey(existing) === titleKey(incoming);
}

interface MergeOptions {
	eventAt: string;
	/** 归一化旧档案时，低置信旧条目也进 history，避免静默丢失。 */
	archiveIgnored?: boolean;
}

type MergeResult =
	| { action: "unchanged"; entry: LearnerMemoryEntry }
	| { action: "kept"; entry: LearnerMemoryEntry }
	| { action: "replaced"; entry: LearnerMemoryEntry };

function appendHistory(
	entry: LearnerMemoryEntry,
	revisions: LearnerMemoryRevision[],
): LearnerMemoryEntry {
	return revisions.length > 0 ? { ...entry, history: revisions } : entry;
}

function mergeSameConcept(
	existing: LearnerMemoryEntry,
	incoming: LearnerMemoryEntry,
	options: MergeOptions,
): MergeResult {
	const incomingVerified = isVerifiedMemoryEntry(incoming);
	const existingVerified = isVerifiedMemoryEntry(existing);
	const sameClaim = existing.kind === incoming.kind && existing.detail === incoming.detail;

	// 低置信模型猜测不能覆盖更可靠的当前结论。保留既有行为：直接忽略，连 history 都不写。
	if (!incomingVerified && incoming.confidence < 0.35 && existing.confidence >= 0.35) {
		if (!options.archiveIgnored) return { action: "unchanged", entry: existing };
		const revision = archiveMemoryRevision(incoming, options.eventAt, existing.id, "conflict");
		return {
			action: "kept",
			entry: appendHistory(existing, [...(existing.history ?? []), revision]),
		};
	}

	if (sameClaim) {
		const existingRank = evidenceRank(existing);
		const incomingRank = evidenceRank(incoming);
		if (incomingRank < existingRank) return { action: "unchanged", entry: existing };
		if (incomingRank === existingRank) {
			if (incoming.confidence < existing.confidence) return { action: "unchanged", entry: existing };
			if (incoming.confidence === existing.confidence) {
				if (existing.sourceChatId && !incoming.sourceChatId) return { action: "unchanged", entry: existing };
				if (
					incoming.sourceChatId === existing.sourceChatId &&
					(incoming.tags?.join("|") ?? "") === (existing.tags?.join("|") ?? "") &&
					(incoming.source ?? "") === (existing.source ?? "") &&
					Boolean(incoming.confirmedByLearner) === Boolean(existing.confirmedByLearner)
				) {
					return { action: "unchanged", entry: existing };
				}
			}
		}
		const winner: LearnerMemoryEntry = {
			...incoming,
			id: existing.id,
			createdAt: existing.createdAt,
			updatedAt: options.eventAt,
			// 同一结论的重复证据可以保留旧来源/标签，不丢已有审计线索。
			sourceChatId: incoming.sourceChatId ?? existing.sourceChatId,
			...(incoming.tags ? { tags: incoming.tags } : existing.tags ? { tags: existing.tags } : {}),
			...(existing.conceptId && !incoming.conceptId ? { conceptId: existing.conceptId } : {}),
			history: [
				...(existing.history ?? []),
				archiveMemoryRevision(existing, options.eventAt, existing.id, "updated"),
			],
		};
		return { action: "replaced", entry: winner };
	}

	const incomingStrength = incoming.kind === "strength";
	const existingStrength = existing.kind === "strength";
	const incomingStuck = isStuckMemoryKind(incoming.kind);
	const existingStuck = isStuckMemoryKind(existing.kind);

	let replace = false;
	let reason: LearnerMemoryRevisionReason = "updated";

	if (incomingStrength && existingStuck) {
		// 模型自报“会了”不能覆盖卡点；只有学习者确认或答题证据才能解除卡点。
		replace = incomingVerified;
		reason = "conflict";
	} else if (incomingStuck && existingStrength) {
		reason = "conflict";
		if (existingVerified && !incomingVerified) replace = false;
		else if (!incomingVerified && !existingVerified) replace = true;
		else replace = true;
	} else {
		const incomingRank = evidenceRank(incoming);
		const existingRank = evidenceRank(existing);
		if (incomingRank !== existingRank) {
			replace = incomingRank > existingRank;
			reason = "conflict";
		} else {
			// 同类同证据层级的新结论（按时间顺序处理）覆盖旧结论。
			replace = true;
		}
	}

	if (replace) {
		const winner: LearnerMemoryEntry = {
			...incoming,
			id: existing.id,
			createdAt: existing.createdAt,
			updatedAt: options.eventAt,
			...(incoming.conceptId || existing.conceptId ? { conceptId: incoming.conceptId ?? existing.conceptId } : {}),
			history: [
				...(existing.history ?? []),
				...(incoming.history ?? []),
				archiveMemoryRevision(existing, options.eventAt, existing.id, reason),
			],
		};
		return { action: "replaced", entry: winner };
	}

	const revision = archiveMemoryRevision(incoming, options.eventAt, existing.id, reason);
	return {
		action: "kept",
		entry: appendHistory(existing, [...(existing.history ?? []), revision]),
	};
}

function findIdentityIndex(entries: readonly LearnerMemoryEntry[], incoming: LearnerMemoryEntry): number {
	// 先找显式 conceptId 精确匹配，再按精确规范化标题回退，不靠模糊词面猜测。
	if (incoming.conceptId) {
		const key = conceptIdKey(incoming.conceptId);
		const exact = entries.findIndex((entry) => entry.conceptId && conceptIdKey(entry.conceptId) === key);
		if (exact >= 0) return exact;
		return entries.findIndex((entry) => !entry.conceptId && titleKey(entry) === titleKey(incoming));
	}
	return entries.findIndex((entry) => titleKey(entry) === titleKey(incoming));
}

function mergeIntoEntries(
	entries: readonly LearnerMemoryEntry[],
	incoming: LearnerMemoryEntry,
	options: MergeOptions,
): LearnerMemoryEntry[] {
	const index = findIdentityIndex(entries, incoming);
	if (index < 0) return [...entries, incoming];
	const existing = entries[index]!;
	const result = mergeSameConcept(existing, incoming, options);
	if (result.action === "unchanged") return [...entries];
	return entries.map((entry, i) => (i === index ? result.entry : entry));
}

function sortEntriesNewestFirst(entries: LearnerMemoryEntry[]): LearnerMemoryEntry[] {
	// Array.prototype.sort 稳定：同一时间戳保持原有相对顺序。
	return [...entries].sort((a, b) => {
		const aMs = Date.parse(a.updatedAt);
		const bMs = Date.parse(b.updatedAt);
		return (Number.isNaN(bMs) ? 0 : bMs) - (Number.isNaN(aMs) ? 0 : aMs);
	});
}

/** 读取边界：坏字段丢掉，好字段留下；旧 JSON 的冲突当前状态在读取时归并，历史留在 history。 */
export function normalizeLearnerMemory(raw: unknown): LearnerMemory {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyLearnerMemory();
	const root = raw as Record<string, unknown>;
	const now = new Date().toISOString();
	const profile = normalizeLearnerProfile(root.profile);
	const normalized = Array.isArray(root.entries)
		? root.entries
			.map((entry) => normalizeEntry(entry, now))
			.filter((entry): entry is LearnerMemoryEntry => entry !== undefined)
		: [];
	// 旧文件可能无序；按更新时间从旧到新回放，最新证据/结论成为当前状态。
	const chronological = normalized
		.map((entry, index) => ({ entry, index }))
		.sort((a, b) => {
			const diff = (Date.parse(a.entry.updatedAt) || 0) - (Date.parse(b.entry.updatedAt) || 0);
			return diff !== 0 ? diff : a.index - b.index;
		});
	let folded: LearnerMemoryEntry[] = [];
	for (const { entry } of chronological) {
		folded = mergeIntoEntries(folded, entry, {
			eventAt: entry.updatedAt,
			archiveIgnored: true,
		});
	}
	const entries = sortEntriesNewestFirst(folded);
	return {
		version: MEMORY_VERSION,
		updatedAt: validDate(root.updatedAt) ?? now,
		profile,
		entries,
	};
}

export interface UpsertMemoryEntryInput {
	kind: LearnerMemoryKind;
	title: string;
	detail: string;
	confidence: number;
	conceptId?: string;
	sourceChatId?: string;
	tags?: string[];
	source?: LearnerMemorySource;
	confirmedByLearner?: boolean;
	evidence?: LearnerMemoryEvidence;
	history?: LearnerMemoryRevision[];
	id?: string;
	createdAt?: string;
	updatedAt?: string;
}

function buildEntry(input: UpsertMemoryEntryInput, now: string): LearnerMemoryEntry {
	const evidence = normalizeEvidence(input.evidence);
	const source = (isSource(input.source) ? input.source : undefined)
		?? evidence?.source
		?? (input.confirmedByLearner === true ? "learner" : "model");
	const confirmed = input.confirmedByLearner === true || source === "learner";
	const conceptId = normalizeMemoryConceptId(input.conceptId);
	const tags = normalizeTags(input.tags);
	const history = Array.isArray(input.history)
		? input.history
			.map((revision) => normalizeRevision(revision, now))
			.filter((revision): revision is LearnerMemoryRevision => revision !== undefined)
		: [];
	return {
		id: typeof input.id === "string" && /^mem_[A-Za-z0-9_-]+$/.test(input.id)
			? input.id
			: `mem_${crypto.randomUUID().slice(0, 12)}`,
		kind: isKind(input.kind) ? input.kind : "episode",
		...(conceptId ? { conceptId } : {}),
		title: text(input.title, MAX_TITLE) ?? "",
		detail: text(input.detail, MAX_DETAIL) ?? "",
		confidence: numberInRange(input.confidence, 0.65),
		createdAt: validDate(input.createdAt) ?? now,
		updatedAt: now,
		...(typeof input.sourceChatId === "string" && input.sourceChatId.trim() ? { sourceChatId: input.sourceChatId.trim() } : {}),
		...(tags ? { tags } : {}),
		source,
		...(confirmed ? { confirmedByLearner: true } : {}),
		...(evidence ? { evidence } : {}),
		...(history.length > 0 ? { history } : {}),
	};
}

/**
 * 写入/更新一条当前记忆。同一概念（conceptId 优先，精确规范化标题回退）
 * 只保留一个当前状态；冲突失败方和被替换的旧状态进入 history。
 */
export function upsertMemoryEntry(
	memory: LearnerMemory,
	incoming: UpsertMemoryEntryInput,
	now = new Date().toISOString(),
): LearnerMemory {
	const entry = buildEntry(incoming, now);
	// 更新同一概念时保留稳定 id 与 createdAt 在 merge 内处理。
	// 写入结果始终是持久化形态，不携带服务端只读视图派生标记。
	const entries = sortEntriesNewestFirst(mergeIntoEntries(memory.entries, entry, {
		eventAt: now,
		archiveIgnored: false,
	})).map(withoutPracticeMarker);
	return {
		...memory,
		updatedAt: now,
		entries,
	};
}

export function findMemoryEntry(
	memory: LearnerMemory,
	ref: { conceptId?: string; title: string },
): LearnerMemoryEntry | undefined {
	const conceptId = normalizeMemoryConceptId(ref.conceptId);
	if (conceptId) {
		const key = conceptIdKey(conceptId);
		const exact = memory.entries.find((entry) => entry.conceptId && conceptIdKey(entry.conceptId) === key);
		if (exact) return exact;
	}
	const key = normalizeMemoryTitle(ref.title);
	return memory.entries.find((entry) => titleKey(entry) === key);
}

export function memoryCountByKind(memory: LearnerMemory, kind: LearnerMemoryKind): number {
	return memory.entries.filter((entry) => entry.kind === kind).length;
}

/** 删除单个概念（连同其 history），其余条目不静默合并或删掉。 */
export function removeLearnerMemoryEntry(
	memory: LearnerMemory,
	id: string,
	now = new Date().toISOString(),
): LearnerMemory {
	return {
		...memory,
		updatedAt: now,
		entries: memory.entries.filter((entry) => entry.id !== id).map(withoutPracticeMarker),
	};
}

// ─── 上下文选择与渲染 ─────────────────────────────────────────────────────────

const CONTEXT_KIND_PRIORITY: readonly LearnerMemoryKind[] = [
	"goal",
	"misconception",
	"weakness",
	"preference",
	"strength",
	"episode",
];

const QUERY_STOP_PHRASES = /为什么|怎么样|怎么办|怎么|如何|什么|请问|请讲|讲讲|讲一下|解释一下|解释|一下|这个|那个|可以/gu;
const CN_STOP_BIGRAMS = new Set(["为什", "什么", "怎么", "如何", "这个", "那个", "可以", "一下"]);
const EN_STOP_WORDS = new Set([
	"a", "an", "the", "is", "are", "am", "be", "to", "of", "and", "or", "in", "on", "at",
	"for", "with", "about", "how", "why", "what", "which", "who", "please", "explain", "tell", "me",
]);

/** 中英文词与中文二元组；用于按当前问题召回旧记忆，不做语义猜测。 */
export function tokenizeMemoryText(input: string): string[] {
	const cleaned = input
		.normalize("NFKC")
		.toLowerCase()
		.replace(QUERY_STOP_PHRASES, " ");
	const tokens = new Set<string>();
	for (const run of cleaned.match(/[\p{L}\p{N}]+/gu) ?? []) {
		if (/^[\u3400-\u9fff]+$/u.test(run)) {
			if (run.length === 1) {
				if (!["的", "了", "吗", "呢", "啊"].includes(run)) tokens.add(run);
				continue;
			}
			tokens.add(run);
			for (let i = 0; i < run.length - 1; i++) {
				const bigram = run.slice(i, i + 2);
				if (!CN_STOP_BIGRAMS.has(bigram)) tokens.add(bigram);
			}
		} else if (!EN_STOP_WORDS.has(run)) {
			tokens.add(run);
		}
	}
	return [...tokens];
}

function relevanceScore(entry: LearnerMemoryEntry, queryTokens: readonly string[]): number {
	if (queryTokens.length === 0) return 0;
	const conceptTokens = new Set(tokenizeMemoryText(entry.conceptId ?? ""));
	const strongTokens = new Set([
		...tokenizeMemoryText(entry.title),
		...tokenizeMemoryText((entry.tags ?? []).join(" ")),
		...conceptTokens,
	]);
	const detailTokens = new Set(tokenizeMemoryText(entry.detail));
	let score = 0;
	for (const token of queryTokens) {
		if (strongTokens.has(token)) score += 4;
		else if (detailTokens.has(token)) score += 1;
	}
	return score;
}

function kindPriority(kind: LearnerMemoryKind): number {
	return CONTEXT_KIND_PRIORITY.indexOf(kind);
}

function compareByPriority(a: LearnerMemoryEntry, b: LearnerMemoryEntry): number {
	const kindDiff = kindPriority(a.kind) - kindPriority(b.kind);
	if (kindDiff !== 0) return kindDiff;
	const evidenceDiff = evidenceRank(b) - evidenceRank(a);
	if (evidenceDiff !== 0) return evidenceDiff;
	return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
}

interface ScoredEntry {
	entry: LearnerMemoryEntry;
	score: number;
}

function selectContextEntries(memory: LearnerMemory, query: string): ScoredEntry[] {
	// 模型/讲义提示词不消费被结构化练习证据推翻的旧结论。
	const eligible = memory.entries.filter((entry) => entry.confidence >= 0.35 && !entry.supersededByPractice);
	const queryTokens = tokenizeMemoryText(query);
	if (queryTokens.length === 0) {
		const selected: ScoredEntry[] = [];
		for (const kind of CONTEXT_KIND_PRIORITY) {
			const limit = kind === "episode" ? 4 : 6;
			const entries = eligible
				.filter((entry) => entry.kind === kind)
				.sort((a, b) => compareByPriority(a, b))
				.slice(0, limit);
			for (const entry of entries) selected.push({ entry, score: 0 });
		}
		return selected;
	}
	const scored = eligible.map((entry) => ({ entry, score: relevanceScore(entry, queryTokens) }));
	const compareScored = (a: ScoredEntry, b: ScoredEntry) => {
		if (b.score !== a.score) return b.score - a.score;
		return compareByPriority(a.entry, b.entry);
	};
	const relevant = scored.filter((item) => item.score > 0).sort(compareScored);
	// 目标与讲法偏好是跨主题的稳定信息，不因切换问题丢失。
	const general = scored
		.filter((item) => item.score === 0 && (item.entry.kind === "goal" || item.entry.kind === "preference"))
		.sort(compareScored);
	if (relevant.length > 0) return [...relevant, ...general];
	// 当前问题没有命中任何记忆时，退回到高优先级/最近记忆，避免上下文空掉。
	const fallback: ScoredEntry[] = [];
	for (const kind of CONTEXT_KIND_PRIORITY) {
		const limit = kind === "episode" ? 4 : 6;
		const entries = scored
			.filter((item) => item.entry.kind === kind)
			.sort(compareScored)
			.slice(0, limit);
		for (const item of entries) fallback.push({ entry: item.entry, score: item.score });
	}
	return fallback;
}

function memorySourceLabel(entry: LearnerMemoryEntry): string {
	if (entry.confirmedByLearner || entry.source === "learner" || entry.evidence?.source === "learner") {
		return "学习者确认";
	}
	if (entry.source === "answer" || entry.evidence?.source === "answer") {
		const outcome = entry.evidence?.outcome;
		if (outcome === "correct") return "答题证据·答对";
		if (outcome === "incorrect") return "答题证据·答错";
		return "答题证据";
	}
	return "模型观察，未验证";
}

function formatContextLine(entry: LearnerMemoryEntry, course?: string): string {
	const concept = entry.conceptId ? `[概念 ${entry.conceptId}] ` : "";
	const prefix = course ? course + " · " : "";
	return `- ${concept}${prefix}${entry.title}（${memorySourceLabel(entry)}）：${entry.detail}`;
}

function truncateLine(line: string, max: number): string {
	if (max <= 0) return "";
	if (line.length <= max) return line;
	if (max === 1) return "…";
	return `${line.slice(0, max - 1)}…`;
}

/**
 * 每轮注入模型的当前状态摘要。传入当前问题时，按中英文词相关度挑选
 * 相关记忆（包括较早的旧记忆），始终受有限字符预算约束；没有传入问题
 * 时保持按类型优先级的稳定摘要。
 */
export function learnerMemoryContext(
	memory: LearnerMemory,
	query = "",
	courseForEntry?: (entry: LearnerMemoryEntry) => string | undefined,
): string {
	const activeEntries = memory.entries.filter((entry) => !entry.supersededByPractice);
	if (activeEntries.length === 0 && Object.keys(memory.profile).length === 0) return "";
	const titleLine = "# 学习记忆（只用来调整讲法，不要逐条复述给学生）";
	const profile = [
		memory.profile.name ? `称呼：${memory.profile.name}` : "",
		memory.profile.stage ? `学段：${memory.profile.stage}` : "",
		memory.profile.region ? `地区/教材：${memory.profile.region}` : "",
		memory.profile.examGoal ? `近期目标：${memory.profile.examGoal}` : "",
	].filter(Boolean).join("；");
	const profileLine = profile ? `【基本信息】${profile}` : "";
	const principles =
		"使用原则：先补记忆里明确记过的易错点，但不要因为记过某条就把学生当成已经掌握；" +
		"来源标记“学习者确认”或“答题证据”优先于“模型观察”，模型观察和模型自报不能当作已验证掌握。" +
		"更新同一知识点时复用条目里的概念标识（conceptId），即使这次换了标题也不要新建重复条目；" +
		"没有概念标识时按原题标题精确更新，不要新建近义重复条目或跨课程猜合并。" +
		"如果学生这次的说法和记忆冲突，以这次为准并调用 remember_learner 更新；旧记录保留在审计历史中，不再作为当前状态。";

	const fixedLength = [titleLine, profileLine, principles].filter(Boolean).join("\n\n").length + 100;
	let remaining = Math.max(120, MAX_CONTEXT_BUDGET - fixedLength);
	const linesByKind = new Map<LearnerMemoryKind, string[]>();
	for (const { entry } of selectContextEntries(memory, query)) {
		// 课程名只用于标明出处，不改变记忆排序，并与正文共用字符预算。
		const fullLine = formatContextLine(entry, courseForEntry?.(entry));
		if (fullLine.length + 1 > remaining) {
			if (remaining > 20) {
				const clipped = truncateLine(fullLine, remaining - 1);
				const list = linesByKind.get(entry.kind) ?? [];
				list.push(clipped);
				linesByKind.set(entry.kind, list);
				remaining = 0;
			}
			break;
		}
		const list = linesByKind.get(entry.kind) ?? [];
		list.push(fullLine);
		linesByKind.set(entry.kind, list);
		remaining -= fullLine.length + 1;
	}
	const groups = CONTEXT_KIND_PRIORITY.flatMap((kind) => {
		const lines = linesByKind.get(kind);
		if (!lines || lines.length === 0) return [];
		return [`【${MEMORY_KIND_LABEL[kind]}】\n${lines.join("\n")}`];
	});
	const text = [titleLine, profileLine, ...groups, principles].filter(Boolean).join("\n\n");
	return text.length <= MAX_CONTEXT_BUDGET ? text : text.slice(0, MAX_CONTEXT_BUDGET);
}
