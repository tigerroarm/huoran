import { loadHomeDashboard } from "@/src/server";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
	const timeZone = new URL(request.url).searchParams.get("timeZone")?.slice(0, 80);
	return Response.json(loadHomeDashboard({ timeZone }), { headers: { "Cache-Control": "private, no-store" } });
}
