import Link from "next/link";

/** 豁然字标：克制的建筑感单色印记 + 中文名。 */
export function HuoranBrand({ compact = false }: { compact?: boolean }) {
	return (
		<Link href="/" className="group inline-flex items-center gap-2.5 text-foreground">
			<span
				aria-hidden="true"
				className="grid size-8 place-items-center rounded-[9px] border border-border bg-card text-[14.5px] font-semibold text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors duration-200 group-hover:border-[var(--lh-accent)] group-hover:text-[var(--lh-accent)]"
				style={{ fontFamily: "var(--font-title)" }}
			>
				豁
			</span>
			{!compact && (
				<span className="flex flex-col leading-none">
					<span className="text-[14.5px] font-medium tracking-[0.03em] text-foreground">豁然</span>
					<span className="mt-1 text-[9.5px] tracking-[0.2em] text-muted-foreground">HUORAN</span>
				</span>
			)}
		</Link>
	);
}
