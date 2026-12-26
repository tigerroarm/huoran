import Link from "next/link";
import { ArrowLeftIcon } from "lucide-react";

export default function NotFound() {
	return (
		<main className="grid min-h-dvh place-items-center bg-[var(--bg-shell)] px-6 py-16 text-[var(--text-primary)]">
			<section className="w-full max-w-md rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-8 shadow-[var(--shadow-card)]">
				<p className="lh-tabular font-mono text-[12.5px] font-medium text-[var(--text-muted)]">
					404 · 页面不存在
				</p>
				<h1
					className="mt-3 text-[26px] font-semibold leading-[1.3] tracking-[-0.02em] text-[var(--text-primary)]"
					style={{ fontFamily: "var(--font-title)" }}
				>
					找不到这个页面
				</h1>
				<p className="mt-3 text-[15px] leading-[1.7] text-[var(--text-secondary)]">
					可能链接已经过期，或者这篇课程画布、讲义已被移动或删除。
				</p>
				<div className="mt-6 flex items-center gap-3 border-t border-[var(--border-hairline)] pt-5">
					<Link
						href="/"
						className="inline-flex h-9.5 items-center gap-2 rounded-[9px] bg-[var(--accent-ink)] px-4 text-[13.5px] font-medium text-[var(--bg-shell)] transition-opacity hover:opacity-90"
					>
						<ArrowLeftIcon className="size-4" />
						<span>回到工作台</span>
					</Link>
				</div>
			</section>
		</main>
	);
}
