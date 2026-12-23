"use client";

import { Button } from "@/components/ui/button";

/** Recovery belongs to the transcript, never the answer dock. The caller
 * only offers it for the current saved malformed batch, not failed/aborted
 * generations or historical attempts. */
export function MalformedQuestion({ onRetry, disabled, reason }: {
	onRetry?: () => void;
	disabled?: boolean;
	reason?: string;
}) {
	return (
		<div data-testid="malformed-question" className="my-2 rounded-[10px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3 text-sm text-[var(--text-secondary)]">
			<p>这道题没能显示出来。{onRetry ? "可以重试，或直接发一句话继续。" : ""}</p>
			{onRetry && <Button type="button" variant="outline" size="xs" className="mt-2" disabled={disabled}
				title={reason ?? "请模型重新出这道题。"} data-testid="retry-malformed-question" onClick={onRetry}>
				重试这道题
			</Button>}
			{reason && <p className="mt-1 text-xs">{reason}</p>}
		</div>
	);
}
