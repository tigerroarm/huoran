"use client";

import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Crisp matte inline two-step confirmation replacing native `window.confirm`.
 * Stays within the surrounding hairline layout with zero modal dimming.
 */
export function ConfirmInline({
	trigger,
	ariaLabel,
	prompt,
	confirmLabel = "确认删除",
	cancelLabel = "取消",
	tone = "danger",
	triggerClassName,
	className,
	onConfirm,
	onOpenChange,
}: {
	trigger: ReactNode;
	ariaLabel: string;
	prompt?: string;
	confirmLabel?: string;
	cancelLabel?: string;
	tone?: "danger" | "default";
	triggerClassName?: string;
	className?: string;
	onConfirm: () => void | Promise<void>;
	onOpenChange?: (open: boolean) => void;
}) {
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);

	const setExpanded = (next: boolean) => {
		setOpen(next);
		onOpenChange?.(next);
	};

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.stopPropagation();
				setOpen(false);
				onOpenChange?.(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [open, onOpenChange]);

	const handleConfirm = async () => {
		if (busy) return;
		setBusy(true);
		try {
			await onConfirm();
			setExpanded(false);
		} finally {
			setBusy(false);
		}
	};

	if (!open) {
		return (
			<button
				type="button"
				aria-label={ariaLabel}
				onClick={() => setExpanded(true)}
				className={triggerClassName}
			>
				{trigger}
			</button>
		);
	}

	return (
		<span
			role="group"
			aria-label={prompt || ariaLabel}
			className={cn(
				"inline-flex flex-wrap items-center gap-1.5 rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-1 text-[11.5px]",
				className,
			)}
		>
			{prompt && <span className="px-0.5 text-[var(--text-secondary)]">{prompt}</span>}
			<button
				type="button"
				disabled={busy}
				onClick={() => void handleConfirm()}
				className={cn(
					"rounded-[6px] px-2 py-0.5 font-medium transition-opacity hover:opacity-90 disabled:opacity-50",
					tone === "danger"
						? "bg-[var(--semantic-stuck)] text-[var(--bg-canvas)]"
						: "bg-[var(--accent-primary)] text-[var(--bg-canvas)]",
				)}
			>
				{busy ? "处理中…" : confirmLabel}
			</button>
			<button
				type="button"
				disabled={busy}
				onClick={() => setExpanded(false)}
				className="rounded-[6px] px-2 py-0.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
			>
				{cancelLabel}
			</button>
		</span>
	);
}
