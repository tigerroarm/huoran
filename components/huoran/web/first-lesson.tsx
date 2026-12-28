import { ArrowUpRight, GraduationCap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DEMO_ANCHOR_T0, DEMO_INITIAL_DT, DEMO_LESSON_TITLE, demoDisplacement } from "../demo-lesson-data";

// 与示范课共用 s(t) 和起始时刻，缩略图中的两个取样点均落在曲线上。
function SecantPreview() {
	const x = (t: number) => 6 + 30 * t;
	const y = (t: number) => 54 - 9 * demoDisplacement(t);
	const t0 = DEMO_ANCHOR_T0;
	const t1 = t0 + DEMO_INITIAL_DT;
	return (
		<svg viewBox="0 0 88 64" className="w-16 shrink-0 sm:w-20" fill="none" aria-hidden="true">
			<path d="M6 4V54H84" stroke="var(--border-strong)" />
			<path d={`M6 54Q${x(1.2)} 54 ${x(2.4)} ${y(2.4)}`} stroke="var(--accent-primary)" strokeWidth="2" />
			<path d={`M${x(t0)} 54V${y(t0)}H${x(t1)}V${y(t1)}`} stroke="var(--text-secondary)" strokeDasharray="2 3" />
			<line x1={x(t0)} y1={y(t0)} x2={x(t1)} y2={y(t1)} stroke="var(--semantic-stuck)" strokeWidth="2" />
			{[t0, t1].map(t => <circle key={t} cx={x(t)} cy={y(t)} r="3" fill="var(--accent-primary)" />)}
		</svg>
	);
}

export function FirstLesson({ disabled, practice }: { disabled: boolean; practice: () => void }) {
	return (
		<section aria-label="免密钥学习" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
			<a href="/demo" target="_blank" rel="noopener noreferrer" className="group flex min-w-0 items-center gap-3 rounded-md py-2 sm:gap-4">
				<SecantPreview />
				<div>
					<p className="mb-1 text-sm text-[var(--text-secondary)]">示范课 · 约 <span className="whitespace-nowrap">1 分钟</span></p>
					<h2 className="text-base font-semibold group-hover:underline sm:text-lg">{DEMO_LESSON_TITLE}<ArrowUpRight className="inline size-4" /></h2>
				</div>
			</a>
			<Button variant="outline" className="min-h-11 w-full sm:min-h-10 sm:w-auto" disabled={disabled} onClick={practice}>
				<GraduationCap />免密钥做题
			</Button>
		</section>
	);
}
