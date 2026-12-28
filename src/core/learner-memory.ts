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

import { glossaryOffset, queryGlossary } from "./course-terms.ts";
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

/** 同一知识概念的三种互斥当前状态。 */
export type KnowledgeMemoryKind = "strength" | "weakness" | "misconception";

export function isKnowledgeStateKind(kind: LearnerMemoryKind): kind is KnowledgeMemoryKind {
	return kind === "strength" || kind === "weakness" || kind === "misconception";
}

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

export type LearnerMemoryConflictReason = "ambiguous_candidates" | "conflicting_current_states";

/** 只读视图派生：同一概念存在歧义候选或多条互斥当前状态，暂不作为当前记忆。 */
export interface LearnerMemoryConflict {
	reason: LearnerMemoryConflictReason;
	relatedIds: string[];
}

export interface LearnerMemoryEntry {
	id: string;
	kind: LearnerMemoryKind;
	/** 稳定概念标识；同一概念跨天更新/冲突消解优先用它，缺省按保守核心标题匹配。 */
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
	/**
	 * 只读视图派生：保守身份匹配出现多个候选或同身份存在互斥当前状态时，
	 * 暂不把该条目当作当前记忆/待攻克；同样不落盘、不接受 HTTP 指定。
	 */
	pendingConflict?: LearnerMemoryConflict;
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
	return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** 只规范化全角 ASCII 与句末标点。NFKC 会把数学上标和下标折成普通数字。 */
export function normalizeMemoryTitle(value: string): string {
	return value.normalize("NFC")
		.replace(/[！-～]/g, character => String.fromCharCode(character.charCodeAt(0) - 0xfee0))
		.trim().replace(/\s+/g, " ").toLowerCase()
		.replace(/[。!?,，、;；：:]+$/u, "").trim();
}

/**
 * 兼容老档案里没有编号的两类标题。只接受明确标点分开的状态，或恰好有两个
 * 完整比较对象的表述。不要剥离学科名中的“独立”“混淆”等词，不猜近义词。
 */
function knowledgeCoreKey(title: string): string {
	let normalized = normalizeMemoryTitle(title);
	const colon = normalized.indexOf(":");
	if (colon > 0 && ["薄弱点", "已掌握", "已经掌握", "容易出错", "误解"].includes(normalized.slice(0, colon).trim())) {
		normalized = normalized.slice(colon + 1).trim() || normalized;
	}
	const verb = ["混淆", "分不清", "能够独立区分", "能独立区分", "能够区分", "能区分", "区分"].find(prefix => normalized.startsWith(prefix));
	if (!verb) return normalized;
	const parts = normalized.slice(verb.length).split(/[和与]/u).map(part => part.trim());
	if (parts.length !== 2 || parts.some(part => !part || /[，,。;:、]/u.test(part))) return normalized;
	return parts.join("与");
}

type MemoryRef = Pick<LearnerMemoryEntry, "kind" | "title" | "conceptId">;

function memoryTitleKey(entry: MemoryRef): string {
	const knowledge = isKnowledgeStateKind(entry.kind);
	const title = knowledge ? knowledgeCoreKey(entry.title) : normalizeMemoryTitle(entry.title);
	return (knowledge ? "knowledge" : entry.kind) + ":" + (title || entry.title);
}

function memoryConceptKey(entry: MemoryRef): string | undefined {
	if (!entry.conceptId) return undefined;
	return (isKnowledgeStateKind(entry.kind) ? "knowledge" : entry.kind) + ":" + conceptIdKey(entry.conceptId);
}

/** 读档时按已有身份分组。改名、删除另一门同名课程都不能替旧记录确定归属。 */
function storedIdentity(entry: MemoryRef): string {
	const concept = memoryConceptKey(entry);
	return concept ? "concept:" + concept : "title:" + memoryTitleKey(entry);
}

/** 主动更新时，只有一方缺少编号且标题候选唯一才允许兼容旧记录。 */
function entryIndex(entries: readonly LearnerMemoryEntry[], target: MemoryRef): number {
	const identity = storedIdentity(target);
	const exact = entries.findIndex(entry => storedIdentity(entry) === identity);
	if (exact >= 0) return exact;
	const title = memoryTitleKey(target);
	let index = -1;
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i]!;
		if (memoryTitleKey(entry) !== title) continue;
		if (index >= 0 || (target.conceptId && entry.conceptId)) return -1;
		index = i;
	}
	return index;
}

export function isLearnerMemoryEntryCurrent(
	entry: Pick<LearnerMemoryEntry, "supersededByPractice" | "pendingConflict">,
): boolean {
	return !entry.supersededByPractice && !entry.pendingConflict;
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

/** 课程证据和冲突说明仅供当前读取使用。明确编号优先，不能借用其他同名课的成绩。 */
export function annotateLearnerMemory(memory: LearnerMemory, topics: readonly LearningTopic[]): LearnerMemory {
	const byId = new Map<string, LearningTopic>();
	const byTitle = new Map<string, LearningTopic | null>();
	for (const topic of topics) {
		byId.set(conceptIdKey(topic.id), topic);
		const title = normalizeMemoryTitle(topic.title);
		if (title) byTitle.set(title, byTitle.has(title) ? null : topic);
	}
	const entries = applyLearnerMemoryConflictMarkers(memory.entries.map(withoutViewMarkers)).map((entry) => {
		if (entry.pendingConflict || !isKnowledgeStateKind(entry.kind)) return entry;
		const topic = entry.conceptId ? byId.get(conceptIdKey(entry.conceptId)) : byTitle.get(normalizeMemoryTitle(entry.title));
		if (!topic) return entry;
		const supersession = practiceSupersessionFor(entry, topic);
		return {
			...entry,
			conceptId: entry.conceptId ?? topic.id,
			...(supersession ? { supersededByPractice: supersession } : {}),
		};
	});
	return { ...memory, entries };
}

/** 只隔离未明确归属的记录。同名但不同编号的两门课程仍有各自独立的当前结论。 */
export function applyLearnerMemoryConflictMarkers(entries: readonly LearnerMemoryEntry[]): LearnerMemoryEntry[] {
	const byTitle = new Map<string, string[]>();
	const byId = new Map<string, string[]>();
	const add = (map: Map<string, string[]>, key: string, id: string) => {
		const ids = map.get(key);
		if (!ids) map.set(key, [id]);
		else if (ids.length < 9) ids.push(id);
	};
	for (const entry of entries) {
		if (!isKnowledgeStateKind(entry.kind) || entry.supersededByPractice) continue;
		add(byTitle, memoryTitleKey(entry), entry.id);
		const concept = memoryConceptKey(entry);
		if (concept) add(byId, concept, entry.id);
	}
	return entries.map(entry => {
		if (!isKnowledgeStateKind(entry.kind) || !isLearnerMemoryEntryCurrent(entry)) return entry;
		const concept = memoryConceptKey(entry);
		const group = concept ? byId.get(concept) : byTitle.get(memoryTitleKey(entry));
		if (!group || group.length <= 1) return entry;
		// 长期档案可能有很多同名记录，界面只需要一小组可核对的对象。
		return { ...entry, pendingConflict: {
			reason: concept ? "conflicting_current_states" : "ambiguous_candidates",
			relatedIds: group.filter(id => id !== entry.id).slice(0, 8),
		} };
	});
}

function withoutViewMarkers(entry: LearnerMemoryEntry): LearnerMemoryEntry {
	if (!entry.supersededByPractice && !entry.pendingConflict) return entry;
	const { supersededByPractice: _practice, pendingConflict: _conflict, ...rest } = entry;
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

interface MergeOptions {
	eventAt: string;
	/** 归一化旧档案时，低置信旧条目也进 history，避免静默丢失。 */
	archiveIgnored?: boolean;
	/** 旧 JSON 归一化合并时，同层替换的审计原因记为 merged。 */
	legacyFold?: boolean;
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

function withResolvedConceptId(entry: LearnerMemoryEntry, conceptId: string | undefined): LearnerMemoryEntry {
	if (!conceptId || entry.conceptId) return entry;
	return { ...entry, conceptId };
}

function mergeSameConcept(
	existing: LearnerMemoryEntry,
	incoming: LearnerMemoryEntry,
	options: MergeOptions,
): MergeResult {
	const incomingVerified = isVerifiedMemoryEntry(incoming);
	const existingVerified = isVerifiedMemoryEntry(existing);
	const sameClaim = existing.kind === incoming.kind && existing.detail === incoming.detail && existing.title === incoming.title;
	const defaultReason: LearnerMemoryRevisionReason = options.legacyFold ? "merged" : "updated";

	// 低置信模型猜测不能覆盖更可靠的当前结论。保留既有行为：直接忽略，连 history 都不写。
	if (!incomingVerified && incoming.confidence < 0.35 && existing.confidence >= 0.35) {
		if (!options.archiveIgnored) return { action: "unchanged", entry: existing };
		const conceptId = existing.conceptId ?? incoming.conceptId;
		const current = withResolvedConceptId(existing, conceptId);
		const revision = archiveMemoryRevision(withResolvedConceptId(incoming, conceptId), options.eventAt, existing.id, "conflict");
		return {
			action: "kept",
			entry: appendHistory(current, [...(current.history ?? []), revision]),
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
		const conceptId = existing.conceptId ?? incoming.conceptId;
		const winner: LearnerMemoryEntry = {
			...incoming,
			id: existing.id,
			createdAt: existing.createdAt,
			updatedAt: options.eventAt,
			// 同一结论的重复证据可以保留旧来源/标签，不丢已有审计线索。
			sourceChatId: incoming.sourceChatId ?? existing.sourceChatId,
			...(incoming.tags ? { tags: incoming.tags } : existing.tags ? { tags: existing.tags } : {}),
			...(conceptId ? { conceptId } : {}),
			history: [
				...(existing.history ?? []),
				...(incoming.history ?? []),
				archiveMemoryRevision(withResolvedConceptId(existing, conceptId), options.eventAt, existing.id, defaultReason),
			],
		};
		return { action: "replaced", entry: winner };
	}

	const incomingStrength = incoming.kind === "strength";
	const existingStrength = existing.kind === "strength";
	const incomingStuck = isStuckMemoryKind(incoming.kind);
	const existingStuck = isStuckMemoryKind(existing.kind);

	let replace = false;
	let reason: LearnerMemoryRevisionReason = defaultReason;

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

	const conceptId = existing.conceptId ?? incoming.conceptId;
	if (replace) {
		const winner: LearnerMemoryEntry = {
			...incoming,
			id: existing.id,
			createdAt: existing.createdAt,
			updatedAt: options.eventAt,
			...(conceptId ? { conceptId } : {}),
			history: [
				...(existing.history ?? []),
				...(incoming.history ?? []),
				archiveMemoryRevision(withResolvedConceptId(existing, conceptId), options.eventAt, existing.id, reason),
			],
		};
		return { action: "replaced", entry: winner };
	}

	const current = withResolvedConceptId(existing, conceptId);
	const revision = archiveMemoryRevision(withResolvedConceptId(incoming, conceptId), options.eventAt, existing.id, reason);
	return {
		action: "kept",
		entry: appendHistory(current, [...(current.history ?? []), revision]),
	};
}

function mergeIntoEntries(
	entries: readonly LearnerMemoryEntry[],
	incoming: LearnerMemoryEntry,
	options: MergeOptions,
): LearnerMemoryEntry[] {
	const next = [...entries];
	const index = entryIndex(entries, incoming);
	if (index < 0) next.push(incoming);
	else next[index] = mergeSameConcept(next[index]!, incoming, options).entry;
	return next;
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
	const folded = new Map<string, LearnerMemoryEntry>();
	for (const { entry } of chronological) {
		const key = storedIdentity(entry);
		const existing = folded.get(key);
		const merged = existing ? mergeSameConcept(existing, entry, {
			eventAt: entry.updatedAt,
			archiveIgnored: true,
			legacyFold: true,
		}).entry : entry;
		folded.set(key, withResolvedConceptId(merged, entry.conceptId));
	}
	const entries = sortEntriesNewestFirst([...folded.values()]);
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
	})).map(withoutViewMarkers);
	return {
		...memory,
		updatedAt: now,
		entries,
	};
}

export function findMemoryEntry(
	memory: LearnerMemory,
	ref: { conceptId?: string; title: string; kind?: LearnerMemoryKind },
): LearnerMemoryEntry | undefined {
	const conceptId = normalizeMemoryConceptId(ref.conceptId);
	const kind = ref.kind;
	if (kind) {
		const target = { kind, title: text(ref.title, MAX_TITLE) ?? "", conceptId };
		return memory.entries[entryIndex(memory.entries, target)];
	}
	const matches = memory.entries.filter(entry => conceptId
		? entry.conceptId && conceptIdKey(entry.conceptId) === conceptIdKey(conceptId)
		: normalizeMemoryTitle(entry.title) === normalizeMemoryTitle(ref.title));
	return matches.length === 1 ? matches[0] : undefined;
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
		entries: memory.entries.filter((entry) => entry.id !== id).map(withoutViewMarkers),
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
const CN_STOP_BIGRAMS = new Set(["为什", "什么", "怎么", "如何", "这个", "那个", "可以", "一下", "需要"]);
const EN_STOP_WORDS = new Set([
	"a", "an", "the", "is", "are", "am", "be", "to", "of", "and", "or", "in", "on", "at",
	"for", "with", "about", "how", "why", "what", "which", "who", "please", "explain", "tell", "me",
]);

/** 中英文词与中文二元组；用于按当前问题召回旧记忆，不做语义猜测。 */
export function tokenizeMemoryText(input: string): string[] {
	const cleaned = normalizeMemoryTitle(input).replace(QUERY_STOP_PHRASES, " ");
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

function relevanceScore(entry: LearnerMemoryEntry, queryTokens: readonly string[], concepts: readonly string[]): number {
	if (queryTokens.length === 0) return 0;
	// 未挂到课程的老笔记也只按完整术语召回，不能因“法则”或“速度”两个字混入相邻概念。
	if (concepts.length) {
		const heading = normalizeMemoryTitle([entry.title, ...(entry.tags ?? [])].join(" ")).replaceAll("’", "'");
		const detail = normalizeMemoryTitle(entry.detail).replaceAll("’", "'");
		let score = 0;
		for (const term of concepts) {
			if (glossaryOffset(heading, term) >= 0) score += 4;
			else if (glossaryOffset(detail, term) >= 0) score++;
		}
		return score;
	}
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

function selectContextEntries(memory: LearnerMemory, query: string,
	courseForEntry?: (entry: LearnerMemoryEntry) => string | undefined): ScoredEntry[] {
	// 模型/讲义提示词不消费被结构化练习证据推翻的旧结论。
	const eligible = memory.entries.filter((entry) => entry.confidence >= 0.35 && isLearnerMemoryEntryCurrent(entry));
	const tokens = tokenizeMemoryText(query);
	// 单独问一个字时仍能召回；有完整词时，不因共用“项”等一个字就引入其他公式的记忆。
	const words = tokens.filter(token => token.length > 1);
	const queryTokens = words.length ? words : tokens;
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
	// 课程记录已按本轮命中的知识点编号筛选，旧笔记措辞不同也应和该知识点一起出现。
	const concepts = [...new Set(queryGlossary(query).flatMap(pair => [pair.key, pair.target]))];
	const scored = eligible.map(entry => ({
		entry,
		score: relevanceScore(entry, queryTokens, concepts) + (courseForEntry?.(entry) ? 4 : 0),
	}));
	const compareScored = (a: ScoredEntry, b: ScoredEntry) => {
		if (b.score !== a.score) return b.score - a.score;
		return compareByPriority(a.entry, b.entry);
	};
	const relevant = scored.filter((item) => item.score > 0).sort(compareScored);
	// 目标与讲法偏好是跨主题的稳定信息，不因切换问题丢失。
	const general = scored
		.filter((item) => item.score === 0 && (item.entry.kind === "goal" || item.entry.kind === "preference"))
		.sort(compareScored);
	return [...relevant, ...general];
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
	const entries = applyLearnerMemoryConflictMarkers(memory.entries);
	const activeEntries = entries.filter((entry) => isLearnerMemoryEntryCurrent(entry));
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
		"strength、weakness、misconception 是同一知识概念的互斥当前状态。不要因为同名就混用不同课程中的知识点。" +
		"更新同一知识点时复用条目里的概念标识（conceptId），即使这次换了标题也不要新建重复条目；" +
		"没有概念标识时沿用原题标题，不要新建近义重复条目或跨课程猜合并。" +
		"如果学生这次的说法和记忆冲突，以这次为准并调用 remember_learner 更新；旧记录保留在审计历史中，不再作为当前状态。";

	const fixedLength = [titleLine, profileLine, principles].filter(Boolean).join("\n\n").length + 100;
	let remaining = Math.max(120, MAX_CONTEXT_BUDGET - fixedLength);
	const linesByKind = new Map<LearnerMemoryKind, string[]>();
	for (const { entry } of selectContextEntries({ ...memory, entries }, query, courseForEntry)) {
		// 课程名与正文共用字符预算。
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
