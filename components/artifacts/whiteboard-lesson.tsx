"use client";

import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { ArrowLeftIcon, ArrowRightIcon, BookOpenIcon, CircleHelpIcon, HighlighterIcon, MessageSquareIcon, PresentationIcon, XIcon } from "lucide-react";
import { boardBlockLabel, boardRegion, regionsIntersect, whiteboardQuestionPrompt, whiteboardRetellPrompt, WHITEBOARD_INPUT_LIMIT, type BoardRegion, type StudyUiSpec } from "@/src/core";
import { WhiteboardNarration } from "@/components/artifacts/whiteboard-narration";
import { Button } from "@/components/ui/button";
import { DictationBar, joinDictation, useDictation } from "@/components/dictation";
import { useLocalVoiceStatus } from "@/components/local-voice-client";
import { cn } from "@/lib/utils";

type Point = { x: number; y: number };
type Selection = { blockIndex: number; excerpt?: string; mark?: BoardRegion };
type Props = {
	stateKey?: string;
	initialMode?: "article" | "board";
	spec: StudyUiSpec;
	header: ReactNode;
	footer: ReactNode;
	renderBlock: (index: number) => ReactNode;
	fullWidth: (index: number) => boolean;
	submit?: (text: string, beforeSend?: () => Promise<boolean>) => Promise<boolean>;
	recordQuizHint?: (index: number) => Promise<boolean>;
};

function readSelection(container: HTMLElement | null): string {
	const selection = typeof window === "undefined" ? null : window.getSelection?.();
	if (!selection || selection.isCollapsed || selection.rangeCount !== 1 || !container) return "";
	const range = selection.getRangeAt(0);
	if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return "";
	return selection.toString().trim().slice(0, 1200);
}

/** Read visible text intersecting the shape, not the raw model payload, and
 * never inspect neighboring panels or collapsed/hidden answer text. */
function textAtRegion(container: HTMLElement, region: BoardRegion): string {
	const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
	const excerpts: string[] = [];
	let count = 0;
	while (walker.nextNode() && count++ < 500) {
		const node = walker.currentNode;
		const text = node.textContent?.trim();
		const parent = node.parentElement;
		if (!text || !parent || parent.closest("[aria-hidden='true'],[hidden],button,script,style")) continue;
		const range = document.createRange();
		range.selectNodeContents(node);
		if (Array.from(range.getClientRects()).some(rect => rect.width > 0 && rect.height > 0 && regionsIntersect(rect, region))) {
			excerpts.push(text);
			if (excerpts.join(" ").length >= 1200) break;
		}
	}
	return excerpts.join(" ").slice(0, 1200);
}

function BoardVoiceInput({ append, onActive, disabled }: { append: (text: string) => void; onActive: (active: boolean) => void; disabled: boolean }) {
	const dictation = useDictation({ append, destination: "explicit", localOnly: true, disabled });
	useEffect(() => { onActive(dictation.active); return () => onActive(false); }, [dictation.active, onActive]);
	return <div className="flex flex-wrap items-center gap-2"><DictationBar dictation={dictation} disabled={disabled} />
		{dictation.active && <Button type="button" size="sm" variant="ghost" onClick={dictation.cancel}>取消录音</Button>}
	</div>;
}

export function WhiteboardLesson({ stateKey, initialMode = "article", spec, header, footer, renderBlock, fullWidth, submit, recordQuizHint }: Props) {
	const [mode, setMode] = useState<"article" | "board" | "retell">(initialMode);
	const [step, setStep] = useState(0);
	const [drawing, setDrawing] = useState(false);
	const [mark, setMark] = useState<BoardRegion | null>(null);
	const [selection, setSelection] = useState<Selection | null>(null);
	const [selectedText, setSelectedText] = useState("");
	const [questions, setQuestions] = useState<Record<number, string>>({});
	const [storageReady, setStorageReady] = useState(false);
	const [retell, setRetell] = useState("");
	const [consultedBoard, setConsultedBoard] = useState(false);
	const [retellStarted, setRetellStarted] = useState(false);
	const [sending, setSending] = useState(false);
	const [notice, setNotice] = useState("");
	const [voiceActive, setVoiceActive] = useState(false);
	const { status: voiceStatus } = useLocalVoiceStatus();
	const localMic = !!voiceStatus && voiceStatus.mode !== "cloud" && voiceStatus.packs[voiceStatus.mode].installed;
	const inFlight = useRef(false);
	const board = useRef<HTMLDivElement>(null);
	const start = useRef<Point | null>(null);
	const pointer = useRef<number | null>(null);
	const markButton = useRef<HTMLButtonElement>(null);
	const questionInput = useRef<HTMLTextAreaElement>(null);
	const questionPanel = useRef<HTMLDivElement>(null);
	const retellInput = useRef<HTMLTextAreaElement>(null);
	const previousMode = useRef(initialMode as "article" | "board" | "retell");

	const count = spec.blocks.length;
	const current = Math.min(step, Math.max(0, count - 1));
	const currentBlock = spec.blocks[current];
	const questionIndex = selection?.blockIndex ?? current;
	const question = questions[questionIndex] ?? "";
	function setQuestion(value: string) {
		setQuestions(previous => ({ ...previous, [questionIndex]: value }));
	}
	// Only this tab's private conversation owns its unsent board state.
	// Stored progress cannot start a model call; unavailable storage is fine.
	useEffect(() => {
		if (stateKey) {
			try {
				const raw = sessionStorage.getItem("lh.whiteboard." + stateKey);
				if (raw) {
					const saved = JSON.parse(raw);
					if (saved.version === 1 && saved.count === count) {
						if (["article", "board", "retell"].includes(saved.mode)) setMode(saved.mode);
						if (Number.isInteger(saved.step) && saved.step >= 0 && saved.step < count) setStep(saved.step);
						if (typeof saved.retell === "string") setRetell(saved.retell.slice(0, WHITEBOARD_INPUT_LIMIT));
						setConsultedBoard(saved.consultedBoard === true);
						setRetellStarted(saved.retellStarted === true);
						const restored: Record<number, string> = {};
						for (let index = 0; index < count; index++) {
							if (typeof saved.questions?.[index] === "string") restored[index] = saved.questions[index].slice(0, WHITEBOARD_INPUT_LIMIT);
						}
						setQuestions(restored);
						if (saved.mode === "board" && Number.isInteger(saved.selection?.blockIndex) &&
							saved.selection.blockIndex === saved.step && saved.selection.blockIndex >= 0 && saved.selection.blockIndex < count) {
							setSelection({ blockIndex: saved.selection.blockIndex, ...(typeof saved.selection.excerpt === "string" ? { excerpt: saved.selection.excerpt.slice(0, 1200) } : {}) });
						}
					}
				}
			} catch { /* storage is optional, never block the lesson */ }
		}
		setStorageReady(true);
	}, [stateKey, count]);
	useEffect(() => {
		if (!stateKey || !storageReady) return;
		try {
			const key = "lh.whiteboard." + stateKey;
			if (mode === initialMode && current === 0 && !retellStarted && !retell && !Object.values(questions).some(Boolean)) {
				sessionStorage.removeItem(key);
				return;
			}
			sessionStorage.setItem(key, JSON.stringify({ version: 1, count, mode, step: current, retell, retellStarted, consultedBoard, questions,
				...(selection ? { selection: { blockIndex: selection.blockIndex, excerpt: selection.excerpt } } : {}),
			}));
		} catch { /* quota or private window */ }
	}, [stateKey, storageReady, count, mode, initialMode, current, retell, retellStarted, consultedBoard, questions, selection]);

	function resetSelection() {
		setDrawing(false); setMark(null); setSelection(null); setSelectedText("");
		start.current = null; pointer.current = null;
	}
	function enterBoard(nextStep = current) {
		if (retellStarted) setConsultedBoard(true);
		resetSelection(); setStep(nextStep); setMode("board"); setNotice("");
	}
	function enterRetell() {
		resetSelection(); setNotice("");
		setRetellStarted(true); setMode("retell");
	}
	function goTo(next: number) {
		if (next < 0 || next >= count || sending) return;
		resetSelection(); setStep(next); setNotice("");
	}
	useEffect(() => {
		if (previousMode.current === mode) return;
		previousMode.current = mode;
		if (mode === "retell") retellInput.current?.focus();
		else if (mode === "board") markButton.current?.focus({ preventScroll: true });
	}, [mode]);
	useEffect(() => {
		if (selection) {
			questionInput.current?.focus({ preventScroll: true });
			questionPanel.current?.scrollIntoView?.({ block: "nearest" });
		}
	}, [selection]);
	// A resize can move the text relative to the ellipse; retain the selected
	// excerpt, but remove the obsolete visual mark instead of drawing a lie.
	useEffect(() => {
		const element = board.current;
		if (!element || typeof ResizeObserver === "undefined") return;
		let width = element.clientWidth, height = element.clientHeight;
		const observer = new ResizeObserver(() => {
			if (width !== element.clientWidth || height !== element.clientHeight) {
				width = element.clientWidth; height = element.clientHeight;
				setMark(null); setDrawing(false); start.current = null; pointer.current = null;
			}
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [mode, current]);

	function point(event: PointerEvent<SVGSVGElement>): Point {
		const rect = event.currentTarget.getBoundingClientRect();
		return { x: Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width))), y: Math.max(0, Math.min(1, (event.clientY - rect.top) / Math.max(1, rect.height))) };
	}
	function beginMark(event: PointerEvent<SVGSVGElement>) {
		if (!drawing || !event.isPrimary || event.button !== 0) return;
		event.preventDefault(); event.stopPropagation();
		start.current = point(event); pointer.current = event.pointerId;
		event.currentTarget.setPointerCapture(event.pointerId);
		setMark(boardRegion(start.current, start.current));
	}
	function moveMark(event: PointerEvent<SVGSVGElement>) {
		if (pointer.current !== event.pointerId || !start.current) return;
		setMark(boardRegion(start.current, point(event)));
	}
	function endMark(event: PointerEvent<SVGSVGElement>) {
		if (pointer.current !== event.pointerId || !start.current) return;
		const range = boardRegion(start.current, point(event));
		const rect = event.currentTarget.getBoundingClientRect();
		start.current = null; pointer.current = null; setDrawing(false);
		if ((range.right - range.left) * rect.width < 8 || (range.bottom - range.top) * rect.height < 8) {
			setMark(null); setNotice("拖出一个圆圈，或直接点「问本页」。"); markButton.current?.focus(); return;
		}
		const absolute = { left: rect.left + range.left * rect.width, right: rect.left + range.right * rect.width, top: rect.top + range.top * rect.height, bottom: rect.top + range.bottom * rect.height };
		const active = board.current?.querySelector<HTMLElement>(`[data-board-module="${current}"]`);
		const excerpt = active ? textAtRegion(active, absolute) : "";
		setMark(range); setSelection({ blockIndex: current, excerpt, mark: range }); setNotice("");
	}
	async function send(prompt: string | null, kind: "question" | "retell") {
		if (!prompt || !submit || inFlight.current || voiceActive) return;
		inFlight.current = true; setSending(true); setNotice("");
		try {
			const selectedBlock = selection ? spec.blocks[selection.blockIndex] : undefined;
			const quizIndex = kind === "question" && selection && selectedBlock?.type === "quiz" && (selectedBlock.options?.length ?? 0) >= 2 ? selection.blockIndex : null;
			let helpFailed = false;
			const accepted = await submit(prompt, quizIndex === null ? undefined : async () => {
				const recorded = await recordQuizHint?.(quizIndex);
				helpFailed = !recorded;
				return recorded === true;
			});
			if (!accepted) {
				setNotice(helpFailed ? "本题求助未能登记，未向导师发送。草稿已保留，请核对学习档案后重试。" : "未确认发送成功，草稿已保留。请先查看下方对话；若有待答题或未连接模型，请先处理。");
				return;
			}
			if (kind === "question") { setQuestion(""); resetSelection(); }
			else {
				setRetell(""); setRetellStarted(false); setConsultedBoard(false);
				setMode("board");
			}
			setNotice("已发到当前学习对话，反馈会出现在下方。");
		} catch {
			setNotice("未能发送，草稿已保留，可以重试。");
		} finally { inFlight.current = false; setSending(false); }
	}

	return (
		<div data-testid="whiteboard-lesson" onKeyDown={event => {
			if (!sending && event.key === "Escape" && (drawing || selection)) {
				event.stopPropagation(); resetSelection(); markButton.current?.focus();
			}
		}}>
			{mode === "retell" ? (
				<header className="border-b border-[var(--border-hairline)] p-6">
					<p className="text-xs font-medium text-[var(--text-muted)]">换你来讲</p>
					<h3 className="mt-2 text-2xl font-semibold">{spec.title}</h3>
				</header>
			) : header}
			{count > 0 && <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-4 py-3 sm:px-6">
				{mode === "article" ? <>
					<div className="min-w-0"><p className="text-sm font-medium">白板课堂</p><p className="text-xs text-[var(--text-muted)]">逐页讲解，遇到卡点圈出来。</p></div>
					<Button type="button" className="min-h-11 sm:min-h-8" size="sm" variant="outline" onClick={() => enterBoard()}><PresentationIcon />进入板书</Button>
				</> : <>
					<div className="flex min-w-0 flex-1 items-center gap-2 text-sm text-[var(--text-secondary)]"><PresentationIcon className="size-4 shrink-0" /><span className="shrink-0">{mode === "retell" ? "学生复述" : `板书 · ${current + 1} / ${count}`}</span>{mode === "board" && currentBlock && <span className="min-w-0 truncate border-l border-[var(--border-hairline)] pl-2 text-[var(--text-muted)]">{boardBlockLabel(currentBlock, current)}</span>}</div>
					<div className="flex flex-wrap items-center gap-2">
						{mode === "board" && currentBlock && <>
							<WhiteboardNarration key={current} block={currentBlock} />
							<Button type="button" className="min-h-11 sm:min-h-8" ref={markButton} size="sm" variant={drawing ? "secondary" : "outline"} aria-pressed={drawing} disabled={sending} onClick={() => {
								setSelection(null); setMark(null); setDrawing(!drawing); setNotice("");
							}}><HighlighterIcon />{drawing ? "取消圈选" : "圈一下"}</Button>
							<Button type="button" className="min-h-11 sm:min-h-8" size="sm" variant="outline" disabled={sending} onClick={() => {
								setDrawing(false); setMark(null); setSelection({ blockIndex: current }); setNotice("");
							}}><CircleHelpIcon />问本页</Button>
							{selectedText && <Button type="button" className="min-h-11 sm:min-h-8" size="sm" variant="outline" onMouseDown={event => event.preventDefault()} disabled={sending} onClick={() => {
								setSelection({ blockIndex: current, excerpt: selectedText }); setDrawing(false); setMark(null); setNotice("");
							}}><MessageSquareIcon />引用选中文字</Button>}
						</>}
						<Button type="button" className="min-h-11 sm:min-h-8" size="sm" variant="ghost" disabled={sending} onClick={() => {
							if (retellStarted) setConsultedBoard(true);
							resetSelection(); setMode("article"); setNotice("");
						}}><BookOpenIcon />完整讲解</Button>
					</div>
				</>}
			</div>}
			{mode === "board" && currentBlock && <>
				{drawing && <p className="px-4 pt-2 text-xs text-[var(--text-secondary)] sm:px-6" role="status">拖动鼠标圈住疑问；Esc 退出，或用「问本页」。</p>}
			</>}
			<div ref={board} inert={sending} className={cn("relative", mode === "retell" && "hidden")} onPointerUp={() => {
				if (mode === "board" && !drawing && !selection) setSelectedText(readSelection(board.current));
			}} onKeyUp={() => {
				if (mode === "board" && !drawing && !selection) setSelectedText(readSelection(board.current));
			}}>
				<div className={cn("grid gap-4 p-4 sm:p-6", mode === "article" && spec.layout === "split" && "sm:grid-cols-2")}>
					{spec.blocks.map((_, index) => (
						<div key={index} data-board-module={index} className={cn("min-w-0", mode === "article" && fullWidth(index) && "sm:col-span-full", mode === "board" && index !== current && "hidden")}>
							{renderBlock(index)}
						</div>
					))}
				</div>
				{mode === "board" && (drawing || mark) && (
					<svg aria-hidden="true" data-testid="whiteboard-mark" className={cn("absolute inset-0 size-full text-[var(--accent-primary)]", drawing ? "touch-none cursor-crosshair" : "pointer-events-none")} viewBox="0 0 1000 1000" preserveAspectRatio="none"
						onPointerDown={beginMark} onPointerMove={moveMark} onPointerUp={endMark} onPointerCancel={() => { resetSelection(); setNotice("圈选已取消。"); }}>
						{drawing && <rect width={1000} height={1000} fill="transparent" pointerEvents="all" />}
						{mark && <ellipse cx={(mark.left + mark.right) * 500} cy={(mark.top + mark.bottom) * 500} rx={(mark.right - mark.left) * 500} ry={(mark.bottom - mark.top) * 500} fill="none" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
					</svg>
				)}
			</div>
			{mode === "board" && selection && <div ref={questionPanel} className="mx-4 mb-4 flex flex-col gap-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-4 sm:mx-6" data-testid="whiteboard-ask">
				<div className="flex items-start justify-between gap-3">
					<div className="min-w-0"><p className="text-sm font-semibold">{selection.mark ? "圈选答疑" : "针对板书提问"}</p><p className="mt-1 text-xs text-[var(--text-secondary)]">第 {selection.blockIndex + 1} 页 · {boardBlockLabel(spec.blocks[selection.blockIndex]!, selection.blockIndex)}</p></div>
					<Button type="button" className="min-h-11 sm:min-h-8" size="icon-sm" variant="ghost" aria-label="关闭答疑" disabled={sending} onClick={() => { resetSelection(); markButton.current?.focus(); }}><XIcon /></Button>
				</div>
				{spec.blocks[selection.blockIndex]?.type === "quiz" && (spec.blocks[selection.blockIndex]?.options?.length ?? 0) >= 2 && <p className="text-xs text-[var(--semantic-stuck)]">发送前会登记求助；登记后本题不再计为独立作答，即使本次导师回答失败。</p>}
				{selection.excerpt && <p className="max-h-24 overflow-auto break-words border-l-2 border-[var(--accent-primary)] pl-3 text-sm text-[var(--text-secondary)]">{selection.excerpt}</p>}
				<textarea ref={questionInput} aria-label="板书疑问" className="min-h-20 w-full resize-y rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30" value={question} maxLength={WHITEBOARD_INPUT_LIMIT} onChange={event => setQuestion(event.target.value)} placeholder="哪里没懂？不填也可以让导师解释这处。" disabled={sending} />
				{localMic && <BoardVoiceInput key={`question-${selection.blockIndex}`} disabled={sending} onActive={setVoiceActive}
					append={spoken => setQuestions(previous => ({ ...previous, [selection.blockIndex]: joinDictation(previous[selection.blockIndex] ?? "", spoken).slice(0, WHITEBOARD_INPUT_LIMIT) }))} />}
				<div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-[var(--text-muted)]">仅发送板书定位和你的问题，不上传屏幕截图。</p><Button type="button" className="min-h-11 sm:min-h-8" size="sm" disabled={!submit || sending || voiceActive} onClick={() => void send(whiteboardQuestionPrompt(spec, { ...selection, question }), "question")}>{sending ? "正在发送…" : "请导师讲一下"}</Button></div>
			</div>}
			{mode === "board" && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] px-4 py-4 sm:px-6">
				<div className="flex items-center gap-2">
					<Button type="button" className="min-h-11 sm:min-h-8" size="sm" variant="outline" disabled={current === 0 || sending} onClick={() => goTo(current - 1)}><ArrowLeftIcon />上一页</Button>
					<Button type="button" className="min-h-11 sm:min-h-8" size="sm" variant="outline" disabled={current + 1 >= count || sending} onClick={() => goTo(current + 1)}>下一页<ArrowRightIcon /></Button>
				</div>
				<div className="flex flex-wrap items-center gap-1" aria-label="板书页码">{spec.blocks.map((_, index) => <button key={index} type="button" aria-label={`第 ${index + 1} 页`} aria-current={index === current ? "step" : undefined} disabled={sending} onClick={() => goTo(index)} className={cn("size-11 sm:size-6 rounded-md text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring", index === current ? "bg-primary text-primary-foreground" : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)]")}>{index + 1}</button>)}</div>
				<Button type="button" className="min-h-11 sm:min-h-8" size="sm" variant={current + 1 === count ? "default" : "outline"} disabled={sending} onClick={enterRetell}>我来讲一遍<ArrowRightIcon /></Button>
			</div>}
			{mode === "retell" && <section className="space-y-4 p-4 sm:p-6" data-testid="whiteboard-retell">
				<div className="space-y-2"><h4 className="text-xl font-semibold">不用照着答案，把原理讲给导师听。</h4><p className="text-sm leading-relaxed text-[var(--text-secondary)]">板书已经收起。用自己的话说清楚它为什么成立、有什么条件，以及换一个例子时会发生什么。</p></div>
				{consultedBoard && <p className="text-xs text-[var(--semantic-stuck)]">已回看板书，这次按有帮助的练习处理。</p>}
				<textarea ref={retellInput} aria-label="我的复述" className="min-h-36 w-full resize-y rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 text-base outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30" placeholder="假设导师没学过，你会怎么向他解释？" maxLength={WHITEBOARD_INPUT_LIMIT} value={retell} disabled={sending} onChange={event => setRetell(event.target.value)} />
				{localMic && <BoardVoiceInput key="retell" disabled={sending} onActive={setVoiceActive} append={spoken => setRetell(previous => joinDictation(previous, spoken).slice(0, WHITEBOARD_INPUT_LIMIT))} />}
				<div className="flex flex-wrap items-center justify-between gap-3"><Button type="button" className="min-h-11 sm:min-h-8" size="sm" variant="ghost" disabled={sending} onClick={() => enterBoard()}><ArrowLeftIcon />回看板书</Button><Button type="button" className="min-h-11 sm:min-h-8" size="sm" disabled={!submit || !retell.trim() || sending || voiceActive} onClick={() => void send(whiteboardRetellPrompt(spec, retell, consultedBoard), "retell")}>{sending ? "正在发送…" : "请导师反馈"}</Button></div>
				<p className="text-xs leading-relaxed text-[var(--text-muted)]">复述是一次学习练习。导师会指出误解和遗漏，再出一道迁移题；不会直接算作已掌握。</p>
			</section>}
			{notice && <p role="status" className="border-t border-[var(--border-hairline)] px-4 py-3 text-sm text-[var(--text-secondary)] sm:px-6">{notice}</p>}
			{!submit && mode !== "article" && <p className="px-4 pb-4 text-xs text-[var(--text-muted)] sm:px-6">当前仅可阅读，进入可用的学习对话后才能发送问题和复述。</p>}
			{mode === "article" && footer}
		</div>
	);
}
