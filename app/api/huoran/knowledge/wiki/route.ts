import {
	getWikiIndexMarkdown,
	getWikiManifest,
	getWikiPage,
	invalidateKnowledgeIndex,
	readWikiLog,
	rebuildWiki,
} from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	const params = new URL(request.url).searchParams;
	const kind = params.get("kind");
	const slug = params.get("slug");

	if (kind && slug) {
		if (kind !== "source" && kind !== "concept") {
			return Response.json({ error: 'kind must be "source" or "concept"' }, { status: 400 });
		}
		const page = getWikiPage(kind, slug);
		if (!page) {
			return Response.json({ error: "Wiki page not found" }, { status: 404 });
		}
		return Response.json(page);
	}

	const manifest = getWikiManifest();
	const index = getWikiIndexMarkdown();
	const log = readWikiLog(30);
	return Response.json({
		index,
		manifest,
		lint: manifest.lint,
		log,
	});
}

export async function POST(request: Request) {
	let body: { action?: string } = {};
	try {
		body = (await request.json()) as { action?: string };
	} catch {
		body = {};
	}
	if (body.action && body.action !== "rebuild") {
		return Response.json({ error: `Unsupported action: ${body.action}` }, { status: 400 });
	}
	invalidateKnowledgeIndex();
	const manifest = rebuildWiki("compile", "手动触发 LLM Wiki 重新编译");
	return Response.json({
		ok: true,
		manifest,
		lint: manifest.lint,
	});
}
