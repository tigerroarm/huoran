/** 浏览器版和纯示范站都不允许访问服务端个人工作区。 */
export function isBrowserWorkspace(env: Record<string, string | undefined> = process.env): boolean {
	return env.LH_WEB_WORKSPACE === "1" || env.VERCEL === "1" || env.VERCEL === "true" || Boolean(env.VERCEL_ENV);
}

export function isPublicDemo(env: Record<string, string | undefined> = process.env): boolean {
	return env.LH_PUBLIC_DEMO === "1" || isBrowserWorkspace(env);
}

/**
 * 公开官网部署（Vercel）：根路径显示落地页，主推下载桌面版。
 * 自托管浏览器工作区（LH_WEB_WORKSPACE）与纯示范站（LH_PUBLIC_DEMO）
 * 不走落地页，行为保持不变。
 */
export function isPublicSite(env: Record<string, string | undefined> = process.env): boolean {
	return env.VERCEL === "1" || env.VERCEL === "true" || Boolean(env.VERCEL_ENV);
}
