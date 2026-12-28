import { useState } from "react";
import { ArrowRight, BookOpen, ChevronRight, Clock3, FilePlus, FileText, PencilLine, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PlainMathText } from "@/components/plain-math-text";
import { LEARNING_STAGE_LABEL, type CoursePack } from "@/src/core";
import { builtins, type StudyData, type studyOverview } from "./learning";

export type Section = "首页" | "我的课程" | "我的资料" | "错题本" | "复习";
export type Overview = ReturnType<typeof studyOverview>;

export function Schedule({ overview, start, minutes, setMinutes }: {
	overview: Overview; start: (id: string) => void; minutes: number; setMinutes: (m: number) => void;
}) {
	return <section className="grid min-w-0 gap-2">
		<div className="flex flex-wrap items-center justify-between gap-2">
			<h2 className="font-title text-xl">今日安排</h2>
			<label className="flex min-h-11 items-center gap-1 text-sm text-[var(--text-secondary)]">
				<Clock3 className="size-4" />
				<select className="min-h-11 cursor-pointer rounded-md bg-[var(--bg-shell)] px-1 tabular-nums" aria-label="今天的学习时间" value={minutes} onChange={e => setMinutes(Number(e.target.value))}>
					{[10, 25, 45].map(m => <option key={m} value={m}>{m} 分钟</option>)}
				</select>
			</label>
		</div>
		{overview.plan.map((task, index) => {
			const id = task.questionId ?? overview.questions.find(item => item.topicId === task.topicId)?.id;
			return id && <button key={id + index} className="flex min-h-11 min-w-0 cursor-pointer items-center justify-between gap-3 rounded-lg bg-[var(--bg-canvas)] p-4 text-left hover:bg-[var(--bg-hover)]" onClick={() => start(id)}>
				<span className="min-w-0">
					<span className="text-lg font-medium">{task.title}</span>
					<span className="mt-1 block text-sm text-pretty text-[var(--text-secondary)]">{task.reason}</span>
				</span>
				<span className="flex shrink-0 items-center gap-2 text-sm whitespace-nowrap tabular-nums">{task.minutes} 分钟<ArrowRight className="size-4" /></span>
			</button>;
		})}
		{!overview.plan.length && <p className="text-base text-[var(--text-secondary)]">今天没有到期的复习。</p>}
	</section>;
}

type LibraryProps = {
	data: StudyData; overview: Overview; section: Section; start: (id: string) => void;
	add: (pack: CoursePack) => void; attach: (id: string) => void; remove: (id: string) => void;
	viewSolution: (id: string) => void;
	upload: () => void; ask: (text: string) => void; viewCourses: () => void;
};

function MaterialList({ data, attach, remove, upload }: Pick<LibraryProps, "data" | "attach" | "remove" | "upload">) {
	const [search, setSearch] = useState("");
	const results = data.materials.filter(m => (m.name + m.text).toLowerCase().includes(search.trim().toLowerCase()));
	return <>
		<div className="flex flex-wrap items-center gap-3">
			{data.materials.length > 0 && <Input type="search" value={search} aria-label="搜索标题或正文" placeholder="搜索标题或正文" className="min-h-11 min-w-0 flex-1 text-lg" onChange={e => setSearch(e.target.value)} />}
			<Button className="min-h-11" onClick={upload}><FilePlus />导入资料</Button>
		</div>
		{!data.materials.length && <p className="text-base text-[var(--text-secondary)]">支持文字版 PDF、Markdown 和 TXT。资料保存在当前浏览器。</p>}
		{data.materials.length > 0 && !results.length && <p role="status">没有找到匹配的资料。</p>}
		{results.map(m => <section key={m.id} className="grid min-w-0 grid-cols-1 gap-x-3 gap-y-2 sm:grid-cols-[1fr_auto]">
			<details className="group min-w-0 open:col-span-full">
				<summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-lg font-medium [&::-webkit-details-marker]:hidden">
					<FileText className="size-5 shrink-0 text-[var(--text-secondary)]" />
					<span className="min-w-0">{m.name}</span><ChevronRight className="size-4 shrink-0 group-open:rotate-90" />
				</summary>
				<div className="max-h-96 overflow-auto rounded-lg bg-[var(--bg-canvas)] p-4 sm:p-6" tabIndex={0}>
					<p className="lh-prose lh-reading whitespace-pre-wrap">{m.text}</p>
				</div>
			</details>
			<div className="flex flex-wrap items-center gap-2">
				<Button variant="outline" className="min-h-11 sm:min-h-9" onClick={() => attach(m.id)}><BookOpen />按资料学习</Button>
				<Button title="删除资料" aria-label="删除资料" variant="ghost" size="icon" className="size-11" onClick={() => remove(m.id)}><Trash2 /></Button>
			</div>
		</section>)}
	</>;
}

function Mistakes({ overview, start, viewSolution }: Pick<LibraryProps, "overview" | "start" | "viewSolution">) {
	return <>{[...overview.mistakes.values()].sort((a,b) => b.at - a.at).map(a => {
		const q = overview.questions.find(item => item.id === a.questionId);
		const topic = overview.topics.find(item => item.id === a.topicId);
		if (!q) return null;
		return <article key={a.id} className="grid min-w-0 grid-cols-1 gap-4 rounded-lg bg-[var(--bg-canvas)] p-4 sm:p-6">
			<header className="flex flex-wrap items-baseline justify-between gap-2">
				<h2 className="font-title text-lg">{topic?.title}</h2>
				<time className="text-sm tabular-nums text-[var(--text-secondary)]">{new Date(a.at).toLocaleDateString("zh-CN")}</time>
			</header>
			<p className="lh-prose lh-reading"><PlainMathText text={q.prompt} /></p>
			<dl className="grid min-w-0 gap-3">
				{[["我的答案", q.options[a.choice]], ["我的思路", a.reasoning]].map(([label, value]) => value && (
					<div key={label} className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
						<dt className="pt-1 text-sm text-[var(--text-secondary)]">{label}</dt>
						<dd className="lh-prose lh-reading whitespace-pre-wrap"><PlainMathText text={value} /></dd>
					</div>
				))}
			</dl>
			<details className="group min-w-0" onToggle={event => {
				if (event.currentTarget.open) viewSolution(q.id);
			}}>
				<summary className="flex min-h-11 w-fit cursor-pointer list-none items-center gap-1 text-sm font-medium sm:min-h-9 [&::-webkit-details-marker]:hidden">
					查看错因与解析<ChevronRight className="size-4 group-open:rotate-90" />
				</summary>
				<p className="mb-3 text-sm text-[var(--text-secondary)]">查看后 24 小时内重做这道题，不计为独立作答。</p>
				{a.error && <p className="lh-prose lh-reading mb-3"><PlainMathText text={a.error} /></p>}
				<h3 className="mb-1 text-sm font-semibold text-[var(--text-secondary)]">正确答案 {String.fromCharCode(65 + a.answer)}</h3>
				<p className="lh-prose lh-reading whitespace-pre-wrap"><PlainMathText text={a.explanation} /></p>
			</details>
			<Button variant="outline" className="min-h-11 justify-self-start sm:min-h-10" onClick={() => start(q.id)}><RotateCcw />重练这道题</Button>
		</article>;
	})}</>;
}

export function Library(props: LibraryProps) {
	const { data, overview, section, start, add, ask, viewCourses } = props;
	if (section === "我的资料") return <MaterialList {...props} />;
	if (section === "错题本" && overview.mistakes.size) return <Mistakes overview={overview} start={start} viewSolution={props.viewSolution} />;
	if (section === "错题本" || section === "复习") {
		const next = overview.topics.filter(t => t.dueAt && t.dueAt > overview.now).sort((a,b) => a.dueAt! - b.dueAt!);
		return <section className="space-y-4">
			{section === "错题本" && <p className="text-base text-[var(--text-secondary)]">目前没有待订正的错题。</p>}
			{section === "复习" && next.length > 0 && <>
				<h2 className="font-title text-lg">接下来要复习</h2>
				{next.map(t => <div key={t.id} className="flex justify-between gap-3 text-base">
					<span>{t.title}</span><span className="shrink-0 tabular-nums text-[var(--text-secondary)]">{new Date(t.dueAt!).toLocaleDateString("zh-CN")}</span>
				</div>)}
			</>}
			<Button variant="outline" className="min-h-11" onClick={viewCourses}><BookOpen />去课程练习</Button>
		</section>;
	}
	const available = builtins.filter(b => !data.courses.some(c => c.pack.title === b.title));
	return <>
		{overview.courses.map(course => <section key={course.id} className="grid min-w-0 gap-4">
			<header>
				<h2 className="font-title text-xl">{course.title}</h2>
				{course.goal && <p className="lh-reading mt-1 text-base text-[var(--text-secondary)]">{course.goal}</p>}
			</header>
			{overview.topics.filter(t => t.courseId === course.id).map(t => {
				const questions = overview.questions.filter(q => q.topicId === t.id);
				const q = questions.find(item => !data.attempts.some(a => a.questionId === item.id)) ?? questions[0];
				return <div key={t.id} className="flex min-w-0 flex-col items-start justify-between gap-2 sm:flex-row sm:items-center sm:gap-5">
					<div className="min-w-0">
						<h3 className="text-lg font-medium">{t.title}</h3>
						<p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm text-[var(--text-secondary)]">
							<span>{LEARNING_STAGE_LABEL[t.stage]}</span>
							{t.activeErrors > 0 && <span>{t.activeErrors} 道错题待订正</span>}
							{t.dueAt && <span className="whitespace-nowrap tabular-nums">{new Date(t.dueAt).toLocaleDateString("zh-CN")} 复习</span>}
						</p>
						{t.attempts > 0 && <details className="group text-sm text-[var(--text-secondary)]">
							<summary className="flex min-h-11 w-fit cursor-pointer list-none items-center gap-1 sm:min-h-8 [&::-webkit-details-marker]:hidden">
								查看判断依据<ChevronRight className="size-4 group-open:rotate-90" />
							</summary>
							<p className="lh-reading text-base">{t.reason}</p>
						</details>}
					</div>
					<div className="flex flex-wrap gap-2 sm:shrink-0">
						<Button variant="ghost" className="min-h-11 sm:min-h-9" onClick={() => ask("请结合我的作答记录，讲解「" + course.title + "」里的「" + t.title + "」。")}><BookOpen />讲解</Button>
						{q && <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={() => start(q.id)}><PencilLine />练习</Button>}
					</div>
				</div>;
			})}
		</section>)}
		{!!available.length && <section className="grid min-w-0 gap-4">
			<h2 className="font-title text-xl">免密钥课程</h2>
			{available.map(b => <div key={b.title} className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[var(--bg-canvas)] p-4 sm:p-5">
				<div>
					<h3 className="text-lg font-medium">{b.title}</h3>
					<p className="mt-1 flex flex-wrap gap-x-3 text-sm tabular-nums text-[var(--text-secondary)]">
						<span>{b.topics.length} 个知识点</span><span>{b.topics.reduce((n,t) => n+t.questions.length,0)} 道题</span>
					</p>
				</div>
				<Button className="min-h-11 sm:min-h-10" variant="outline" onClick={() => add(b)}><BookOpen />开始学习</Button>
			</div>)}
		</section>}
	</>;
}
