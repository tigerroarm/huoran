"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { SidebarToggle, useSidebar } from "@/components/sidebar";
import { DemoLesson } from "./demo-lesson";
import type { DemoStep } from "./demo-lesson-state";

/**
 * `/demo` 路由在私人完整应用外壳内的轻薄桥接层：
 * - 负责接入全局侧栏开关，并在侧栏展开时隐藏页眉重复品牌标识，与 page-shell 保持一致。
 * - 注入私人环境入口（返回首页 `/`、课程页 `/courses` 与 Next.js 客户端路由跳转）。
 * - 公开模式由 `app/demo/page.tsx` 直接渲染 `DemoLesson`，不会加载本文件及其侧栏/路由依赖。
 */
export function DemoPageChrome({ initialStep }: { initialStep?: DemoStep }) {
	const { open, overlay } = useSidebar();
	const router = useRouter();
	const navigate = useCallback(
		(href: string) => {
			router.push(href);
		},
		[router],
	);

	return (
		<DemoLesson
			initialStep={initialStep}
			homeHref="/"
			coursesHref="/courses"
			onNavigate={navigate}
			showHeader
			showBrand={!open || overlay}
			headerLeading={<SidebarToggle />}
		/>
	);
}
