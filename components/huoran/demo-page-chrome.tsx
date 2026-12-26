"use client";

import { SidebarToggle, useSidebar } from "@/components/sidebar";
import { DemoLesson } from "./demo-lesson";
import type { DemoStep } from "./demo-lesson-state";

/**
 * `/demo` 路由在私人完整应用外壳内的轻薄桥接层：
 * - 负责接入全局侧栏开关，并在侧栏展开时隐藏页眉重复品牌标识，与 page-shell 保持一致。
 * - 注入私人环境入口（返回首页 `/` 与演示后进入 `/courses` 继续练习）。
 * - 公开模式由 `app/demo/page.tsx` 直接渲染 `DemoLesson`，不会加载本文件及其侧栏依赖。
 */
export function DemoPageChrome({ initialStep }: { initialStep?: DemoStep }) {
	const { open, overlay } = useSidebar();

	return (
		<DemoLesson
			initialStep={initialStep}
			homeHref="/"
			coursesHref="/courses"
			showHeader
			showBrand={!open || overlay}
			headerLeading={<SidebarToggle />}
		/>
	);
}
