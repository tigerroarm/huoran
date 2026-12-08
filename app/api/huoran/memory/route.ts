/**
 * /api/huoran/memory — 学习记忆的读写入口。
 *
 * 记忆不是聊天记录，而是“怎样教这个人更合适”的稳定事实：目标、
 * 讲法偏好、已经会了、薄弱点、易错点、最近学过。模型只读压缩后的
 * 画像；这里给学生完整的查看、修改和删除权。
 */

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
