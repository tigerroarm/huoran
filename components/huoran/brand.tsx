import Link from "next/link";
import { cn } from "@/lib/utils";

/** 豁然字标：克制的建筑感单色印章 + 中文衬线标识。 */
export function HuoranBrand({ compact = false, className }: { compact?: boolean; className?: string }) {
	return (
		<Link
			href="/"
			aria-label="豁然 · 返回工作台"
			className={cn("group inline-flex items-center gap-2.5 text-[var(--text-primary)]", className)}
		>
			<span
				aria-hidden="true"
				className="relative grid size-8 shrink-0 place-items-center rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[15.5px] font-bold leading-none text-[var(--text-primary)] shadow-[var(--shadow-card)] transition-[border-color,color,transform] duration-150 group-hover:border-[var(--accent-primary)] group-hover:text-[var(--accent-primary)]"
				style={{ fontFamily: "var(--font-title)" }}
			>
				<span className="pointer-events-none absolute top-[3.5px] right-[3.5px] size-1.5 rounded-full bg-[var(--accent-primary)] opacity-85" />
				<span className="-translate-x-[0.5px] translate-y-[0.5px]">豁</span>
			</span>
			{!compact && (
				<span className="flex flex-col leading-none">
					<span
						className="text-[15.5px] font-semibold tracking-[0.02em] text-[var(--text-primary)]"
						style={{ fontFamily: "var(--font-title)" }}
					>
						豁然
					</span>
					<span className="mt-1 font-mono text-[12px] font-medium tracking-[0.06em] text-[var(--text-muted)]">
						Huoran
					</span>
				</span>
			)}
		</Link>
	);
}
