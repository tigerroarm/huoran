const DEFAULT_SITE_URL = "https://huoran.vercel.app";

function resolveSiteUrl(): string {
	const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim()
		|| (process.env.VERCEL_PROJECT_PRODUCTION_URL
			? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
			: "");
	if (!configured) return DEFAULT_SITE_URL;
	try {
		return new URL(configured).origin;
	} catch {
		return DEFAULT_SITE_URL;
	}
}

export const SITE_NAME = "豁然 Huoran";
export const SITE_TITLE = "豁然 Huoran · 开源学习 Harness 与 AI 教学平台";
export const SITE_DESCRIPTION = "豁然 Huoran 是一个开源、本地优先的学习 harness，提供 AI 知识点讲解、刷题、学习记忆、资料检索和智能讲义，并支持桌面客户端与网页版。";
export const SITE_KEYWORDS = [
	"AI学习",
	"AI知识点",
	"AI教学",
	"AI教学项目",
	"教学平台",
	"开源AI学习工具",
	"learning harness",
	"AI tutor",
	"AI study assistant",
	"open-source learning platform",
	"豁然",
	"Huoran",
];
export const SITE_URL = resolveSiteUrl();
