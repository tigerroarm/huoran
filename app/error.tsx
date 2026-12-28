"use client";

import Link from "next/link";
import { RotateCcwIcon } from "lucide-react";

export default function GlobalError({
	error,
	reset,
}: {
	error: Error & { digest?: string };
	reset: () => void;
}) {
	return (
		<main className="grid min-h-dvh place-items-center bg-[var(--bg-shell)] px-6 py-16 text-[var(--text-primary)]">
			<section className="w-full max-w-md rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-8 shadow-[var(--shadow-card)]">
				<p className="lh-tabular font-mono text-[12.5px] font-medium text-[var(--semantic-stuck)]">
					Error · 页面异常
				</p>
				<h1
					className="mt-3 text-[26px] font-semibold leading-[1.3] tracking-[-0.02em] text-[var(--text-primary)]"
					style={{ fontFamily: "var(--font-title)" }}
				>
					页面暂时出了点问题
				</h1>
				<p className="mt-3 text-[15px] leading-[1.7] text-[var(--text-secondary)]">
					本地学习记录并未丢失。可以点击重试刷新当前视图，或先返回工作台继续学习。
				</p>
				{error?.digest && (
					<p className="lh-tabular mt-4 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono text-[12.5px] text-[var(--text-muted)]">
						摘要编号：{error.digest}
					</p>
				)}
				<div className="mt-6 flex flex-wrap items-center gap-2.5 border-t border-[var(--border-hairline)] pt-5">
					<button
						type="button"
						onClick={reset}
						className="inline-flex h-9.5 cursor-pointer items-center gap-2 rounded-[9px] bg-[var(--accent-ink)] px-4 text-[13.5px] font-medium text-[var(--bg-shell)] transition-opacity hover:opacity-90"
					>
						<RotateCcwIcon className="size-4" />
						<span>重试</span>
					</button>
					<Link
						href="/"
						className="inline-flex h-9.5 items-center rounded-[9px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 text-[13.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
					>
						回到工作台
					</Link>
				</div>
			</section>
		</main>
	);
}
