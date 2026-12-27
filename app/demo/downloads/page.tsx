import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { DesktopDownloadsContent } from "@/components/huoran/desktop-downloads";
import { isPublicDemo } from "@/src/server";
// 公开下载页按后端分工直引独立发布模块，不经服务端 barrel；仅在显式访问且为公开站时调用。
// eslint-disable-next-line import/no-restricted-paths -- 下载发现逻辑独立于服务端 barrel，避免带入公开首屏模块
import { getPublicDesktopRelease, type DesktopAsset, type DesktopRelease } from "@/src/server/desktop-downloads";

// 强制请求期动态执行：仅在学生显式打开 /demo/downloads 时拉取发布信息，避免构建期预渲染或入口预取。
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
	title: "下载豁然",
	description: "下载豁然桌面版安装包，或继续网页版示范课、按自托管说明部署个人版。",
};

function isValidDesktopAsset(asset: DesktopAsset | undefined): asset is DesktopAsset {
	return Boolean(
		asset &&
			typeof asset.name === "string" &&
			asset.name.trim() &&
			typeof asset.url === "string" &&
			asset.url.trim() &&
			typeof asset.size === "number" &&
			Number.isFinite(asset.size) &&
			asset.size > 0 &&
			(asset.sha256 === undefined || typeof asset.sha256 === "string"),
	);
}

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

	if (release.status === "available") {
		const downloads = release.downloads as Partial<typeof release.downloads> | undefined;
		const assets: Array<DesktopAsset | undefined> = [
			downloads?.mac,
			downloads?.windows,
			downloads?.appImage,
			downloads?.deb,
		];
		// 发布数据缺少版本或任一真实文件信息时按文件不完整处理，不渲染不可用下载。
		if (
			typeof release.version !== "string" ||
			!release.version.trim() ||
			assets.length !== 4 ||
			!assets.every(isValidDesktopAsset)
		) {
			release = { status: "incomplete" };
		}
	}

	return <DesktopDownloadsContent release={release} />;
}
