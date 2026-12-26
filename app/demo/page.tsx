import type { Metadata } from "next";
import { isPublicDemo } from "@/src/server";
import { DemoLesson } from "@/components/huoran/demo-lesson";
import { parseDemoStep } from "@/components/huoran/demo-lesson-state";

export const metadata: Metadata = {
	title: "示范课：为什么导数能表示瞬时速度？",
	description: "无需配置密钥、完全离线的 1 分钟互动示范课：拖动观察加速小车与割线逼近切线，完成概念检验与错题复练。",
};

/**
 * 离线示范课入口页：支持 `/demo` 与 `/demo?step=practice` 等步骤直达。
 * - 公开模式：仅渲染零全局依赖的 `DemoLesson`，页眉由上层 layout 提供，不加载侧栏/Appearance chrome，
 *   也不展示无效返回首页或私有 `/courses` 链接。
 * - 私人模式：按需加载 `DemoPageChrome` 接入侧栏、返回首页与进入 `/courses` 继续练习入口。
 */
export default async function DemoPage({
	searchParams,
}: {
	searchParams: Promise<{ step?: string | string[] }>;
}) {
	const params = await searchParams;
	const initialStep = parseDemoStep(params?.step);

	if (isPublicDemo()) {
		return (
			<DemoLesson
				initialStep={initialStep}
				showHeader={false}
				homeHref={null}
				coursesHref={null}
			/>
		);
	}

	const { DemoPageChrome } = await import("@/components/huoran/demo-page-chrome");
	return <DemoPageChrome initialStep={initialStep} />;
}
