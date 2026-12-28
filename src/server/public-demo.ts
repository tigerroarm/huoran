/** 浏览器版和纯示范站都不允许访问服务端个人工作区。 */
export function isBrowserWorkspace(env: Record<string, string | undefined> = process.env): boolean {
	return env.LH_WEB_WORKSPACE === "1" || env.VERCEL === "1" || env.VERCEL === "true" || Boolean(env.VERCEL_ENV);
}

export function isPublicDemo(env: Record<string, string | undefined> = process.env): boolean {
	return env.LH_PUBLIC_DEMO === "1" || isBrowserWorkspace(env);
}
