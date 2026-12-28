import { isPublicDemo } from "@/src/server";
import { SITE_DESCRIPTION, SITE_NAME } from "@/src/core";
import { browserHomeEnabled } from "@/app/_lib/public-demo-guard";

// 运行期环境决定公开/私人模式，避免构建期把公开 manifest 固化到私人部署。
export const dynamic = "force-dynamic";

const PUBLIC_DEMO_MANIFEST = {
	name: SITE_NAME,
	short_name: "豁然",
	description: "豁然公开示范课：免密钥体验导数、欧姆定律与二分查找互动短课。",
	lang: "zh-CN",
	id: "/demo",
	start_url: "/demo",
	scope: "/demo",
	display: "standalone",
	icons: [
		{ src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
		{ src: "/apple-icon.png", sizes: "180x180", type: "image/png", purpose: "any" },
	],
} as const;

export function GET() {
	if (!isPublicDemo()) {
		return new Response("Not Found", {
			status: 404,
			headers: { "Cache-Control": "no-store" },
		});
	}
	const manifest = browserHomeEnabled() ? {
		...PUBLIC_DEMO_MANIFEST, id: "/", start_url: "/", scope: "/", description: SITE_DESCRIPTION,
	} : PUBLIC_DEMO_MANIFEST;
	return new Response(JSON.stringify(manifest), {
		status: 200,
		headers: {
			"Content-Type": "application/manifest+json",
			"Cache-Control": "no-store",
		},
	});
}
