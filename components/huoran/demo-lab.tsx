"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
	AlertCircleIcon,
	ArchiveIcon,
	ArrowLeftIcon,
	ArrowRightIcon,
	CheckCircle2Icon,
	ChevronDownIcon,
	Loader2Icon,
	RefreshCwIcon,
	RotateCcwIcon,
} from "lucide-react";
import { BinarySearchExplorer } from "@/components/artifacts/binary-search-explorer";
import { OhmsLawExplorer } from "@/components/artifacts/ohms-law-explorer";
import { HuoranBrand } from "@/components/huoran/brand";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
	BUILTIN_CONTINUE_PACK_LABELS,
	continueBuiltinCourse,
	courseDetailHref,
	courseReviewHref,
} from "./continue-calculus";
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
	/** 私人模式课程页基础路径（如 "/courses"）；公开模式及默认组件传 null，严禁渲染个人课程入口或发学习请求。 */
	coursesHref?: string | null;
	/** 私人模式点击继续练习后的导航回调；缺省回退 window.location.assign，保持默认组件零路由依赖。 */
	onNavigate?: (href: string) => void;
}

type DemoLabContinueFeedback =
	| { kind: "idle" }
	| { kind: "archived"; lesson: DemoLabLessonId; courseId: string }
	| { kind: "error"; lesson: DemoLabLessonId; message: string };

const BTN_TOUCH = "min-h-11 sm:min-h-9";

/**
 * 面向学生的免密钥物理、编程互动短课页（`/demo/lab`）。
 *
 * 对外契约：
 * - 零 core 运行时导入、零全局 Provider / 路由 / 聊天外壳依赖、零本地存档；公开模式与默认组件零个人入口、零学习请求。
 * - 直接复用 `OhmsLawExplorer` 与 `BinarySearchExplorer`，通过真实 URL `?lesson=` 与浏览器后退/前进同步切换。
 * - 两门短课的试做题答案状态按 lesson id 隔离，切课不串答案，提交前不暴露正确答案，试玩答案绝不写入个人记录。
 * - 私人模式（显式传入 `coursesHref`）提交一次试做题后，允许点击「继续练习」主动 POST `continue-course` 接续对应课程；
 *   归档态仅展示去课程详情恢复的唯一行动、失败态仅展示一个带 `demo-lab-continue` testid 的重试按钮；
 *   严防双击、切课、后退、卸载或慢回包导致串课跳转。
 */
export function DemoLab({
	initialLesson = "ohms-law",
	showHeader = false,
	homeHref = null,
	coursesHref = null,
	onNavigate,
}: DemoLabProps) {
	const [activeLesson, setActiveLesson] = useState<DemoLabLessonId>(initialLesson);
	const [quizByLesson, setQuizByLesson] = useState<DemoLabQuizStateMap>(() => createInitialQuizStateMap());
	// 按短课记录是否至少完成过一次提交；再试一题保留已解锁状态，跨课严格隔离。
	const [submittedOnceByLesson, setSubmittedOnceByLesson] = useState<Record<DemoLabLessonId, boolean>>({
		"ohms-law": false,
		"binary-search": false,
	});
	const [continueBusy, setContinueBusy] = useState(false);
	const [continueFeedback, setContinueFeedback] = useState<DemoLabContinueFeedback>({ kind: "idle" });
	// 仅在用户主动切课或触发浏览器后退/前进后移动焦点，避免首屏加载抢焦点或自动滚动。
	const [focusNonce, setFocusNonce] = useState(0);
	const lessonSectionRef = useRef<HTMLElement | null>(null);
	// 严禁在渲染阶段写 ref：仅由切课事件、popstate 与副作用同步更新，供异步回包比对防串课。
	const activeLessonRef = useRef<DemoLabLessonId>(initialLesson);
	const continueInFlightRef = useRef(false);
	const continueAbortRef = useRef<AbortController | null>(null);
	const continueRequestSeqRef = useRef(0);
	const unmountedRef = useRef(false);

	useEffect(() => {
		activeLessonRef.current = activeLesson;
	}, [activeLesson]);

	const normalizedCoursesHref =
		typeof coursesHref === "string" && coursesHref.trim().length > 0 ? coursesHref.trim() : null;
	const canContinueCourse = normalizedCoursesHref !== null;

	const lesson = DEMO_LAB_LESSONS[activeLesson];
	const otherLesson = DEMO_LAB_LESSONS[getOtherDemoLabLesson(activeLesson)];
	const quizState = quizByLesson[activeLesson];
	const question = lesson.questions[quizState.variantIndex];
	const selectedOption = question.options.find((opt) => opt.id === quizState.selectedOptionId) ?? null;
	const isCorrect = quizState.submitted && quizState.selectedOptionId === question.correctOptionId;
	const hasSubmittedCurrentLesson = submittedOnceByLesson[activeLesson];
	const showContinueAction = canContinueCourse && hasSubmittedCurrentLesson;
	const isArchivedFeedback =
		showContinueAction &&
		continueFeedback.kind === "archived" &&
		continueFeedback.lesson === activeLesson;
	const isErrorFeedback =
		showContinueAction &&
		continueFeedback.kind === "error" &&
		continueFeedback.lesson === activeLesson;
	const courseName = BUILTIN_CONTINUE_PACK_LABELS[activeLesson];

	// 切课、浏览器后退/前进、换题重试或卸载时作废并中止在途 continue-course 请求，严防慢回包串课跳转。
	const cancelContinueRequest = useCallback(() => {
		continueRequestSeqRef.current += 1;
		continueAbortRef.current?.abort();
		continueAbortRef.current = null;
		continueInFlightRef.current = false;
		setContinueBusy(false);
		setContinueFeedback({ kind: "idle" });
	}, []);

	useEffect(() => {
		unmountedRef.current = false;
		return () => {
			unmountedRef.current = true;
			continueRequestSeqRef.current += 1;
			continueAbortRef.current?.abort();
			continueAbortRef.current = null;
			continueInFlightRef.current = false;
		};
	}, []);

	const switchLesson = useCallback(
		(nextLesson: DemoLabLessonId) => {
			if (nextLesson === activeLessonRef.current) return;
			cancelContinueRequest();
			activeLessonRef.current = nextLesson;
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
		[cancelContinueRequest],
	);

	// 监听浏览器返回/前进，保持真实 URL 与当前短课同步，同时中止在途课程接续请求。
	useEffect(() => {
		if (typeof window === "undefined") return;
		const handlePopState = () => {
			const params = new URLSearchParams(window.location.search);
			const nextLesson = parseDemoLabLesson(params.get("lesson"));
			cancelContinueRequest();
			activeLessonRef.current = nextLesson;
			setActiveLesson(nextLesson);
			setFocusNonce((n) => n + 1);
		};
		window.addEventListener("popstate", handlePopState);
		return () => window.removeEventListener("popstate", handlePopState);
	}, [cancelContinueRequest]);

	useEffect(() => {
		if (focusNonce === 0) return;
		const section = lessonSectionRef.current;
		if (!section) return;
		if (typeof section.scrollIntoView === "function") {
			section.scrollIntoView({ block: "start", behavior: "auto" });
		}
		section.focus({ preventScroll: true });
	}, [focusNonce]);

	const navigateTo = useCallback(
		(href: string) => {
			if (onNavigate) {
				onNavigate(href);
				return;
			}
			if (typeof window !== "undefined") {
				window.location.assign(href);
			}
		},
		[onNavigate],
	);

	const handleContinueCourse = useCallback(async () => {
		const targetLesson = activeLessonRef.current;
		// 公开模式、默认无课程路径或尚未提交过试做题时严禁发起任何个人学习请求。
		if (!canContinueCourse || !normalizedCoursesHref || !submittedOnceByLesson[targetLesson]) return;
		// 同步防双击锁：同一 tick 连点也只发一次 POST。
		if (continueInFlightRef.current) return;

		continueInFlightRef.current = true;
		const requestSeq = continueRequestSeqRef.current + 1;
		continueRequestSeqRef.current = requestSeq;
		const controller = new AbortController();
		continueAbortRef.current = controller;
		setContinueBusy(true);
		setContinueFeedback({ kind: "idle" });

		const result = await continueBuiltinCourse(targetLesson, controller.signal);

		// 多重防串课守卫：卸载、中止、序号过期或当前已切换短课时静默忽略迟到回包。
		if (
			unmountedRef.current ||
			controller.signal.aborted ||
			continueAbortRef.current !== controller ||
			continueRequestSeqRef.current !== requestSeq ||
			activeLessonRef.current !== targetLesson
		) {
			return;
		}

		continueAbortRef.current = null;
		continueInFlightRef.current = false;
		setContinueBusy(false);

		if (!result.ok) {
			if (result.aborted) return;
			setContinueFeedback({ kind: "error", lesson: targetLesson, message: result.error });
			return;
		}

		if (result.courseState === "archived") {
			// 已归档课程绝不自动恢复，也不跳进空白专练页；由学生主动决定是否前往课程详情。
			setContinueFeedback({ kind: "archived", lesson: targetLesson, courseId: result.courseId });
			return;
		}

		navigateTo(courseReviewHref(result.courseId));
	}, [canContinueCourse, normalizedCoursesHref, submittedOnceByLesson, navigateTo]);

	const handleSelectOption = (optionId: string) => {
		setQuizByLesson((prev) => selectLabQuizOption(prev, activeLesson, optionId));
	};

	const handleSubmit = () => {
		if (quizState.submitted || !quizState.selectedOptionId) return;
		setQuizByLesson((prev) => submitLabQuiz(prev, activeLesson));
		setSubmittedOnceByLesson((prev) =>
			prev[activeLesson] ? prev : { ...prev, [activeLesson]: true },
		);
	};

	const handleRetry = () => {
		cancelContinueRequest();
		setQuizByLesson((prev) => retryLabQuizWithNextVariant(prev, activeLesson));
	};

	// 归档态与失败态各只保留唯一课程行动：归档态只去详情恢复，失败态只在错误区保留一个重试按钮。
	const continueButton =
		showContinueAction && !isArchivedFeedback && !isErrorFeedback ? (
			<Button
				type="button"
				size="sm"
				variant={quizState.submitted ? "default" : "outline"}
				data-testid="demo-lab-continue"
				disabled={continueBusy}
				onClick={() => void handleContinueCourse()}
				className={BTN_TOUCH}
			>
				{continueBusy ? (
					<>
						<Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
						<span>正在打开「{courseName}」课程…</span>
					</>
				) : (
					<>
						<span>继续练习「{courseName}」</span>
						<ArrowRightIcon className="size-4" aria-hidden="true" />
					</>
				)}
			</Button>
		) : null;

	// 顶部已有试玩不计成绩告知时不再重复，避免同屏多次宣告；12 题如实标明为初始题库总量。
	const sandboxPrefix = showHeader ? "" : "试玩不计成绩。";

	const continueFeedbackPanels = !showContinueAction ? null : isArchivedFeedback && normalizedCoursesHref ? (
		<div
			role="status"
			aria-live="polite"
			data-testid="demo-lab-continue-archived"
			className="flex flex-col gap-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
		>
			<div className="flex min-w-0 items-start gap-2">
				<ArchiveIcon className="mt-0.5 size-4 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
				<div className="min-w-0 space-y-0.5">
					<p className="font-medium text-[var(--text-primary)]">「{courseName}」课程已归档</p>
					<p className="break-words text-xs leading-relaxed text-[var(--text-secondary)]">
						原有记录都在，不会自动恢复；去课程详情恢复后再继续练。
					</p>
				</div>
			</div>
			<Button
				asChild
				size="sm"
				variant={quizState.submitted ? "default" : "outline"}
				className={cn(BTN_TOUCH, "shrink-0")}
			>
				<a
					href={courseDetailHref(continueFeedback.courseId, normalizedCoursesHref)}
					data-testid="demo-lab-continue-detail-link"
				>
					<span>去课程详情恢复</span>
					<ArrowRightIcon className="size-4" aria-hidden="true" />
				</a>
			</Button>
		</div>
	) : isErrorFeedback ? (
		<div
			role="alert"
			data-testid="demo-lab-continue-error"
			className="flex flex-col gap-2.5 rounded-lg border border-[var(--lh-error)] bg-[var(--bg-elevated)] px-3.5 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
		>
			<div className="flex min-w-0 items-start gap-2">
				<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-[var(--lh-error)]" aria-hidden="true" />
				<div className="min-w-0 space-y-0.5">
					<p className="break-words font-medium text-[var(--lh-error)]">
						{continueFeedback.message}
					</p>
					<p className="break-words text-xs leading-relaxed text-[var(--text-secondary)]">
						本页作答还保留着，可稍后重试。
					</p>
				</div>
			</div>
			{/* 失败时作为唯一重试按钮，沿用 demo-lab-continue testid 方便交互与测试统一触发。 */}
			<Button
				type="button"
				variant={quizState.submitted ? "default" : "outline"}
				size="sm"
				data-testid="demo-lab-continue"
				disabled={continueBusy}
				onClick={() => void handleContinueCourse()}
				className={cn(BTN_TOUCH, "shrink-0")}
			>
				<RefreshCwIcon className="size-4" aria-hidden="true" />
				<span>重试</span>
			</Button>
		</div>
	) : (
		<p
			data-testid="demo-lab-continue-note"
			className="text-xs leading-relaxed text-[var(--text-muted)] text-pretty"
		>
			{sandboxPrefix}接下来的「{courseName}」练习会记入错题和复习（初始题库 12 题）。
		</p>
	);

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
						{/* 公开模式顶部 PublicDemoShell 已统一展示免密钥不存档告知，此处仅在私人模式保留一次以免重复。 */}
						{showHeader && (
							<span data-testid="demo-lab-private-notice" className="text-xs text-[var(--text-muted)]">
								试玩不计成绩，不存档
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

				{/* 短课主体：直接进入学习问题、可操作实验与一道自己试的题 */}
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

					{/* 自己试一道：先选再提交，错选项聚焦误区并把完整解法放入原生 details 默认收起 */}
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
								自己试一道
							</h2>
							<span
								data-testid="demo-lab-quiz-variant"
								className="text-xs text-[var(--text-muted)] lh-tabular"
							>
								{quizState.variantIndex === 0 ? "第 1 题" : "再试一题"}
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
							<div className="space-y-3 pt-1">
								<div className="flex flex-wrap items-center gap-3">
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

								{canContinueCourse && !showContinueAction && (
									<p
										data-testid="demo-lab-continue-hint"
										className="text-xs leading-relaxed text-[var(--text-muted)] text-pretty"
									>
										{sandboxPrefix}提交后可进入「{courseName}」课程继续练（初始题库 12 题），接下来的练习会记入错题和复习。
									</p>
								)}

								{showContinueAction && (
									<div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-3">
										{continueButton && (
											<div className="flex flex-wrap items-center gap-2">
												{continueButton}
											</div>
										)}
										{continueFeedbackPanels}
									</div>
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
									{/* 答错时完整解法默认收起，采用原生 details 保证键盘与读屏可操作，避免同一推导铺开两遍。 */}
									{!isCorrect && (
										<details data-testid="demo-lab-quiz-explanation" className="group pt-0.5">
											<summary
												data-testid="demo-lab-quiz-explanation-toggle"
												className={cn(
													BTN_TOUCH,
													"inline-flex cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] motion-reduce:transition-none [&::-webkit-details-marker]:hidden",
												)}
											>
												<ChevronDownIcon
													className="size-4 shrink-0 text-[var(--text-muted)] transition-transform group-open:rotate-180 motion-reduce:transition-none"
													aria-hidden="true"
												/>
												<span>查看完整解法</span>
											</summary>
											<p
												data-testid="demo-lab-quiz-explanation-body"
												className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]"
											>
												{question.explanation}
											</p>
										</details>
									)}
								</div>

								<div className="flex flex-wrap items-center gap-2">
									{continueButton}
									<Button
										type="button"
										variant="outline"
										size="sm"
										data-testid="demo-lab-quiz-retry"
										onClick={handleRetry}
										className={BTN_TOUCH}
									>
										<RotateCcwIcon className="size-4" aria-hidden="true" />
										<span>{quizState.variantIndex === 0 ? "再试一题" : "回到第一题"}</span>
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

								{continueFeedbackPanels}
							</div>
						)}
					</section>
				</section>
			</Container>
		</div>
	);
}
