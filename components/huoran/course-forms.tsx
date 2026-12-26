"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { AlertCircleIcon, CalendarIcon, FileUpIcon, Loader2Icon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { LearningCourse, LearningCourseInput } from "@/src/core";
import {
	DEFAULT_DAILY_MINUTES,
	MAX_DAILY_MINUTES,
	MIN_DAILY_MINUTES,
	parseDailyMinutes,
	parseTopicsInput,
} from "./course-helpers";

export interface CourseCreateDraft {
	title: string;
	goal: string;
	examDate: string;
	minutes: string;
	topicsText: string;
}

export function emptyCourseCreateDraft(): CourseCreateDraft {
	return {
		title: "",
		goal: "",
		examDate: "",
		minutes: String(DEFAULT_DAILY_MINUTES),
		topicsText: "",
	};
}

export interface CourseEditDraft {
	title: string;
	goal: string;
	examDate: string;
	minutes: string;
}

export interface CourseEditExamSuggestion {
	suggestedExamDate: string;
	savedExamDate?: string;
}

export function courseEditDraftFrom(course: LearningCourse): CourseEditDraft {
	return {
		title: course.title,
		goal: course.goal,
		examDate: course.examDate ?? "",
		minutes: String(course.minutes),
	};
}

/** 新建课程表单：保留草稿与错误状态，按行录入知识点，支持 Esc 关闭并归还焦点。 */
export function CourseCreateForm({
	draft,
	onDraftChange,
	busy,
	error,
	onSubmit,
	onCancel,
}: {
	draft: CourseCreateDraft;
	onDraftChange: (next: CourseCreateDraft) => void;
	busy: boolean;
	error: string | null;
	onSubmit: (course: LearningCourseInput) => Promise<void> | void;
	onCancel: () => void;
}) {
	const baseId = useId();
	const titleRef = useRef<HTMLInputElement>(null);
	const [validationError, setValidationError] = useState<string | null>(null);
	const parsedTopics = parseTopicsInput(draft.topicsText);
	const visibleError = validationError ?? error;

	useEffect(() => {
		titleRef.current?.focus();
	}, []);

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (busy) return;
		const title = draft.title.trim();
		if (!title) {
			setValidationError("请填写课程名称。");
			return;
		}
		if (parsedTopics.length === 0) {
			setValidationError("请至少按行添加 1 个知识点。");
			return;
		}
		const minutes = parseDailyMinutes(draft.minutes);
		if (minutes === null) {
			setValidationError(`每日学习时长请填写 ${MIN_DAILY_MINUTES} 到 ${MAX_DAILY_MINUTES} 之间的整数分钟。`);
			return;
		}
		setValidationError(null);
		const goal = draft.goal.trim();
		const examDate = draft.examDate.trim();
		void onSubmit({
			title,
			...(goal ? { goal } : {}),
			...(examDate ? { examDate } : {}),
			minutes,
			topics: parsedTopics,
		});
	};

	return (
		<section
			aria-label="新建课程"
			data-testid="course-create-form"
			onKeyDown={(event) => {
				if (event.key === "Escape") {
					event.stopPropagation();
					onCancel();
				}
			}}
			className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-5 shadow-[var(--shadow-card)] md:p-6"
		>
			<div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
				<div>
					<h2 className="font-ui text-lg font-semibold text-[var(--text-primary)]">新建课程</h2>
					<p className="mt-1 text-sm text-[var(--text-secondary)]">
						填写课程目标与每日时长，并按行输入知识点清单。
					</p>
				</div>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					aria-label="关闭新建课程面板"
					onClick={onCancel}
					className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
				>
					<XIcon className="size-4" />
				</Button>
			</div>

			<form onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate>
				<div className="grid gap-4 md:grid-cols-2">
					<div className="space-y-1.5">
						<label htmlFor={`${baseId}-title`} className="block text-sm font-medium text-[var(--text-primary)]">
							课程名称 <span className="text-[var(--lh-error)]">*</span>
						</label>
						<Input
							ref={titleRef}
							id={`${baseId}-title`}
							data-testid="course-create-title"
							value={draft.title}
							onChange={(event) => {
								setValidationError(null);
								onDraftChange({ ...draft, title: event.target.value });
							}}
							placeholder="例如：高等数学 · 导数与微分"
							className="min-h-11"
							required
						/>
					</div>

					<div className="space-y-1.5">
						<label htmlFor={`${baseId}-goal`} className="block text-sm font-medium text-[var(--text-primary)]">
							学习目标
						</label>
						<Input
							id={`${baseId}-goal`}
							data-testid="course-create-goal"
							value={draft.goal}
							onChange={(event) => {
								setValidationError(null);
								onDraftChange({ ...draft, goal: event.target.value });
							}}
							placeholder="例如：期中前能独立做对求导与应用题"
							className="min-h-11"
						/>
					</div>
				</div>

				<div className="grid gap-4 sm:grid-cols-2">
					<div className="space-y-1.5">
						<label htmlFor={`${baseId}-exam`} className="block text-sm font-medium text-[var(--text-primary)]">
							考试或目标日期（可选）
						</label>
						<Input
							id={`${baseId}-exam`}
							data-testid="course-create-exam-date"
							type="date"
							value={draft.examDate}
							onChange={(event) => {
								setValidationError(null);
								onDraftChange({ ...draft, examDate: event.target.value });
							}}
							className="min-h-11"
						/>
					</div>

					<div className="space-y-1.5">
						<label htmlFor={`${baseId}-minutes`} className="block text-sm font-medium text-[var(--text-primary)]">
							每日学习时长（分钟）
						</label>
						<Input
							id={`${baseId}-minutes`}
							data-testid="course-create-minutes"
							type="number"
							inputMode="numeric"
							min={MIN_DAILY_MINUTES}
							max={MAX_DAILY_MINUTES}
							value={draft.minutes}
							onChange={(event) => {
								setValidationError(null);
								onDraftChange({ ...draft, minutes: event.target.value });
							}}
							className="lh-tabular min-h-11 font-mono"
						/>
					</div>
				</div>

				<div className="space-y-1.5">
					<div className="flex flex-wrap items-baseline justify-between gap-2">
						<label htmlFor={`${baseId}-topics`} className="block text-sm font-medium text-[var(--text-primary)]">
							知识点清单（每行一个） <span className="text-[var(--lh-error)]">*</span>
						</label>
						<span className="lh-tabular font-mono text-xs text-[var(--text-muted)]" data-testid="course-create-topic-count">
							已识别 {parsedTopics.length} 个知识点
						</span>
					</div>
					<Textarea
						id={`${baseId}-topics`}
						data-testid="course-create-topics"
						rows={5}
						value={draft.topicsText}
						onChange={(event) => {
							setValidationError(null);
							onDraftChange({ ...draft, topicsText: event.target.value });
						}}
						placeholder={"平均变化率与瞬时变化率\n导数的几何意义\n基本求导公式与链式法则"}
						className="min-h-28"
					/>
					<p className="text-xs text-[var(--text-muted)]">
						按学习顺序逐行填写，空行会自动忽略；创建后可按知识点进入练习或按需出题。
					</p>
				</div>

				{visibleError && (
					<div
						role="alert"
						data-testid="course-create-error"
						className="flex items-start gap-2 rounded-lg border border-[var(--lh-error)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm text-[var(--lh-error)]"
					>
						<AlertCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
						<span>{visibleError}</span>
					</div>
				)}

				<div className="flex flex-wrap items-center justify-end gap-2 pt-2">
					<Button
						type="button"
						variant="ghost"
						onClick={onCancel}
						disabled={busy}
						className="min-h-11 sm:min-h-9"
					>
						取消
					</Button>
					<Button
						type="submit"
						data-testid="course-create-submit"
						disabled={busy}
						className="min-h-11 sm:min-h-9"
					>
						{busy ? <Loader2Icon aria-hidden="true" className="size-4 animate-spin" /> : null}
						{busy ? "创建中…" : "创建课程"}
					</Button>
				</div>
			</form>
		</section>
	);
}

/** 编辑当前课程的目标、考试日期与每日时长；提交失败时完整保留已改草稿。 */
export function CourseEditForm({
	course,
	draft,
	onDraftChange,
	busy,
	error,
	examDateSuggestion = null,
	onSubmit,
	onCancel,
}: {
	course: LearningCourse;
	draft: CourseEditDraft;
	onDraftChange: (next: CourseEditDraft) => void;
	busy: boolean;
	error: string | null;
	examDateSuggestion?: CourseEditExamSuggestion | null;
	onSubmit: (payload: { courseId: string; title: string; goal: string; examDate?: string; minutes: number }) => Promise<void> | void;
	onCancel: () => void;
}) {
	const baseId = useId();
	const goalRef = useRef<HTMLInputElement>(null);
	const examDateRef = useRef<HTMLInputElement>(null);
	const hasExamDateSuggestion = Boolean(examDateSuggestion);
	const [validationError, setValidationError] = useState<string | null>(null);
	const visibleError = validationError ?? error;

	useEffect(() => {
		// 建议到达时把焦点放到待核对日期；普通编辑仍聚焦学习目标。
		// 只在表单挂载或建议出现时定焦，避免后续快照刷新抢走输入焦点。
		if (hasExamDateSuggestion) examDateRef.current?.focus();
		else goalRef.current?.focus();
	}, [course.id, hasExamDateSuggestion]);

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (busy) return;
		const title = draft.title.trim();
		if (!title) {
			setValidationError("课程名称不能为空。");
			return;
		}
		const minutes = parseDailyMinutes(draft.minutes);
		if (minutes === null) {
			setValidationError(`每日学习时长请填写 ${MIN_DAILY_MINUTES} 到 ${MAX_DAILY_MINUTES} 之间的整数分钟。`);
			return;
		}
		setValidationError(null);
		const examDate = draft.examDate.trim();
		void onSubmit({
			courseId: course.id,
			title,
			goal: draft.goal.trim(),
			...(examDate ? { examDate } : {}),
			minutes,
		});
	};

	return (
		<form
			onSubmit={handleSubmit}
			data-testid="course-edit-form"
			onKeyDown={(event) => {
				if (event.key === "Escape") {
					event.stopPropagation();
					onCancel();
				}
			}}
			className="mt-5 space-y-4 border-t border-[var(--border-hairline)] pt-5"
			noValidate
		>
			<div className="flex items-center justify-between gap-2">
				<h3 className="font-ui text-base font-semibold text-[var(--text-primary)]">编辑课程计划</h3>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					onClick={onCancel}
					disabled={busy}
					className="min-h-11 sm:min-h-8"
				>
					收起
				</Button>
			</div>

			{examDateSuggestion && (
				<div
					id={`${baseId}-exam-suggestion`}
					role="note"
					data-testid="course-edit-exam-suggestion"
					className="flex items-start gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]"
				>
					<CalendarIcon
						aria-hidden="true"
						className="mt-0.5 size-4 shrink-0 text-[var(--accent-primary)]"
					/>
					<p>
						<span className="font-medium text-[var(--text-primary)]">
							考试日期建议：{examDateSuggestion.suggestedExamDate}
						</span>
						<span>
							（原保存：{examDateSuggestion.savedExamDate?.trim() || "未设置"}）。已预填到下方，需你核对后点击“保存修改”确认，不会自动写入。
						</span>
					</p>
				</div>
			)}

			<div className="grid gap-4 md:grid-cols-2">
				<div className="space-y-1.5">
					<label htmlFor={`${baseId}-title`} className="block text-sm font-medium text-[var(--text-primary)]">
						课程名称
					</label>
					<Input
						id={`${baseId}-title`}
						data-testid="course-edit-title"
						value={draft.title}
						onChange={(event) => {
							setValidationError(null);
							onDraftChange({ ...draft, title: event.target.value });
						}}
						className="min-h-11"
					/>
				</div>

				<div className="space-y-1.5">
					<label htmlFor={`${baseId}-goal`} className="block text-sm font-medium text-[var(--text-primary)]">
						学习目标
					</label>
					<Input
						ref={goalRef}
						id={`${baseId}-goal`}
						data-testid="course-edit-goal"
						value={draft.goal}
						onChange={(event) => {
							setValidationError(null);
							onDraftChange({ ...draft, goal: event.target.value });
						}}
						placeholder="填写这门课想达成的具体结果"
						className="min-h-11"
					/>
				</div>

				<div className="space-y-1.5">
					<label htmlFor={`${baseId}-exam`} className="block text-sm font-medium text-[var(--text-primary)]">
						考试或目标日期
					</label>
					<Input
						ref={examDateRef}
						id={`${baseId}-exam`}
						data-testid="course-edit-exam-date"
						type="date"
						aria-describedby={examDateSuggestion ? `${baseId}-exam-suggestion` : undefined}
						value={draft.examDate}
						onChange={(event) => {
							setValidationError(null);
							onDraftChange({ ...draft, examDate: event.target.value });
						}}
						className="min-h-11"
					/>
				</div>

				<div className="space-y-1.5">
					<label htmlFor={`${baseId}-minutes`} className="block text-sm font-medium text-[var(--text-primary)]">
						每日学习时长（分钟）
					</label>
					<Input
						id={`${baseId}-minutes`}
						data-testid="course-edit-minutes"
						type="number"
						inputMode="numeric"
						min={MIN_DAILY_MINUTES}
						max={MAX_DAILY_MINUTES}
						value={draft.minutes}
						onChange={(event) => {
							setValidationError(null);
							onDraftChange({ ...draft, minutes: event.target.value });
						}}
						className="lh-tabular min-h-11 font-mono"
					/>
				</div>
			</div>

			{visibleError && (
				<div
					role="alert"
					data-testid="course-edit-error"
					className="flex items-start gap-2 rounded-lg border border-[var(--lh-error)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm text-[var(--lh-error)]"
				>
					<AlertCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
					<span>{visibleError}</span>
				</div>
			)}

			<div className="flex flex-wrap items-center justify-end gap-2">
				<Button
					type="button"
					variant="ghost"
					onClick={onCancel}
					disabled={busy}
					className="min-h-11 sm:min-h-9"
				>
					取消
				</Button>
				<Button
					type="submit"
					data-testid="course-edit-submit"
					disabled={busy}
					className="min-h-11 sm:min-h-9"
				>
					{busy ? <Loader2Icon aria-hidden="true" className="size-4 animate-spin" /> : null}
					{busy ? "保存中…" : "保存修改"}
				</Button>
			</div>
		</form>
	);
}

/** 课程包 JSON 导入面板：支持本地文件选择或直接粘贴 JSON，出错时保留原文。 */
export function CourseImportForm({
	draft,
	onDraftChange,
	busy,
	error,
	onSubmit,
	onCancel,
}: {
	draft: string;
	onDraftChange: (next: string) => void;
	busy: boolean;
	error: string | null;
	onSubmit: (pack: unknown) => Promise<void> | void;
	onCancel: () => void;
}) {
	const baseId = useId();
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const fileRef = useRef<HTMLInputElement>(null);
	const [fileName, setFileName] = useState<string | null>(null);
	const [validationError, setValidationError] = useState<string | null>(null);
	const visibleError = validationError ?? error;

	useEffect(() => {
		textareaRef.current?.focus();
	}, []);

	const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file) return;
		try {
			const text = await file.text();
			setFileName(file.name);
			setValidationError(null);
			onDraftChange(text);
		} catch {
			setValidationError("读取文件失败，请确认文件为 UTF-8 编码的 JSON。");
		}
	};

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (busy) return;
		const trimmed = draft.trim();
		if (!trimmed) {
			setValidationError("请先选择课程包 JSON 文件，或把 JSON 内容粘贴到下方。");
			return;
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed);
		} catch {
			setValidationError("JSON 格式有误，请检查括号与引号后重试。刚才粘贴的内容已保留。");
			return;
		}
		setValidationError(null);
		void onSubmit(parsed);
	};

	return (
		<section
			aria-label="导入课程包"
			data-testid="course-import-form"
			onKeyDown={(event) => {
				if (event.key === "Escape") {
					event.stopPropagation();
					onCancel();
				}
			}}
			className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-5 shadow-[var(--shadow-card)] md:p-6"
		>
			<div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
				<div>
					<h2 className="font-ui text-lg font-semibold text-[var(--text-primary)]">导入课程包 JSON</h2>
					<p className="mt-1 text-sm text-[var(--text-secondary)]">
						支持导入他人导出的课程包文件，读入课程、知识点前置关系与题目。
					</p>
				</div>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					aria-label="关闭导入课程包面板"
					onClick={onCancel}
					className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
				>
					<XIcon className="size-4" />
				</Button>
			</div>

			<form onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate>
				<div className="flex flex-wrap items-center gap-3">
					<input
						ref={fileRef}
						type="file"
						accept=".json,application/json"
						data-testid="course-import-file"
						onChange={(event) => void handleFileChange(event)}
						className="sr-only"
					/>
					<Button
						type="button"
						variant="outline"
						onClick={() => fileRef.current?.click()}
						disabled={busy}
						className="min-h-11 sm:min-h-9"
					>
						<FileUpIcon aria-hidden="true" className="size-4" />
						选择 JSON 文件
					</Button>
					{fileName && (
						<span className="truncate font-mono text-xs text-[var(--text-secondary)]">
							已载入：{fileName}
						</span>
					)}
				</div>

				<div className="space-y-1.5">
					<label htmlFor={`${baseId}-json`} className="block text-sm font-medium text-[var(--text-primary)]">
						课程包 JSON 内容
					</label>
					<Textarea
						ref={textareaRef}
						id={`${baseId}-json`}
						data-testid="course-import-textarea"
						rows={6}
						value={draft}
						onChange={(event) => {
							setValidationError(null);
							onDraftChange(event.target.value);
						}}
						placeholder='{"course": {"title": "..."}, "topics": [...]}'
						className="min-h-32 font-mono text-xs"
					/>
				</div>

				{visibleError && (
					<div
						role="alert"
						data-testid="course-import-error"
						className="flex items-start gap-2 rounded-lg border border-[var(--lh-error)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm text-[var(--lh-error)]"
					>
						<AlertCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
						<span>{visibleError}</span>
					</div>
				)}

				<div className="flex flex-wrap items-center justify-end gap-2 pt-2">
					<Button
						type="button"
						variant="ghost"
						onClick={onCancel}
						disabled={busy}
						className="min-h-11 sm:min-h-9"
					>
						取消
					</Button>
					<Button
						type="submit"
						data-testid="course-import-submit"
						disabled={busy}
						className="min-h-11 sm:min-h-9"
					>
						{busy ? <Loader2Icon aria-hidden="true" className="size-4 animate-spin" /> : null}
						{busy ? "导入中…" : "确认导入"}
					</Button>
				</div>
			</form>
		</section>
	);
}
