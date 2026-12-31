import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { DesktopDownloadsContent } from "@/components/huoran/desktop-downloads";
import type { DesktopRelease } from "@/src/core";
import { getPublicDesktopRelease, isBrowserWorkspace, isPublicDemo, isPublicSite } from "@/src/server";

// 强制请求期动态执行：仅在学生显式打开 /demo/downloads 时拉取发布信息，避免构建期预渲染或入口预取。
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
	title: "下载豁然",
	description: "下载适用于 macOS、Windows 和 Linux 的豁然桌面版，或先体验免密钥示范课。",
};

export default async function DesktopDownloadsPage() {
	// 个人环境直接回到公开示范课，先于任何发布信息拉取或外部请求。
	if (!isPublicDemo()) {
		redirect("/demo");
	}

	let release: DesktopRelease;
	try {
		release = await getPublicDesktopRelease();
	} catch {
		// 检查失败必须如实呈现为暂时不可用，不能误报为尚未发布。
		release = { status: "unavailable" };
	}

	return <DesktopDownloadsContent release={release} webHome={isBrowserWorkspace()} publicSite={isPublicSite()} />;
}
