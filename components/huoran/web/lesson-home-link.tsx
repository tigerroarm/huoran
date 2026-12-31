"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PUBLIC_DEMO_DOWNLOADS_PATH } from "../public-demo-contract";

export function LessonHomeLink() {
	// 下载页自带网页版入口，只有示范课需要返回学习首页的导航。
	const path = usePathname()?.replace(/\/+$/, "");
	// Whiteboard has a compact contextual return link; do not duplicate it.
	if (path === PUBLIC_DEMO_DOWNLOADS_PATH || path === "/demo/whiteboard") return null;
	return (
		<Link href="/" prefetch={false} data-web-home className="mb-2 inline-flex min-h-11 items-center gap-2 self-start text-sm font-medium hover:underline">
			<ArrowLeft className="size-4" />回到学习首页
		</Link>
	);
}
