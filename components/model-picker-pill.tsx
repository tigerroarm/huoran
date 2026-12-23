"use client";

import type { ComponentProps } from "react";

/** The core and controlled plugin pickers share the very same trigger renderer. */
export function ModelPickerPill({ children, ...props }: ComponentProps<"button">) {
	return <button type="button" {...props}
		className="flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 font-ui text-xs transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]">
		<span className="text-[var(--text-primary)]">{children}</span>
		<span aria-hidden className="text-xs text-[var(--text-muted)]">▾</span>
	</button>;
}
