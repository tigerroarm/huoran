import { useState } from "react";
import { ArrowRight, Lightbulb, MessageCircleQuestion } from "lucide-react";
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
	function submit() {
		if (choice === undefined || result) return;
		const attempt = grade(data, q, topic, choice, guessed, reason.trim());
		save({ ...data, attempts: [...data.attempts, attempt] });
		show(attempt);
	}
	return <section className="grid gap-5">
		<h2 className="text-xl font-semibold">{topic.title} · {LEARNING_STAGE_LABEL[topic.stage]}</h2>
		<div className="text-lg leading-relaxed"><PlainMathText text={q.prompt} /></div>
		<fieldset disabled={!!result} className="grid gap-2" aria-label="选择答案">
			{q.options.map((option, i) => <label key={i} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-[var(--border-hairline)] p-3 has-checked:border-[var(--accent-primary)] has-checked:bg-[var(--bg-elevated)]">
				<input className="mt-1" type="radio" name="answer" checked={choice === i} onChange={() => choose(i)} />
				<span>{String.fromCharCode(65 + i)}. <PlainMathText text={option} /></span>
			</label>)}
		</fieldset>
		{hint && q.hint && <p><PlainMathText text={q.hint} /></p>}
		{!result ? <>
			<Textarea placeholder="我的思路（选填）" aria-label="我的思路" value={reason} maxLength={2000} onChange={e => explain(e.target.value)} />
			<div className="flex flex-wrap items-center gap-3 text-sm">
				<label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={guessed} onChange={e => guess(e.target.checked)} />我是猜的</label>
				{q.hint && !hint && <Button variant="ghost" onClick={() => {
					save({ ...data, hints: { ...data.hints, [q.id]: Date.now() } }); reveal(true);
				}}><Lightbulb />提示</Button>}
				<Button className="ml-auto min-h-11" disabled={choice === undefined} onClick={submit}>提交答案</Button>
			</div>
		</> : <div className="grid gap-3" role="status">
			<h3 className="font-semibold">{result.correct ? "答对了" : "已加入错题本"} · 正确答案 {String.fromCharCode(65 + q.answer)}</h3>
			{result.error && <PlainMathText text={result.error} />}
			<PlainMathText text={q.explanation} />
			<p className="text-sm text-[var(--text-secondary)]">{topic.reason}</p>
			<div className="flex flex-wrap justify-between gap-2">
				<Button variant="outline" onClick={() => ask(["请分析我的解题思路，再给我一个提示。", q.prompt, ...q.options, "我的答案为" + q.options[result.choice], reason, "参考解析", q.explanation].join("\n"))}><MessageCircleQuestion />请老师讲解</Button>
				<Button onClick={next}>继续练习<ArrowRight /></Button>
			</div>
		</div>}
	</section>;
}
