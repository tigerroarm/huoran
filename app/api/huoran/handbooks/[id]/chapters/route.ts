import { generateNextChapter, HandbookConflictError, readBoundedJson, regenerateChapter } from "@/src/server";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
	const id = (await context.params).id;
	// 只有空请求才续写，任何损坏的重写请求都不能意外消耗额度。
	const body = await readBoundedJson(request, 1024, true).catch(() => null);
	if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => key !== "index")) {
		return Response.json({ error: "章节请求格式不正确。" }, { status: 400 });
	}
	try {
		if ("index" in body) {
			if (typeof body.index !== "number" || !Number.isSafeInteger(body.index) || body.index < 0) {
				return Response.json({ error: "章节编号不正确。" }, { status: 400 });
			}
			const record = await regenerateChapter(id, body.index, request.signal);
			if (!record) return Response.json({ error: "没有找到这一章。" }, { status: 404 });
			return Response.json({ handbook: record, added: false, pending: false });
		}
		const result = await generateNextChapter(id, request.signal);
		if (!result) return Response.json({ error: "没有找到这本讲义。" }, { status: 404 });
		return Response.json({ handbook: result.record, added: result.added, pending: result.pending });
	} catch (error) {
		if (error instanceof HandbookConflictError) return Response.json({ error: error.message }, { status: 409 });
		return Response.json({ error: "讲义保存失败，请检查存储空间后重试。" }, { status: 500 });
	}
}
