import { generateNextChapter, regenerateChapter } from "@/src/server";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
	const id = (await context.params).id;
	const body = await request.json().catch(() => null) as Record<string, unknown> | null;
	if (typeof body?.index === "number") {
		const record = await regenerateChapter(id, body.index, request.signal);
		if (!record) return Response.json({ error: "没有找到这一章。" }, { status: 404 });
		return Response.json({ handbook: record, added: false, pending: false });
	}
	const result = await generateNextChapter(id, request.signal);
	if (!result) return Response.json({ error: "没有找到这本讲义。" }, { status: 404 });
	return Response.json({ handbook: result.record, added: result.added, pending: result.pending });
}
