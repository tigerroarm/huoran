import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import {
	annotateLearnerMemory,
	emptyLearnerMemory,
	findMemoryEntry,
	learnerMemoryContext,
	normalizeLearnerMemory,
	removeLearnerMemoryEntry,
	upsertMemoryEntry,
	type LearnerMemory,
	type LearnerMemoryEntry,
	type LearnerMemoryEvidence,
	type LearnerMemoryKind,
	type LearnerMemorySource,
	type LearnerProfile,
} from "../core/learner-memory.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { learningOverview, evidencePrompt } from "./learning-service.ts";
import type { LearningTopic } from "../core/learning.ts";

const DIR = path.join(PATHS.data, "huoran");
const MEMORY_FILE = path.join(DIR, "memory.json");

function ensureDir(): void {
	fs.mkdirSync(DIR, { recursive: true });
}

export interface ReadLearnerMemoryOptions {
	/** 复用调用方已读取的结构化知识点，避免重复打开学习证据库。 */
	topics?: readonly LearningTopic[];
	/** 返回持久化原样（不含视图派生字段），只供写入路径使用。 */
	raw?: boolean;
	/**
	 * 默认保留被练习证据推翻的旧记录并附 supersededByPractice 标记，供页面/接口只读查看；
	 * 传 false 时只返回当前有效记录（讲义生成、模型等消费者使用）。
	 */
	includeSuperseded?: boolean;
}

function readStoredLearnerMemory(): LearnerMemory {
	try {
		return normalizeLearnerMemory(JSON.parse(fs.readFileSync(MEMORY_FILE, "utf-8")));
	} catch {
		return emptyLearnerMemory();
	}
}

/** 给任意记忆快照附加服务端派生视图（标记 + 基于结构化知识点的 conceptId 补全）。 */
export function viewLearnerMemory(
	memory: LearnerMemory,
	topics: readonly LearningTopic[] = learningOverview().topics,
): LearnerMemory {
	return annotateLearnerMemory(memory, topics);
}

/**
 * 默认返回可直接给只读页面/接口使用的视图：保留全部条目，被练习证据推翻的旧记录带
 * supersededByPractice 标记（只在服务端派生，不落盘）。写入路径按需传 raw: true。
 */
export function readLearnerMemory(options: ReadLearnerMemoryOptions = {}): LearnerMemory {
	const stored = readStoredLearnerMemory();
	if (options.raw) return stored;
	const view = viewLearnerMemory(stored, options.topics ?? learningOverview().topics);
	if (options.includeSuperseded === false) {
		return { ...view, entries: view.entries.filter((entry) => !entry.supersededByPractice) };
	}
	return view;
}

export function writeLearnerMemory(memory: LearnerMemory): LearnerMemory {
	ensureDir();
	// normalizeLearnerMemory 只接受持久化字段，天然丢弃 HTTP/视图传入的 supersededByPractice。
	const normalized = normalizeLearnerMemory(memory);
	writeFileAtomicSync(MEMORY_FILE, JSON.stringify(normalized, null, "\t"), { allowInPlaceFallback: true });
	return normalized;
}

export function rememberLearnerFact(input: {
	kind: LearnerMemoryKind;
	title: string;
	detail: string;
	conceptId?: string;
	confidence?: number;
	sourceChatId?: string;
	tags?: string[];
	/** 缺省为 model；答题证据链路可传 answer，学习者手动写入传 learner。 */
	source?: LearnerMemorySource;
	confirmedByLearner?: boolean;
	evidence?: LearnerMemoryEvidence;
}): LearnerMemoryEntry {
	// 读取视图会为“标题精确匹配结构化知识点”的旧记忆补上 conceptId，
	// 模型复用该 conceptId 更新（即使换了标题）时才能归并到同一条记录。
	const current = readLearnerMemory();
	const next = upsertMemoryEntry(current, {
		kind: input.kind,
		conceptId: input.conceptId,
		title: input.title,
		detail: input.detail,
		confidence: input.confidence ?? 0.7,
		sourceChatId: input.sourceChatId,
		tags: input.tags,
		source: input.source,
		confirmedByLearner: input.confirmedByLearner,
		evidence: input.evidence,
	});
	const view = viewLearnerMemory(writeLearnerMemory(next));
	return findMemoryEntry(view, { conceptId: input.conceptId, title: input.title }) ?? view.entries[0]!;
}

export function updateMemoryProfile(profile: LearnerProfile): LearnerMemory {
	const memory = readLearnerMemory({ raw: true });
	const saved = writeLearnerMemory({ ...memory, profile: { ...memory.profile, ...profile }, updatedAt: new Date().toISOString() });
	return viewLearnerMemory(saved);
}

export function deleteLearnerMemoryEntry(id: string): LearnerMemory {
	const memory = readLearnerMemory({ raw: true });
	const saved = writeLearnerMemory(removeLearnerMemoryEntry(memory, id));
	return viewLearnerMemory(saved);
}

/** 清空全部记忆（含 history 与画像），不保留可恢复副本。 */
export function clearLearnerMemory(): LearnerMemory {
	return viewLearnerMemory(writeLearnerMemory(emptyLearnerMemory()));
}

/** 从当前对话的消息里取最后一条学习者文本，用作记忆召回的当前问题。 */
export function latestLearnerQuestion(messages: readonly unknown[]): string {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i] as { role?: unknown; content?: unknown } | null;
		if (!message || message.role !== "user") continue;
		const content = message.content;
		if (typeof content === "string") {
			const trimmed = content.trim();
			if (trimmed) return trimmed.slice(0, 2000);
			continue;
		}
		if (!Array.isArray(content)) continue;
		const parts: string[] = [];
		for (const block of content) {
			if (!block || typeof block !== "object") continue;
			const item = block as { type?: unknown; text?: unknown };
			if (item.type === "text" && typeof item.text === "string" && item.text.trim()) {
				parts.push(item.text.trim());
			}
		}
		const joined = parts.join("\n").trim();
		if (joined) return joined.slice(0, 2000);
	}
	return "";
}

/** 先对全部历史证据消解矛盾和同名歧义，再从主动教学中隐藏归档课程的提醒。 */
export function activeLearningContext() {
	const { topics, archivedCourses, times } = learningOverview();
	const memory = reconcileLearningEvidence(readStoredLearnerMemory(), topics);
	if (!archivedCourses.size) return { memory, topics, times };
	const archivedTopics = new Set(topics.filter(topic => archivedCourses.has(topic.courseId))
		.map(topic => topic.id.normalize("NFKC").toLowerCase()));
	const entries = memory.entries.filter(entry => !entry.conceptId || !archivedTopics.has(entry.conceptId.toLowerCase()));
	return { memory: { ...memory, entries }, topics: topics.filter(topic => !archivedCourses.has(topic.courseId)), times };
}

/** 对话系统提示里的记忆片段；带当前问题时按相关度筛选，没有内容时返回空串。 */
export function learningMemoryPrompt(query = ""): string {
	const { topics, memory } = activeLearningContext();
	return [learnerMemoryContext(memory, query), evidencePrompt(query, topics)].filter(Boolean).join("\n\n");
}

/**
 * 消费侧视图：过滤掉已被结构化练习证据推翻的条目（不同课程中标题相同且未标明归属时
 * 保持不确定，不跨课程混合；学习者晚于练习的确认受保护）。只读页面需要看到带标记的
 * 旧记录时请用 readLearnerMemory()/viewLearnerMemory()。
 */
export function reconcileLearningEvidence(memory: LearnerMemory, topics: readonly LearningTopic[]): LearnerMemory {
	const view = annotateLearnerMemory(memory, topics);
	return { ...view, entries: view.entries.filter((entry) => !entry.supersededByPractice) };
}
