import { useEffect, useRef, useState } from "react";
import { ArrowRight, CheckCircle2, Lightbulb, MessageCircleQuestion, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlainMathText } from "@/components/plain-math-text";
import { Textarea } from "@/components/ui/textarea";
import { LEARNING_STAGE_LABEL, type GradedAttempt, type LearningTopic } from "@/src/core";
import { grade, type Question, type StudyData } from "./learning";

export function Practice({ q, topic, data, save, next, ask }: {
	q: Question; topic: LearningTopic; data: StudyData; save: (value: StudyData) => void;
	next: () => void; ask: (text: string) => void;
}) {
	const [choice, choose] = useState<number>();
	const [reason, explain] = useState("");
	const [guessed, guess] = useState(false);
	const [hint, reveal] = useState(false);
	const [result, show] = useState<GradedAttempt>();
	const feedback = useRef<HTMLHeadingElement>(null);
	useEffect(() => {
		if (!result) return;
		feedback.current?.focus({ preventScroll: true });
		feedback.current?.scrollIntoView({ block: "start" });
	}, [result]);

	function submit() {
		if (choice === undefined || result) return;
		const attempt = grade(data, q, topic, choice, guessed, reason.trim());
		save({ ...data, attempts: [...data.attempts, attempt] });
		show(attempt);
	}
	return <section className="grid min-w-0 grid-cols-1 gap-5">
		<header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
			<h1 className="font-title text-2xl">{topic.title}</h1>
			<span className="text-sm text-[var(--text-secondary)]">{LEARNING_STAGE_LABEL[topic.stage]}</span>
		</header>
		<p className="lh-prose lh-reading"><PlainMathText text={q.prompt} /></p>
		<fieldset disabled={!!result} className="grid min-w-0 grid-cols-1 gap-2" aria-label="选择答案">
			{q.options.map((option, i) => <label key={i} className="flex min-h-11 min-w-0 cursor-pointer items-start gap-3 rounded-md border bg-[var(--bg-canvas)] p-3 has-checked:border-[var(--accent-primary)] has-disabled:cursor-default">
				<input className="mt-1.5 shrink-0" type="radio" name="answer" checked={choice === i} onChange={() => choose(i)} />
				<span className="lh-prose lh-reading">{String.fromCharCode(65 + i)}. <PlainMathText text={option} /></span>
				{result && q.answer === i && <CheckCircle2 className="ml-auto mt-1 size-5 shrink-0 text-[var(--semantic-mastered)]" aria-label="正确选项" />}
			</label>)}
		</fieldset>
		{hint && q.hint && <p className="lh-prose lh-reading" role="status"><strong>提示　</strong><PlainMathText text={q.hint} /></p>}
		{!result ? <>
			<Textarea className="bg-[var(--bg-canvas)] text-lg" placeholder="我的思路（选填）" aria-label="我的思路" value={reason} maxLength={2000} onChange={e => explain(e.target.value)} />
			<div className="flex flex-wrap items-center gap-3 text-sm">
				<label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={guessed} onChange={e => guess(e.target.checked)} />我是猜的</label>
				{q.hint && !hint && <Button className="min-h-11" variant="ghost" onClick={() => {
					save({ ...data, hints: { ...data.hints, [q.id]: Date.now() } }); reveal(true);
				}}><Lightbulb />提示</Button>}
				<Button className="ml-auto min-h-11" disabled={choice === undefined} onClick={submit}>提交答案</Button>
			</div>
		</> : <div className="grid min-w-0 grid-cols-1 gap-5">
			<div>
				<h2 ref={feedback} tabIndex={-1} className="flex scroll-mt-6 flex-wrap items-center gap-2 font-title text-lg outline-none">
					{result.correct ? <CheckCircle2 className="size-5 text-[var(--semantic-mastered)]" /> : <RotateCcw className="size-5 text-[var(--semantic-stuck)]" />}
					{result.correct ? "答对了" : "已加入错题本"}
					<span className="font-ui text-sm whitespace-nowrap text-[var(--text-secondary)]">正确答案 {String.fromCharCode(65 + q.answer)}</span>
				</h2>
				{result.correct && <p className="lh-reading mt-1 text-sm text-[var(--text-secondary)]">{topic.reason}</p>}
			</div>
			{[["错误原因", result.error], ["解析", q.explanation], ["我的思路", result.reasoning]].map(([title, text]) => text && <section key={title}>
				<h3 className="mb-1 text-sm font-semibold text-[var(--text-secondary)]">{title}</h3>
				<p className="lh-prose lh-reading whitespace-pre-wrap"><PlainMathText text={text} /></p>
			</section>)}
			<div className="flex flex-wrap justify-between gap-2">
				<Button variant="outline" className="min-h-11" onClick={() => ask(["请分析我的解题思路，再给我一个提示。", q.prompt, ...q.options, "我的答案为" + q.options[result.choice], reason, "参考解析", q.explanation].join("\n"))}><MessageCircleQuestion />请老师讲解</Button>
				<Button className="min-h-11" onClick={next}>继续练习<ArrowRight /></Button>
			</div>
		</div>}
	</section>;
}
