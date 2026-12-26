/**
 * GET /api/huoran/learning/reflections 的只读投影层。
 *
 * 历史记录在磁盘上只读；进程内按文件（mtime/ctime/size/inode）缓存每份
 * 会话的投影结果，重复分页不重读完整聊天。每次请求都重新列目录并核对
 * present 集合：会话删除后缓存立即失效，不额外落盘。
 */
import type {
	PracticeReflection,
	PracticeReflectionPage,
} from "../core/practice-reflection.ts";
import { listChatPracticeReflections } from "../store/chat-index-cache.ts";
import { isPublicDemo } from "./public-demo.ts";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_CURSOR_LENGTH = 2048;
const HEADERS = { "Cache-Control": "private, no-store" };

function cloneReflection(item: PracticeReflection): PracticeReflection {
	return { ...item, topics: item.topics.slice() };
}

function listProjectedReflections(): PracticeReflection[] {
	const items = listChatPracticeReflections();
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
	// 缓存条目是内部不可变投影；对外分页必须返回副本，避免调用方修改污染缓存。
	const items = all.slice(start, start + limit).map(cloneReflection);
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
