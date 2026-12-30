"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	ArchiveIcon,
	ArrowLeftIcon,
	ArrowRightIcon,
	CheckCircle2Icon,
	ChevronDownIcon,
	InfoIcon,
	Loader2Icon,
	RefreshCwIcon,
	RotateCcwIcon,
	Trash2Icon,
} from "lucide-react";
import { SecantTangentExplorer } from "@/components/artifacts/secant-tangent-explorer";
import { HuoranBrand } from "@/components/huoran/brand";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { continueCalculusCourse, courseDetailHref, courseReviewHref } from "./continue-calculus";
import { DemoCarTrack } from "./demo-car-track";
import { DemoQuestionCard } from "./demo-question-card";
import { FirstLessonRecordPanel, useFirstLessonTracker } from "./first-lesson-record-panel";
import {
	DEMO_EXPLORER_BLOCK,
	DEMO_INITIAL_DT,
	DEMO_LESSON_SUBTITLE,
	DEMO_LESSON_TITLE,
	DEMO_PRACTICE_QUESTIONS,
	DEMO_PREDICTION_OPTIONS,
	DEMO_TAKEAWAYS,
} from "./demo-lesson-data";
import { takePublicDemoPreloadLesson } from "./public-demo-preload";
import {
	DEMO_STEPS,
	DEMO_STEP_LABELS,
	DEMO_STORAGE_KEY,
	clearLocalDemoState,
	computeDemoSummary,
	createEmptyAttempt,
	createInitialDemoState,
	readLocalDemoState,
	recordExplorerDt,
	resetPracticeOnly,
	selectPrediction,
	selectQuestionOption,
	selectRetryOption,
	setDemoStep,
	submitQuestion,
	submitRetryQuestion,
	toggleQuestionAnswer,
	toggleQuestionHint,
	toggleRetryAnswer,
	toggleRetryHint,
	writeLocalDemoState,
	type DemoLessonState,
	type DemoStep,
} from "./demo-lesson-state";

export interface DemoLessonProps {
	/** 初始步骤（例如由 /demo?step=practice 传入 "practice"）。 */
	initialStep?: DemoStep;
	/** 页眉与页脚返回首页链接；公开独立版传 null 隐藏，避免无效跳转。 */
	homeHref?: string | null;
	/** 演示结束后进入课程继续练习的私人环境链接（如 "/courses"）；公开版必须为 null/不传。 */
	coursesHref?: string | null;
	/** 私人环境点击「接着学导数」后的客户端路由跳转回调；公开版不传。 */
	onNavigate?: (href: string) => void;
	/** 是否渲染内置页眉（公开版由上层 layout 提供页眉时传 false）。 */
	showHeader?: boolean;
	/** 是否在内置页眉中显示豁然字标；宿主侧栏已展开时可传 false 避免重复。 */
	showBrand?: boolean;
	/** 宿主可选插槽（如应用内侧栏开关），DemoLesson 本体不依赖任何全局上下文。 */
	headerLeading?: ReactNode;
	/** 本地保存键名，仅存于当前浏览器 localStorage。 */
	storageKey?: string;
}

const SURFACE_CARD = "rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]";
const BTN_TOUCH = "min-h-11 sm:min-h-9";
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
const TIME_SNAPSHOTS = [
	{ t: "t = 0 s", s: "s = 0 m", highlight: false },
	{ t: "t = 1 s", s: "s = 1 m", highlight: true },
	{ t: "t = 2 s", s: "s = 4 m", highlight: false },
] as const;
const STEP_SHORT_LABELS: Record<DemoStep, string> = {
	predict: "1 预测",
	explore: "2 观察",
	practice: "3 练习",
	summary: "4 回顾",
};
// 展示层用「回顾与小结」替换内部环节名，避免学生把末步误解成重复刷题。
const STEP_DISPLAY_LABELS: Record<DemoStep, string> = {
	...DEMO_STEP_LABELS,
	summary: "4. 回顾与小结",
};

function getBrowserStorage(): Storage | null {
	if (typeof window === "undefined") return null;
	try {
		return window.localStorage;
	} catch {
		return null;
	}
}

function parseExplorerDt(container: HTMLElement | null): number | null {
	if (!container) return null;
	const slider = container.querySelector<HTMLInputElement>('[data-testid="explorer-slider"]');
	if (slider) {
		const n = Number(slider.value);
		if (Number.isFinite(n) && n > 0) return n;
	}
	const badge = container.querySelector('[data-testid="explorer-dt-value"]');
	const match = badge?.textContent?.match(/([0-9]+(?:\.[0-9]+)?)/);
	const parsed = match ? Number(match[1]) : Number.NaN;
	return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

type ContinueCalculusFeedback =
	| { kind: "idle" }
	| { kind: "archived"; courseId: string }
	| { kind: "error"; message: string };

/**
 * 离线示范课主组件：「为什么导数能表示瞬时速度？」。
 *
 * 对外契约：
 * - 命名导出 `DemoLesson`，零 Sidebar / Settings / Appearance / ServerEvents 上下文依赖，公开版可直接挂载。
 * - 公开模式全程零模型调用、零网络请求、零个人链接与副作用；示范进度仅存当前浏览器 localStorage，支持二次确认清空。
 * - 仅私人环境（明确传入 `coursesHref`）且三题全交、没有还没做对的错题时展示「接着学导数」，只有主动点击才请求
 *   `POST /api/huoran/learning { action: "continue-course", pack: "calculus" }`，正式练习与示范记录分开且成绩不迁移。
 * - 严格区分本节完成与长期掌握，绝不宣称已掌握。
 */
export function DemoLesson({
	initialStep,
	homeHref = "/",
	coursesHref = null,
	onNavigate,
	showHeader = true,
	showBrand = true,
	headerLeading,
	storageKey = DEMO_STORAGE_KEY,
}: DemoLessonProps) {
	// 首帧严格由 initialStep 确定，保证 SSR 与客户端水合一致；挂载后再读取 localStorage。
	const [state, setState] = useState<DemoLessonState>(() => createInitialDemoState(initialStep ?? "predict"));
	const [hydrated, setHydrated] = useState(false);
	// 仅在恢复、重开、清空或切回探索步时更新初始 Δt，避免拖动或自动逼近动画期间打断 ExplorerWidget。
	const [explorerInitialDt, setExplorerInitialDt] = useState<number>(DEMO_INITIAL_DT);
	const [explorerResetKey, setExplorerResetKey] = useState(0);
	const [confirmClearOpen, setConfirmClearOpen] = useState(false);
	const [clearNotice, setClearNotice] = useState<string | null>(null);
	const [continueBusy, setContinueBusy] = useState(false);
	const [continueFeedback, setContinueFeedback] = useState<ContinueCalculusFeedback>({ kind: "idle" });
	const explorerWrapRef = useRef<HTMLFieldSetElement | null>(null);
	const clearTriggerRef = useRef<HTMLButtonElement | null>(null);
	const stageRef = useRef<HTMLDivElement | null>(null);
	// 同步防双击锁与卸载取消控制器；公开站绝不触发请求，始终保持空句柄。
	const continueInFlightRef = useRef(false);
	const continueAbortRef = useRef<AbortController | null>(null);
	const unmountedRef = useRef(false);
	// 用户切换步骤或清空/重开后把新阶段立即滚入视口并把焦点交给内容，避免首屏/刷新自动滚动。
	const [stageRevealNonce, setStageRevealNonce] = useState(0);
	// 清空后跳过紧随其后的一次持久化写入，保证 localStorage 键真正保持清空直到再次交互。
	const skipNextPersistRef = useRef(true);
	// 预加载意图按恢复键缓存一次，避免严格模式重跑 effect 时丢掉已消费的意图。
	const preloadIntentKeyRef = useRef<string | null>(null);
	const preloadIntentRef = useRef<{ prediction: string | null; step: DemoStep | null }>({
		prediction: null,
		step: null,
	});

	const cancelContinueCalculus = useCallback(() => {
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
			continueAbortRef.current?.abort();
			continueAbortRef.current = null;
			continueInFlightRef.current = false;
		};
	}, []);

	// 先恢复本机进度，再应用水合前的提前点击意图，避免 SSR 未恢复的旧步骤覆盖学生进度。
	useIsomorphicLayoutEffect(() => {
		const storage = getBrowserStorage();
		let hasExisting = false;
		try {
			hasExisting = Boolean(storage?.getItem(storageKey));
		} catch {
			// 本机存储被限时保持空白首帧，不阻断示范课阅读。
			hasExisting = false;
		}
		const intentKey = `${initialStep ?? ""}\u0000${storageKey}`;
		if (preloadIntentKeyRef.current !== intentKey) {
			preloadIntentKeyRef.current = intentKey;
			preloadIntentRef.current = takePublicDemoPreloadLesson();
		}
		const pending = preloadIntentRef.current;
		let restored = readLocalDemoState(storage, initialStep, storageKey);
		if (pending.prediction !== null) {
			restored = selectPrediction(restored, pending.prediction);
		}
		let stepChanged = false;
		if (pending.step !== null && pending.step !== restored.currentStep) {
			restored = setDemoStep(restored, pending.step);
			stepChanged = true;
		}
		skipNextPersistRef.current = !hasExisting && pending.prediction === null && pending.step === null;
		setState(restored);
		setExplorerInitialDt(restored.observedDt);
		setHydrated(true);
		if (stepChanged) setStageRevealNonce((nonce) => nonce + 1);
	}, [initialStep, storageKey]);

	useEffect(() => {
		if (!hydrated) return;
		if (skipNextPersistRef.current) {
			skipNextPersistRef.current = false;
			return;
		}
		writeLocalDemoState(getBrowserStorage(), state, storageKey);
	}, [hydrated, state, storageKey]);

	const closeClearConfirm = useCallback(() => {
		setConfirmClearOpen(false);
		queueMicrotask(() => clearTriggerRef.current?.focus());
	}, []);

	useEffect(() => {
		if (!confirmClearOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.stopPropagation();
				closeClearConfirm();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [confirmClearOpen, closeClearConfirm]);

	const syncExplorerDt = useCallback(() => {
		const dt = parseExplorerDt(explorerWrapRef.current);
		if (dt !== null) setState((prev) => recordExplorerDt(prev, dt));
	}, []);

	useEffect(() => {
		if (state.currentStep !== "explore") return;
		const dtNode = explorerWrapRef.current?.querySelector('[data-testid="explorer-dt-value"]');
		if (!dtNode || typeof MutationObserver === "undefined") return;
		const observer = new MutationObserver(() => syncExplorerDt());
		observer.observe(dtNode, { characterData: true, childList: true, subtree: true });
		return () => observer.disconnect();
	}, [state.currentStep, explorerResetKey, syncExplorerDt]);

	const goToStep = (step: DemoStep) => {
		setClearNotice(null);
		if (step === state.currentStep) return;
		cancelContinueCalculus();
		if (step === "explore") setExplorerInitialDt(state.observedDt);
		setState((prev) => setDemoStep(prev, step));
		setStageRevealNonce((nonce) => nonce + 1);
	};

	useEffect(() => {
		if (stageRevealNonce === 0) return;
		const stage = stageRef.current;
		if (!stage) return;
		if (typeof stage.scrollIntoView === "function") {
			stage.scrollIntoView({ block: "start", behavior: "auto" });
		}
		stage.focus({ preventScroll: true });
	}, [stageRevealNonce]);

	const explorerBlock = useMemo(
		() => ({ ...DEMO_EXPLORER_BLOCK, initial: explorerInitialDt }),
		[explorerInitialDt],
	);
	const summary = useMemo(() => computeDemoSummary(state), [state]);
	// 仅私人模式（使用内置页眉与返回首页）启用本机首课计时；公开模式传 null 且关闭页眉，不启用、不展示入口。
	const firstLessonEnabled = showHeader && homeHref !== null;
	const firstLesson = useFirstLessonTracker({
		enabled: firstLessonEnabled,
		hydrated,
		submittedCount: summary.submittedCount,
		totalQuestions: summary.totalQuestions,
	});
	const selectedPrediction = useMemo(
		() => DEMO_PREDICTION_OPTIONS.find((o) => o.id === state.predictionId) ?? null,
		[state.predictionId],
	);
	const wrongQuestions = useMemo(
		() => DEMO_PRACTICE_QUESTIONS.filter((q) => summary.wrongQuestionIds.includes(q.id)),
		[summary.wrongQuestionIds],
	);

	const handleRestartLesson = () => {
		cancelContinueCalculus();
		setConfirmClearOpen(false);
		setClearNotice(null);
		setExplorerInitialDt(DEMO_INITIAL_DT);
		setExplorerResetKey((prev) => prev + 1);
		setState(createInitialDemoState("predict"));
		setStageRevealNonce((nonce) => nonce + 1);
	};

	const handleRetryPracticeOnly = () => {
		cancelContinueCalculus();
		setConfirmClearOpen(false);
		setClearNotice(null);
		setState((prev) => resetPracticeOnly(prev));
		setStageRevealNonce((nonce) => nonce + 1);
	};

	const handleConfirmClearLocal = () => {
		cancelContinueCalculus();
		skipNextPersistRef.current = true;
		clearLocalDemoState(getBrowserStorage(), storageKey);
		// 清空本机示范记录时同步清除首课计时，并阻止本次挂载在重置后立即重建记录。
		firstLesson.clear();
		setConfirmClearOpen(false);
		setExplorerInitialDt(DEMO_INITIAL_DT);
		setExplorerResetKey((prev) => prev + 1);
		setState(createInitialDemoState("predict"));
		setClearNotice("已清空当前浏览器的本地示范记录。");
		setStageRevealNonce((nonce) => nonce + 1);
		queueMicrotask(() => clearTriggerRef.current?.focus());
	};

	const renderWrongReviewSection = (sectionId: string) => {
		if (wrongQuestions.length === 0) return null;
		return (
			<section
				aria-labelledby={sectionId}
				data-testid="demo-wrong-review"
				className="space-y-4 border-t border-[var(--border-hairline)] pt-4"
			>
				<div className="space-y-1.5">
					<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
						<h2 id={sectionId} className="text-base font-semibold text-[var(--text-primary)] sm:text-lg">
							错题回顾与再试一次（{wrongQuestions.length} 题）
						</h2>
						<span className="font-mono text-xs text-[var(--text-muted)] lh-tabular">
							已做对同类题 {summary.retryIndependentPassedIds.length} / {wrongQuestions.length}
						</span>
					</div>
					<p className="text-sm leading-relaxed text-[var(--text-secondary)]">
						先对照原错选看清卡点，再不看提示、不翻答案做对同类题，才算过关。
					</p>
				</div>

				<div className="space-y-5">
					{wrongQuestions.map((question, idx) => {
						const originalAttempt = state.attempts[question.id] ?? createEmptyAttempt();
						const originalChoice = question.options.find((o) => o.id === originalAttempt.selectedOptionId);
						const correctChoice = question.options.find((o) => o.id === question.correctOptionId);
						return (
							<div
								key={question.id}
								data-testid={`demo-wrong-item-${question.id}`}
								className="space-y-3"
							>
								<div className="space-y-1.5 text-sm">
									<div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
										<span className="font-medium text-[var(--lh-error)]">原错题 #{idx + 1}</span>
										<span aria-hidden="true">·</span>
										<span>{question.tag}</span>
									</div>
									<p className="font-medium text-[var(--text-primary)]">{question.stem}</p>
									<div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
										<span className="text-[var(--lh-error)]">
											你的原选：{originalChoice ? `${originalChoice.letter}. ${originalChoice.label}` : "未选"}
										</span>
										<span className="text-[var(--semantic-mastered)]">
											正确答案：{correctChoice ? `${correctChoice.letter}. ${correctChoice.label}` : ""}
										</span>
									</div>
									<p className="text-xs leading-relaxed text-[var(--text-secondary)]">
										错因回顾：{question.explanation}
									</p>
								</div>

								<DemoQuestionCard
									question={question.retry}
									indexLabel={`再试一次 #${idx + 1}`}
									attempt={state.retryAttempts[question.id] ?? createEmptyAttempt()}
									testIdPrefix={`demo-retry-${question.id}`}
									onSelect={(optionId) => setState((prev) => selectRetryOption(prev, question.id, optionId))}
									onToggleHint={() => setState((prev) => toggleRetryHint(prev, question.id))}
									onToggleAnswer={() => setState((prev) => toggleRetryAnswer(prev, question.id))}
									onSubmit={() => setState((prev) => submitRetryQuestion(prev, question.id))}
								/>
							</div>
						);
					})}
				</div>
			</section>
		);
	};

	const summaryStats = [
		{ label: "独立答对", value: `${summary.independentCorrectCount} / ${summary.totalQuestions}`, tone: "text-[var(--semantic-mastered)]" },
		{ label: "借助提示", value: `${summary.hintAssistedCount} 题`, tone: "text-[var(--semantic-stuck)]" },
		{ label: "看过答案", value: `${summary.answerRevealedCount} 题`, tone: "text-[var(--semantic-stuck)]" },
		{ label: "还没做对的错题", value: `${summary.unresolvedWrongIds.length} 题`, tone: "text-[var(--text-primary)]" },
	] as const;

	// 只有私人环境（明确传课程链接）且三题已全部提交、没有还没做对的错题时，才展示「接着学导数」主按钮。
	const normalizedCoursesHref =
		typeof coursesHref === "string" && coursesHref.trim().length > 0 ? coursesHref.trim() : null;
	const isIncomplete = summary.submittedCount < summary.totalQuestions;
	const hasUnresolvedWrong = summary.unresolvedWrongIds.length > 0;
	const canContinueCalculus =
		normalizedCoursesHref !== null && !isIncomplete && !hasUnresolvedWrong;
	// 归档反馈出现时，将「前往课程页恢复」提升为唯一主按钮，避免与「接着学导数」同屏竞争主操作。
	const isArchivedFeedback =
		canContinueCalculus && continueFeedback.kind === "archived" && normalizedCoursesHref !== null;
	// 有继续练习或私人课程入口时，将主流程与重学/重做辅助操作明确分层。
	const hasContinueGroup = isIncomplete || canContinueCalculus || normalizedCoursesHref !== null;
	const secondaryActionVariant =
		hasContinueGroup || hasUnresolvedWrong ? "ghost" : "outline";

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

	const handleContinueCalculus = useCallback(async () => {
		// 公开站或未满足完成条件时严禁发起任何个人学习 API 请求。
		if (!canContinueCalculus || !normalizedCoursesHref) return;
		if (continueInFlightRef.current) return;
		continueInFlightRef.current = true;
		setContinueBusy(true);
		setContinueFeedback({ kind: "idle" });
		const controller = new AbortController();
		continueAbortRef.current = controller;

		const result = await continueCalculusCourse(controller.signal);

		// 卸载或被重开/清空/切步主动取消后静默退出，不改写状态也不触发迟到跳转。
		if (unmountedRef.current || controller.signal.aborted || continueAbortRef.current !== controller) {
			return;
		}
		continueAbortRef.current = null;
		continueInFlightRef.current = false;
		setContinueBusy(false);

		if (!result.ok) {
			if (result.aborted) return;
			setContinueFeedback({ kind: "error", message: result.error });
			return;
		}

		if (result.courseState === "archived") {
			// 已归档课程绝不自动恢复，也不把学生丢进空白复习页；明确给出 /courses?id= 恢复入口。
			setContinueFeedback({ kind: "archived", courseId: result.courseId });
			return;
		}

		navigateTo(courseReviewHref(result.courseId));
	}, [canContinueCalculus, normalizedCoursesHref, navigateTo]);

	return (
		<div
			data-testid="demo-lesson"
			data-step={state.currentStep}
			className={cn(
				"overflow-x-hidden bg-[var(--bg-shell)] text-[var(--text-primary)]",
				showHeader && "min-h-dvh",
			)}
		>
			{showHeader && (
				<header className="border-b border-[var(--border-hairline)] bg-[var(--bg-shell)]">
					<div className="mx-auto flex min-h-14 w-full max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6">
						<div className="flex min-w-0 items-center gap-3">
							{headerLeading}
							{showBrand && (
								<>
									<HuoranBrand compact />
									<span aria-hidden="true" className="h-4 w-px bg-[var(--border-hairline)]" />
								</>
							)}
							<span className="truncate text-sm font-medium text-[var(--text-primary)]">离线示范课</span>
						</div>
						{homeHref && (
							<Button asChild variant="outline" size="sm" className="min-h-11 shrink-0 sm:min-h-8">
								<Link href={homeHref}>
									<ArrowLeftIcon className="size-4" aria-hidden="true" />
									<span>返回首页</span>
								</Link>
							</Button>
						)}
					</div>
				</header>
			)}

			<main
				className={cn(
					"mx-auto w-full max-w-4xl space-y-5",
					showHeader ? "px-4 py-5 sm:px-6 sm:py-7" : "py-0",
				)}
			>
				{/* 顶部标题与阶段导航：公开外壳已提供内边距、模式说明只在上层出现一次。 */}
				<section className="space-y-3 border-b border-[var(--border-hairline)] pb-4">
					<h1 className="font-title text-2xl text-balance text-[var(--text-primary)] sm:text-3xl">
						{DEMO_LESSON_TITLE}
					</h1>
					<p className="lh-prose lh-reading hidden text-[var(--text-secondary)] sm:block">
						{DEMO_LESSON_SUBTITLE}
					</p>

					<nav aria-label="示范课步骤" className="mt-4 grid grid-cols-4 gap-1 sm:gap-2">
						{DEMO_STEPS.map((step, index) => {
							const active = state.currentStep === step;
							const completed =
								(step === "predict" && state.predictionId !== null) ||
								(step === "explore" && state.hasObservedConvergence) ||
								(step === "practice" && summary.submittedCount === summary.totalQuestions) ||
								(step === "summary" && summary.completedIndependently);
							return (
								<button
									key={step}
									type="button"
									data-testid={`demo-step-tab-${step}`}
									data-public-demo-step={step}
									aria-current={active ? "step" : undefined}
									aria-label={`第 ${index + 1} 步：${STEP_DISPLAY_LABELS[step]}${completed ? "（已完成）" : ""}`}
									onClick={() => goToStep(step)}
									className={cn(
										"flex min-h-11 min-w-0 cursor-pointer items-center justify-center gap-1 rounded-lg border px-1.5 text-xs font-medium transition-colors sm:justify-between sm:gap-2 sm:px-3 sm:text-sm",
										active
											? "border-[var(--accent-primary)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
											: "border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]",
									)}
								>
									<span className="sm:hidden">{STEP_SHORT_LABELS[step]}</span>
									<span className="hidden min-w-0 truncate sm:inline">{STEP_DISPLAY_LABELS[step]}</span>
									{completed && (
										<CheckCircle2Icon className="size-3.5 shrink-0 text-[var(--semantic-mastered)] sm:size-4" aria-hidden="true" />
									)}
								</button>
							);
						})}
					</nav>
				</section>

				<div ref={stageRef} tabIndex={-1} className="scroll-mt-3 space-y-4 outline-none">
					{clearNotice && (
						<div
							role="status"
							aria-live="polite"
							data-testid="demo-clear-notice"
							className="flex items-center gap-2 border-l-2 border-[var(--accent-primary)] py-0.5 pl-3 text-xs text-[var(--text-secondary)]"
						>
							<InfoIcon className="size-4 shrink-0 text-[var(--accent-primary)]" aria-hidden="true" />
							<span>{clearNotice}</span>
						</div>
					)}
				{/* 步骤 1：引导预测 */}
				{state.currentStep === "predict" && (
					<section data-testid="demo-stage-predict" aria-labelledby="demo-predict-heading" className="space-y-4">
						<div className={cn(SURFACE_CARD, "space-y-3 p-4 sm:p-6")}>
							<p className="text-xs font-medium text-[var(--text-muted)]">第 1 步 · 先凭直觉预测</p>
							<h2 id="demo-predict-heading" className="font-title text-xl text-balance text-[var(--text-primary)] sm:text-2xl">
								小车在 t = 1 s 那一刻的速度是多少？
							</h2>
							<p className="lh-prose lh-reading text-[var(--text-secondary)]">
								小车从静止出发，位置满足 <span className="font-mono whitespace-nowrap text-[var(--text-primary)]">s(t) = t²</span>（米、秒），这里的 s 是相对起点的位置。三个整秒时刻的位置：
							</p>
							<div className="grid grid-cols-3 divide-x divide-[var(--border-hairline)] overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-center font-mono text-xs lh-tabular">
								{TIME_SNAPSHOTS.map((snap) => (
									<div
										key={snap.t}
										className={cn(
											"min-w-0 px-1 py-1.5 sm:px-2 sm:py-2",
											snap.highlight && "bg-[var(--accent-primary)]/10",
										)}
									>
										<div className={snap.highlight ? "text-[var(--accent-primary)]" : "text-[var(--text-muted)]"}>
											{snap.t}
											{snap.highlight && <span className="sr-only">（观察点）</span>}
										</div>
										<div className="mt-0.5 font-semibold text-[var(--text-primary)]">{snap.s}</div>
									</div>
								))}
							</div>
							<p className="lh-prose lh-reading text-[var(--text-secondary)]">
								在 <span className="font-mono whitespace-nowrap text-[var(--text-primary)]">t = 1 s</span> 到{" "}
								<span className="font-mono whitespace-nowrap text-[var(--text-primary)]">t = 2 s</span> 这 1 秒内，位移{" "}
								<span className="font-mono whitespace-nowrap text-[var(--text-primary)]">Δs = 4 − 1 = 3 m</span>，平均速度{" "}
								<span className="font-mono whitespace-nowrap text-[var(--text-primary)]">Δs / Δt = 3 m/s</span>。那么在{" "}
								<span className="font-mono whitespace-nowrap text-[var(--text-primary)]">t = 1 s</span> 这一瞬间，仪表盘显示的瞬时速度最接近哪一项？
							</p>

							<div role="radiogroup" aria-label="瞬时速度预测选项" className="grid gap-2 md:grid-cols-2">
								{DEMO_PREDICTION_OPTIONS.map((option) => {
									const active = state.predictionId === option.id;
									return (
										<button
											key={option.id}
											type="button"
											role="radio"
											aria-checked={active}
											data-testid={`demo-predict-option-${option.id}`}
											data-public-demo-prediction={option.id}
											onClick={() => setState((prev) => selectPrediction(prev, option.id))}
											className={cn(
												"flex min-h-11 w-full cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors",
												active
													? "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10"
													: "border-[var(--border-hairline)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]",
											)}
										>
											<span
												aria-hidden="true"
												className={cn(
													"mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-md border font-mono text-xs font-medium",
													active
														? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--bg-canvas)]"
														: "border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]",
												)}
											>
												{option.letter}
											</span>
											<span className="min-w-0 flex-1 space-y-0.5">
												<span className="block text-base font-medium text-[var(--text-primary)]">{option.label}</span>
												{option.detail && <span className="block text-sm text-[var(--text-secondary)]">{option.detail}</span>}
											</span>
										</button>
									);
								})}
							</div>
						</div>

						<div className="flex flex-wrap items-center justify-between gap-2">
							<Button type="button" variant="ghost" size="sm" data-public-demo-step="practice" onClick={() => goToStep("practice")} className={BTN_TOUCH}>
								直接去做题练习
							</Button>
							<Button type="button" size="sm" data-testid="demo-next-to-explore" data-public-demo-step="explore" onClick={() => goToStep("explore")} className={BTN_TOUCH}>
								<span>{selectedPrediction ? "带着猜测去拖动验证" : "去拖动图解观察"}</span>
								<ArrowRightIcon className="size-4" aria-hidden="true" />
							</Button>
						</div>
					</section>
				)}

				{/* 步骤 2：拖动观察加速小车 + 割线逼近切线 */}
				{state.currentStep === "explore" && (
					<section data-testid="demo-stage-explore" aria-labelledby="demo-explore-heading" className="space-y-3">
						<div className="space-y-1.5">
							<p className="text-xs font-medium text-[var(--text-muted)]">第 2 步 · 拖动观察平均速度与割线</p>
							<h2 id="demo-explore-heading" className="font-title text-xl text-balance text-[var(--text-primary)] sm:text-2xl">
								{selectedPrediction
									? "对照刚才的预测，拖动滑块或点「逼近」验证"
									: "拖动滑块或点「逼近」观察平均速度与割线变化"}
							</h2>
							<p data-testid="demo-explore-prompt" className="lh-prose lh-reading text-[var(--text-secondary)]">
								{selectedPrediction
									? "把 Δt 从 1.00 s 拖向 0.05 s，或点「逼近」自动收敛；边拖边看你刚才的预测是否被支持。"
									: "把 Δt 从 1.00 s 拖向 0.05 s，或点「逼近」自动收敛；注意平均速度的数值和割线的变化。"}
							</p>
						</div>

						<DemoCarTrack dt={state.observedDt} />

						<fieldset
							ref={explorerWrapRef}
							disabled={!hydrated}
							inert={!hydrated || undefined}
							aria-disabled={!hydrated || undefined}
							className={cn(
								"m-0 min-w-0 border-0 p-0",
								!hydrated && "[&_button]:cursor-not-allowed [&_button]:opacity-60 [&_input]:cursor-not-allowed [&_input]:opacity-60",
							)}
							onChange={syncExplorerDt}
							onInput={syncExplorerDt}
							onClick={() => queueMicrotask(syncExplorerDt)}
						>
							<SecantTangentExplorer key={explorerResetKey} block={explorerBlock} />
						</fieldset>

						{selectedPrediction && (
							<div data-testid="demo-prediction-reflection" className="border-l-2 border-[var(--accent-primary)] pl-3 text-sm leading-relaxed text-[var(--text-secondary)]">
								<p className="text-xs font-medium text-[var(--text-primary)]">
									对照你刚才的预测：{selectedPrediction.letter}. {selectedPrediction.label}
								</p>
								<p className="mt-1">{selectedPrediction.reflection}</p>
							</div>
						)}

						<div className="border-t border-[var(--border-hairline)] pt-3">
							<details data-testid="demo-explore-derivation" className="group">
								<summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)] sm:min-h-9 [&::-webkit-details-marker]:hidden">
									<ChevronDownIcon className="size-4 shrink-0 text-[var(--text-muted)] transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
									<span>拖动后再看一句话推导</span>
								</summary>
								<ul className="mt-2 space-y-1.5 text-sm leading-relaxed text-[var(--text-secondary)]">
									<li>
										<span className="font-mono text-[var(--text-primary)]">s(t)</span> 是相对起点的位置，
										<span className="font-mono text-[var(--text-primary)]">Δs = s(t₀ + Δt) − s(t₀)</span> 是位移，不是路程。平均速度按位移定义为{" "}
										<span className="font-mono text-[var(--text-primary)]">Δs / Δt</span>。小车单向直线运动时路程与位移大小相等，但平均速度仍按位移计算。
									</li>
									<li>
										<span className="font-mono text-[var(--text-primary)]">Δt = 0</span> 时分母为 0，原式没有定义。平均速度{" "}
										<span className="font-mono text-[var(--text-primary)]">Δs / Δt</span> 就是差商。本题{" "}
										<span className="font-mono text-[var(--text-primary)]">Δt ≠ 0</span> 时约分得{" "}
										<span className="font-mono text-[var(--text-primary)]">[(1 + Δt)² − 1] / Δt = 2 + Δt</span>。
									</li>
									<li>
										当 <span className="font-mono text-[var(--text-primary)]">Δt</span> 趋近 0 时，若差商趋近同一个有限值，这个极限才是导数。图中用正{" "}
										<span className="font-mono text-[var(--text-primary)]">Δt</span> 往后看，用负{" "}
										<span className="font-mono text-[var(--text-primary)]">Δt</span> 检查另一侧，两侧都趋近{" "}
										<span className="font-mono text-[var(--text-primary)]">2 m/s</span>。
									</li>
									<li>
										<span className="font-mono text-[var(--text-primary)]">Δt = 0.05 s</span> 时平均速度是{" "}
										<span className="font-mono text-[var(--text-primary)]">2.05 m/s</span>，只是近似。瞬时速度是极限{" "}
										<span className="font-mono font-medium text-[var(--accent-primary)]">v(1) = 2 m/s</span>，两者不能混同。
									</li>
									<li>
										推广到任意时刻 <span className="font-mono text-[var(--text-primary)]">t</span>：导数{" "}
										<span className="font-mono text-[var(--text-primary)]">s&apos;(t) = 2t</span> 就是该时刻的瞬时速度。
									</li>
								</ul>
							</details>
						</div>

						<div className="flex flex-wrap items-center justify-between gap-2">
							<Button type="button" variant="outline" size="sm" data-public-demo-step="predict" onClick={() => goToStep("predict")} className={BTN_TOUCH}>
								<ArrowLeftIcon className="size-4" aria-hidden="true" />
								<span>回到预测</span>
							</Button>
							<Button type="button" size="sm" data-testid="demo-next-to-practice" data-public-demo-step="practice" onClick={() => goToStep("practice")} className={BTN_TOUCH}>
								<span>进入独立练习（{DEMO_PRACTICE_QUESTIONS.length} 题）</span>
								<ArrowRightIcon className="size-4" aria-hidden="true" />
							</Button>
						</div>
					</section>
				)}

				{/* 步骤 3：独立选择题与变式 */}
				{state.currentStep === "practice" && (
					<section data-testid="demo-stage-practice" aria-labelledby="demo-practice-heading" className="space-y-4">
						<div className="flex flex-wrap items-end justify-between gap-2">
							<div className="space-y-1">
								<p className="text-xs font-medium text-[var(--text-muted)]">第 3 步 · 概念与同类题练习</p>
								<h2 id="demo-practice-heading" className="font-title text-xl text-balance text-[var(--text-primary)] sm:text-2xl">
									独立完成 {DEMO_PRACTICE_QUESTIONS.length} 道小题
								</h2>
								<p className="lh-prose lh-reading text-[var(--text-secondary)]">
									每题提交后立即批改并锁定。卡住时可以看提示或参考答案，但这道题不算独立答对。
								</p>
							</div>
							<span data-testid="demo-practice-progress" className="font-mono text-xs text-[var(--text-muted)] lh-tabular">
								已提交 {summary.submittedCount} / {summary.totalQuestions}
							</span>
						</div>

						<fieldset
							disabled={!hydrated}
							inert={!hydrated || undefined}
							aria-disabled={!hydrated || undefined}
							className={cn(
								"m-0 min-w-0 space-y-3 border-0 p-0",
								!hydrated && "[&_button]:cursor-not-allowed [&_button]:opacity-60",
							)}
						>
							{DEMO_PRACTICE_QUESTIONS.map((question, idx) => (
								<DemoQuestionCard
									key={question.id}
									question={question}
									indexLabel={`第 ${idx + 1} 题`}
									attempt={state.attempts[question.id] ?? createEmptyAttempt()}
									testIdPrefix={`demo-q-${question.id}`}
									onSelect={(optionId) => setState((prev) => selectQuestionOption(prev, question.id, optionId))}
									onToggleHint={() => setState((prev) => toggleQuestionHint(prev, question.id))}
									onToggleAnswer={() => setState((prev) => toggleQuestionAnswer(prev, question.id))}
									onSubmit={() => setState((prev) => submitQuestion(prev, question.id))}
								/>
							))}
						</fieldset>

						{summary.submittedCount === summary.totalQuestions && renderWrongReviewSection("demo-practice-wrong-heading")}

						<div className="flex flex-wrap items-center justify-between gap-2">
							<Button type="button" variant="outline" size="sm" data-public-demo-step="explore" onClick={() => goToStep("explore")} className={BTN_TOUCH}>
								<ArrowLeftIcon className="size-4" aria-hidden="true" />
								<span>回到拖动图解</span>
							</Button>
							<Button type="button" size="sm" data-testid="demo-next-to-summary" data-public-demo-step="summary" onClick={() => goToStep("summary")} className={BTN_TOUCH}>
								<span>查看本节结果</span>
								<ArrowRightIcon className="size-4" aria-hidden="true" />
							</Button>
						</div>
					</section>
				)}

				{/* 步骤 4：错题回顾与本节结果 */}
				{state.currentStep === "summary" && (
					<section data-testid="demo-stage-summary" aria-labelledby="demo-summary-heading" className="space-y-4">
						<div
							data-testid="demo-summary-verdict"
							data-completed-independently={summary.completedIndependently ? "true" : "false"}
							data-claims-mastery="false"
							data-status={summary.status}
							className={cn(
								"space-y-3 rounded-xl border p-4 sm:p-5",
								summary.completedIndependently
									? "border-[var(--semantic-mastered)]/40 bg-[var(--semantic-mastered-bg)]"
									: summary.status === "needs_review"
										? "border-destructive/40 bg-destructive/10"
										: "border-[var(--border-strong)] bg-[var(--bg-canvas)]",
							)}
						>
							<div className="flex items-start gap-3">
								{summary.completedIndependently ? (
									<CheckCircle2Icon className="mt-0.5 size-5 shrink-0 text-[var(--semantic-mastered)]" aria-hidden="true" />
								) : summary.status === "needs_review" ? (
									<AlertCircleIcon className="mt-0.5 size-5 shrink-0 text-[var(--lh-error)]" aria-hidden="true" />
								) : (
									<InfoIcon className="mt-0.5 size-5 shrink-0 text-[var(--semantic-stuck)]" aria-hidden="true" />
								)}
								<div className="min-w-0 flex-1 space-y-1">
									<p className="text-xs font-medium text-[var(--text-muted)]">这次练习</p>
									<h2 id="demo-summary-heading" className="font-title text-xl text-balance text-[var(--text-primary)] sm:text-2xl">
										{summary.headline}
									</h2>
									<p className="text-sm leading-relaxed text-[var(--text-secondary)]">{summary.detail}</p>
								</div>
							</div>

							<dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-[var(--border-hairline)] pt-3 font-mono text-xs sm:grid-cols-4 lh-tabular">
								{summaryStats.map((stat) => (
									<div key={stat.label} className="min-w-0">
										<dt className="font-ui text-[var(--text-muted)]">{stat.label}</dt>
										<dd className={cn("mt-0.5 text-base font-semibold", stat.tone)}>{stat.value}</dd>
									</div>
								))}
							</dl>
						</div>

						{renderWrongReviewSection("demo-summary-wrong-heading")}

						<div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
							<h3 className="text-sm font-semibold text-[var(--text-primary)]">带走三条核心要点</h3>
							<ol className="space-y-2 text-sm leading-relaxed text-[var(--text-secondary)]">
								{DEMO_TAKEAWAYS.map((point, index) => (
									<li key={point} className="flex gap-2.5">
										<span className="font-mono text-xs font-medium text-[var(--text-muted)] lh-tabular">0{index + 1}</span>
										<span>{point}</span>
									</li>
								))}
							</ol>
						</div>

						<div data-testid="demo-summary-actions" className="space-y-3">
							{/* 主流程组：继续学习 / 选课，以及紧贴在相关按钮旁的归档与错误反馈 */}
							{hasContinueGroup && (
								<div data-testid="demo-summary-primary-actions" className="space-y-2.5">
									<div className="flex flex-wrap items-center gap-2">
										{isIncomplete && (
											<Button
												type="button"
												size="sm"
												data-testid="demo-continue-practice"
												data-public-demo-step="practice"
												onClick={() => goToStep("practice")}
												className={BTN_TOUCH}
											>
												<span>继续本节练习</span>
												<ArrowRightIcon className="size-4" aria-hidden="true" />
											</Button>
										)}
										{canContinueCalculus && (
											<Button
												type="button"
												size="sm"
												variant={isArchivedFeedback ? "outline" : "default"}
												data-testid="demo-continue-calculus"
												disabled={continueBusy}
												onClick={() => void handleContinueCalculus()}
												className={BTN_TOUCH}
											>
												{continueBusy ? (
													<>
														<Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
														<span>正在打开导数课程…</span>
													</>
												) : (
													<>
														<span>接着学导数</span>
														<ArrowRightIcon className="size-4" aria-hidden="true" />
													</>
												)}
											</Button>
										)}
										{normalizedCoursesHref && (
											<Button
												asChild
												size="sm"
												variant="outline"
												className={BTN_TOUCH}
											>
												<Link href={normalizedCoursesHref} data-testid="demo-continue-courses">
													<span>去选课</span>
													<ArrowRightIcon className="size-4" aria-hidden="true" />
												</Link>
											</Button>
										)}
									</div>

									{isArchivedFeedback && (
										<div
											role="status"
											aria-live="polite"
											data-testid="demo-continue-archived"
											className="flex flex-col gap-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
										>
											<div className="flex min-w-0 items-start gap-2">
												<ArchiveIcon className="mt-0.5 size-4 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
												<div className="min-w-0 space-y-0.5">
													<p className="font-medium text-[var(--text-primary)]">内置导数课程已归档</p>
													<p className="break-words text-xs leading-relaxed text-[var(--text-secondary)]">
														原有课程记录已保留，不会自动恢复；去课程页恢复后即可继续正式练习。
													</p>
												</div>
											</div>
											<Button asChild size="sm" variant="default" className={cn(BTN_TOUCH, "shrink-0")}>
												<Link
													href={courseDetailHref(continueFeedback.courseId, normalizedCoursesHref)}
													data-testid="demo-continue-restore-link"
												>
													<span>前往课程页恢复</span>
													<ArrowRightIcon className="size-4" aria-hidden="true" />
												</Link>
											</Button>
										</div>
									)}

									{canContinueCalculus && continueFeedback.kind === "error" && (
										<div
											role="alert"
											data-testid="demo-continue-error"
											className="flex flex-col gap-2.5 rounded-lg border border-[var(--lh-error)] bg-[var(--bg-elevated)] px-3.5 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
										>
											<div className="flex min-w-0 items-start gap-2">
												<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-[var(--lh-error)]" aria-hidden="true" />
												<div className="min-w-0 space-y-0.5">
													<p className="break-words font-medium text-[var(--lh-error)]">
														{continueFeedback.message}
													</p>
													<p className="break-words text-xs leading-relaxed text-[var(--text-secondary)]">
														本节示范记录仍留在当前浏览器，可稍后重试。
													</p>
												</div>
											</div>
											<Button
												type="button"
												variant="outline"
												size="sm"
												data-testid="demo-continue-retry"
												disabled={continueBusy}
												onClick={() => void handleContinueCalculus()}
												className={cn(BTN_TOUCH, "shrink-0")}
											>
												<RefreshCwIcon className="size-4" aria-hidden="true" />
												<span>重试</span>
											</Button>
										</div>
									)}

									{canContinueCalculus && (
										<p
											data-testid="demo-continue-separation-note"
											className="text-xs leading-relaxed text-[var(--text-muted)] text-pretty"
										>
											正式练习与本节示范分开保存，示范成绩不会迁移到课程进度。
										</p>
									)}
								</div>
							)}

							{/* 辅助重学/重做组：明确区分整节重学与只重做三题；窄屏允许换行且按钮保持不缩水，页面头尾已保留返回首页。 */}
							<div
								data-testid="demo-summary-secondary-actions"
								className="flex flex-wrap items-center gap-x-2 gap-y-1.5"
							>
								<Button
									type="button"
									size="sm"
									variant={secondaryActionVariant}
									data-testid="demo-restart-lesson"
									disabled={!hydrated}
									onClick={handleRestartLesson}
									className={cn(BTN_TOUCH, secondaryActionVariant === "ghost" && "text-[var(--text-secondary)]")}
								>
									<RotateCcwIcon className="size-4" aria-hidden="true" />
									<span>重学整节课</span>
								</Button>
								<Button
									type="button"
									size="sm"
									variant={secondaryActionVariant}
									data-testid="demo-retry-practice"
									disabled={!hydrated}
									onClick={handleRetryPracticeOnly}
									className={cn(BTN_TOUCH, secondaryActionVariant === "ghost" && "text-[var(--text-secondary)]")}
								>
									<RefreshCwIcon className="size-4" aria-hidden="true" />
									<span>重做三道题</span>
								</Button>
							</div>
						</div>
						{/* 跨学科拓展入口：总结区提供清晰克制的普通 <a> 入口（不预取、不加载新页面模块），底部在总结步自动隐藏避免重复。 */}
						<div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3">
							<span className="text-xs text-[var(--text-muted)]">想换个学科继续实验？</span>
							<Button asChild variant="outline" size="sm" className={BTN_TOUCH}>
								<a href="/demo/lab" data-testid="demo-lab-entry">
									<span>试试物理和编程</span>
									<ArrowRightIcon className="size-4" aria-hidden="true" />
								</a>
							</Button>
						</div>
						{firstLessonEnabled && <FirstLessonRecordPanel snapshot={firstLesson.snapshot} />}
					</section>
				)}
				</div>
			</main>

			<footer
				className={cn(
					"mx-auto flex w-full max-w-4xl flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] py-3 text-xs text-[var(--text-muted)]",
					showHeader ? "px-4 sm:px-6" : "px-0",
				)}
			>
				{showHeader && <span>示范记录仅存当前浏览器，不上传，不写入正式学习记录。</span>}
				<div className="flex flex-wrap items-center gap-2">
					{!confirmClearOpen ? (
						<Button
							ref={clearTriggerRef}
							type="button"
							variant="ghost"
							size="sm"
							data-testid="demo-clear-local-trigger"
							disabled={!hydrated}
							onClick={() => {
								setClearNotice(null);
								setConfirmClearOpen(true);
							}}
							className={cn(BTN_TOUCH, "text-[var(--text-secondary)]")}
						>
							<Trash2Icon className="size-4" aria-hidden="true" />
							<span>清空本地数据</span>
						</Button>
					) : (
						<div
							role="group"
							aria-label="确认清空本地示范数据"
							data-testid="demo-clear-local-confirm"
							className="inline-flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-1.5"
						>
							<span className="text-xs text-[var(--text-secondary)]">清空本机示范进度？</span>
							<Button
								type="button"
								variant="destructive"
								size="sm"
								data-testid="demo-clear-local-accept"
								onClick={handleConfirmClearLocal}
								className="min-h-11 sm:min-h-8"
							>
								确认清空
							</Button>
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="demo-clear-local-cancel"
								onClick={closeClearConfirm}
								className="min-h-11 sm:min-h-8"
							>
								取消
							</Button>
						</div>
					)}
					{/* 非总结步在页脚提供单一、克制的物理/编程短课入口，使用普通 <a> 不预取、不加载 /demo/lab 模块。 */}
					{state.currentStep !== "summary" && (
						<a
							href="/demo/lab"
							data-testid="demo-lab-entry"
							className="inline-flex min-h-11 items-center gap-1.5 px-2 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] sm:min-h-9"
						>
							<span>试试物理和编程</span>
							<ArrowRightIcon className="size-3.5" aria-hidden="true" />
						</a>
					)}
					{homeHref && (
						<Link
							href={homeHref}
							className="inline-flex min-h-11 items-center gap-1.5 px-2 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] sm:min-h-9"
						>
							<ArrowLeftIcon className="size-3.5" aria-hidden="true" />
							<span>返回首页</span>
						</Link>
					)}
				</div>
			</footer>
		</div>
	);
}
