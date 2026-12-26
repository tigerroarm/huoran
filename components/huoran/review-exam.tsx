"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	ArrowRightIcon,
	BookOpenIcon,
	CheckCircle2Icon,
	FileCheck2Icon,
	Loader2Icon,
	LockIcon,
	RefreshCwIcon,
	RotateCcwIcon,
	SparklesIcon,
	XCircleIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import type { LearningExam, LearningSnapshot, PracticeQuestion } from "@/src/core";
import { cn } from "@/lib/utils";
import {
	fetchLearningExam,
	saveLearningExamAnswer,
	startLearningExam,
	submitLearningExam,
} from "./review-api";
import {
	ASSISTANCE_LABEL,
	QUESTION_SOURCE_LABEL,
	TASK_KIND_LABEL,
	buildExamQueue,
	formatOptionLetter,
	resolveExamCourseId,
	summarizeCompletedRecords,
	type CompletedRecord,
	type ReviewQueueItem,
} from "./review-model";
import {
	buildExamRecords,
	firstUnansweredExamIndex,
	hasMissingExamQuestions,
	mergeSavedExamAnswer,
	nextUnansweredExamIndex,
	type LearningExamAnswer,
} from "./review-exam-model";

export interface ReviewExamProps {
	snapshot: LearningSnapshot;
	initialCourseId?: string;
	fetchImpl?: typeof fetch;
	/** 回到今日复习；考试未交卷的进度保留在服务端，下次进入会恢复。 */
	onExitToReview: () => void;
	/** 切换考试课程：父级更新筛选并拉取对应课程快照。 */
	onSelectCourse: (courseId: string) => void;
	/** 快照缺题时补拉完整题库（只读）。 */
	onEnsureSnapshot?: () => Promise<LearningSnapshot | null> | void;
	/** 交卷后进入真实错题复做。 */
	onRedoWrong: (records: CompletedRecord[]) => void;
	/** 保留空题库时按知识点生成题目的既有入口。 */
	onGenerateQuestion?: (topicId: string) => void;
	generatingQuestion?: boolean;
	generateError?: string | null;
}

interface ExamDraft {
	choice: number | null;
	reasoning: string;
}

type ExamPhase = "loading" | "ready" | "error";

const EMPTY_DRAFT: ExamDraft = { choice: null, reasoning: "" };

/**
 * 模拟考试独立旅程：试卷与进度完全来自服务端 exam-start / exam-save / exam-submit。
 * 关键约束：
 * 1. 考试中绝不调用普通 start / hint / solution / answer 接口，也不提前创建 GradedAttempt；
 * 2. 题目严格按服务端 exam.questionIds 从快照过滤并保持顺序；
 * 3. 保存只锁定本人选择与思路，交卷前不显示正误或解析；
 * 4. 所有异步响应按请求序号与试卷 epoch 校验，迟到响应不得串到新试卷或新模式。
 */
export function ReviewExam({
	snapshot,
	initialCourseId,
	fetchImpl,
	onExitToReview,
	onSelectCourse,
	onEnsureSnapshot,
	onRedoWrong,
	onGenerateQuestion,
	generatingQuestion = false,
	generateError = null,
}: ReviewExamProps) {
	const [selectedCourseId, setSelectedCourseId] = useState<string>(
		() => resolveExamCourseId(snapshot, initialCourseId ?? "") ?? "",
	);
	const [courseRequest, setCourseRequest] = useState<{ courseId: string; nonce: number }>(() => ({
		courseId: resolveExamCourseId(snapshot, initialCourseId ?? "") ?? "",
		nonce: 0,
	}));
	const [phase, setPhase] = useState<ExamPhase>("loading");
	const [loadError, setLoadError] = useState<string | null>(null);
	const [exam, setExamState] = useState<LearningExam | null>(null);
	const [activeIndex, setActiveIndex] = useState(0);
	const [drafts, setDrafts] = useState<Record<string, ExamDraft>>({});
	const [savingQuestionId, setSavingQuestionId] = useState<string | null>(null);
	const [saveError, setSaveError] = useState<{ questionId: string; message: string } | null>(null);
	const [submitting, setSubmitting] = useState(false);
	const [submitError, setSubmitError] = useState<string | null>(null);
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [retaking, setRetaking] = useState(false);
	const [retakeError, setRetakeError] = useState<string | null>(null);

	const examRef = useRef<LearningExam | null>(null);
	const examSeqRef = useRef(0);
	const epochRef = useRef(0);
	const saveSeqRef = useRef(0);
	const submitSeqRef = useRef(0);
	const savingRef = useRef(false);
	const submittingRef = useRef(false);
	const retakingRef = useRef(false);
	const onEnsureSnapshotRef = useRef(onEnsureSnapshot);
	onEnsureSnapshotRef.current = onEnsureSnapshot;
	const ensuredSnapshotExamRef = useRef<string | null>(null);

	const startExam = useCallback(
		async (courseId: string, mode: "load" | "retake") => {
			const seq = ++examSeqRef.current;
			epochRef.current += 1;
			saveSeqRef.current += 1;
			submitSeqRef.current += 1;
			savingRef.current = false;
			submittingRef.current = false;
			retakingRef.current = mode === "retake";
			setSavingQuestionId(null);
			setSaveError(null);
			setSubmitError(null);
			setConfirmOpen(false);
			setDrafts({});
			if (mode === "load") {
				setPhase("loading");
				setLoadError(null);
				setExamState(null);
				examRef.current = null;
				setActiveIndex(0);
				setRetaking(false);
				setRetakeError(null);
			} else {
				setRetaking(true);
				setRetakeError(null);
			}
			try {
				if (!courseId) throw new Error("请选择一门课程后再开始模拟考试。");
				const result = await startLearningExam(courseId, fetchImpl);
				if (seq !== examSeqRef.current) return;
				let nextExam = result.exam;
				if (!nextExam || typeof nextExam.id !== "string" || !Array.isArray(nextExam.questionIds)) {
					throw new Error("未能获取模拟试卷，请稍后重试。");
				}
				nextExam = {
					...nextExam,
					courseId: nextExam.courseId || courseId,
					answers: Array.isArray(nextExam.answers) ? nextExam.answers : [],
				};
				if (nextExam.submittedAt !== undefined && !Array.isArray(nextExam.attempts)) {
					const detailed = await fetchLearningExam(nextExam.id, fetchImpl);
					if (seq !== examSeqRef.current) return;
					if (!detailed.exam || detailed.exam.id !== nextExam.id) {
						throw new Error("未能读取已交卷报告，请稍后重试。");
					}
					nextExam = {
						...nextExam,
						...detailed.exam,
						answers: Array.isArray(detailed.exam.answers) ? detailed.exam.answers : nextExam.answers,
					};
				}
				examRef.current = nextExam;
				setExamState(nextExam);
				setSelectedCourseId(nextExam.courseId || courseId);
				setPhase("ready");
				setLoadError(null);
				setSaveError(null);
				setSubmitError(null);
				setConfirmOpen(false);
				setDrafts({});
				setActiveIndex(firstUnansweredExamIndex(nextExam));
			} catch (error) {
				if (seq !== examSeqRef.current) return;
				const message = error instanceof Error ? error.message : "载入模拟考试失败，请重试。";
				if (mode === "retake") {
					setRetakeError(message);
				} else {
					setPhase("error");
					setLoadError(message);
				}
			} finally {
				if (seq === examSeqRef.current && mode === "retake") {
					retakingRef.current = false;
					setRetaking(false);
				}
			}
		},
		[fetchImpl],
	);

	useEffect(() => {
		void startExam(courseRequest.courseId, "load");
	}, [courseRequest, startExam]);

	useEffect(
		() => () => {
			// 卸载时作废全部在途响应，避免旧试卷结果污染下一次进入。
			examSeqRef.current += 1;
			epochRef.current += 1;
			saveSeqRef.current += 1;
			submitSeqRef.current += 1;
		},
		[],
	);

	// 后台快照刷新（如旧复习轮的迟到响应）可能暂时变空；考试已见过的题目缓存保留，仍严格按 exam.questionIds 过滤。
	const knownQuestionsRef = useRef(new Map<string, LearningSnapshot["questions"][number]>());
	const knownTopicsRef = useRef(new Map<string, LearningSnapshot["topics"][number]>());
	const knownCoursesRef = useRef(new Map<string, LearningSnapshot["courses"][number]>());
	for (const question of snapshot.questions) knownQuestionsRef.current.set(question.id, question);
	for (const topic of snapshot.topics) knownTopicsRef.current.set(topic.id, topic);
	for (const course of snapshot.courses) knownCoursesRef.current.set(course.id, course);
	const stableSnapshot = useMemo<LearningSnapshot>(
		() => ({
			...snapshot,
			courses: [...knownCoursesRef.current.values()],
			topics: [...knownTopicsRef.current.values()],
			questions: [...knownQuestionsRef.current.values()],
		}),
		[snapshot],
	);

	const queue = useMemo(
		() => (exam ? buildExamQueue(stableSnapshot, exam.questionIds) : []),
		[stableSnapshot, exam],
	);
	const examSubmitted = Boolean(exam?.submittedAt);
	const records = useMemo(
		() => (exam && examSubmitted ? buildExamRecords(queue, exam.attempts) : []),
		[queue, exam, examSubmitted],
	);
	const recordsByKey = useMemo(() => {
		const map: Record<string, CompletedRecord> = {};
		for (const record of records) map[record.itemKey] = record;
		return map;
	}, [records]);
	const summary = useMemo(() => summarizeCompletedRecords(records), [records]);
	const answersByQuestionId = useMemo(
		() => new Map((exam?.answers ?? []).map((answer) => [answer.questionId, answer])),
		[exam],
	);
	const totalQuestions = exam?.questionIds.length ?? 0;
	const answeredCount = useMemo(
		() => (exam ? exam.questionIds.filter((id) => answersByQuestionId.has(id)).length : 0),
		[exam, answersByQuestionId],
	);
	const unansweredCount = Math.max(0, totalQuestions - answeredCount);
	const safeIndex = queue.length > 0 ? Math.min(activeIndex, queue.length - 1) : 0;
	const currentItem = queue[safeIndex];
	const currentQuestion = currentItem?.question;
	const currentAnswer = currentQuestion ? answersByQuestionId.get(currentQuestion.id) : undefined;
	const currentDraft = currentQuestion
		? (drafts[currentQuestion.id] ?? EMPTY_DRAFT)
		: EMPTY_DRAFT;
	const selectedChoice = currentAnswer ? currentAnswer.choice : currentDraft.choice;
	const reasoningValue = currentAnswer ? (currentAnswer.reasoning ?? "") : currentDraft.reasoning;
	const saving = savingQuestionId !== null;
	const currentSaveError = currentQuestion && saveError?.questionId === currentQuestion.id
		? saveError.message
		: null;
	const continueLabel = unansweredCount > 0 ? "继续下一道未答题" : "交卷并查看解析";

	const snapshotQuestionIds = useMemo(
		() => new Set(stableSnapshot.questions.map((question) => question.id)),
		[stableSnapshot.questions],
	);
	const missingQuestions = exam ? hasMissingExamQuestions(snapshotQuestionIds, exam) : false;

	useEffect(() => {
		if (!exam || !missingQuestions) return;
		if (ensuredSnapshotExamRef.current === exam.id) return;
		ensuredSnapshotExamRef.current = exam.id;
		void onEnsureSnapshotRef.current?.();
	}, [exam, missingQuestions]);

	const examCourse = exam ? stableSnapshot.courses.find((course) => course.id === exam.courseId) : undefined;
	const requestedCourse = stableSnapshot.courses.find((course) => course.id === selectedCourseId);
	const queueCourseTitle = queue.find((item) => item.courseTitle)?.courseTitle;
	const displayCourseTitle = exam
		? (examCourse?.title ?? queueCourseTitle ?? "当前课程")
		: (requestedCourse?.title ?? "当前课程");
	const courseSelectValue = exam?.courseId ?? selectedCourseId;
	const courseInList = stableSnapshot.courses.some((course) => course.id === courseSelectValue);
	const currentCourseTopics = exam
		? stableSnapshot.topics.filter((topic) => topic.courseId === exam.courseId)
		: [];

	const updateDraft = (questionId: string, patch: Partial<ExamDraft>) => {
		setDrafts((previous) => ({
			...previous,
			[questionId]: { ...(previous[questionId] ?? EMPTY_DRAFT), ...patch },
		}));
	};

	const handleSelectOption = (index: number) => {
		if (!currentQuestion || currentAnswer || saving || submitting) return;
		updateDraft(currentQuestion.id, { choice: index });
	};

	const handleChangeReasoning = (value: string) => {
		if (!currentQuestion || currentAnswer || saving || submitting) return;
		updateDraft(currentQuestion.id, { reasoning: value });
	};

	const handleSave = async () => {
		const activeExam = examRef.current;
		const question = currentQuestion;
		if (!activeExam || activeExam.submittedAt !== undefined || !question) return;
		if (savingRef.current || submittingRef.current || selectedChoice === null) return;
		const savedChoice = selectedChoice;
		const trimmedReasoning = reasoningValue.trim();
		const epoch = epochRef.current;
		const seq = ++saveSeqRef.current;
		savingRef.current = true;
		setSavingQuestionId(question.id);
		setSaveError((previous) => (previous?.questionId === question.id ? null : previous));
		try {
			const result = await saveLearningExamAnswer(
				{
					examId: activeExam.id,
					questionId: question.id,
					choice: savedChoice,
					...(trimmedReasoning ? { reasoning: trimmedReasoning } : {}),
				},
				fetchImpl,
			);
			if (epoch !== epochRef.current || seq !== saveSeqRef.current) return;
			const latestExam = examRef.current;
			if (!latestExam || latestExam.id !== activeExam.id) return;
			const savedAnswer: LearningExamAnswer = {
				questionId: question.id,
				choice: savedChoice,
				...(trimmedReasoning ? { reasoning: trimmedReasoning } : {}),
			};
			const nextExam = mergeSavedExamAnswer(latestExam, result.exam, savedAnswer);
			examRef.current = nextExam;
			setExamState(nextExam);
			setDrafts((previous) => {
				if (!(question.id in previous)) return previous;
				const next = { ...previous };
				delete next[question.id];
				return next;
			});
			setSaveError((previous) => (previous?.questionId === question.id ? null : previous));
		} catch (error) {
			if (epoch !== epochRef.current || seq !== saveSeqRef.current) return;
			if (examRef.current?.id !== activeExam.id) return;
			setSaveError({
				questionId: question.id,
				message: error instanceof Error ? error.message : "保存本题失败，已保留你的选择，请重试。",
			});
		} finally {
			if (epoch === epochRef.current && seq === saveSeqRef.current) {
				savingRef.current = false;
				setSavingQuestionId(null);
			}
		}
	};

	const submitExam = async () => {
		const activeExam = examRef.current;
		if (!activeExam || activeExam.submittedAt !== undefined) return;
		if (submittingRef.current || savingRef.current) return;
		const answeredNow = activeExam.questionIds.filter((id) =>
			activeExam.answers.some((answer) => answer.questionId === id),
		).length;
		if (answeredNow === 0) return;
		const epoch = epochRef.current;
		const seq = ++submitSeqRef.current;
		submittingRef.current = true;
		setSubmitting(true);
		setSubmitError(null);
		try {
			const result = await submitLearningExam(activeExam.id, fetchImpl);
			if (epoch !== epochRef.current || seq !== submitSeqRef.current) return;
			if (examRef.current?.id !== activeExam.id) return;
			let submittedExam = result.exam && result.exam.id === activeExam.id ? result.exam : undefined;
			if (!submittedExam || !Array.isArray(submittedExam.attempts)) {
				const detailed = await fetchLearningExam(activeExam.id, fetchImpl);
				if (epoch !== epochRef.current || seq !== submitSeqRef.current) return;
				if (examRef.current?.id !== activeExam.id) return;
				if (detailed.exam && detailed.exam.id === activeExam.id) {
					submittedExam = submittedExam
						? {
							...submittedExam,
							...detailed.exam,
							attempts: Array.isArray(detailed.exam.attempts)
								? detailed.exam.attempts
								: submittedExam.attempts,
						}
						: detailed.exam;
				}
				if (!submittedExam || !Array.isArray(submittedExam.attempts)) {
					throw new Error("未能读取本场成绩单，请重试。");
				}
			}
			const reportExam: LearningExam = {
				...activeExam,
				...submittedExam,
				id: activeExam.id,
				courseId: submittedExam.courseId || activeExam.courseId,
				questionIds: Array.isArray(submittedExam.questionIds) && submittedExam.questionIds.length > 0
					? submittedExam.questionIds
					: activeExam.questionIds,
				answers: Array.isArray(submittedExam.answers) ? submittedExam.answers : activeExam.answers,
				submittedAt: submittedExam.submittedAt ?? Date.now(),
				attempts: submittedExam.attempts,
			};
			examRef.current = reportExam;
			setExamState(reportExam);
			setConfirmOpen(false);
			setSaveError(null);
			setDrafts({});
		} catch (error) {
			if (epoch !== epochRef.current || seq !== submitSeqRef.current) return;
			if (examRef.current?.id !== activeExam.id) return;
			setSubmitError(error instanceof Error ? error.message : "交卷失败，已保留你的答案，请重试。");
		} finally {
			if (epoch === epochRef.current && seq === submitSeqRef.current) {
				submittingRef.current = false;
				setSubmitting(false);
			}
		}
	};

	const handleFinishClick = () => {
		const activeExam = examRef.current;
		if (!activeExam || activeExam.submittedAt !== undefined || submittingRef.current) return;
		if (answeredCount === 0) return;
		if (unansweredCount > 0) {
			setConfirmOpen(true);
			return;
		}
		setConfirmOpen(false);
		void submitExam();
	};

	const handleContinue = () => {
		const activeExam = examRef.current;
		if (!activeExam || activeExam.submittedAt !== undefined || submittingRef.current) return;
		const answeredIds = new Set(activeExam.answers.map((answer) => answer.questionId));
		const nextIndex = nextUnansweredExamIndex(queue, answeredIds, safeIndex);
		if (nextIndex >= 0) {
			setActiveIndex(nextIndex);
			setConfirmOpen(false);
			return;
		}
		setConfirmOpen(false);
		void submitExam();
	};

	useEffect(() => {
		if (!confirmOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || submitting) return;
			event.stopPropagation();
			setConfirmOpen(false);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [confirmOpen, submitting]);

	const handleRetake = () => {
		const activeExam = examRef.current;
		if (!activeExam || retakingRef.current) return;
		void startExam(activeExam.courseId, "retake");
	};

	const handleRedoWrong = () => {
		const wrongRecords = records.filter((record) => !record.attempt.correct);
		if (wrongRecords.length === 0) return;
		onRedoWrong(wrongRecords);
	};

	const handleChangeCourse = (nextCourseId: string) => {
		if (!nextCourseId) return;
		if (nextCourseId === (exam?.courseId ?? selectedCourseId)) return;
		setSelectedCourseId(nextCourseId);
		onSelectCourse(nextCourseId);
		setCourseRequest((previous) => ({ courseId: nextCourseId, nonce: previous.nonce + 1 }));
	};

	const handleRetryLoad = () => {
		setCourseRequest((previous) => ({
			courseId: previous.courseId || selectedCourseId,
			nonce: previous.nonce + 1,
		}));
	};

	const ensureSnapshot = () => {
		void onEnsureSnapshotRef.current?.();
	};

	return (
		<div className="mt-6 space-y-4">
			{/* 顶部控制条：模式切换、考试范围与课程选择；考试期间不显示会泄露对错的动态统计。 */}
			<section
				aria-label="复习筛选与控制"
				className="flex flex-col gap-3 border-b border-[var(--border-hairline)] pb-4"
			>
				<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
					<div className="flex flex-wrap items-center gap-2" role="group" aria-label="复习模式">
						<Button
							type="button"
							size="sm"
							variant="outline"
							data-testid="mode-review-btn"
							className="min-h-11 sm:min-h-9"
							onClick={onExitToReview}
						>
							今日复习
						</Button>
						<Button
							type="button"
							size="sm"
							variant="default"
							data-testid="mode-exam-btn"
							className="min-h-11 sm:min-h-9"
							disabled={stableSnapshot.courses.length === 0}
							onClick={() => undefined}
						>
							<FileCheck2Icon className="size-3.5" /> 本课模拟考试
						</Button>
					</div>
				</div>

				<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
					<p className="lh-tabular text-xs text-[var(--text-secondary)]" data-testid="exam-scope-banner">
						<strong className="font-semibold text-[var(--text-primary)]">
							{displayCourseTitle}
						</strong>{" "}
						· 模拟考试 {totalQuestions} 道题 · 已答 {answeredCount}/{totalQuestions}
					</p>
					<div className="flex items-center gap-2">
						<label htmlFor="review-course-filter" className="text-xs font-medium text-[var(--text-secondary)]">
							考试课程
						</label>
						<select
							id="review-course-filter"
							data-testid="review-course-select"
							value={courseSelectValue}
							onChange={(event) => handleChangeCourse(event.target.value)}
							className="min-h-11 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-sm text-[var(--text-primary)] outline-none focus-visible:border-[var(--accent-primary)] sm:min-h-9"
						>
							{courseSelectValue && !courseInList && (
								<option value={courseSelectValue}>{displayCourseTitle}</option>
							)}
							{stableSnapshot.courses.map((course) => (
								<option key={course.id} value={course.id}>
									{course.title}
								</option>
							))}
						</select>
					</div>
				</div>
			</section>

			{generateError && (
				<div
					role="alert"
					data-testid="review-generate-error"
					className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-4 py-3 text-sm text-[var(--semantic-stuck)]"
				>
					<span>{generateError}</span>
					<Link
						href="/settings"
						className="text-xs font-medium underline underline-offset-4 hover:opacity-80"
					>
						检查模型配置
					</Link>
				</div>
			)}

			{/* 主体双栏：专注作答/成绩单 + 考试题目队列 */}
			<div className="grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
				<section className="min-w-0 lg:col-start-2 lg:row-start-1">
					{phase === "loading" && !exam ? (
						<div
							className="flex items-center gap-2 py-10 text-sm text-[var(--text-secondary)]"
							role="status"
							data-testid="exam-start-loading"
						>
							<Loader2Icon className="size-4 animate-spin text-[var(--text-muted)]" />
							<p>正在准备本课模拟考试…</p>
						</div>
					) : phase === "error" && !exam ? (
						<div role="alert" data-testid="exam-load-error" className="max-w-xl py-6">
							<h2 className="flex items-center gap-2 text-lg font-semibold text-[var(--text-primary)]">
								<AlertCircleIcon className="size-5 text-[var(--semantic-stuck)]" />
								无法载入模拟考试
							</h2>
							<p className="mt-2 text-sm text-[var(--text-secondary)]">{loadError}</p>
							<Button
								type="button"
								data-testid="exam-retry-btn"
								className="mt-4 min-h-11 sm:min-h-9"
								onClick={handleRetryLoad}
							>
								<RefreshCwIcon className="size-4" /> 重新加载
							</Button>
						</div>
					) : examSubmitted && exam ? (
						<ExamReportPanel
							courseTitle={displayCourseTitle}
							queue={queue}
							recordsByKey={recordsByKey}
							summary={summary}
							unansweredCount={Math.max(0, totalQuestions - summary.total)}
							onRedoWrong={handleRedoWrong}
							onRetake={handleRetake}
							retaking={retaking}
							retakeError={retakeError}
						/>
					) : currentQuestion && currentItem ? (
						<ExamQuestionCard
							question={currentQuestion}
							topicTitle={currentItem.topicTitle}
							courseTitle={currentItem.courseTitle}
							stageLabel={currentItem.stageLabel}
							taskLabel={TASK_KIND_LABEL[currentItem.kind]}
							reason={currentItem.reason}
							selectedChoice={selectedChoice}
							reasoning={reasoningValue}
							saving={saving}
							errorMessage={currentSaveError}
							lockedAnswer={currentAnswer}
							continueLabel={continueLabel}
							submitting={submitting}
							onSelectOption={handleSelectOption}
							onChangeReasoning={handleChangeReasoning}
							onSave={() => void handleSave()}
							onContinue={handleContinue}
						/>
					) : exam && exam.questionIds.length > 0 ? (
						<div data-testid="exam-missing-questions" className="max-w-xl py-6">
							<h2 className="font-ui text-lg font-semibold text-[var(--text-primary)]">
								考试题目暂未载入
							</h2>
							<p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
								试卷共有 {exam.questionIds.length} 道题，当前题库快照缺少对应题目。
							</p>
							<Button
								type="button"
								variant="outline"
								className="mt-4 min-h-11 sm:min-h-9"
								onClick={ensureSnapshot}
							>
								<RefreshCwIcon className="size-4" /> 重新读取题库
							</Button>
						</div>
					) : (
						<div
							data-testid="review-queue-empty"
							className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 md:p-6"
						>
							<h2 className="font-ui text-lg font-semibold text-[var(--text-primary)]">
								当前课程没有可考题目
							</h2>
							<p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
								先为知识点生成题目，或换一门有题库的课程。
							</p>
							{onGenerateQuestion && currentCourseTopics.length > 0 && (
								<div className="mt-5 space-y-2 border-t border-[var(--border-hairline)] pt-4">
									<p className="text-xs font-medium text-[var(--text-muted)]">挑一个知识点出题练习</p>
									<div className="flex flex-wrap gap-2">
										{currentCourseTopics.slice(0, 6).map((topic) => (
											<Button
												key={topic.id}
												type="button"
												variant="outline"
												size="sm"
												data-testid={`generate-topic-${topic.id}`}
												className="min-h-11 sm:min-h-9"
												disabled={generatingQuestion}
												onClick={() => onGenerateQuestion(topic.id)}
											>
												<SparklesIcon className="size-3.5" /> {topic.title}
											</Button>
										))}
									</div>
								</div>
							)}
							<div className="mt-5 flex flex-wrap gap-3">
								<Button asChild variant="outline" className="min-h-11 sm:min-h-9">
									<Link href="/mistakes">查看错题本</Link>
								</Button>
								<Button asChild variant="ghost" className="min-h-11 sm:min-h-9">
									<Link href="/courses">管理课程</Link>
								</Button>
							</div>
						</div>
					)}
				</section>

				{/* 队列栏：只展示服务器给定的试卷题目与已保存/已公布状态 */}
				<aside className="space-y-4 lg:col-start-1 lg:row-start-1 lg:sticky lg:top-6 lg:self-start">
					<section>
						<div className="flex items-center justify-between gap-2">
							<h2 className="font-ui text-sm font-semibold text-[var(--text-primary)]">
								考试题目
							</h2>
							<span className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
								{answeredCount}/{totalQuestions}
							</span>
						</div>

						{queue.length === 0 ? (
							<p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">
								{phase === "loading" ? "正在读取本课试卷…" : "当前课程题库暂无可考题目。"}
							</p>
						) : (
							<ol className="mt-3 space-y-1.5" data-testid="review-queue-list">
								{queue.map((item, idx) => {
									const record = examSubmitted ? recordsByKey[item.key] : undefined;
									const savedAnswer = item.question
										? answersByQuestionId.get(item.question.id)
										: undefined;
									const isCurrent = !examSubmitted && idx === safeIndex;
									return (
										<li key={item.key}>
											<button
												type="button"
												data-testid={`queue-item-${idx}`}
												aria-current={isCurrent ? "step" : undefined}
												onClick={() => {
													setActiveIndex(idx);
													setConfirmOpen(false);
												}}
												className={cn(
													"flex min-h-11 w-full items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors",
													isCurrent
														? "border-[var(--accent-primary)] bg-[var(--bg-canvas)]"
														: "border-transparent bg-transparent hover:bg-[var(--bg-hover)]",
												)}
											>
												<span className="lh-tabular mt-0.5 font-mono text-xs text-[var(--text-muted)]">
													{idx + 1}.
												</span>
												<div className="min-w-0 flex-1">
													<div className="flex items-center justify-between gap-2">
														<span className="truncate text-sm font-medium text-[var(--text-primary)]">
															{item.topicTitle}
														</span>
														{record ? (
															record.attempt.correct ? (
																<CheckCircle2Icon className="size-3.5 shrink-0 text-[var(--semantic-mastered)]" aria-label="已答对" />
															) : (
																<XCircleIcon className="size-3.5 shrink-0 text-[var(--semantic-stuck)]" aria-label="需复做" />
															)
														) : savedAnswer && !examSubmitted ? (
															<LockIcon className="size-3.5 shrink-0 text-[var(--text-muted)]" aria-label="已锁定" />
														) : null}
													</div>
													<div className="mt-1 flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
														<span>{TASK_KIND_LABEL[item.kind]}</span>
														<span className="lh-tabular font-mono">{item.minutes}m</span>
													</div>
												</div>
											</button>
										</li>
									);
								})}
							</ol>
						)}

						{exam && !examSubmitted && queue.length > 0 && (
							<div className="mt-4 space-y-3">
								<Button
									type="button"
									variant="outline"
									data-testid="exam-finish-btn"
									className="min-h-11 w-full sm:min-h-9"
									disabled={answeredCount === 0 || submitting || saving}
									onClick={handleFinishClick}
								>
									{submitting ? "交卷中…" : `交卷（已答 ${answeredCount}/${totalQuestions}）`}
								</Button>
								{confirmOpen && unansweredCount > 0 && (
									<div
										role="group"
										aria-label="确认提前交卷"
										data-testid="exam-confirm-panel"
										className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3"
									>
										<p className="text-xs leading-relaxed text-[var(--text-secondary)]">
											还有{" "}
											<span className="lh-tabular font-mono font-semibold text-[var(--text-primary)]">
												{unansweredCount}
											</span>{" "}
											题未作答，确认提前交卷？未作答的题目不会记为错题。
										</p>
										<div className="mt-2.5 flex flex-wrap gap-2">
											<Button
												type="button"
												size="sm"
												data-testid="exam-finish-confirm-btn"
												className="min-h-11 sm:min-h-9"
												disabled={submitting || saving}
												onClick={() => void submitExam()}
											>
												{submitting ? "交卷中…" : "确认交卷"}
											</Button>
											<Button
												type="button"
												variant="ghost"
												size="sm"
												data-testid="exam-finish-cancel-btn"
												className="min-h-11 text-[var(--text-secondary)] sm:min-h-9"
												disabled={submitting}
												onClick={() => setConfirmOpen(false)}
											>
												取消，继续作答
											</Button>
										</div>
									</div>
								)}
								{submitError && (
									<p
										role="alert"
										data-testid="exam-submit-error"
										className="rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-3 py-2 text-xs leading-relaxed text-[var(--semantic-stuck)]"
									>
										{submitError}
									</p>
								)}
							</div>
						)}
					</section>
				</aside>
			</div>
		</div>
	);
}

function ExamQuestionCard({
	question,
	topicTitle,
	courseTitle,
	stageLabel,
	taskLabel,
	reason,
	selectedChoice,
	reasoning,
	saving,
	errorMessage,
	lockedAnswer,
	continueLabel,
	submitting,
	onSelectOption,
	onChangeReasoning,
	onSave,
	onContinue,
}: {
	question: PracticeQuestion;
	topicTitle: string;
	courseTitle?: string;
	stageLabel?: string;
	taskLabel: string;
	reason: string;
	selectedChoice: number | null;
	reasoning: string;
	saving: boolean;
	errorMessage: string | null;
	lockedAnswer?: LearningExamAnswer;
	continueLabel: string;
	submitting: boolean;
	onSelectOption: (index: number) => void;
	onChangeReasoning: (value: string) => void;
	onSave: () => void;
	onContinue: () => void;
}) {
	const locked = Boolean(lockedAnswer);
	const answerChoice = lockedAnswer?.choice ?? null;
	const lockedReasoning = lockedAnswer?.reasoning ?? "";
	return (
		<article
			data-testid="review-practice-card"
			data-question-id={question.id}
			data-locked={locked ? "true" : "false"}
			className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 md:p-6"
		>
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
				<div className="flex min-w-0 flex-wrap items-center gap-2">
					<StatusBadge text={taskLabel} color="var(--accent-primary)" />
					<span className="truncate text-sm font-semibold text-[var(--text-primary)]">{topicTitle}</span>
					{courseTitle && (
						<span className="text-xs text-[var(--text-muted)]">· {courseTitle}</span>
					)}
					{stageLabel && (
						<span className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-xs text-[var(--text-secondary)]">
							{stageLabel}
						</span>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-2 text-xs text-[var(--text-muted)]">
					<span>{QUESTION_SOURCE_LABEL[question.source]}</span>
					{locked && (
						<span
							data-testid="practice-locked-badge"
							className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 font-medium text-[var(--text-secondary)]"
						>
							<LockIcon className="size-3" /> 已锁定
						</span>
					)}
				</div>
			</div>

			{reason && (
				<p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">{reason}</p>
			)}

			<div className="lh-prose mt-4 text-base text-[var(--text-primary)]" data-testid="practice-prompt">
				{question.prompt}
			</div>
			{question.citation && (
				<p className="mt-2 inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
					<BookOpenIcon className="size-3.5 shrink-0" />
					<span>出处：{question.citation}</span>
				</p>
			)}

			{/* 选项区：只表达“我的选择”，交卷前绝不渲染正误或语义色。 */}
			<div role="radiogroup" aria-label="选择答案" className="mt-5 space-y-2.5">
				{question.options.map((optionText, index) => {
					const letter = formatOptionLetter(index);
					const isSelected = (locked ? answerChoice : selectedChoice) === index;
					return (
						<button
							key={`${question.id}-opt-${index}`}
							type="button"
							role="radio"
							aria-checked={isSelected}
							data-testid={`practice-option-${index}`}
							disabled={locked || saving || submitting}
							onClick={() => onSelectOption(index)}
							className={cn(
								"flex min-h-11 w-full items-start gap-3 rounded-lg border px-4 py-3 text-left text-sm transition-colors",
								"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]",
								"disabled:cursor-not-allowed",
								isSelected
									? "border-[var(--accent-primary)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
									: "border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:hover:border-[var(--border-hairline)] disabled:hover:bg-[var(--bg-canvas)]",
							)}
						>
							<span
								className={cn(
									"mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md border font-mono text-xs font-semibold",
									isSelected
										? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--bg-canvas)]"
										: "border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]",
								)}
							>
								{letter}
							</span>
							<span className="min-w-0 flex-1 leading-relaxed">{optionText}</span>
						</button>
					);
				})}
			</div>

			{(!locked || reasoning.trim().length > 0 || lockedReasoning.trim().length > 0) && (
				<div className="mt-4">
					<label
						htmlFor={`reasoning-${question.id}`}
						className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]"
					>
						思路记录（可选）
					</label>
					<Textarea
						id={`reasoning-${question.id}`}
						data-testid="practice-reasoning"
						value={locked ? lockedReasoning : reasoning}
						disabled={locked || saving || submitting}
						onChange={(event) => onChangeReasoning(event.target.value)}
						placeholder="比如：我先排除了 A，因为题干条件限制了取值范围…"
						rows={2}
						className="min-h-16 text-sm"
					/>
				</div>
			)}

			{errorMessage && (
				<div
					role="alert"
					data-testid="practice-action-error"
					className="mt-4 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-4 py-3 text-sm text-[var(--semantic-stuck)]"
				>
					{errorMessage}
				</div>
			)}

			{!locked && (
				<div className="mt-5 flex justify-end border-t border-[var(--border-hairline)] pt-4">
					<Button
						type="button"
						data-testid="practice-submit-btn"
						className="min-h-11 w-full sm:min-h-9 sm:w-auto"
						disabled={selectedChoice === null || saving || submitting}
						onClick={onSave}
					>
						{saving && <Loader2Icon className="size-4 animate-spin" />}
						{saving ? "保存中…" : "提交并锁定本题"}
					</Button>
				</div>
			)}

			{locked && (
				<section
					data-testid="exam-locked-notice"
					aria-live="polite"
					className="mt-5 flex flex-col gap-3 rounded-lg bg-[var(--bg-elevated)] p-4 sm:flex-row sm:items-center sm:justify-between"
				>
					<div className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
						<LockIcon className="size-4 shrink-0 text-[var(--text-muted)]" />
						<span>
							本题答案（
							<span className="font-mono font-semibold text-[var(--text-primary)]">
								{formatOptionLetter(answerChoice ?? 0)}
							</span>
							）已保存并锁定，交卷后统一公布正误与解析。
						</span>
					</div>
					<Button
						type="button"
						data-testid="exam-next-btn"
						className="min-h-11 w-full sm:min-h-9 sm:w-auto"
						disabled={submitting}
						onClick={onContinue}
					>
						{submitting ? "正在交卷…" : continueLabel} <ArrowRightIcon className="size-4" />
					</Button>
				</section>
			)}
		</article>
	);
}

function ExamReportPanel({
	courseTitle,
	queue,
	recordsByKey,
	summary,
	unansweredCount,
	onRedoWrong,
	onRetake,
	retaking,
	retakeError,
}: {
	courseTitle: string;
	queue: readonly ReviewQueueItem[];
	recordsByKey: Record<string, CompletedRecord>;
	summary: ReturnType<typeof summarizeCompletedRecords>;
	unansweredCount: number;
	onRedoWrong: () => void;
	onRetake: () => void;
	retaking: boolean;
	retakeError: string | null;
}) {
	return (
		<section
			data-testid="exam-report-panel"
			className="space-y-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-6"
		>
			<div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-5">
				<div>
					<StatusBadge text="模拟考试" color="var(--accent-primary)" />
					<h2 className="font-ui mt-2.5 text-xl font-semibold text-[var(--text-primary)]">
						{courseTitle}
					</h2>
					<p className="lh-tabular mt-1.5 text-sm text-[var(--text-secondary)]">
						共 {queue.length} 题 · 已答 {summary.total} 题 · 答对{" "}
						<span className="font-mono font-semibold text-[var(--semantic-mastered)]">
							{summary.correctCount}
						</span>{" "}
						题 · 正确率{" "}
						<span className="font-mono font-semibold text-[var(--text-primary)]">
							{summary.accuracy}%
						</span>
						{unansweredCount > 0 ? ` · 未作答 ${unansweredCount} 题` : null}
					</p>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					{summary.wrongCount > 0 && (
						<Button
							type="button"
							data-testid="exam-redo-wrong-btn"
							className="min-h-11 sm:min-h-9"
							onClick={onRedoWrong}
						>
							<RotateCcwIcon className="size-4" /> 错题复做（{summary.wrongCount}）
						</Button>
					)}
					<Button
						type="button"
						variant="outline"
						data-testid="exam-retake-btn"
						className="min-h-11 sm:min-h-9"
						disabled={retaking}
						onClick={onRetake}
					>
						{retaking ? (
							<>
								<Loader2Icon className="size-4 animate-spin" /> 正在重新开考…
							</>
						) : (
							"重新开考"
						)}
					</Button>
					<Button asChild variant="ghost" className="min-h-11 sm:min-h-9">
						<Link href="/mistakes">前往错题本</Link>
					</Button>
				</div>
			</div>

			{retakeError && (
				<p
					role="alert"
					data-testid="exam-retake-error"
					className="rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-4 py-3 text-sm text-[var(--semantic-stuck)]"
				>
					重新开考失败：{retakeError}（当前成绩单仍保留）
				</p>
			)}

			<ol className="divide-y divide-[var(--border-hairline)]">
				{queue.map((item, idx) => {
					const record = recordsByKey[item.key];
					if (!item.question) return null;
					const attempt = record?.attempt;
					return (
						<li
							key={item.key}
							data-testid={`exam-report-item-${idx}`}
							className="py-4 first:pt-0 last:pb-0"
						>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<span className="text-xs font-medium text-[var(--text-secondary)]">
									第 {idx + 1} 题 · {item.topicTitle}
								</span>
								{attempt ? (
									attempt.correct ? (
										<span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--semantic-mastered)]">
											<CheckCircle2Icon className="size-3.5" /> 回答正确
										</span>
									) : (
										<span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--semantic-stuck)]">
											<XCircleIcon className="size-3.5" /> 回答错误
										</span>
									)
								) : (
									<span className="text-xs text-[var(--text-muted)]">未作答</span>
								)}
							</div>

							<p className="mt-2 text-sm font-medium leading-relaxed text-[var(--text-primary)]">
								{item.question.prompt}
							</p>

							{attempt ? (
								<div className="mt-3 space-y-1.5 text-sm text-[var(--text-secondary)]">
									<p>
										我的答案：
										<span className="font-mono font-semibold text-[var(--text-primary)]">
											{formatOptionLetter(attempt.choice)}
										</span>
										{item.question.options[attempt.choice] ? ` · ${item.question.options[attempt.choice]}` : ""}
										<span className="text-[var(--text-muted)]"> · {ASSISTANCE_LABEL[attempt.assistance]}</span>
									</p>
									<p>
										正确答案：
										<span className="font-mono font-semibold text-[var(--semantic-mastered)]">
											{formatOptionLetter(attempt.answer)}
										</span>
										{item.question.options[attempt.answer] ? ` · ${item.question.options[attempt.answer]}` : ""}
									</p>
									{attempt.reasoning && (
										<p>我的思路：{attempt.reasoning}</p>
									)}
									{attempt.error && (
										<p className="text-base leading-relaxed text-[var(--semantic-stuck)]">
											<span className="font-semibold">错误原因：</span>
											{attempt.error}
										</p>
									)}
									<p className="text-base leading-relaxed text-[var(--text-primary)]">
										<span className="font-semibold">正确解法：</span>
										{attempt.explanation}
									</p>
								</div>
							) : (
								<p className="mt-2 text-xs text-[var(--text-muted)]">
									本题交卷前未作答，未计为错题。
								</p>
							)}
						</li>
					);
				})}
			</ol>
		</section>
	);
}
