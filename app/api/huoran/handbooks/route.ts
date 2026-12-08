import { createHandbook, listHandbooks } from "@/src/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
	return Response.json({ handbooks: listHandbooks() });
}

export async function POST(request: Request) {
	const body = await request.json().catch(() => null) as Record<string, unknown> | null;
	const topic = typeof body?.topic === "string" ? body.topic.trim() : "";
	if (topic.length < 2) {
		return Response.json({ error: "先写一个具体一点的主题，比如「导数为什么表示瞬时速度」。" }, { status: 400 });
	}
	const audience = typeof body?.audience === "string" ? body.audience : undefined;
	const record = await createHandbook({ topic, audience });
	return Response.json({ handbook: record });
}
