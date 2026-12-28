"use client";

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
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
	const interactions = useOptionalInteractionLayers();
	const mountedRef = useRef(true);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const groupRef = useRef<HTMLSpanElement>(null);
	const confirmRef = useRef<HTMLButtonElement>(null);
	const cancelRef = useRef<HTMLButtonElement>(null);
	const restoreTriggerFocusRef = useRef(false);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	const setExpanded = (next: boolean, restoreFocus = false) => {
		if (!next && restoreFocus) {
			restoreTriggerFocusRef.current = true;
		}
		setOpen(next);
		onOpenChange?.(next);
	};

	useEffect(() => {
		if (open) {
			restoreTriggerFocusRef.current = false;
			cancelRef.current?.focus({ preventScroll: true });
			return;
		}
		if (restoreTriggerFocusRef.current) {
			restoreTriggerFocusRef.current = false;
			triggerRef.current?.focus({ preventScroll: true });
		}
	}, [open]);

	const handleGroupKeyDown = (event: ReactKeyboardEvent<HTMLSpanElement>) => {
		if (event.nativeEvent.isComposing) return;
		if (event.key === "Escape") {
			interactions?.claimEscape(event);
			event.preventDefault();
			event.stopPropagation();
			event.nativeEvent.stopPropagation();
			if (!busy) setExpanded(false, true);
			return;
		}
		if (busy) return;
		if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
			event.preventDefault();
			event.stopPropagation();
			event.nativeEvent.stopPropagation();
			const nextTarget = document.activeElement === confirmRef.current ? cancelRef.current : confirmRef.current;
			nextTarget?.focus({ preventScroll: true });
		}
	};

	const handleConfirm = async () => {
		if (busy) return;
		setBusy(true);
		try {
			await onConfirm();
			if (!mountedRef.current) return;
			const active = document.activeElement;
			const shouldRestore = !active || active === document.body || Boolean(groupRef.current?.contains(active));
			setExpanded(false, shouldRestore);
		} finally {
			if (mountedRef.current) setBusy(false);
		}
	};

	if (!open) {
		return (
			<button
				ref={triggerRef}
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
			ref={groupRef}
			role="group"
			aria-label={prompt || ariaLabel}
			onKeyDown={handleGroupKeyDown}
			className={cn(
				"inline-flex flex-wrap items-center gap-1.5 rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-1 text-[11.5px]",
				className,
			)}
		>
			{prompt && <span className="px-0.5 text-[var(--text-secondary)]">{prompt}</span>}
			<button
				ref={confirmRef}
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
				ref={cancelRef}
				type="button"
				disabled={busy}
				onClick={() => setExpanded(false, true)}
				className="rounded-[6px] px-2 py-0.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
			>
				{cancelLabel}
			</button>
		</span>
	);
}
