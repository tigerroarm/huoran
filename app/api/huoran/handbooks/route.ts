import {
	HandbookGenerationError,
	createHandbook,
	handbookFailureHttpStatus,
	listHandbooks,
	readBoundedJson,
} from "@/src/server";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET() {
	return Response.json({ handbooks: listHandbooks() });
}

export async function POST(request: Request) {
	const body = await readBoundedJson(request, 16_384).catch(() => null) as Record<string, unknown> | null;
	const topic = typeof body?.topic === "string" ? body.topic.trim() : "";
	if (topic.length < 2) {
		return Response.json({ error: "先写一个具体一点的主题，比如「导数为什么表示瞬时速度」。" }, { status: 400 });
	}
	const audience = typeof body?.audience === "string" ? body.audience.trim().slice(0, 120) : undefined;
	try {
		const record = await createHandbook({ topic, audience }, request.signal);
		return Response.json({ handbook: record });
	} catch (error) {
		if (error instanceof HandbookGenerationError) {
			return Response.json(
				{ error: error.failure.message, failure: error.failure },
				{ status: handbookFailureHttpStatus(error.failure.code) },
			);
		}
		return Response.json({ error: "讲义目录生成失败，请稍后重试。" }, { status: 502 });
	}
}
