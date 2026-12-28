import type { KbDocKind } from "@/src/core";
import { getWikiManifest, knowledgeStats, searchKnowledge } from "@/src/server";

export const dynamic = "force-dynamic";

const ALLOWED_KINDS = new Set<KbDocKind>(["资料", "命题", "维基"]);

export async function GET(request: Request) {
	const params = new URL(request.url).searchParams;
	const query = params.get("q") ?? "";
	const limitParam = Number(params.get("limit") ?? "12");
	const limit = Number.isFinite(limitParam) ? Math.max(1, Math.min(Math.floor(limitParam), 20)) : 12;
	const kindParam = params.get("kind");
	const kinds = kindParam && ALLOWED_KINDS.has(kindParam as KbDocKind) ? [kindParam as KbDocKind] : undefined;
	const sourceId = params.get("sourceId")?.trim() || undefined;
	const options = kinds || sourceId ? { ...(kinds ? { kinds } : {}), ...(sourceId ? { sourceId } : {}) } : undefined;

	const results = query.trim() ? searchKnowledge(query, limit, options) : [];
	const stats = knowledgeStats();
	const wikiMatches = results.filter((hit) => hit.kind === "维基");
	const manifest = query.trim() ? null : getWikiManifest();

	return Response.json({
		query,
		...(sourceId ? { sourceId } : {}),
		results,
		stats,
		...(wikiMatches.length > 0 ? { wikiMatches } : {}),
		...(manifest ? { wikiSummary: { stats: manifest.stats, compiledAt: manifest.compiledAt } } : {}),
	});
}
