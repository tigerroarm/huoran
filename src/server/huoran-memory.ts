import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import {
	emptyLearnerMemory,
	learnerMemoryContext,
	normalizeLearnerMemory,
	upsertMemoryEntry,
	type LearnerMemory,
	type LearnerMemoryEntry,
	type LearnerMemoryKind,
	type LearnerProfile,
} from "../core/learner-memory.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";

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
	confidence?: number;
	sourceChatId?: string;
	tags?: string[];
}): LearnerMemoryEntry {
	const next = upsertMemoryEntry(readLearnerMemory(), {
		kind: input.kind,
		title: input.title,
		detail: input.detail,
		confidence: input.confidence ?? 0.7,
		sourceChatId: input.sourceChatId,
		tags: input.tags,
	});
	writeLearnerMemory(next);
	const key = `${input.kind}:${input.title}`.toLowerCase();
	return next.entries.find((entry) => `${entry.kind}:${entry.title}`.toLowerCase() === key) ?? next.entries[0]!;
}

export function updateMemoryProfile(profile: LearnerProfile): LearnerMemory {
	const memory = readLearnerMemory();
	return writeLearnerMemory({ ...memory, profile: { ...memory.profile, ...profile }, updatedAt: new Date().toISOString() });
}

export function deleteLearnerMemoryEntry(id: string): LearnerMemory {
	const memory = readLearnerMemory();
	return writeLearnerMemory({ ...memory, entries: memory.entries.filter((entry) => entry.id !== id), updatedAt: new Date().toISOString() });
}

export function clearLearnerMemory(): LearnerMemory {
	return writeLearnerMemory(emptyLearnerMemory());
}

/** 对话系统提示里的记忆片段；没有内容时返回空串。 */
export function learningMemoryPrompt(): string {
	return learnerMemoryContext(readLearnerMemory());
}
