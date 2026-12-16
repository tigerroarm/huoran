"use client";

import { SettingsIcon } from "lucide-react";
import { useSettingsDialog } from "@/components/settings/settings-dialog-context";

export function HuoranSettingsButton({ size }: { size: "size-8" | "size-11" }) {
	const { open } = useSettingsDialog();
	return (
		<button
			type="button"
			data-testid="huoran-settings-entry"
			aria-label="设置"
			aria-haspopup="dialog"
			onClick={() => open()}
			className={`grid ${size} place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2`}
		>
			<SettingsIcon className="size-4" aria-hidden="true" />
		</button>
	);
}
