import { useState } from "react";

const answers = [
	["这 10 秒的平均速度", "还差一点。平均速度要用这 10 秒骑过的路程除以 10。再看看车速表读数对应的是多久。"],
	["第 10 秒末的瞬时速度", "答对了。把测速的时间段缩得越来越短，平均速度趋近于这一刻的速度。这就是路程对时间的导数。"],
] as const;

export function Trial() {
	const [choice, setChoice] = useState<(typeof answers)[number] | null>(null);
	return (
		<details className="group my-6 border-y border-border py-4">
			<summary className="w-fit cursor-pointer list-none rounded-lg bg-foreground px-5 py-3 font-medium text-background">
				<span className="group-open:hidden">免密钥试学 · 骑车看速度</span>
				<span className="hidden group-open:inline">收起试题</span>
			</summary>
			<fieldset className="mt-5 min-w-0">
				<legend className="text-lg leading-8">你骑车加速，第 10 秒末车速表显示 6 米/秒。这个读数表示什么？</legend>
				<div className="mt-3 grid gap-2 sm:grid-cols-2">
					{answers.map(answer => (
						<button key={answer[0]} type="button" aria-pressed={choice === answer} onClick={() => setChoice(answer)}
							className="min-h-12 rounded-md border border-border bg-card px-3 text-left aria-pressed:border-foreground aria-pressed:font-bold">
							{answer[0]}
						</button>
					))}
				</div>
				<p role="status" className="mt-3 leading-7">{choice === null ? "选一个答案看解析。试题不写入学习记录。" : choice[1]}</p>
			</fieldset>
		</details>
	);
}
