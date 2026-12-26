"use client";

import Link from "next/link";
import { BookOpenIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { MaterialReference } from "@/src/core";
import { buildMaterialRefUrl } from "./material-types";

/**
 * 结构化原文锚点的统一“看原文”入口。
 * 只接受已通过 structure guard 的 materialRef，链接固定带校对 revision。
 */
export function MaterialSourceLink({
	materialRef,
	testId,
	className,
}: {
	materialRef: MaterialReference | null | undefined;
	testId?: string;
	className?: string;
}) {
	if (!materialRef) return null;
	const locationLabel = materialRef.page !== undefined
		? `第 ${materialRef.page} 页，第 ${materialRef.line} 行`
		: `第 ${materialRef.line} 行`;
	return (
		<Link
			href={buildMaterialRefUrl(materialRef)}
			data-testid={testId}
			title={`原文位置：${locationLabel}`}
			className={cn(
				"inline-flex min-h-11 items-center gap-1 rounded-md text-xs font-medium text-[var(--accent-primary)] underline-offset-4 transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] sm:min-h-8",
				className,
			)}
		>
			<BookOpenIcon aria-hidden="true" className="size-3.5 shrink-0" />
			<span>看原文</span>
		</Link>
	);
}
