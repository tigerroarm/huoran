/**
 * 桌面发布资产清单：发布门禁脚本与公开下载页共用。
 * 保持无 fs/YAML 等运行时依赖，避免把校验脚本的 Node 依赖引入应用服务端。
 */

/** electron-builder.yml 的 productName，所有安装包文件名都带这个名字。 */
export const PRODUCT_NAME = "Huoran";

/** 单个版本应包含的 11 个文件（含更新源与 blockmap）。 */
export type ExpectedAssets = {
	version: string;
	mac: { dmg: string; zip: string; feed: string };
	win: { exe: string; feed: string };
	linux: { appImage: string; deb: string; feed: string };
	/** 发布中必须恰好包含且不能多出的资产名。 */
	files: string[];
};

/** 已安装的 builder 对该仓库配置实际产出的精确资产清单。 */
export function expectedAssets(version: string): ExpectedAssets {
	const mac = {
		dmg: `${PRODUCT_NAME}-${version}-arm64.dmg`,
		zip: `${PRODUCT_NAME}-${version}-arm64-mac.zip`,
		feed: "latest-mac.yml",
	};
	const win = {
		exe: `${PRODUCT_NAME}-${version}-x64-setup.exe`,
		feed: "latest.yml",
	};
	const linux = {
		appImage: `${PRODUCT_NAME}-${version}-x86_64.AppImage`,
		deb: `${PRODUCT_NAME}-${version}-amd64.deb`,
		feed: "latest-linux.yml",
	};
	// dmg、mac zip、NSIS exe 带差分更新 blockmap；AppImage/deb 在
	// app-builder-lib 26.15.3 中不产出 blockmap。
	const blockmaps = [mac.dmg, mac.zip, win.exe].map((name) => `${name}.blockmap`);
	return {
		version,
		mac,
		win,
		linux,
		files: [mac.dmg, mac.zip, win.exe, linux.appImage, linux.deb, ...blockmaps, mac.feed, win.feed, linux.feed],
	};
}
