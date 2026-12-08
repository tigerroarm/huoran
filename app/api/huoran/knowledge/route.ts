import { searchKnowledge } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	const query = new URL(request.url).searchParams.get("q") ?? "";
	return Response.json({ query, results: searchKnowledge(query, 12) });
}
