import Link from "next/link";

/** 豁然字标：一个小小的陶土色印章 + 中文名。 */
export function HuoranBrand({ compact = false }: { compact?: boolean }) {
	return (
		<Link href="/" className="group inline-flex items-center gap-2.5 text-foreground">
			<span
				aria-hidden="true"
				className="grid size-8 place-items-center rounded-[10px] border text-[15px] font-semibold transition-transform duration-300 group-hover:-rotate-3"
				style={{
					fontFamily: "var(--font-title)",
					color: "var(--lh-clay)",
					borderColor: "color-mix(in srgb, var(--lh-clay) 38%, var(--border))",
					background: "color-mix(in srgb, var(--lh-clay) 12%, var(--card))",
				}}
			>
				豁
			</span>
			{!compact && (
				<span className="flex flex-col leading-none">
					<span className="text-[15px] tracking-[0.04em] text-foreground">豁然</span>
					<span className="mt-1 text-[10px] tracking-[0.18em] text-muted-foreground">HUORAN</span>
				</span>
			)}
		</Link>
	);
}
