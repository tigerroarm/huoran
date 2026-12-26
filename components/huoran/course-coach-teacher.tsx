"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import {
	AlertCircleIcon,
	CheckCircle2Icon,
	DownloadIcon,
	FileTextIcon,
	FileUpIcon,
	Loader2Icon,
	PencilLineIcon,
	XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { LEARNING_STAGE_LABEL } from "@/src/core";
import {
	MAX_FEEDBACK_TEXT_LENGTH,
	type CourseFeedback,
	type CourseReport,
	buildTeacherFeedback,
	coachingErrorText,
	downloadCoachingJson,
	feedbackFilename,
	formatCoachingTimestamp,
	parseReportJson,
	readCoachingJsonFile,
} from "./course-coach";

/** 教师离线批阅面板：只读取本地报告 JSON，不上传、不请求模型或网络。 */
export function TeacherCourseCoach({ onClose }: { onClose: () => void }) {
	const baseId = useId();
	const mountedRef = useRef(true);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const editorRef = useRef<HTMLTextAreaElement | null>(null);
	const pendingFocusRef = useRef<string | null>(null);

	const [draft, setDraft] = useState("");
	const [fileName, setFileName] = useState<string | null>(null);
	const [report, setReport] = useState<CourseReport | null>(null);
	const [reportError, setReportError] = useState<string | null>(null);
	const [fileBusy, setFileBusy] = useState(false);
	const [topicDrafts, setTopicDrafts] = useState<Map<string, string>>(() => new Map());
	const [activeRef, setActiveRef] = useState<string | null>(null);
	const [feedbackError, setFeedbackError] = useState<string | null>(null);
	const [statusMessage, setStatusMessage] = useState<string | null>(null);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	useEffect(() => {
		if (activeRef && pendingFocusRef.current === activeRef) {
			editorRef.current?.focus();
			pendingFocusRef.current = null;
		}
	}, [activeRef]);

	const parseReportDraft = (text: string) => {
		try {
			const parsed = parseReportJson(text);
			if (!mountedRef.current) return;
			setReport(parsed);
			setTopicDrafts(new Map());
			setActiveRef(null);
			setReportError(null);
			setFeedbackError(null);
			setStatusMessage(null);
		} catch (error) {
			if (!mountedRef.current) return;
			setReport(null);
			setTopicDrafts(new Map());
			setActiveRef(null);
			setFeedbackError(null);
			setStatusMessage(null);
			setReportError(
				coachingErrorText(error, "无法读取学习报告，请确认内容是有效的报告 JSON。"),
			);
		}
	};

	const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file || fileBusy) return;
		setReportError(null);
		setFeedbackError(null);
		setStatusMessage(null);
		setFileBusy(true);
		try {
			const text = await readCoachingJsonFile(file);
			if (!mountedRef.current) return;
			setDraft(text);
			setFileName(file.name);
			parseReportDraft(text);
		} catch (error) {
			if (mountedRef.current) {
				setReportError(
					coachingErrorText(error, "读取报告文件失败，请确认文件为有效的 JSON。"),
				);
			}
		} finally {
			if (mountedRef.current) setFileBusy(false);
		}
	};

	const handleReadDraft = () => {
		if (fileBusy) return;
		parseReportDraft(draft);
	};

	const toggleTopic = (ref: string) => {
		if (activeRef === ref) {
			setActiveRef(null);
			return;
		}
		pendingFocusRef.current = ref;
		setActiveRef(ref);
	};

	const updateTopicDraft = (ref: string, value: string) => {
		setTopicDrafts((current) => {
			const next = new Map(current);
			next.set(ref, value);
			return next;
		});
		setFeedbackError(null);
		setStatusMessage(null);
	};

	const clearTopicDraft = (ref: string) => {
		setTopicDrafts((current) => {
			const next = new Map(current);
			next.delete(ref);
			return next;
		});
		setFeedbackError(null);
		setStatusMessage(null);
	};

	const handleDownloadFeedback = () => {
		if (!report) return;
		setFeedbackError(null);
		setStatusMessage(null);
		let feedback: CourseFeedback;
		try {
			feedback = buildTeacherFeedback({
				report,
				drafts: topicDrafts,
				now: Date.now(),
			});
		} catch (error) {
			setFeedbackError(coachingErrorText(error, "无法生成反馈文件，请检查建议内容。"));
			return;
		}
		downloadCoachingJson(feedbackFilename(feedback.courseRef), feedback);
		setStatusMessage(
			`已生成反馈 JSON（${feedback.comments.length} 条建议）。文件只在本机，可交给学生导入。`,
		);
	};

	const filledCount = report
		? report.topics.filter((topic) => (topicDrafts.get(topic.ref) ?? "").trim().length > 0).length
		: 0;

	return (
		<section
			aria-label="批阅报告"
			data-testid="course-coach-teacher-panel"
			onKeyDown={(event) => {
				if (event.key === "Escape") {
					event.stopPropagation();
					onClose();
				}
			}}
			className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-5 shadow-[var(--shadow-card)] md:p-6"
		>
			<header className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
				<div className="min-w-0">
					<h2 className="font-ui text-lg font-semibold text-[var(--text-primary)]">
						批阅报告
					</h2>
					<p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">
						在本机读取学生导出的报告，按需给知识点写一条建议并下载反馈 JSON。报告与文件不会上传，无需模型或密钥。
					</p>
				</div>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					data-testid="course-coach-teacher-close"
					aria-label="关闭批阅报告"
					onClick={onClose}
					className="min-h-11 min-w-11 shrink-0 sm:min-h-9 sm:min-w-9"
				>
					<XIcon className="size-4" />
				</Button>
			</header>

			<div className="mt-4 space-y-3">
				<div className="flex flex-wrap items-center gap-2">
					<input
						ref={fileInputRef}
						type="file"
						accept=".json,application/json"
						aria-label="选择学习报告 JSON 文件"
						data-testid="course-coach-teacher-file"
						className="sr-only"
						onChange={(event) => void handleFileChange(event)}
					/>
					<Button
						type="button"
						variant="outline"
						data-testid="course-coach-teacher-file-button"
						disabled={fileBusy}
						onClick={() => fileInputRef.current?.click()}
						className="min-h-11 sm:min-h-9"
					>
						{fileBusy ? (
							<Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
						) : (
							<FileUpIcon aria-hidden="true" className="size-4" />
						)}
						<span>{fileBusy ? "读取中…" : "选择报告 JSON"}</span>
					</Button>
					{fileName && (
						<span className="min-w-0 truncate font-mono text-xs text-[var(--text-secondary)]">
							已载入：{fileName}
						</span>
					)}
				</div>

				<div className="space-y-1.5">
					<label
						htmlFor={`${baseId}-report-json`}
						className="block text-sm font-medium text-[var(--text-primary)]"
					>
						学习报告 JSON 内容
					</label>
					<Textarea
						id={`${baseId}-report-json`}
						data-testid="course-coach-teacher-textarea"
						rows={3}
						value={draft}
						disabled={fileBusy}
						onChange={(event) => {
							setDraft(event.target.value);
							setFileName(null);
							setReport(null);
							setTopicDrafts(new Map());
							setActiveRef(null);
							setReportError(null);
							setFeedbackError(null);
							setStatusMessage(null);
						}}
						placeholder='{"kind":"huoran.report","version":1,...}'
						className="min-h-24 font-mono text-xs"
					/>
				</div>

				{reportError && (
					<div
						role="alert"
						data-testid="course-coach-teacher-error"
						className="flex items-start gap-2 rounded-lg border border-[var(--lh-error)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm text-[var(--lh-error)]"
					>
						<AlertCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
						<span>{reportError}</span>
					</div>
				)}

				{!report && (
					<div className="flex flex-wrap items-center justify-end gap-2">
						<Button
							type="button"
							variant="outline"
							data-testid="course-coach-teacher-read"
							disabled={fileBusy}
							onClick={handleReadDraft}
							className="min-h-11 sm:min-h-9"
						>
							<FileTextIcon aria-hidden="true" className="size-4" />
							<span>读取报告</span>
						</Button>
					</div>
				)}
			</div>

			{report && (
				<div
					data-testid="course-coach-teacher-report"
					className="mt-5 space-y-4 border-t border-[var(--border-hairline)] pt-4"
				>
					<div className="min-w-0">
						<h3 className="break-words text-base font-semibold text-[var(--text-primary)]">
							{report.title}
						</h3>
						<p className="lh-tabular mt-1 break-words font-mono text-xs text-[var(--text-muted)]">
							生成于 {formatCoachingTimestamp(report.generatedAt)} · 课程引用 {report.courseRef}
						</p>
						<p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
							只点开需要反馈的知识点填写一条建议（1–1000 字），不必填写所有主题。已填写{" "}
							<span className="lh-tabular font-mono text-[var(--text-primary)]">
								{filledCount}/{report.topics.length}
							</span>{" "}
							个知识点。
						</p>
					</div>

					{report.topics.length === 0 ? (
						<p className="text-sm text-[var(--text-secondary)]">
							这份报告没有知识点，无法填写建议。
						</p>
					) : (
						<ol
							data-testid="course-coach-teacher-topics"
							className="divide-y divide-[var(--border-hairline)] rounded-lg border border-[var(--border-hairline)]"
						>
							{report.topics.map((topic, index) => {
								const inputId = `${baseId}-topic-${index}`;
								const editorId = `${baseId}-topic-editor-${index}`;
								const open = activeRef === topic.ref;
								const draftValue = topicDrafts.get(topic.ref) ?? "";
								const hasDraft = draftValue.trim().length > 0;
								const overLimit = draftValue.length > MAX_FEEDBACK_TEXT_LENGTH;
								return (
									<li
										key={`${topic.ref}-${index}`}
										data-testid={`course-coach-teacher-topic-${index}`}
										className="p-3.5 md:p-4"
									>
										<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
											<div className="min-w-0">
												<div className="flex flex-wrap items-center gap-2">
													<span className="break-words text-sm font-semibold text-[var(--text-primary)]">
														{topic.title}
													</span>
													<span className="inline-flex shrink-0 items-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)]">
														{LEARNING_STAGE_LABEL[topic.stage]}
													</span>
													{hasDraft && (
														<span className="inline-flex shrink-0 items-center gap-1 text-xs text-[var(--semantic-mastered)]">
															<CheckCircle2Icon aria-hidden="true" className="size-3.5" />
															已写建议
														</span>
													)}
												</div>
												<p className="lh-tabular mt-1 font-mono text-xs text-[var(--text-muted)]">
													作答 {topic.attempts} · 独立答对 {topic.independentCorrect} · 未解决错题 {topic.activeErrors}
												</p>
											</div>
											<Button
												type="button"
												variant={open ? "secondary" : "outline"}
												size="sm"
												data-testid={`course-coach-teacher-topic-toggle-${index}`}
												aria-expanded={open}
												aria-controls={open ? editorId : undefined}
												onClick={() => toggleTopic(topic.ref)}
												className="min-h-11 shrink-0 sm:min-h-8"
											>
												<PencilLineIcon aria-hidden="true" className="size-3.5" />
												<span>{open ? "收起建议" : hasDraft ? "编辑建议" : "写建议"}</span>
											</Button>
										</div>

										{open && (
											<div
												id={editorId}
												data-testid={`course-coach-teacher-topic-editor-${index}`}
												className="mt-3 space-y-1.5"
											>
												<label
													htmlFor={inputId}
													className="block text-xs font-medium text-[var(--text-secondary)]"
												>
													给「{topic.title}」的一条建议（1–1000 字，每个知识点最多一条）
												</label>
												<Textarea
													ref={editorRef}
													id={inputId}
													data-testid={`course-coach-teacher-topic-input-${index}`}
													rows={3}
													maxLength={MAX_FEEDBACK_TEXT_LENGTH}
													value={draftValue}
													onChange={(event) => updateTopicDraft(topic.ref, event.target.value)}
													placeholder="只写这条知识点最需要提醒的一点…"
													className="min-h-24"
												/>
												<div className="flex flex-wrap items-center justify-between gap-2">
													<span
														className={
															overLimit
																? "lh-tabular font-mono text-xs text-[var(--lh-error)]"
																: "lh-tabular font-mono text-xs text-[var(--text-muted)]"
														}
													>
														{draftValue.length}/{MAX_FEEDBACK_TEXT_LENGTH}
													</span>
													{hasDraft && (
														<Button
															type="button"
															variant="ghost"
															size="sm"
															data-testid={`course-coach-teacher-topic-clear-${index}`}
															onClick={() => clearTopicDraft(topic.ref)}
															className="min-h-11 text-[var(--text-secondary)] sm:min-h-8"
														>
															清除建议
														</Button>
													)}
												</div>
											</div>
										)}
									</li>
								);
							})}
						</ol>
					)}

					{feedbackError && (
						<div
							role="alert"
							data-testid="course-coach-teacher-feedback-error"
							className="flex items-start gap-2 rounded-lg border border-[var(--lh-error)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm text-[var(--lh-error)]"
						>
							<AlertCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
							<span>{feedbackError}</span>
						</div>
					)}

					{statusMessage && (
						<div
							role="status"
							data-testid="course-coach-teacher-status"
							className="flex items-start gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]"
						>
							<CheckCircle2Icon
								aria-hidden="true"
								className="mt-0.5 size-3.5 shrink-0 text-[var(--semantic-mastered)]"
							/>
							<span>{statusMessage}</span>
						</div>
					)}

					<div className="flex flex-wrap items-center justify-end gap-2">
						<Button
							type="button"
							data-testid="course-coach-teacher-download"
							onClick={handleDownloadFeedback}
							className="min-h-11 sm:min-h-9"
						>
							<DownloadIcon aria-hidden="true" className="size-4" />
							<span>下载反馈 JSON</span>
						</Button>
					</div>
				</div>
			)}
		</section>
	);
}
