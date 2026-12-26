"use client";

import { SidebarToggle, useSidebar } from "@/components/sidebar";
import { DemoLesson } from "./demo-lesson";
import type { DemoStep } from "./demo-lesson-state";

/**
 * `/demo` 路由在完整应用外壳内的轻薄桥接层：
 * - 负责接入全局侧栏开关并在侧栏展开时隐藏页眉重复品牌标识，与 page-shell 保持一致。
 * - `DemoLesson` 本体保持零全局上下文依赖，公开独立版可直接导入使用。
 */
export function DemoPageChrome({ initialStep }: { initialStep?: DemoStep }) {
	const { open, overlay } = useSidebar();
	const showBrand = !open || overlay;

	return (
		<DemoLesson
			initialStep={initialStep}
			homeHref="/"
			showHeader
			showBrand={showBrand}
			headerLeading={<SidebarToggle />}
		/>
	);
}
