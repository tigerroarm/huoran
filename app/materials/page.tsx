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
 * - Next.js 16 的 `searchParams` 为 Promise，需 `await` 解析 `?id=&line=&page=&q=` 实现引用直达；
 * - 同事分支将扩展 `HuoranPageShell` 的 `active` 联合类型加入 `"/materials"`，此处仅作窄类型断言以保证当前独立分支 `tsc --noEmit` 通过且运行时精确传入 `"/materials"`。
 */
export default async function MaterialsPage({
	searchParams,
}: {
	searchParams: Promise<{
		id?: string | string[];
		line?: string | string[];
		page?: string | string[];
		q?: string | string[];
	}>;
}) {
	const rawParams = await searchParams;
	const initialLocation = parseMaterialLocationParams(rawParams);
	const initialConfigured = slotsConfigured(readSettingsRecord()?.models);
	const activeRoute = "/materials" as Parameters<typeof HuoranPageShell>[0]["active"];

	return (
		<HuoranPageShell active={activeRoute}>
			<HuoranPageHeader
				kicker="资料库"
				title="学习资料"
				description="上传课件、教材、讲义或字幕，按目录与页/行精准定位原文；可一键生成课程，或划选任意段落定向讲解与出题。"
			/>
			<MaterialWorkspacePageClient
				initialConfigured={initialConfigured}
				initialLocation={initialLocation}
			/>
		</HuoranPageShell>
	);
}
