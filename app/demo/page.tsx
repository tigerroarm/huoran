import type { Metadata } from "next";
import { DemoPageChrome } from "@/components/huoran/demo-page-chrome";
import { parseDemoStep } from "@/components/huoran/demo-lesson-state";

export const metadata: Metadata = {
	title: "示范课：为什么导数能表示瞬时速度？",
	description: "无需配置密钥、完全离线的 1 分钟互动示范课：拖动观察加速小车与割线逼近切线，完成概念检验与错题复练。",
};

/**
 * 离线示范课入口页：支持 `/demo` 与 `/demo?step=practice` 等步骤直达。
 * 遵循 Next.js 16 约定通过 async `searchParams` 读取查询参数。
 */
export default async function DemoPage({
	searchParams,
}: {
	searchParams: Promise<{ step?: string | string[] }>;
}) {
	const params = await searchParams;
	const initialStep = parseDemoStep(params?.step);
	return <DemoPageChrome initialStep={initialStep} />;
}
