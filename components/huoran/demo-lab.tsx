"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
	AlertCircleIcon,
	ArrowLeftIcon,
	ArrowRightIcon,
	CheckCircle2Icon,
	RotateCcwIcon,
} from "lucide-react";
import { BinarySearchExplorer } from "@/components/artifacts/binary-search-explorer";
import { OhmsLawExplorer } from "@/components/artifacts/ohms-law-explorer";
import { HuoranBrand } from "@/components/huoran/brand";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
	DEMO_LAB_LESSONS,
	DEMO_LAB_LESSON_IDS,
	createInitialQuizStateMap,
	demoLabHref,
	getOtherDemoLabLesson,
	parseDemoLabLesson,
	retryLabQuizWithNextVariant,
	selectLabQuizOption,
	submitLabQuiz,
	type DemoLabLessonId,
	type DemoLabQuizStateMap,
} from "./demo-lab-data";

export interface DemoLabProps {
	/** 服务端由 `/demo/lab?lesson=...` 解析的初始短课，保证 SSR 与首屏水合一致。 */
	initialLesson?: DemoLabLessonId;
	/** 是否渲染内置页眉；公开模式由 `PublicDemoShell` 提供页眉时传 false。 */
	showHeader?: boolean;
	/** 私人模式返回首页链接；公开模式传 null 避免暴露私有根路由。 */
	homeHref?: string | null;
}

const BTN_TOUCH = "min-h-11 sm:min-h-9";

/**
 * 面向学生的免密钥物理、编程互动短课页（`/demo/lab`）。
 *
 * 对外契约：
 * - 零 core 运行时导入、零全局 Provider / 聊天外壳依赖、零网络请求、零本地存档；绝不写入个人掌握度。
 * - 直接复用 `OhmsLawExplorer` 与 `BinarySearchExplorer`，通过真实 URL `?lesson=` 与浏览器后退/前进同步切换。
 * - 两门短课的换例检验答案状态按 lesson id 隔离，切课不串答案，提交前不暴露正确答案。
 */
export function DemoLab({
	initialLesson = "ohms-law",
	showHeader = false,
	homeHref = null,
}: DemoLabProps) {
	const [activeLesson, setActiveLesson] = useState<DemoLabLessonId>(initialLesson);
	const [quizByLesson, setQuizByLesson] = useState<DemoLabQuizStateMap>(() => createInitialQuizStateMap());
	// 仅在用户主动切课或触发浏览器后退/前进后移动焦点，避免首屏加载抢焦点或自动滚动。
	const [focusNonce, setFocusNonce] = useState(0);
	const lessonSectionRef = useRef<HTMLElement | null>(null);

	const lesson = DEMO_LAB_LESSONS[activeLesson];
	const otherLesson = DEMO_LAB_LESSONS[getOtherDemoLabLesson(activeLesson)];
	const quizState = quizByLesson[activeLesson];
	const question = lesson.questions[quizState.variantIndex];
	const selectedOption = question.options.find((opt) => opt.id === quizState.selectedOptionId) ?? null;
	const isCorrect = quizState.submitted && quizState.selectedOptionId === question.correctOptionId;

	const switchLesson = useCallback(
		(nextLesson: DemoLabLessonId) => {
			if (nextLesson === activeLesson) return;
			setActiveLesson(nextLesson);
			setFocusNonce((n) => n + 1);
			if (typeof window !== "undefined" && typeof window.history?.pushState === "function") {
				const targetUrl = demoLabHref(nextLesson);
				const current = `${window.location.pathname}${window.location.search}`;
				if (current !== targetUrl) {
					window.history.pushState({ lesson: nextLesson }, "", targetUrl);
				}
			}
		},
		[activeLesson],
	);

	// 监听浏览器返回/前进，保持真实 URL 与当前短课同步。
	useEffect(() => {
		if (typeof window === "undefined") return;
		const handlePopState = () => {
			const params = new URLSearchParams(window.location.search);
			const nextLesson = parseDemoLabLesson(params.get("lesson"));
			setActiveLesson(nextLesson);
			setFocusNonce((n) => n + 1);
		};
		window.addEventListener("popstate", handlePopState);
		return () => window.removeEventListener("popstate", handlePopState);
	}, []);

	useEffect(() => {
		if (focusNonce === 0) return;
		const section = lessonSectionRef.current;
		if (!section) return;
		if (typeof section.scrollIntoView === "function") {
			section.scrollIntoView({ block: "start", behavior: "auto" });
		}
		section.focus({ preventScroll: true });
	}, [focusNonce]);

	const handleSelectOption = (optionId: string) => {
		setQuizByLesson((prev) => selectLabQuizOption(prev, activeLesson, optionId));
	};

	const handleSubmit = () => {
		setQuizByLesson((prev) => submitLabQuiz(prev, activeLesson));
	};

	const handleRetry = () => {
		setQuizByLesson((prev) => retryLabQuizWithNextVariant(prev, activeLesson));
	};

	const headingId = `demo-lab-heading-${activeLesson}`;
	const quizHeadingId = `demo-lab-quiz-heading-${activeLesson}`;
	const Container = showHeader ? "main" : "div";

	return (
		<div
			data-testid="demo-lab"
			data-lesson={activeLesson}
			className={cn(
				"overflow-x-hidden bg-[var(--bg-shell)] text-[var(--text-primary)]",
				showHeader && "min-h-dvh",
			)}
		>
			{showHeader && (
				<header className="border-b border-[var(--border-hairline)] bg-[var(--bg-shell)]">
					<div className="mx-auto flex min-h-14 w-full max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6">
						<div className="flex min-w-0 items-center gap-3">
							<HuoranBrand compact />
							<span aria-hidden="true" className="h-4 w-px bg-[var(--border-hairline)]" />
							<span className="truncate text-sm font-medium text-[var(--text-primary)]">物理与编程短课</span>
						</div>
						{homeHref && (
							<Button asChild variant="outline" size="sm" className="min-h-11 shrink-0 sm:min-h-8">
								<a href={homeHref} data-testid="demo-lab-home-link">
									<ArrowLeftIcon className="size-4" aria-hidden="true" />
									<span>返回首页</span>
								</a>
							</Button>
						)}
					</div>
				</header>
			)}

			<Container
				className={cn(
					"mx-auto w-full max-w-4xl space-y-5",
					showHeader ? "px-4 py-5 sm:px-6 sm:py-7" : "py-0",
				)}
			>
				{/* 顶部返回导数课 + 真实 URL 短课切换栏 */}
				<div className="space-y-3 border-b border-[var(--border-hairline)] pb-3">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<Button
							asChild
							variant="ghost"
							size="sm"
							className={cn(BTN_TOUCH, "-ml-2 px-2 text-[var(--text-secondary)] hover:text-[var(--text-primary)]")}
						>
							<a href="/demo" data-testid="demo-lab-back-to-calculus">
								<ArrowLeftIcon className="size-4" aria-hidden="true" />
								<span>返回导数课</span>
							</a>
						</Button>
						{/* 公开模式顶部 PublicDemoShell 已统一展示免密钥不存档告知，此处仅在私人模式保留以免两处重复。 */}
						{showHeader && (
							<span data-testid="demo-lab-private-notice" className="text-xs text-[var(--text-muted)]">
								本页练习不存档，不计入个人掌握
							</span>
						)}
					</div>

					<nav aria-label="切换物理与编程短课" className="grid grid-cols-2 gap-2">
						{DEMO_LAB_LESSON_IDS.map((lessonId) => {
							const item = DEMO_LAB_LESSONS[lessonId];
							const active = activeLesson === lessonId;
							return (
								<button
									key={lessonId}
									type="button"
									data-testid={`demo-lab-tab-${lessonId}`}
									aria-current={active ? "page" : undefined}
									onClick={() => switchLesson(lessonId)}
									className={cn(
										"flex min-h-11 min-w-0 cursor-pointer items-center justify-center rounded-lg border px-2.5 text-center text-xs font-medium transition-colors motion-reduce:transition-none sm:min-h-10 sm:px-3 sm:text-sm",
										active
											? "border-[var(--accent-primary)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
											: "border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]",
									)}
								>
									<span className="truncate">{item.tabLabel}</span>
								</button>
							);
						})}
					</nav>
				</div>

				{/* 短课主体：直接进入学习问题、可操作实验与一道换例检验 */}
				<section
					ref={lessonSectionRef}
					tabIndex={-1}
					aria-labelledby={headingId}
					data-testid={`demo-lab-lesson-${activeLesson}`}
					className="scroll-mt-3 space-y-6 outline-none"
				>
					<div className="space-y-1.5">
						<p className="text-xs font-medium text-[var(--text-muted)]">
							{lesson.subject}短课 · {lesson.shortTitle}
						</p>
						<h1
							id={headingId}
							className="lh-display text-xl font-semibold text-[var(--text-primary)] sm:text-2xl"
						>
							{lesson.title}
						</h1>
						<p className="max-w-3xl text-sm leading-relaxed text-[var(--text-secondary)]">
							{lesson.lead}
						</p>
					</div>

					<div data-testid="demo-lab-explorer">
						{activeLesson === "ohms-law" ? (
							<OhmsLawExplorer block={lesson.explorerBlock} />
						) : (
							<BinarySearchExplorer block={lesson.explorerBlock} />
						)}
					</div>

					{/* 换例检验：先选再提交，错选项针对性反馈，支持换不同数字重试或切换另一课 */}
					<section
						key={`${activeLesson}-${question.id}`}
						aria-labelledby={quizHeadingId}
						data-testid="demo-lab-quiz"
						data-question-id={question.id}
						data-submitted={quizState.submitted ? "true" : "false"}
						className="space-y-3.5 border-t border-[var(--border-hairline)] pt-5"
					>
						<div className="flex flex-wrap items-baseline justify-between gap-2">
							<h2
								id={quizHeadingId}
								className="text-base font-semibold text-[var(--text-primary)] sm:text-lg"
							>
								换例检验
							</h2>
							<span
								data-testid="demo-lab-quiz-variant"
								className="font-mono text-xs text-[var(--text-muted)] lh-tabular"
							>
								{quizState.variantIndex === 0 ? "本地变式" : "新数字重试"}
							</span>
						</div>

						<p
							data-testid="demo-lab-quiz-stem"
							className="text-base font-medium leading-relaxed text-[var(--text-primary)]"
						>
							{question.stem}
						</p>
						<p className="text-xs leading-relaxed text-[var(--text-muted)]">
							{question.conditionNote}
						</p>

						<div role="radiogroup" aria-labelledby={quizHeadingId} className="space-y-2">
							{question.options.map((option) => {
								const selected = quizState.selectedOptionId === option.id;
								const isCorrectOption = option.id === question.correctOptionId;
								const showCorrectMark = quizState.submitted && isCorrectOption;
								const showWrongMark = quizState.submitted && selected && !isCorrectOption;

								return (
									<button
										key={option.id}
										type="button"
										role="radio"
										aria-checked={selected}
										disabled={quizState.submitted}
										data-testid={`demo-lab-quiz-option-${option.id}`}
										onClick={() => handleSelectOption(option.id)}
										className={cn(
											"flex min-h-11 w-full cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left text-sm leading-normal transition-colors motion-reduce:transition-none disabled:cursor-default",
											showCorrectMark &&
												"border-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)] text-[var(--text-primary)]",
											showWrongMark &&
												"border-destructive/60 bg-destructive/10 text-[var(--text-primary)]",
											!quizState.submitted &&
												selected &&
												"border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 text-[var(--text-primary)]",
											!quizState.submitted &&
												!selected &&
												"border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]",
											quizState.submitted &&
												!showCorrectMark &&
												!showWrongMark &&
												"border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] opacity-75",
										)}
									>
										<span
											aria-hidden="true"
											className={cn(
												"mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-md border font-mono text-xs font-medium",
												showCorrectMark &&
													"border-[var(--semantic-mastered)] bg-[var(--semantic-mastered)] text-[var(--bg-canvas)]",
												showWrongMark && "border-destructive bg-destructive text-white",
												!quizState.submitted &&
													selected &&
													"border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--bg-canvas)]",
												!showCorrectMark &&
													!showWrongMark &&
													(!selected || quizState.submitted) &&
													"border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]",
											)}
										>
											{option.letter}
										</span>
										<span className="min-w-0 flex-1 break-words">{option.label}</span>
										{showCorrectMark && (
											<span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[var(--semantic-mastered)]">
												<CheckCircle2Icon className="size-4" aria-hidden="true" />
												<span className="hidden sm:inline">正确答案</span>
											</span>
										)}
										{showWrongMark && (
											<span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[var(--lh-error)]">
												<AlertCircleIcon className="size-4" aria-hidden="true" />
												<span className="hidden sm:inline">你的选择</span>
											</span>
										)}
									</button>
								);
							})}
						</div>

						{!quizState.submitted ? (
							<div className="flex flex-wrap items-center gap-3 pt-1">
								<Button
									type="button"
									size="sm"
									data-testid="demo-lab-quiz-submit"
									disabled={!quizState.selectedOptionId}
									onClick={handleSubmit}
									className={BTN_TOUCH}
								>
									提交答案
								</Button>
								{!quizState.selectedOptionId && (
									<span className="text-xs text-[var(--text-muted)]">先选一项再提交</span>
								)}
							</div>
						) : (
							<div className="space-y-3 pt-1">
								<div
									role="status"
									aria-live="polite"
									data-testid="demo-lab-quiz-feedback"
									data-result={isCorrect ? "correct" : "incorrect"}
									className={cn(
										"space-y-1.5 border-l-2 py-0.5 pl-3 text-sm leading-relaxed",
										isCorrect ? "border-[var(--semantic-mastered)]" : "border-destructive",
									)}
								>
									<div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
										{isCorrect ? (
											<CheckCircle2Icon className="size-4 shrink-0 text-[var(--semantic-mastered)]" aria-hidden="true" />
										) : (
											<AlertCircleIcon className="size-4 shrink-0 text-[var(--lh-error)]" aria-hidden="true" />
										)}
										<span>{isCorrect ? "回答正确" : "回答有误"}</span>
									</div>
									{selectedOption && (
										<p className="text-[var(--text-primary)]">{selectedOption.feedback}</p>
									)}
									{!isCorrect && (
										<p className="text-xs leading-relaxed text-[var(--text-secondary)]">
											解题思路：{question.explanation}
										</p>
									)}
								</div>

								<div className="flex flex-wrap items-center gap-2">
									<Button
										type="button"
										variant="outline"
										size="sm"
										data-testid="demo-lab-quiz-retry"
										onClick={handleRetry}
										className={BTN_TOUCH}
									>
										<RotateCcwIcon className="size-4" aria-hidden="true" />
										<span>{quizState.variantIndex === 0 ? "换一组数字重试" : "换回第一组数字重做"}</span>
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										data-testid="demo-lab-switch-other"
										onClick={() => switchLesson(otherLesson.id)}
										className={cn(BTN_TOUCH, "text-[var(--text-secondary)]")}
									>
										<span>切换到{otherLesson.shortTitle}</span>
										<ArrowRightIcon className="size-4" aria-hidden="true" />
									</Button>
								</div>
							</div>
						)}
					</section>
				</section>
			</Container>
		</div>
	);
}
