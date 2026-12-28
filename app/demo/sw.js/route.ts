import { PUBLIC_DEMO_SW_SOURCE } from "@/components/huoran/public-demo-sw";
import { isPublicDemo } from "@/src/server";

export const dynamic = "force-dynamic";

const SW_HEADERS = {
	"Content-Type": "application/javascript; charset=utf-8",
	"Cache-Control": "no-cache, no-store, must-revalidate",
	"Service-Worker-Allowed": "/demo",
	"Content-Security-Policy": "default-src 'self'; script-src 'self'",
	"X-Content-Type-Options": "nosniff",
} as const;

/**
 * 公开示范课专用 Service Worker 路由。
 * 私人环境必须拒绝提供，避免个人版注册离线缓存；公开环境显式声明合法 scope
 * `/demo`，并禁止缓存脚本本身，确保更新能及时生效。
 */
export async function GET(): Promise<Response> {
	if (!isPublicDemo()) {
		return new Response("Not Found", {
			status: 404,
			headers: {
				"Content-Type": "text/plain; charset=utf-8",
				"Cache-Control": "no-store",
			},
		});
	}
	return new Response(PUBLIC_DEMO_SW_SOURCE, {
		status: 200,
		headers: SW_HEADERS,
	});
}
