/**
 * /api/huoran/memory — 学习记忆的读写入口。
 *
 * 记忆不是聊天记录，而是“怎样教这个人更合适”的稳定事实：目标、
 * 讲法偏好、已经会了、薄弱点、易错点、最近学过。模型只读按当前
 * 问题挑选后的压缩画像；这里给学生完整的查看、修改和删除权。
 */

import {
	LEARNER_MEMORY_KINDS,
	createMemoryRevision,
	findMemoryEntry,
	normalizeMemoryConceptId,
	normalizeMemoryTitle,
	upsertMemoryEntry,
	type LearnerMemoryEntry,
	type LearnerMemoryKind,
} from "@/src/core";
import {
	clearLearnerMemory,
	deleteLearnerMemoryEntry,
	readLearnerMemory,
	writeLearnerMemory,
} from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json({ memory: readLearnerMemory() });
}

export async function POST(request: Request) {
	const body = await request.json().catch(() => null) as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ error: "请求内容不是有效的 JSON。" }, { status: 400 });
	}
	const rawKind = typeof body.kind === "string" ? body.kind.trim() : "";
	if (!(LEARNER_MEMORY_KINDS as readonly string[]).includes(rawKind)) {
		return Response.json({ error: "kind 必须是有效的记忆类型。" }, { status: 400 });
	}
	const kind = rawKind as LearnerMemoryKind;
	const title = typeof body.title === "string" ? body.title.trim() : "";
	const detail = typeof body.detail === "string" ? body.detail.trim() : "";
	if (!title || !detail) {
		return Response.json({ error: "title 和 detail 不能为空。" }, { status: 400 });
	}
	const confidence = typeof body.confidence === "number" && Number.isFinite(body.confidence)
		? Math.min(1, Math.max(0, body.confidence))
		: 0.75;
	const conceptId = normalizeMemoryConceptId(body.conceptId);
	const sourceChatId = typeof body.sourceChatId === "string" && body.sourceChatId.trim()
		? body.sourceChatId.trim()
		: undefined;
	const tags = Array.isArray(body.tags)
		? body.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0).map((tag) => tag.trim())
		: undefined;

	const current = readLearnerMemory();
	// 这个 HTTP 入口代表学习者本人的手动添加/确认，和模型工具自报区分开。
	const next = upsertMemoryEntry(current, {
		kind,
		conceptId,
		title,
		detail,
		confidence,
		sourceChatId,
		tags,
		source: "learner",
		confirmedByLearner: true,
	});
	const saved = writeLearnerMemory(next);
	const entry = findMemoryEntry(saved, { conceptId, title }) ?? saved.entries[0];
	return Response.json({ ok: true, entry, memory: saved }, { status: 201 });
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function entryChanged(existing: LearnerMemoryEntry, item: Record<string, unknown>): boolean {
	const next = { ...existing, ...item };
	const kind = typeof next.kind === "string" ? next.kind : existing.kind;
	const title = typeof next.title === "string" ? next.title.replace(/\s+/g, " ").trim().slice(0, 80) : existing.title;
	const detail = typeof next.detail === "string" ? next.detail.replace(/\s+/g, " ").trim().slice(0, 1200) : existing.detail;
	const conceptId = normalizeMemoryConceptId(next.conceptId);
	return kind !== existing.kind
		|| normalizeMemoryTitle(title) !== normalizeMemoryTitle(existing.title)
		|| detail !== existing.detail
		|| (conceptId ?? "") !== (existing.conceptId ?? "");
}

export async function PUT(request: Request) {
	const body = await request.json().catch(() => null) as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ error: "请求内容不是有效的 JSON。" }, { status: 400 });
	}
	if (body.entries !== undefined && !Array.isArray(body.entries)) {
		return Response.json({ error: "entries 必须是数组。" }, { status: 400 });
	}
	const now = new Date().toISOString();
	const current = readLearnerMemory();
	const profile = isRecord(body.profile)
		? body.profile as Record<string, unknown>
		: current.profile as unknown as Record<string, unknown>;
	const byId = new Map(current.entries.map((entry) => [entry.id, entry]));
	let entries: unknown[] = current.entries;
	if (Array.isArray(body.entries)) {
		entries = body.entries.map((raw) => {
			if (!isRecord(raw)) return raw;
			const existing = typeof raw.id === "string" ? byId.get(raw.id) : undefined;
			if (!existing) {
				// 新条目来自学生手工添加，视为学习者确认。
				return { ...raw, source: "learner", confirmedByLearner: true, history: undefined };
			}
			if (!entryChanged(existing, raw)) return existing;
			// 改内容时旧状态进入审计历史，新状态标记为学习者确认。
			return {
				...existing,
				...raw,
				id: existing.id,
				createdAt: existing.createdAt,
				updatedAt: now,
				conceptId: normalizeMemoryConceptId(raw.conceptId) ?? existing.conceptId,
				source: "learner",
				confirmedByLearner: true,
				evidence: undefined,
				history: [
					...(existing.history ?? []),
					createMemoryRevision(existing, now, "updated", existing.id),
				],
			};
		});
	}
	const next = writeLearnerMemory({
		...current,
		profile,
		entries: entries as LearnerMemoryEntry[],
		updatedAt: now,
	});
	return Response.json({ memory: next });
}

export async function DELETE(request: Request) {
	const id = new URL(request.url).searchParams.get("id");
	if (!id) return Response.json({ memory: clearLearnerMemory() });
	return Response.json({ memory: deleteLearnerMemoryEntry(id) });
}
