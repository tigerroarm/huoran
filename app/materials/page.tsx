import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { HuoranPageHeader, HuoranPageShell } from "@/components/huoran/page-shell";
import { parseMaterialLocationParams } from "@/components/huoran/material-types";
import { MaterialWorkspacePageClient } from "@/components/huoran/material-workspace";
import { slotsConfigured } from "@/src/core";
import { readSettingsRecord } from "@/src/server";

export const dynamic = "force-dynamic";

export const metadata = {
	title: "学习资料",
	description: "上传并阅读课件、教材与笔记，支持目录定位、全库检索、生成课程与按选中原文定向讲解出题。",
};

/**
 * `/materials` 页面入口。
 *
 * 关键约束：
 * - 公开示范模式下必须先于 `searchParams` 解析与本地设置读取重定向到 `/demo`；
 * - Next.js 16 的 `searchParams` 为 Promise，需 `await` 解析 `?id=&line=&page=&revision=&q=` 实现引用直达。
 */
export default async function MaterialsPage({
	searchParams,
}: {
	searchParams: Promise<{
		id?: string | string[];
		line?: string | string[];
		page?: string | string[];
		revision?: string | string[];
		focus?: string | string[];
		q?: string | string[];
	}>;
}) {
	redirectIfPublicDemo();
	const rawParams = await searchParams;
	const initialLocation = parseMaterialLocationParams(rawParams);
	const initialConfigured = slotsConfigured(readSettingsRecord()?.models);

	return (
		<HuoranPageShell active="/materials">
			<HuoranPageHeader
				kicker="资料库"
				title="学习资料"
				description="上传课件、教材、讲义或字幕。按目录、页码或行号查看原文，也可以生成课程，或选中一段文字进行讲解和出题。"
			/>
			<MaterialWorkspacePageClient
				initialConfigured={initialConfigured}
				initialLocation={initialLocation}
			/>
		</HuoranPageShell>
	);
}
