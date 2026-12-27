import type { Metadata } from "next";
import { isPublicDemo } from "@/src/server";
import { DemoLab } from "@/components/huoran/demo-lab";
import { parseDemoLabLesson } from "@/components/huoran/demo-lab-data";

export const metadata: Metadata = {
	title: "物理与编程互动短课：欧姆定律与二分查找",
	description: "无需配置密钥、纯本地运行的物理与编程短课：动手调节直流电路与单步跟踪二分查找，并完成换例检验。",
};

/**
 * 免密钥物理/编程短课入口页：
 * - `/demo/lab` 默认进入欧姆定律；`/demo/lab?lesson=ohms-law` 与 `/demo/lab?lesson=binary-search` 可直达对应短课。
 * - 公开模式与私人模式共用零 Provider / 零后台请求的 `DemoLab`：公开模式复用上层 `PublicDemoShell` 页眉并隐藏私有根路径。
 */
export default async function DemoLabPage({
	searchParams,
}: {
	searchParams: Promise<{ lesson?: string | string[] }>;
}) {
	const params = await searchParams;
	const initialLesson = parseDemoLabLesson(params?.lesson);
	const publicMode = isPublicDemo();

	return (
		<DemoLab
			initialLesson={initialLesson}
			showHeader={!publicMode}
			homeHref={publicMode ? null : "/"}
		/>
	);
}
