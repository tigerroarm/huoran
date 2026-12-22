import { useState } from "react";
import { ArrowRightIcon, ChevronUpIcon } from "lucide-react";

const answers = [
	{
		label: "这 10 秒的平均速度",
		result: "还差一点",
		reason: "算平均速度，要把这段路程除以 10 秒。再想想，车速表显示的是哪一刻的速度？",
	},
	{
		label: "第 10 秒末的瞬时速度",
		result: "答对了",
		reason: "测速的时间段越短，平均速度就越接近这一刻的速度。这个极限就是路程对时间的导数。",
	},
] as const;

export function Trial() {
	const [choice, setChoice] = useState<(typeof answers)[number] | null>(null);
	return (
		<section id="trial" className="lh-card mt-6 rounded-2xl p-4 sm:p-5 tabular-nums" aria-labelledby="trial-title">
			<div className="flex items-baseline justify-between gap-2">
				<h2 id="trial-title" className="lh-display-soft grow text-[24px]">骑车看速度</h2>
				<span aria-hidden="true" className="whitespace-nowrap text-lg font-medium text-[var(--lh-clay-deep)]">
					<span className="text-[32px] font-semibold leading-none">6</span> 米/秒
				</span>
			</div>
			{/* 题目只给出末时刻的读数。刻度表示时间，不能据此补画速度变化。 */}
			<div aria-hidden="true" className="mt-3 text-base text-muted-foreground">
				<div className="flex items-end justify-between border-b border-current">
					{Array.from({ length: 10 }, (_, second) => (
						<span key={second} className={second % 5 === 0 ? "h-4 w-px bg-current" : "h-2 w-px bg-current"} />
					))}
					<span className="relative h-6 w-px bg-current text-[var(--lh-clay-deep)]">
						<span className="absolute -bottom-1 -left-1 size-2 rounded-full bg-current" />
					</span>
				</div>
				<div className="mt-1 grid grid-cols-3">
					<span>0 秒</span>
					<span className="text-center">5 秒</span>
					<span className="text-right font-semibold text-[var(--lh-clay-deep)]">10 秒</span>
				</div>
			</div>
			<fieldset className="mt-4 min-w-0">
				<legend className="w-full text-pretty text-base leading-7">
					你骑车加速，<span className="whitespace-nowrap">第 10 秒末</span>车速表显示 <span className="whitespace-nowrap">6 米/秒。</span>
					<span className="whitespace-nowrap">这个读数表示什么？</span>
				</legend>
				<details className="group mt-3" onKeyDown={event => {
					if (event.key !== "Escape" || !event.currentTarget.open || event.defaultPrevented) return;
					event.preventDefault();
					event.currentTarget.open = false;
					event.currentTarget.querySelector("summary")?.focus();
				}}>
					<summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 rounded-lg">
						<span className="inline-flex min-h-12 items-center gap-3 rounded-lg bg-foreground px-4 font-medium text-background group-open:hidden">
							免密钥试学 <ArrowRightIcon aria-hidden="true" className="size-4" />
						</span>
						<span className="hidden items-center gap-1 text-base group-open:inline-flex">
							收起选项 <ChevronUpIcon aria-hidden="true" className="size-4" />
						</span>
						<span className="text-base text-muted-foreground">不写入学习记录</span>
					</summary>
					<div className="grid gap-2 sm:grid-cols-2">
						{answers.map((answer, index) => (
							<button key={answer.label} type="button" aria-pressed={choice === answer} onClick={() => setChoice(answer)}
								className="flex min-h-12 items-center gap-3 rounded-md border bg-card px-3 py-2 text-left aria-pressed:bg-foreground aria-pressed:font-semibold aria-pressed:text-background">
								<span className="font-semibold">{index === 0 ? "A" : "B"}</span>
								{answer.label}
							</button>
						))}
					</div>
					<p role="status" aria-atomic="true" className="mt-3 min-h-12 text-pretty text-base leading-6">
						{choice ? <><strong>{choice.result}。</strong>{choice.reason}</> : "选一项看解析，可以改选。"}
					</p>
				</details>
			</fieldset>
		</section>
	);
}
