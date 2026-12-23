/**
 * /api/huoran/memory — 学习记忆的读写入口。
 *
 * 记忆不是聊天记录，而是“怎样教这个人更合适”的稳定事实：目标、
 * 讲法偏好、已经会了、薄弱点、易错点、最近学过。模型只读压缩后的
 * 画像；这里给学生完整的查看、修改和删除权。
 */

import {
	LEARNER_MEMORY_KINDS,
	upsertMemoryEntry,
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
	const sourceChatId = typeof body.sourceChatId === "string" && body.sourceChatId.trim()
		? body.sourceChatId.trim()
		: undefined;
	const tags = Array.isArray(body.tags)
		? body.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0).map((tag) => tag.trim())
		: undefined;

	const current = readLearnerMemory();
	const next = upsertMemoryEntry(current, {
		kind,
		title,
		detail,
		confidence,
		sourceChatId,
		tags,
	});
	const saved = writeLearnerMemory(next);
	const key = `${kind}:${title.toLowerCase().replace(/[\s，。！？、,.!?：:；;]/g, "")}`;
	const entry = saved.entries.find((item) =>
		`${item.kind}:${item.title.toLowerCase().replace(/[\s，。！？、,.!?：:；;]/g, "")}` === key,
	) ?? saved.entries[0];
	return Response.json({ ok: true, entry, memory: saved }, { status: 201 });
}

export async function PUT(request: Request) {
	const body = await request.json().catch(() => null) as Record<string, unknown> | null;
	if (!body || typeof body !== "object") {
		return Response.json({ error: "请求内容不是有效的 JSON。" }, { status: 400 });
	}
	if (body.entries !== undefined && !Array.isArray(body.entries)) {
		return Response.json({ error: "entries 必须是数组。" }, { status: 400 });
	}
	const current = readLearnerMemory();
	const next = writeLearnerMemory({
		...current,
		profile: body.profile && typeof body.profile === "object" && !Array.isArray(body.profile)
			? body.profile as typeof current.profile
			: current.profile,
		entries: Array.isArray(body.entries) ? body.entries as typeof current.entries : current.entries,
		updatedAt: new Date().toISOString(),
	});
	return Response.json({ memory: next });
}

export async function DELETE(request: Request) {
	const id = new URL(request.url).searchParams.get("id");
	if (!id) return Response.json({ memory: clearLearnerMemory() });
	return Response.json({ memory: deleteLearnerMemoryEntry(id) });
}
