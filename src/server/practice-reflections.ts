/**
 * GET /api/huoran/learning/reflections 的只读投影层。
 *
 * 历史记录在磁盘上只读；进程内按文件（mtime/ctime/size/inode）缓存每份
 * 会话的投影结果，重复分页不重读完整聊天。每次请求都重新列目录并核对
 * present 集合：会话删除后缓存立即失效，不额外落盘。
 */
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { CURRENT_CHAT_VERSION } from "../core/contracts.ts";
import type { LhMessage } from "../core/native-messages.ts";
import {
	practiceReflectionsFromMessages,
	type PracticeReflection,
	type PracticeReflectionPage,
} from "../core/practice-reflection.ts";
import { isPublicDemo } from "./public-demo.ts";

const VALID_CHAT_ID = /^[A-Za-z0-9_-]+$/;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_CURSOR_LENGTH = 2048;
const HEADERS = { "Cache-Control": "private, no-store" };

interface CachedProjection {
	signature: string;
	items: PracticeReflection[] | null;
}
const projectionCache = new Map<string, CachedProjection>();

function fileSignature(stat: fs.Stats): string {
	return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
}

function parsePracticeChat(text: string, id: string): { title: string; messages: readonly LhMessage[] } | null {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return null;
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const record = raw as Record<string, unknown>;
	const version = record.version;
	if (typeof version === "number" && version > CURRENT_CHAT_VERSION) return null;
	if (record.id !== undefined && record.id !== id) return null;
	if (record.kind !== "practice") return null;
	if (typeof record.title !== "string" || !Array.isArray(record.messages)) return null;
	return { title: record.title, messages: record.messages as readonly LhMessage[] };
}

function listProjectedReflections(): PracticeReflection[] {
	let names: string[];
	try {
		names = fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats);
	} catch {
		projectionCache.clear();
		return [];
	}
	const present = new Set<string>();
	const items: PracticeReflection[] = [];
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		const id = name.slice(0, -5);
		if (!VALID_CHAT_ID.test(id)) continue;
		present.add(id);
		const file = path.join(/* turbopackIgnore: true */ PATHS.chats, `${id}.json`);
		let stat: fs.Stats;
		try {
			stat = fs.lstatSync(/* turbopackIgnore: true */ file);
		} catch {
			projectionCache.delete(id);
			continue;
		}
		// 只读普通会话文件；符号链接、目录等异常路径不跟随。
		if (!stat.isFile() || stat.isSymbolicLink()) {
			projectionCache.delete(id);
			continue;
		}
		const signature = fileSignature(stat);
		const cached = projectionCache.get(id);
		if (cached?.signature === signature) {
			if (cached.items) for (const item of cached.items) items.push(item);
			continue;
		}
		let projected: PracticeReflection[] | null = null;
		try {
			const record = parsePracticeChat(fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8"), id);
			if (record) projected = practiceReflectionsFromMessages(record.messages, { chatId: id, title: record.title });
		} catch {
			projected = null;
		}
		projectionCache.set(id, { signature, items: projected });
		if (projected) for (const item of projected) items.push(item);
	}
	for (const id of projectionCache.keys()) {
		if (!present.has(id)) projectionCache.delete(id);
	}
	items.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	return items;
}

interface Cursor {
	at: number;
	id: string;
}

function encodeCursor(item: PracticeReflection): string {
	return Buffer.from(JSON.stringify({ at: item.at, id: item.id }), "utf8").toString("base64url");
}

function decodeCursor(raw: string): Cursor | null {
	if (!raw || raw.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
	try {
		const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		const cursor = parsed as { at?: unknown; id?: unknown };
		if (typeof cursor.at !== "number" || !Number.isFinite(cursor.at)) return null;
		if (typeof cursor.id !== "string" || !cursor.id) return null;
		return { at: cursor.at, id: cursor.id };
	} catch {
		return null;
	}
}

function afterCursor(item: PracticeReflection, cursor: Cursor): boolean {
	if (item.at !== cursor.at) return item.at < cursor.at;
	return item.id > cursor.id;
}

function parseLimit(raw: string | null): number {
	if (raw === null || raw.trim() === "") return DEFAULT_LIMIT;
	const value = Number(raw);
	if (!Number.isFinite(value)) return DEFAULT_LIMIT;
	return Math.max(1, Math.min(MAX_LIMIT, Math.floor(value)));
}

export function listPracticeReflectionPage(options: { limit?: number; cursor?: string } = {}): PracticeReflectionPage | null {
	const requested = options.limit ?? DEFAULT_LIMIT;
	const limit = Number.isFinite(requested) ? Math.max(1, Math.min(MAX_LIMIT, Math.floor(requested))) : DEFAULT_LIMIT;
	let cursor: Cursor | undefined;
	if (options.cursor !== undefined) {
		const decoded = decodeCursor(options.cursor);
		if (!decoded) return null;
		cursor = decoded;
	}
	const all = listProjectedReflections();
	let start = 0;
	if (cursor) while (start < all.length && !afterCursor(all[start]!, cursor)) start++;
	const items = all.slice(start, start + limit);
	const body: PracticeReflectionPage = { items };
	if (items.length > 0 && start + items.length < all.length) {
		body.nextCursor = encodeCursor(items[items.length - 1]!);
	}
	return body;
}

export function practiceReflectionsGet(request: Request): Response {
	// 公开示范环境不得读取实例上的个人会话历史。
	if (isPublicDemo()) {
		return Response.json({ error: "公开示范环境不提供个人错题记录。" }, { status: 403, headers: HEADERS });
	}
	try {
		const params = new URL(request.url).searchParams;
		const rawCursor = params.get("cursor");
		const page = listPracticeReflectionPage({
			limit: parseLimit(params.get("limit")),
			...(rawCursor !== null && rawCursor !== "" ? { cursor: rawCursor } : {}),
		});
		if (!page) return Response.json({ error: "分页游标无效。" }, { status: 400, headers: HEADERS });
		return Response.json(page, { headers: HEADERS });
	} catch {
		console.error("[practice-reflections] 暂时无法读取错题记录。");
		return Response.json({ error: "暂时无法读取错题记录，请稍后重试。" }, { status: 500, headers: HEADERS });
	}
}
