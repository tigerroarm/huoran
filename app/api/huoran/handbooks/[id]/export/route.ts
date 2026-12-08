import { handbookMarkdown } from "@/src/core";
import { readHandbook } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
	const id = (await context.params).id;
	const record = readHandbook(id);
	if (!record) return new Response("没有找到这本讲义。", { status: 404 });
	const filename = `${record.title.replace(/[\\/:*?"<>|]/g, "-").slice(0, 60) || "讲义"}.md`;
	return new Response(handbookMarkdown(record), {
		headers: {
			"content-type": "text/markdown; charset=utf-8",
			"content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
		},
	});
}
