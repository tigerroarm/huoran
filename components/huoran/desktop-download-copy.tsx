"use client";

import { useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type CopyState = "idle" | "copied" | "error";

/**
 * 可复制 SHA-256 校验值按钮：
 * 仅在 available 状态下由下载视图渲染，不发起任何网络请求。
 */
export function CopyChecksumButton({
	value,
	platformKey,
	platformName,
	className,
}: {
	value: string;
	platformKey: string;
	platformName: string;
	className?: string;
}) {
	const [state, setState] = useState<CopyState>("idle");

	const copy = async () => {
		try {
			const clipboard =
				(typeof navigator !== "undefined" ? navigator.clipboard : undefined) ??
				(typeof window !== "undefined" ? window.navigator?.clipboard : undefined);
			if (!clipboard || typeof clipboard.writeText !== "function") {
				throw new Error("clipboard unavailable");
			}
			await clipboard.writeText(value);
			setState("copied");
		} catch {
			setState("error");
		}
	};

	return (
		<Button
			type="button"
			variant="ghost"
			size="sm"
			onClick={() => void copy()}
			aria-label={`复制 ${platformName} 的 SHA-256 校验值`}
			data-testid={`copy-checksum-${platformKey}`}
			className={cn("min-h-11 shrink-0 gap-1.5 px-2 text-xs sm:min-h-8", className)}
		>
			{state === "copied" ? (
				<CheckIcon className="size-3.5" aria-hidden="true" />
			) : (
				<CopyIcon className="size-3.5" aria-hidden="true" />
			)}
			<span aria-live="polite">
				{state === "copied" ? "已复制" : state === "error" ? "复制失败" : "复制"}
			</span>
		</Button>
	);
}
