import { useState } from "react";
import { BookOpen, FilePlus, PencilLine, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlainMathText } from "@/components/plain-math-text";
import { LEARNING_STAGE_LABEL, type CoursePack } from "@/src/core";
import { builtins, type StudyData, type studyOverview } from "./learning";

export type Section = "首页" | "我的课程" | "我的资料" | "错题本" | "复习";
export type Overview = ReturnType<typeof studyOverview>;
export function Schedule({ overview, start, minutes, setMinutes }: {
	overview: Overview; start: (id: string) => void; minutes: number; setMinutes: (m: number) => void;
}) {
	return <section className="grid gap-2">
		<div className="flex items-center justify-between gap-2">
			<h2 className="text-lg font-semibold">今日安排</h2>
			<select className="min-h-11 rounded-md bg-[var(--bg-shell)] px-2 text-sm" aria-label="今天的学习时间" value={minutes} onChange={e => setMinutes(Number(e.target.value))}>
				{[10, 25, 45].map(m => <option key={m} value={m}>{m} 分钟</option>)}
			</select>
		</div>
		{overview.plan.map((task, index) => {
			const q = task.questionId ?? overview.questions.find(item => item.topicId === task.topicId)?.id;
			return q && <button key={index} className="flex min-h-11 items-center justify-between gap-4 border-t py-3 text-left hover:bg-[var(--bg-hover)]" onClick={() => start(q)}>
				<span>{task.title}<span className="mt-1 block text-sm text-[var(--text-secondary)]">{task.reason}</span></span>
				<span className="shrink-0 text-sm">{task.minutes} 分钟 →</span>
			</button>;
		})}
		{!overview.plan.length && <p className="text-sm text-[var(--text-secondary)]">今天暂时没有到期任务。</p>}
	</section>;
}

export function Library({ data, overview, section, start, add, attach, remove, upload, ask }: {
	data: StudyData; overview: Overview; section: Section; start: (id: string) => void; add: (pack: CoursePack) => void;
	attach: (id: string) => void; remove: (id: string) => void; upload: () => void; ask: (text: string) => void;
}) {
	const [search, setSearch] = useState("");
	if (section === "我的资料") return <>
		<div className="flex flex-wrap items-center gap-3">
			<input type="search" value={search} placeholder="搜索标题或正文" className="min-h-11 min-w-0 flex-1 rounded-md border bg-[var(--bg-canvas)] px-3" onChange={e => setSearch(e.target.value)} />
			<Button onClick={upload}><FilePlus />导入资料</Button>
		</div>
		{!data.materials.length && <p>可以导入文字版 PDF、Markdown 或 TXT。资料仅保存在此浏览器。</p>}
		{data.materials.filter(m => (m.name + m.text).toLowerCase().includes(search.toLowerCase())).map(m => <section key={m.id} className="grid gap-3 border-t pt-4">
			<details><summary className="cursor-pointer break-all font-medium">{m.name}</summary><p className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap leading-relaxed">{m.text}</p></details>
			<div className="flex gap-2"><Button variant="outline" onClick={() => attach(m.id)}><BookOpen />按资料学习</Button><Button title="删除资料" aria-label="删除资料" variant="ghost" size="icon" onClick={() => remove(m.id)}><Trash2 /></Button></div>
		</section>)}
	</>;
	if (section === "错题本" && overview.mistakes.size) return <>
		{[...overview.mistakes.values()].reverse().map(a => {
			const q = overview.questions.find(item => item.id === a.questionId);
			if (!q) return null;
			return <section key={a.id} className="grid gap-3 border-t pt-5">
				<PlainMathText text={q.prompt} />
				<p className="text-sm text-[var(--text-secondary)]">我的答案 · {q.options[a.choice]} {a.reasoning && " · " + a.reasoning}</p>
				{a.error && <PlainMathText text={a.error} />}
				<Button variant="outline" className="justify-self-start" onClick={() => start(q.id)}><RotateCcw />重练这道题</Button>
			</section>;
		})}
	</>;
	return <>
		{section === "错题本" && <p>还没有错题。先选一门课练习吧。</p>}
		{overview.courses.map(course => <section key={course.id} className="grid gap-2">
			<h2 className="text-lg font-semibold">{course.title}</h2>
			{course.goal && <p className="mb-2 text-sm text-[var(--text-secondary)]">{course.goal}</p>}
			{overview.topics.filter(t => t.courseId === course.id).map(t => {
				const questions = overview.questions.filter(q => q.topicId === t.id);
				const q = questions.find(item => !data.attempts.some(a => a.questionId === item.id)) ?? questions[0];
				return <div key={t.id} className="flex flex-wrap items-center justify-between gap-3 border-t py-3">
					<div className="min-w-0 flex-1">{t.title}<p className="mt-1 text-sm text-[var(--text-secondary)]">{LEARNING_STAGE_LABEL[t.stage]} · {t.dueAt ? new Date(t.dueAt).toLocaleDateString() + " 复习" : t.reason}</p></div>
					<Button variant="ghost" onClick={() => ask("请结合我的作答记录，讲解「" + course.title + "」里的「" + t.title + "」。")}><BookOpen />讲解</Button>
					{q && <Button variant="outline" onClick={() => start(q.id)}><PencilLine />练习</Button>}
				</div>;
			})}
		</section>)}
		{builtins.some(b => !data.courses.some(c => c.pack.title === b.title)) && <section>
			<h2 className="mb-3 text-lg font-semibold">免密钥课程</h2>
			{builtins.filter(b => !data.courses.some(c => c.pack.title === b.title)).map(b => <div key={b.title} className="flex items-center justify-between gap-3 border-t py-4">
				<div>{b.title}<p className="mt-1 text-sm text-[var(--text-secondary)]">{b.topics.length} 个知识点 · {b.topics.reduce((n,t) => n+t.questions.length,0)} 道题</p></div>
				<Button onClick={() => add(b)}><BookOpen />开始学习</Button>
			</div>)}
		</section>}
	</>;
}
