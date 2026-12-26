/** Vercel 实例会复用进程和临时目录，公开示范课不接入任何人的个人工作区。 */
export function isPublicDemo(env: Record<string, string | undefined> = process.env): boolean {
	return env.LH_PUBLIC_DEMO === "1" || env.VERCEL === "1" || env.VERCEL === "true" || Boolean(env.VERCEL_ENV);
}
