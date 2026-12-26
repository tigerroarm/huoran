/**
 * 会话文件的共享派生索引缓存。
 *
 * 侧栏列表、首页统计、图谱费用和错题本都只需要会话文件的精简投影，
 * 但过去每次请求都会重新读取并解析完整的 messages/图片 JSON。这里按
 * 真实文件签名（inode/size/mtime/ctime）缓存每个文件的精简结果：
 * - 只保留各消费方需要的摘要字段，不保留 messages、tree、turns、
 *   imageSnapshots、sideChats 等正文/附件数据；
 * - 每次返回都重新构造顶层对象并复制嵌套可变值（settings、
 *   messageTimestamps、错题 topics/记录、费用用量），调用方修改返回值
 *   不会污染缓存；
 * - 缓存只按键保留当前目录中存在的文件，删除/改名/外部进程替换都会
 *   通过目录扫描与签名校验立即失效；
 * - 损坏或未来版本文件按签名缓存负结果，文件修复后签名变化会重新解析。
 */
import fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { ChatRecord, ChatSettings, ChatSummary, ExtractionRunUsage } from "../core/contracts.ts";
import { CURRENT_CHAT_VERSION } from "../core/contracts.ts";
import type { ChatStudyIndexEntry } from "../core/ports.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { activeProblemOf, danglingQuestionOf } from "../core/native-messages.ts";
import { phaseAt3Lh } from "../core/phases.ts";
import { inspectChatStudyFlags } from "../core/study-stats.ts";
import type { PracticeReflection } from "../core/practice-reflection.ts";
import { practiceReflectionsFromMessages } from "../core/practice-reflection.ts";

export const VALID_CHAT_ID = /^[A-Za-z0-9_-]+$/;

export function chatFile(id: string): string {
	if (!VALID_CHAT_ID.test(id)) throw new Error(`Invalid chat id: ${id}`);
	return path.join(/* turbopackIgnore: true */ PATHS.chats, `${id}.json`);
}

export function fileSignature(stat: fs.Stats): string {
	return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
}

interface CachedSummary extends ChatSummary {
	/** 旧列表投影会原样带出记录上的 version；保留它以维持既有响应形状。 */
	version?: number;
}

interface CachedExtractionSummary {
	title: string;
	extractions: ExtractionRunUsage[];
}

interface CoreProjection {
	summary: CachedSummary | null;
	study: ChatStudyIndexEntry | null;
	extractions: CachedExtractionSummary | null;
}

interface ChatIndexCacheEntry {
	signature: string;
	core: CoreProjection | null;
	practice: PracticeReflection[] | null;
}

const chatIndexCache = new Map<string, ChatIndexCacheEntry>();

/** 写入/删除会话时主动失效；即使文件系统签名碰巧未变也不会读到旧摘要。 */
export function invalidateChatIndex(id: string): void {
	chatIndexCache.delete(id);
}

export function parseChatText(id: string, text: string): ChatRecord | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	// Honest refusal (owner ruling 2026-10-10): a record stamped NEWER than
	// this build (the downgrade scenario) reads as absent, never misparsed —
	// the next read-modify-write must not rewrite what it doesn't understand.
	const v = (parsed as { version?: unknown }).version;
	if (typeof v === "number" && v > CURRENT_CHAT_VERSION) {
		console.error(`[chat ${id}] record stamped with schema version ${v} > ${CURRENT_CHAT_VERSION} — this app build is older; refusing to read it`);
		return null;
	}
	return parsed as ChatRecord;
}

function readParsedChat(id: string, file: string): ChatRecord | null {
	try {
		return parseChatText(id, fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8"));
	} catch {
		return null;
	}
}

interface PracticeChatRecord {
	title: string;
	messages: readonly LhMessage[];
}

/** 与旧 practice-reflections 严格校验保持一致：id/kind/title/messages 与未来版本。 */
function parsePracticeRecord(raw: unknown, id: string): PracticeChatRecord | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const record = raw as Record<string, unknown>;
	const version = record.version;
	if (typeof version === "number" && version > CURRENT_CHAT_VERSION) return null;
	if (record.id !== undefined && record.id !== id) return null;
	if (record.kind !== "practice") return null;
	if (typeof record.title !== "string" || !Array.isArray(record.messages)) return null;
	return { title: record.title, messages: record.messages as readonly LhMessage[] };
}

function projectPractice(record: unknown, id: string): PracticeReflection[] | null {
	const parsed = parsePracticeRecord(record, id);
	if (!parsed) return null;
	try {
		return practiceReflectionsFromMessages(parsed.messages, { chatId: id, title: parsed.title });
	} catch {
		return null;
	}
}

function projectCore(record: ChatRecord, id: string): CoreProjection {
	let summary: CachedSummary | null = null;
	try {
		const raw = record as unknown as Record<string, unknown>;
		const { messages } = raw;
		const picked: Record<string, unknown> = {};
		for (const key of ["id", "title", "createdAt", "updatedAt"] as const) {
			if (Object.hasOwn(raw, key)) picked[key] = raw[key];
		}
		picked.kind = raw.kind ?? "teach";
		picked.messageCount = (messages as LhMessage[]).length;
		picked.phase = phaseAt3Lh(messages as LhMessage[]);
		picked.pendingQuestion = danglingQuestionOf(messages as LhMessage[]) !== null;
		picked.pendingProblem = activeProblemOf(messages as LhMessage[]) !== null;
		for (const key of ["direct", "settings", "version"] as const) {
			if (Object.hasOwn(raw, key)) picked[key] = raw[key];
		}
		summary = picked as unknown as CachedSummary;
	} catch (err) {
		console.error(`[chat ${(record as unknown as { id?: unknown })?.id ?? id}] summary projection failed:`, err);
		summary = null;
	}

	let study: ChatStudyIndexEntry | null = null;
	try {
		const raw = record as unknown as Record<string, unknown>;
		if (Array.isArray(raw.messages)) {
			const messages = raw.messages as LhMessage[];
			const { hasStudyUi, hasVisual, messageTimestamps } = inspectChatStudyFlags(messages);
			study = {
				id: raw.id as string,
				title: raw.title as string,
				kind: (raw.kind ?? "teach") as ChatStudyIndexEntry["kind"],
				createdAt: raw.createdAt as string,
				updatedAt: raw.updatedAt as string,
				messageCount: messages.length,
				phase: phaseAt3Lh(messages),
				pendingQuestion: danglingQuestionOf(messages) !== null,
				pendingProblem: activeProblemOf(messages) !== null,
				hasStudyUi,
				hasVisual,
				messageTimestamps,
			};
		}
	} catch (err) {
		console.error(`[chat ${(record as unknown as { id?: unknown })?.id ?? id}] study index projection failed:`, err);
		study = null;
	}

	let extractions: CachedExtractionSummary | null = null;
	try {
		const raw = record as unknown as Record<string, unknown>;
		if (Array.isArray(raw.extractions) && raw.extractions.length > 0) {
			extractions = {
				title: (raw.title ?? raw.id) as string,
				extractions: raw.extractions as ExtractionRunUsage[],
			};
		}
	} catch {
		extractions = null;
	}

	return { summary, study, extractions };
}

function loadEntry(id: string, file: string, signature: string): ChatIndexCacheEntry {
	const cached = chatIndexCache.get(id);
	if (cached?.signature === signature) return cached;

	const record = readParsedChat(id, file);
	if (record === null) {
		const entry: ChatIndexCacheEntry = { signature, core: null, practice: null };
		chatIndexCache.set(id, entry);
		return entry;
	}
	const entry: ChatIndexCacheEntry = {
		signature,
		core: projectCore(record, id),
		practice: projectPractice(record, id),
	};
	chatIndexCache.set(id, entry);
	return entry;
}

function scanCoreEntries(): ChatIndexCacheEntry[] | null {
	try {
		fs.mkdirSync(PATHS.chats, { recursive: true });
		const names = fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats).filter((f) => f.endsWith(".json"));
		const present = new Set<string>();
		const entries: ChatIndexCacheEntry[] = [];
		for (const name of names) {
			const id = name.slice(0, -5);
			if (!VALID_CHAT_ID.test(id)) continue;
			present.add(id);
			const file = chatFile(id);
			let signature: string;
			try {
				signature = fileSignature(fs.statSync(/* turbopackIgnore: true */ file));
			} catch {
				chatIndexCache.delete(id);
				continue;
			}
			entries.push(loadEntry(id, file, signature));
		}
		for (const id of chatIndexCache.keys()) {
			if (!present.has(id)) chatIndexCache.delete(id);
		}
		return entries;
	} catch {
		return null;
	}
}

function cloneJsonValue<T>(value: T): T {
	if (value === null || typeof value !== "object") return value;
	return structuredClone(value);
}

export function listChatSummaries(): ChatSummary[] {
	try {
		const entries = scanCoreEntries();
		if (!entries) return [];
		const chats: ChatSummary[] = [];
		for (const entry of entries) {
			const summary = entry.core?.summary;
			if (!summary) continue;
			const copy = { ...summary } as ChatSummary & { settings?: ChatSettings };
			if (Object.hasOwn(copy, "settings")) copy.settings = cloneJsonValue(copy.settings);
			chats.push(copy);
		}
		chats.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
		return chats;
	} catch {
		return [];
	}
}

export function listChatStudyIndexEntries(): ChatStudyIndexEntry[] {
	try {
		const entries = scanCoreEntries();
		if (!entries) return [];
		const out: ChatStudyIndexEntry[] = [];
		for (const entry of entries) {
			const study = entry.core?.study;
			if (!study) continue;
			out.push({ ...study, messageTimestamps: study.messageTimestamps.slice() });
		}
		out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
		return out;
	} catch {
		return [];
	}
}

/** 图谱费用需要的会话提取用量；顺序沿用旧 listChats 的 updatedAt 倒序。 */
export function listChatCostInputs(): { title: string; extractions: ExtractionRunUsage[] }[] {
	try {
		const entries = scanCoreEntries();
		if (!entries) return [];
		const candidates = entries.flatMap((entry) => {
			const summary = entry.core?.summary;
			const extractions = entry.core?.extractions;
			if (!summary || !extractions) return [];
			return [{ summary, extractions }];
		});
		candidates.sort((a, b) => b.summary.updatedAt.localeCompare(a.summary.updatedAt));
		return candidates.map(({ summary, extractions }) => ({
			title: extractions.title ?? summary.id,
			extractions: structuredClone(extractions.extractions),
		}));
	} catch {
		return [];
	}
}

/** 错题本扫描；沿用 lstat 拒绝符号链接/目录等异常路径的来源语义。 */
export function listChatPracticeReflections(): PracticeReflection[] {
	let names: string[];
	try {
		names = fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats);
	} catch {
		chatIndexCache.clear();
		return [];
	}
	const present = new Set<string>();
	const items: PracticeReflection[] = [];
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		const id = name.slice(0, -5);
		if (!VALID_CHAT_ID.test(id)) continue;
		present.add(id);
		const file = chatFile(id);
		let stat: fs.Stats;
		try {
			stat = fs.lstatSync(/* turbopackIgnore: true */ file);
		} catch {
			chatIndexCache.delete(id);
			continue;
		}
		// 只读普通会话文件；符号链接、目录等异常路径不跟随。
		if (!stat.isFile() || stat.isSymbolicLink()) {
			const cached = chatIndexCache.get(id);
			if (cached) cached.practice = null;
			continue;
		}
		const entry = loadEntry(id, file, fileSignature(stat));
		if (entry.practice) for (const item of entry.practice) items.push(item);
	}
	for (const id of chatIndexCache.keys()) {
		if (!present.has(id)) chatIndexCache.delete(id);
	}
	return items;
}
