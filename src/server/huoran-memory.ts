import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import {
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
import { normalizeMemoryTitle, isStuckMemoryKind } from "../core/learner-memory.ts";
import type { LearningTopic } from "../core/learning.ts";

const DIR = path.join(PATHS.data, "huoran");
const MEMORY_FILE = path.join(DIR, "memory.json");

function ensureDir(): void {
	fs.mkdirSync(DIR, { recursive: true });
}

export function readLearnerMemory(): LearnerMemory {
	try {
		return normalizeLearnerMemory(JSON.parse(fs.readFileSync(MEMORY_FILE, "utf-8")));
	} catch {
		return emptyLearnerMemory();
	}
}

export function writeLearnerMemory(memory: LearnerMemory): LearnerMemory {
	ensureDir();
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
	const saved = writeLearnerMemory(next);
	return findMemoryEntry(saved, { conceptId: input.conceptId, title: input.title }) ?? saved.entries[0]!;
}

export function updateMemoryProfile(profile: LearnerProfile): LearnerMemory {
	const memory = readLearnerMemory();
	return writeLearnerMemory({ ...memory, profile: { ...memory.profile, ...profile }, updatedAt: new Date().toISOString() });
}

export function deleteLearnerMemoryEntry(id: string): LearnerMemory {
	const memory = readLearnerMemory();
	return writeLearnerMemory(removeLearnerMemoryEntry(memory, id));
}

/** 清空全部记忆（含 history 与画像），不保留可恢复副本。 */
export function clearLearnerMemory(): LearnerMemory {
	return writeLearnerMemory(emptyLearnerMemory());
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

/** 对话系统提示里的记忆片段；带当前问题时按相关度筛选，没有内容时返回空串。 */
export function learningMemoryPrompt(query = ""): string {
	const { topics } = learningOverview();
	const memory = reconcileLearningEvidence(readLearnerMemory(), topics);
	return [learnerMemoryContext(memory, query), evidencePrompt(query, topics)].filter(Boolean).join("\n\n");
}

/** 答题证据只改变同一知识点的当前判断。不同课程中标题相同且未标明归属时保留原记录。 */
export function reconcileLearningEvidence(memory: LearnerMemory, topics: LearningTopic[]): LearnerMemory {
	if (!topics.length) return memory;
	const byId = new Map(topics.map(topic => [topic.id, topic]));
	const byTitle = Map.groupBy(topics, topic => normalizeMemoryTitle(topic.title));
	const entries = memory.entries.filter(entry => {
		if (entry.kind !== "strength" && !isStuckMemoryKind(entry.kind)) return true;
		const matches = byTitle.get(normalizeMemoryTitle(entry.title));
		const topic = entry.conceptId ? byId.get(entry.conceptId) : matches?.length === 1 ? matches[0] : undefined;
		if (!topic?.lastAt || !topic.attempts || (entry.source === "learner" && Date.parse(entry.updatedAt) > topic.lastAt)) return true;
		if (entry.kind === "strength") return topic.stage === "mastered";
		return topic.stage !== "mastered" && topic.stage !== "transfer" && topic.stage !== "independent";
	});
	return { ...memory, entries };
}
