"use client";

import dynamic from "next/dynamic";
import type { DemoStep } from "@/components/huoran/demo-lesson-state";

// Client Component 内的 next/dynamic 才会把 DemoPageChrome（含 Sidebar 依赖）
// 拆成独立 chunk；默认 SSR，仅私人路径渲染。
const DemoPageChrome = dynamic(() =>
	import("@/components/huoran/demo-page-chrome").then((mod) => mod.DemoPageChrome),
);

export function PrivateDemoPageLoader({ initialStep }: { initialStep?: DemoStep }) {
	return <DemoPageChrome initialStep={initialStep} />;
}
