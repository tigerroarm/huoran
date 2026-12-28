/**
 * 公开下载页与服务端共用的桌面发布契约（纯类型，浏览器安全）。
 */

export type DesktopAsset = {
	name: string;
	size: number;
	url: string;
	sha256?: string;
};

export type DesktopRelease =
	| { status: "unpublished" | "unavailable" | "incomplete" }
	| {
		status: "available";
		version: string;
		preview?: { releaseUrl: string };
		downloads: {
			mac: DesktopAsset;
			windows: DesktopAsset;
			appImage: DesktopAsset;
			deb: DesktopAsset;
		};
	};
