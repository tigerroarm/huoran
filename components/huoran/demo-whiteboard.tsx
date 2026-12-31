"use client";

import { memo, useEffect, useRef, useState, type PointerEvent } from "react";
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, CircleHelpIcon, HighlighterIcon, RotateCcwIcon } from "lucide-react";
import katex from "katex";
import { boardRegion, type BoardRegion } from "@/src/core";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
	BOARD_STEPS, BOARD_QUESTION, BOARD_OPTIONS, EMPTY_BOARD_QUIZ, RETELL_POINTS,
	chooseBoardAnswer, submitBoardAnswer, requestBoardHint, retryBoardAnswer, boardAnswerFeedback,
	findBoardTarget, type BoardTarget,
} from "./demo-whiteboard-data";

type Point = { x: number; y: number };
const stepLabels = ["读题", "平均速度", "取极限"] as const;
const targetLabels = { figure: "题图", formula: "公式" } as const;

const DemoMath = memo(function DemoMath({ source }: { source: string }) {
	// Only fixed, authored expressions enter this renderer. User text never does.
	const html = katex.renderToString(source, { displayMode: true, output: "htmlAndMathml", trust: false, strict: "error" });
	return <div className="overflow-x-auto py-2 text-center [&_.katex-display]:my-0" data-testid="board-math" dangerouslySetInnerHTML={{ __html: html }} />;
});

const DisplacementFigure = memo(function DisplacementFigure({ step }: { step: number }) {
	return <svg role="img" aria-label={step === 0 ? "位移随时间平方增长，P 点坐标为一秒、一米" : step === 1 ? "P 与 Q 两点之间的割线" : "P 点的切线斜率为 2"} viewBox="0 0 430 264" className="block w-full text-[var(--text-secondary)]">
		<g stroke="var(--border-hairline)" strokeWidth="1">
			{[50, 92, 134, 176, 218].map(y => <path key={y} d={"M60 "+y+"H380"} />)}
			{[60, 140, 220, 300, 380].map(x => <path key={x} d={"M"+x+" 50V218"} />)}
		</g>
		<g stroke="currentColor" strokeWidth="1.5" fill="none"><path d="M60 38V218H395" /><path d="M56 46L60 38L64 46M387 214L395 218L387 222" /></g>
		<g fill="currentColor" fontSize="13">
			<text data-board-axis="s" x="60" y="27" textAnchor="middle">s (m)</text><text data-board-axis="t" x="405" y="205" textAnchor="end">t (s)</text>
			{[0, 1, 2, 3, 4].map(v => <text data-board-tick="s" key={v} x="49" y={222-42*v} textAnchor="end">{v}</text>)}
			{[0.5, 1, 1.5, 2].map(v => <text data-board-tick="t" key={v} x={60+160*v} y="239" textAnchor="middle">{v}</text>)}
		</g>
		<path data-testid="board-curve" d="M60 218 Q220 218 380 50" fill="none" stroke="var(--accent-primary)" strokeWidth="2.5" />
		<path d="M220 176V218M60 176H220" fill="none" stroke="currentColor" strokeDasharray="4 4" opacity=".6" />
		{step === 1 && <g stroke="var(--text-primary)" fill="none">
			<path d="M220 176L300 123.5" strokeWidth="2" strokeDasharray="4 3" />
			<path d="M220 176H300V123.5" opacity=".55" />
			<circle cx="300" cy="123.5" r="4" fill="var(--text-primary)" />
		</g>}
		{step === 2 && <path d="M140 218L380 92" stroke="var(--text-primary)" strokeWidth="2" strokeDasharray="5 3" />}
		<circle cx="220" cy="176" r="4.5" fill="var(--accent-primary)" stroke="var(--bg-canvas)" strokeWidth="1.5" />
		<g fontSize="14" fill="var(--text-primary)">
			<text x="205" y="163">P</text>
			{step === 1 && <><text x="307" y="119">Q</text><text x="255" y="192">h</text></>}
		</g>
		<text x="300" y="45" fill="var(--accent-primary)" fontSize="14">s = t²</text>
	</svg>;
});

export function DemoWhiteboard({ publicMode = true, publicSite = false, webHome = false }: { publicMode?: boolean; publicSite?: boolean; webHome?: boolean }) {
	const [step, setStep] = useState(0);
	const [drawing, setDrawing] = useState(false);
	const [mark, setMark] = useState<BoardRegion | null>(null);
	const [target, setTarget] = useState<BoardTarget | null>(null);
	const [notice, setNotice] = useState("");
	const [quiz, setQuiz] = useState(EMPTY_BOARD_QUIZ);
	const [hintOpen, setHintOpen] = useState(false);
	const [mode, setMode] = useState<"board" | "practice" | "retell">("board");
	const [retell, setRetell] = useState("");
	const [points, setPoints] = useState<string[]>([]);
	const [checked, setChecked] = useState(false);
	const [ready, setReady] = useState(false);
	const board = useRef<HTMLDivElement>(null);
	const feedbackPanel = useRef<HTMLDivElement>(null);
	const start = useRef<Point | null>(null);
	const pointer = useRef<number | null>(null);
	const current = BOARD_STEPS[step] ?? BOARD_STEPS[0];

	useEffect(() => { setReady(true); }, []);
	useEffect(() => {
		if (!target || typeof window === "undefined" || !window.matchMedia("(max-width:1023px)").matches) return;
		feedbackPanel.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
	}, [target]);
	useEffect(() => {
		if (mode !== "board" || !board.current || typeof ResizeObserver === "undefined") return;
		const el = board.current;
		let width = el.clientWidth, height = el.clientHeight;
		const observer = new ResizeObserver(() => {
			if (el.clientWidth !== width || el.clientHeight !== height) {
				width = el.clientWidth; height = el.clientHeight;
				setDrawing(false); setMark(null); start.current = null; pointer.current = null;
			}
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, [mode, step]);

	function resetMark() {
		setDrawing(false); setMark(null); setTarget(null); setNotice("");
		start.current = null; pointer.current = null;
	}
	function go(next: number) {
		if (next < 0 || next >= BOARD_STEPS.length) return;
		resetMark(); setStep(next); setMode("board");
	}
	function setStage(next: typeof mode) {
		resetMark(); setMode(next);
	}
	function restart() {
		resetMark(); setStep(0); setMode("board"); setQuiz(EMPTY_BOARD_QUIZ);
		setHintOpen(false); setRetell(""); setPoints([]); setChecked(false);
	}
	function chooseTarget(id: BoardTarget) {
		resetMark(); setTarget(id);
	}
	function point(event: PointerEvent<SVGSVGElement>): Point {
		const rect = event.currentTarget.getBoundingClientRect();
		return { x: Math.max(0, Math.min(1, (event.clientX-rect.left)/Math.max(1,rect.width))), y: Math.max(0, Math.min(1,(event.clientY-rect.top)/Math.max(1,rect.height))) };
	}
	function begin(event: PointerEvent<SVGSVGElement>) {
		if (!drawing || !event.isPrimary || event.button !== 0) return;
		event.preventDefault();
		start.current = point(event); pointer.current = event.pointerId;
		event.currentTarget.setPointerCapture(event.pointerId);
		setMark(boardRegion(start.current,start.current));
	}
	function move(event: PointerEvent<SVGSVGElement>) {
		if (pointer.current === event.pointerId && start.current) setMark(boardRegion(start.current,point(event)));
	}
	function end(event: PointerEvent<SVGSVGElement>) {
		if (pointer.current !== event.pointerId || !start.current) return;
		const region = boardRegion(start.current,point(event));
		const rect = event.currentTarget.getBoundingClientRect();
		start.current = null; pointer.current = null; setDrawing(false);
		if ((region.right-region.left)*rect.width < 8 || (region.bottom-region.top)*rect.height < 8) {
			setMark(null); setNotice("请拖出一个圆圈，或用下方按钮选择题图、公式。"); return;
		}
		const absolute = {
			left: rect.left+region.left*rect.width, top: rect.top+region.top*rect.height,
			right: rect.left+region.right*rect.width, bottom: rect.top+region.bottom*rect.height,
		};
		const regions = (["figure","formula"] as const).flatMap(id => {
			const node = board.current?.querySelector('[data-board-target="'+id+'"]');
			return node ? [{ id, region: node.getBoundingClientRect() }] : [];
		});
		const hit = findBoardTarget(absolute,regions);
		if (!hit) { setMark(null); setNotice("未圈到题图或公式。再试一次，或直接选择下方按钮。"); return; }
		setMark(region); setTarget(hit); setNotice("");
	}
	const feedback = boardAnswerFeedback(quiz);

	return <div data-testid="public-whiteboard" data-ready={ready} className={cn("mx-auto w-full max-w-6xl", publicMode ? "py-1" : "px-4 py-4 sm:px-6 sm:py-5 lg:px-8")}>
		<header className="mb-4 flex items-start justify-between gap-3">
			<div className="min-w-0">
				<p className="mb-2 flex flex-wrap items-center gap-2 text-xs font-medium text-[var(--text-muted)]">微积分 · 运动学{(publicSite || webHome) && <><span aria-hidden="true">·</span><a href="/" data-web-home className="underline underline-offset-4">{publicSite ? "返回官网" : "回到学习首页"}</a></>}</p>
				<h1 className="font-title text-2xl font-semibold leading-tight sm:text-3xl">由位移求瞬时速度</h1>
				<p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)]">圈选题图、公式，逐页推导。完成一道变式题，再用自己的话复述。</p>
			</div>
			<Button type="button" variant="ghost" size="sm" className="min-h-11 shrink-0" data-testid="board-restart" aria-label="重新开始" title="重新开始" onClick={restart} disabled={!ready}><RotateCcwIcon aria-hidden="true" /><span className="hidden sm:inline">重新开始</span></Button>
		</header>
		<nav aria-label="板书进度" className="mb-4 flex flex-wrap items-center gap-1 border-b border-[var(--border-hairline)] pb-2 sm:gap-2">
			{stepLabels.map((label,i) => <Button key={label} type="button" variant={mode==="board"&&step===i ? "default" : "ghost"} size="sm" className="min-h-11 px-2 sm:min-h-9 sm:px-3" data-testid={"board-step-"+i} aria-current={mode==="board"&&step===i ? "step" : undefined} onClick={() => go(i)} disabled={!ready}>{i+1} {label}</Button>)}
			<ArrowRightIcon className="hidden size-4 text-[var(--text-muted)] sm:block" aria-hidden="true" />
			<Button type="button" variant={mode==="practice"?"default":"ghost"} size="sm" className="min-h-11 px-2 sm:min-h-9 sm:px-3" onClick={() => setStage("practice")} data-testid="board-stage-practice" aria-current={mode==="practice"?"step":undefined} disabled={!ready}>4 检查题</Button>
			<Button type="button" variant={mode==="retell"?"default":"ghost"} size="sm" className="min-h-11 px-2 sm:min-h-9 sm:px-3" onClick={() => setStage("retell")} data-testid="board-stage-retell" aria-current={mode==="retell"?"step":undefined} disabled={!ready}>5 复述</Button>
		</nav>
		{mode==="board" && <div className="grid min-w-0 grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
			<article className="min-w-0 overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]" onKeyDown={event=>{if(event.key==="Escape")resetMark();}}>
				<div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-3 sm:px-6">
					<p className="text-xs font-medium text-[var(--text-muted)]">板书 {step+1} / {BOARD_STEPS.length}</p>
					<Button type="button" variant={drawing?"default":"outline"} size="sm" className="min-h-11 sm:min-h-9" aria-pressed={drawing} disabled={!ready} data-testid="board-mark" onClick={() => { if(drawing) resetMark(); else { resetMark(); setDrawing(true); setNotice("在题图或公式上拖出一个圆圈。"); } }}><HighlighterIcon aria-hidden="true" />{drawing?"取消圈选":"圈选提问"}</Button>
				</div>
				<div ref={board} data-testid="demo-board-surface" className="relative px-4 py-4 sm:px-6 sm:py-5">
					<h2 className="mb-2 font-title text-xl font-semibold">{current.title}</h2>
					<p className="text-sm leading-6 text-[var(--text-secondary)]">{current.caption}</p>
					<div data-board-target="formula" className="mt-3 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2">
						<DemoMath source={current.formula} />
					</div>
					<figure className="mx-auto mt-3 max-w-md" data-board-target="figure">
						<DisplacementFigure step={step} />
						<figcaption className="text-center text-xs text-[var(--text-muted)]">{step===0?"位移–时间曲线":step===1?"h = 0.5 s 时的割线":"P 点切线"}</figcaption>
					</figure>
					<svg data-testid="board-selection-overlay" aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none" className={cn("absolute inset-0 h-full w-full",drawing?"cursor-crosshair touch-none":"pointer-events-none")} onPointerDown={begin} onPointerMove={move} onPointerUp={end} onPointerCancel={resetMark} onLostPointerCapture={()=>{if(pointer.current!==null)resetMark();}}>
						{mark && <ellipse data-testid="board-circle" cx={(mark.left+mark.right)*50} cy={(mark.top+mark.bottom)*50} rx={(mark.right-mark.left)*50} ry={(mark.bottom-mark.top)*50} stroke="var(--lh-warning)" fill="none" strokeWidth="2.5" strokeDasharray="6 3" vectorEffect="non-scaling-stroke" />}
					</svg>
				</div>
				<div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] px-4 py-3 sm:px-6">
					<Button type="button" variant="ghost" size="sm" className="min-h-11 sm:min-h-9" disabled={!ready||step===0} onClick={()=>go(step-1)}><ArrowLeftIcon aria-hidden="true"/>上一步</Button>
					<Button type="button" size="sm" className="min-h-11 sm:min-h-9" disabled={!ready} onClick={()=>step===2?setStage("practice"):go(step+1)}>{step===2?"开始检查题":"下一步"}<ArrowRightIcon aria-hidden="true"/></Button>
				</div>
			</article>
			<aside className="min-w-0 border-t border-[var(--border-hairline)] pt-4 lg:border-t-0 lg:pt-1">
				<h2 className="flex items-center gap-2 text-base font-semibold"><CircleHelpIcon className="size-4 text-[var(--text-muted)]" aria-hidden="true"/>定位疑问</h2>
				<p className="mt-2 text-sm leading-6 text-[var(--text-secondary)]">圈选题图或公式，查看这个位置的解释。也可直接选择：</p>
				<div className="my-4 flex flex-wrap gap-2">
					{(["figure","formula"] as const).map(id=><Button key={id} type="button" size="sm" variant={target===id?"default":"outline"} className="min-h-11" aria-pressed={target===id} data-testid={"board-ask-"+id} disabled={!ready} onClick={()=>chooseTarget(id)}>问{targetLabels[id]}</Button>)}
				</div>
				<div ref={feedbackPanel} role="status" aria-live="polite" className="min-w-0 text-sm leading-7">
					{notice && <p data-testid="board-notice" className="text-[var(--text-secondary)]">{notice}</p>}
					{target && <div data-testid="board-feedback" data-target={target} className="border-l-2 border-[var(--accent-primary)] pl-4">
						<p className="mb-2 text-xs font-medium text-[var(--text-muted)]">板书 · {targetLabels[target]}</p>
						<p>{target==="figure"?current.figureNote:current.formulaNote}</p>
					</div>}
				</div>
			</aside>
		</div>}
		{mode==="practice" && <section className="mx-auto max-w-2xl rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 sm:p-8">
			<p className="mb-3 text-xs font-medium text-[var(--text-muted)]">变式题</p>
			<h2 className="font-title text-xl font-semibold">检查理解</h2>
			<p className="my-4 leading-7">{BOARD_QUESTION}</p><DemoMath source={BOARD_STEPS[0].formula} />
			<div role="group" aria-label="选择一个答案" className="grid gap-2">
				{BOARD_OPTIONS.map(option=><Button type="button" key={option.value} variant="outline" className={cn("min-h-11 justify-start",quiz.selected===option.value&&"border-[var(--accent-primary)] bg-[var(--bg-elevated)]")} aria-pressed={quiz.selected===option.value} data-testid={"board-option-"+option.value} disabled={!ready||quiz.submitted} onClick={()=>setQuiz(state=>chooseBoardAnswer(state,option.value))}>{option.label}</Button>)}
			</div>
			<div className="mt-4 flex flex-wrap gap-2">
				<Button type="button" className="min-h-11 sm:min-h-9" disabled={quiz.selected===null||quiz.submitted||!ready} data-testid="board-submit" onClick={()=>setQuiz(submitBoardAnswer)}>提交答案</Button>
				<Button type="button" variant="ghost" className="min-h-11 sm:min-h-9" disabled={quiz.submitted||!ready} data-testid="board-hint" aria-expanded={hintOpen} onClick={()=>{setQuiz(requestBoardHint);setHintOpen(value=>!value);}}>{hintOpen?"收起提示":"看提示"}</Button>
				{quiz.submitted&&<Button type="button" variant="outline" className="min-h-11 sm:min-h-9" data-testid="board-retry" onClick={()=>{setQuiz(retryBoardAnswer);setHintOpen(false);}}>重做本题</Button>}
			</div>
			{hintOpen&&!quiz.submitted&&<p className="mt-3 text-sm leading-6 text-[var(--text-secondary)]">先对位移函数求导，再代入题目给出的时刻。</p>}
			{feedback&&<p role="status" data-testid="board-quiz-feedback" className="mt-4 border-l-2 border-[var(--accent-primary)] pl-3 text-sm leading-7">{feedback}</p>}
			<div className="mt-6 flex flex-wrap justify-between gap-2 border-t border-[var(--border-hairline)] pt-4">
				<Button type="button" variant="ghost" className="min-h-11 sm:min-h-9" onClick={()=>go(2)}><ArrowLeftIcon aria-hidden="true"/>回看推导</Button>
				<Button type="button" className="min-h-11 sm:min-h-9" onClick={()=>setStage("retell")}>试着复述<ArrowRightIcon aria-hidden="true"/></Button>
			</div>
		</section>}
		{mode==="retell"&&<section className="mx-auto max-w-2xl rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 sm:p-8">
			<h2 className="font-title text-xl font-semibold">用自己的话复述</h2>
			<label htmlFor="public-board-retell" className="mt-4 block text-sm leading-6">为什么位移曲线的切线斜率可以表示瞬时速度？</label>
			<textarea id="public-board-retell" data-testid="board-retell" value={retell} onChange={event=>{setRetell(event.target.value);setChecked(false);}} className="mt-3 min-h-32 w-full resize-y rounded-md border border-[var(--border-strong)] bg-[var(--bg-shell)] p-3 text-sm leading-7" placeholder="先不看板书，尝试写出推导过程…" maxLength={1500}/>
			<p className="mt-4 text-sm text-[var(--text-secondary)]">对照自己的答案，勾选已经解释清楚的要点：</p>
			<div className="my-3 grid gap-1">
				{RETELL_POINTS.map(item=><label key={item.id} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm"><input type="checkbox" checked={points.includes(item.id)} onChange={event=>{setPoints(previous=>event.target.checked?[...previous,item.id]:previous.filter(id=>id!==item.id));setChecked(false);}} data-testid={"board-retell-"+item.id}/>{item.title}</label>)}
			</div>
			<div className="flex flex-wrap items-center gap-3"><Button type="button" className="min-h-11 sm:min-h-9" disabled={!retell.trim()} onClick={()=>setChecked(true)} data-testid="board-retell-check"><CheckIcon aria-hidden="true"/>对照检查</Button><span className="text-xs text-[var(--text-muted)]">自评，不自动批改文字。</span></div>
			{checked&&<div data-testid="board-retell-result" role="status" className="mt-5 border-t border-[var(--border-hairline)] pt-4 text-sm leading-7">
				<p className="font-medium">{points.length===3?"已勾选全部三个要点，请再确认推导是否连贯。":"可以补充以下要点："}</p>
				{RETELL_POINTS.filter(item=>!points.includes(item.id)).map(item=><p key={item.id} className="mt-2">• {item.feedback}</p>)}
				<p className="mt-3 text-xs text-[var(--text-muted)]">本次文字与自评只留在当前页面，不计入长期掌握。</p>
			</div>}
			<Button type="button" variant="ghost" className="mt-5 min-h-11 sm:min-h-9" onClick={()=>go(0)}><ArrowLeftIcon aria-hidden="true"/>回看板书</Button>
		</section>}
		<footer className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-4 text-xs leading-6 text-[var(--text-muted)]">
			<p className="max-w-xl">本例的文字与判分在浏览器内完成。自己的题图、语音问答请使用完整学习工作区。</p>
			<a href="/demo" className="inline-flex min-h-11 items-center font-medium text-[var(--text-secondary)] underline underline-offset-4">更多课程示例<ArrowRightIcon className="ml-1 size-3" aria-hidden="true"/></a>
		</footer>
	</div>;
}
