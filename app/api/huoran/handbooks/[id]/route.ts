import { deleteHandbook, readHandbook } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
	const id = (await context.params).id;
	const record = readHandbook(id);
	if (!record) return Response.json({ error: "没有找到这本讲义。" }, { status: 404 });
	return Response.json({ handbook: record });
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
	const id = (await context.params).id;
	return Response.json({ deleted: deleteHandbook(id) });
}
