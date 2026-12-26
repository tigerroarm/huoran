"use client";

import { SettingsIcon } from "lucide-react";
import { useSettingsDialog } from "@/components/settings/settings-dialog-context";

/** 纸面页上的设置入口：打开现有设置对话框，不经过会跳走的 /settings。 */
export function HuoranSettingsButton({
	variant = "icon",
}: {
	variant?: "icon" | "text";
}) {
	const { open } = useSettingsDialog();
	if (variant === "text") {
		return (
			<button type="button" onClick={() => open()} className="hover:text-foreground">
				设置
			</button>
		);
	}
	return (
		<button
			type="button"
			aria-label="设置"
			onClick={() => open()}
			className="grid size-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
		>
			<SettingsIcon className="size-4" />
		</button>
	);
}
