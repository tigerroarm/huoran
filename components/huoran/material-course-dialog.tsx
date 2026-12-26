"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
	AlertTriangleIcon,
	ArrowDownIcon,
	ArrowUpIcon,
	CheckCircle2Icon,
	CheckSquareIcon,
	GraduationCapIcon,
	ListTreeIcon,
	Loader2Icon,
	MapPinIcon,
	PlusIcon,
	ScanTextIcon,
	SquareIcon,
	Trash2Icon,
	Undo2Icon,
	XIcon,
} from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
	buildMaterialUrl,
	collectTopicAnchors,
	deriveInitialCourseTopics,
	type MaterialCourseCreateRequest,
	type MaterialCourseCreateResponse,
	type MaterialItem,
	type MaterialTopicAnchor,
} from "./material-types";

interface EditableTopic {
	key: string;
	title: string;
	selected: boolean;
	/** 仅在采纳本机/模型大纲后记录；用户改名后不再与标题匹配，提交时自动忽略。 */
	anchor?: MaterialTopicAnchor;
}

type OutlineMode = "local" | "model";

type OutlineTopic = MaterialTopicAnchor & { page?: number };

interface OutlineResult {
	title: string;
	topics: OutlineTopic[];
	mode: OutlineMode;
	partial: boolean;
	/** 取得本大纲时的资料版本；旧接口缺少时省略，不阻止采纳。 */
	sourceRevision?: string;
}

interface OutlineRequest {
	sourceId: string;
	mode: OutlineMode;
	goal?: string;
}

let topicSeq = 0;
function makeTopic(title: string, selected = true, anchor?: MaterialTopicAnchor): EditableTopic {
	topicSeq += 1;
	return {
		key: `topic-${topicSeq}`,
		title,
		selected,
		...(anchor ? { anchor: { ...anchor } } : {}),
	};
}

function cloneTopics(rows: readonly EditableTopic[]): EditableTopic[] {
	return rows.map((row) => ({ ...row, ...(row.anchor ? { anchor: { ...row.anchor } } : {}) }));
}

/** 严格校验大纲响应；缺字段或非法锚点视为失败，避免把残缺结果误显示为全书覆盖。 */
function parseOutlineResult(raw: unknown): OutlineResult | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const data = raw as Record<string, unknown>;
	if (typeof data.title !== "string" || !data.title.trim()) return null;
	if (data.mode !== "local" && data.mode !== "model") return null;
	if (typeof data.partial !== "boolean") return null;
	if (!Array.isArray(data.topics)) return null;
	const sourceRevision = data.sourceRevision === undefined
		? undefined
		: typeof data.sourceRevision === "string" && data.sourceRevision.trim()
			? data.sourceRevision.trim()
			: null;
	if (sourceRevision === null) return null;
	const topics: OutlineTopic[] = [];
	for (const entry of data.topics) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
		const topic = entry as Record<string, unknown>;
		if (typeof topic.title !== "string" || !topic.title.trim()) return null;
		if (typeof topic.line !== "number" || !Number.isSafeInteger(topic.line) || topic.line < 1) return null;
		if (
			topic.page !== undefined
			&& (typeof topic.page !== "number" || !Number.isSafeInteger(topic.page) || topic.page < 1)
		) {
			return null;
		}
		topics.push({
			title: topic.title.trim(),
			line: topic.line,
			...(topic.page !== undefined ? { page: topic.page } : {}),
		});
	}
	return {
		title: data.title.trim(),
		topics,
		mode: data.mode,
		partial: data.partial,
		...(sourceRevision ? { sourceRevision } : {}),
	};
}

/**
 * 从当前学习资料的目录整理可编辑章节、学习目标与考试日期，并提交至
 * `POST /api/huoran/learning` 生成课程，成功后跳转 `/courses?id=<courseId>`。
 */
export function MaterialCourseDialog({
	open,
	material,
	onClose,
	onCreated,
}: {
	open: boolean;
	material: MaterialItem | null;
	onClose: () => void;
	onCreated: (courseId: string) => void;
}) {
	const headingId = useId();
	const [title, setTitle] = useState("");
	const [goal, setGoal] = useState("");
	const [examDate, setExamDate] = useState("");
	const [minutes, setMinutes] = useState("30");
	const [topics, setTopics] = useState<EditableTopic[]>([]);
	const [newTopic, setNewTopic] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [outlineBusy, setOutlineBusy] = useState<OutlineMode | null>(null);
	const [outlineResult, setOutlineResult] = useState<OutlineResult | null>(null);
	const [outlineError, setOutlineError] = useState<string | null>(null);
	const [outlineNotice, setOutlineNotice] = useState<string | null>(null);
	const [outlineRestore, setOutlineRestore] = useState<EditableTopic[] | null>(null);
	/** 仅记录已应用到章节清单的大纲版本，未应用的预览不得影响建课提交。 */
	const [appliedSourceRevision, setAppliedSourceRevision] = useState<string | null>(null);
	const outlineSeqRef = useRef(0);
	const outlineAbortRef = useRef<AbortController | null>(null);
	const newTopicComposingRef = useRef(false);
	const outlineHintId = useId();

	// 仅在弹窗新打开或切换目标资料 ID 时初始化草稿，避免列表后台刷新冲掉用户正在编辑的内容。
	const materialRef = useRef<MaterialItem | null>(material);
	materialRef.current = material;
	const materialId = material?.id ?? null;
	useEffect(() => {
		// 打开/关闭/切换资料时作废旧大纲请求，防止晚到响应覆盖新资料或学生已编辑的章节。
		outlineSeqRef.current += 1;
		outlineAbortRef.current?.abort();
		outlineAbortRef.current = null;
		setOutlineBusy(null);
		setOutlineResult(null);
		setOutlineError(null);
		setOutlineNotice(null);
		setOutlineRestore(null);
		setAppliedSourceRevision(null);

		const current = materialRef.current;
		if (!open || !current) return;
		setTitle(current.title);
		setGoal(`掌握《${current.title}》核心概念并完成针对性练习`);
		setExamDate("");
		setMinutes("30");
		setTopics(deriveInitialCourseTopics(current).map((item) => makeTopic(item, true)));
		setNewTopic("");
		setError(null);
		setSubmitting(false);
	}, [open, materialId]);

	useEffect(() => () => {
		outlineSeqRef.current += 1;
		outlineAbortRef.current?.abort();
	}, []);

	if (!material) return null;
	const reviewPending = material.needsReview === true;

	const selectedTopics = topics
		.filter((item) => item.selected)
		.map((item) => item.title.trim())
		.filter((item) => item.length > 0);

	const handleClose = () => {
		if (submitting) return;
		outlineSeqRef.current += 1;
		outlineAbortRef.current?.abort();
		outlineAbortRef.current = null;
		setOutlineBusy(null);
		onClose();
	};

	const requestOutline = async (mode: OutlineMode) => {
		if (outlineAbortRef.current || submitting || reviewPending) {
			if (reviewPending) {
				setOutlineError("请先核对并确认这份资料的文字，再整理课程大纲。");
				setOutlineNotice(null);
			}
			return;
		}
		const cleanGoal = goal.trim();
		if (mode === "model" && !cleanGoal) {
			setOutlineError("请先填写学习目标，再按目标提取知识点。");
			setOutlineNotice(null);
			return;
		}

		const sourceId = material.id;
		const payload: OutlineRequest = mode === "local"
			? { sourceId, mode: "local" }
			: { sourceId, mode: "model", goal: cleanGoal };
		const reqId = outlineSeqRef.current + 1;
		outlineSeqRef.current = reqId;
		const controller = new AbortController();
		outlineAbortRef.current = controller;
		setOutlineBusy(mode);
		setOutlineError(null);
		setOutlineNotice(null);

		const isCurrent = () => outlineSeqRef.current === reqId && materialRef.current?.id === sourceId;

		try {
			const response = await fetch("/api/huoran/materials/outline", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(payload),
				signal: controller.signal,
			});
			if (!isCurrent()) return;
			const raw: unknown = await response.json().catch(() => null);
			if (!isCurrent()) return;
			if (!response.ok) {
				const message = raw && typeof raw === "object" && !Array.isArray(raw)
					&& typeof (raw as { error?: unknown }).error === "string"
					? (raw as { error: string }).error.trim()
					: "";
				setOutlineError(message || "整书大纲整理失败，当前章节与草稿已保留。");
				return;
			}
			const parsed = parseOutlineResult(raw);
			if (!parsed) {
				setOutlineError("大纲结果格式异常，当前章节与草稿已保留。");
				return;
			}
			setOutlineResult(parsed);
		} catch {
			if (!isCurrent() || controller.signal.aborted) return;
			setOutlineError("网络异常，整书大纲没有整理成功，当前章节与草稿已保留。");
		} finally {
			if (outlineSeqRef.current === reqId) {
				outlineAbortRef.current = null;
				setOutlineBusy(null);
			}
		}
	};

	const cancelOutline = () => {
		outlineSeqRef.current += 1;
		outlineAbortRef.current?.abort();
		outlineAbortRef.current = null;
		setOutlineBusy(null);
		setOutlineError(null);
		setOutlineNotice("已取消整理，当前章节与草稿保持不变。");
	};

	const applyOutline = () => {
		if (!outlineResult || outlineResult.topics.length === 0 || submitting || outlineBusy) return;
		setOutlineRestore(cloneTopics(topics));
		setTopics(outlineResult.topics.map((item) =>
			makeTopic(item.title, true, { title: item.title, line: item.line })));
		setAppliedSourceRevision(outlineResult.sourceRevision ?? null);
		setOutlineError(null);
		setOutlineNotice("已应用大纲章节，原有章节可随时恢复。");
	};

	const restoreOutlineTopics = () => {
		if (!outlineRestore || submitting) return;
		setTopics(cloneTopics(outlineRestore));
		setOutlineRestore(null);
		setAppliedSourceRevision(null);
		setOutlineError(null);
		setOutlineNotice("已恢复应用前的章节。");
	};

	const addTopic = () => {
		const trimmed = newTopic.trim();
		if (!trimmed) return;
		setTopics((prev) => [...prev, makeTopic(trimmed, true)]);
		setNewTopic("");
		setError(null);
	};

	const moveTopic = (index: number, delta: -1 | 1) => {
		const nextIndex = index + delta;
		if (nextIndex < 0 || nextIndex >= topics.length) return;
		setTopics((prev) => {
			const copy = [...prev];
			const [moved] = copy.splice(index, 1);
			if (!moved) return prev;
			copy.splice(nextIndex, 0, moved);
			return copy;
		});
	};

	const handleSubmit = async () => {
		if (submitting) return;
		if (reviewPending) {
			setError("请先核对并确认这份资料的文字，再创建课程。");
			return;
		}
		const cleanTitle = title.trim();
		const cleanGoal = goal.trim();
		const parsedMinutes = Number(minutes);

		if (!cleanTitle) {
			setError("请填写课程名称。");
			return;
		}
		if (!cleanGoal) {
			setError("请填写本次学习目标。");
			return;
		}
		if (!Number.isFinite(parsedMinutes) || parsedMinutes < 5 || parsedMinutes > 480) {
			setError("每日学习时长请填写 5 到 480 之间的分钟数。");
			return;
		}
		if (selectedTopics.length === 0) {
			setError("请至少保留并勾选 1 个学习章节。");
			return;
		}

		setSubmitting(true);
		setError(null);

		const topicAnchors = collectTopicAnchors(topics);
		const payload: MaterialCourseCreateRequest = {
			action: "create",
			course: {
				title: cleanTitle,
				goal: cleanGoal,
				...(examDate.trim() ? { examDate: examDate.trim() } : {}),
				minutes: Math.round(parsedMinutes),
				sourceId: material.id,
				topics: selectedTopics,
				...(material.id && topicAnchors.length > 0 ? { topicAnchors } : {}),
				...(appliedSourceRevision ? { sourceRevision: appliedSourceRevision } : {}),
			},
		};

		try {
			const response = await fetch("/api/huoran/learning", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(payload),
			});
			const data = (await response.json().catch(() => ({}))) as MaterialCourseCreateResponse;
			if (!response.ok || typeof data.courseId !== "string" || !data.courseId.trim()) {
				setError(data.error ?? "课程没有创建成功，你的编辑内容已保留，请重试。");
				setSubmitting(false);
				return;
			}
			setSubmitting(false);
			onCreated(data.courseId);
		} catch {
			setError("网络请求失败，课程没有创建成功，你的编辑内容已保留。");
			setSubmitting(false);
		}
	};

	return (
		<HostDialog
			open={open}
			onClose={handleClose}
			aria-labelledby={headingId}
			backdropProps={{
				"data-testid": "material-course-backdrop",
				className: "fixed inset-0 flex items-center justify-center bg-black/55 p-4",
			}}
			frame={
				<div
					data-testid="material-course-dialog"
					className="settings-dialog-pop flex max-h-[88dvh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] shadow-[var(--shadow-capsule)]"
				/>
			}
		>
			<div className="flex items-start justify-between gap-4 border-b border-[var(--border-hairline)] px-6 py-4">
				<div className="min-w-0">
					<div className="flex items-center gap-2 text-xs font-medium text-[var(--text-muted)]">
						<GraduationCapIcon className="size-4 text-[var(--accent-primary)]" />
						<span>基于当前资料生成课程</span>
					</div>
					<h2 id={headingId} className="mt-1 truncate font-ui text-xl font-semibold text-[var(--text-primary)]">
						整理课程目录与计划
					</h2>
				</div>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					aria-label="关闭生成课程弹窗"
					disabled={submitting}
					onClick={handleClose}
					className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
				>
					<XIcon className="size-4" />
				</Button>
			</div>

			<div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
				{reviewPending && (
					<p
						role="status"
						data-testid="course-review-pending"
						className="rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-3.5 py-2.5 text-sm text-[var(--semantic-stuck)]"
					>
						这份资料的识别文字尚未核对确认，请先关闭弹窗核对文字，再生成课程。
					</p>
				)}
				<div className="grid gap-4 sm:grid-cols-2">
					<label className="block space-y-1.5 sm:col-span-2">
						<span className="block text-sm font-medium text-[var(--text-primary)]">课程名称</span>
						<input
							type="text"
							data-testid="course-title-input"
							value={title}
							onChange={(event) => setTitle(event.target.value)}
							placeholder="例如：高等数学上册 · 导数与微分"
							className="h-11 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 text-sm text-[var(--text-primary)] outline-none transition-colors placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] sm:h-10"
						/>
					</label>

					<label className="block space-y-1.5 sm:col-span-2">
						<span className="block text-sm font-medium text-[var(--text-primary)]">学习目标</span>
						<textarea
							rows={2}
							data-testid="course-goal-input"
							value={goal}
							onChange={(event) => setGoal(event.target.value)}
							placeholder="写下你希望学到什么程度，例如：独立推导核心定理并做对变式题"
							className="w-full resize-none rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none transition-colors placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)]"
						/>
					</label>

					<label className="block space-y-1.5">
						<span className="block text-sm font-medium text-[var(--text-primary)]">
							考试或截止日期 <span className="font-normal text-[var(--text-muted)]">（选填）</span>
						</span>
						<input
							type="date"
							data-testid="course-exam-date-input"
							value={examDate}
							onChange={(event) => setExamDate(event.target.value)}
							className="lh-tabular h-11 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent-primary)] sm:h-10"
						/>
					</label>

					<label className="block space-y-1.5">
						<span className="block text-sm font-medium text-[var(--text-primary)]">每日学习时长（分钟）</span>
						<input
							type="number"
							min={5}
							max={480}
							step={5}
							data-testid="course-minutes-input"
							value={minutes}
							onChange={(event) => setMinutes(event.target.value)}
							className="lh-tabular h-11 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent-primary)] sm:h-10"
						/>
					</label>
				</div>

				<div className="space-y-3 border-t border-[var(--border-hairline)] pt-5">
					<div className="flex items-center justify-between gap-2">
						<div>
							<h3 className="text-sm font-medium text-[var(--text-primary)]">章节清单</h3>
							<p className="mt-0.5 text-xs text-[var(--text-muted)]">
								已从资料目录自动整理，可勾选、改名、调整顺序或补充新章节。
							</p>
						</div>
						<span className="lh-tabular font-mono text-xs text-[var(--text-secondary)]">
							已选 {selectedTopics.length} / {topics.length}
						</span>
					</div>

					<div
						data-testid="course-outline-panel"
						className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5"
					>
						<div className="flex flex-wrap items-start justify-between gap-2">
							<div className="min-w-0">
								<div className="flex items-center gap-1.5 text-sm font-medium text-[var(--text-primary)]">
									<ListTreeIcon className="size-4 text-[var(--accent-primary)]" />
									整书大纲
								</div>
								<p id={outlineHintId} className="mt-0.5 text-xs text-[var(--text-muted)]">
									本地整理不发送给模型；按目标提取会调用模型并发送这份资料的选段，点选后才执行。
								</p>
							</div>
							<div className="flex flex-wrap items-center gap-1.5">
								<Button
									type="button"
									variant="outline"
									size="sm"
									data-testid="course-outline-local-btn"
									disabled={outlineBusy !== null || submitting || reviewPending}
									onClick={() => void requestOutline("local")}
									className="min-h-11 sm:min-h-8"
								>
									{outlineBusy === "local" ? (
										<Loader2Icon className="size-4 animate-spin" />
									) : (
										<ListTreeIcon className="size-4" />
									)}
									本地整理
								</Button>
								<Button
									type="button"
									variant="outline"
									size="sm"
									data-testid="course-outline-model-btn"
									aria-describedby={outlineHintId}
									disabled={outlineBusy !== null || submitting || reviewPending}
									onClick={() => void requestOutline("model")}
									className="min-h-11 sm:min-h-8"
								>
									{outlineBusy === "model" ? (
										<Loader2Icon className="size-4 animate-spin" />
									) : (
										<ScanTextIcon className="size-4" />
									)}
									按目标提取
								</Button>
								{outlineBusy && (
									<Button
										type="button"
										variant="ghost"
										size="sm"
										data-testid="course-outline-cancel-btn"
										onClick={cancelOutline}
										className="min-h-11 sm:min-h-8"
									>
										取消整理
									</Button>
								)}
							</div>
						</div>

						{outlineBusy && (
							<p role="status" data-testid="course-outline-loading" className="mt-2 text-xs text-[var(--text-muted)]">
								{outlineBusy === "local" ? "正在本地整理整书大纲…" : "正在按目标提取知识点…"}
							</p>
						)}

						{outlineError && (
							<p
								role="alert"
								data-testid="course-outline-error"
								className="mt-2 rounded-md border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-2.5 py-2 text-xs text-[var(--semantic-stuck)]"
							>
								{outlineError}
							</p>
						)}

						{outlineNotice && (
							<p role="status" data-testid="course-outline-notice" className="mt-2 text-xs text-[var(--text-muted)]">
								{outlineNotice}
							</p>
						)}

						{outlineResult && (
							<div
								data-testid="course-outline-result"
								className="mt-2.5 space-y-2 border-t border-[var(--border-hairline)] pt-2.5"
							>
								<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
									<span className="min-w-0 truncate text-sm font-medium text-[var(--text-primary)]">
										{outlineResult.title}
									</span>
									<span className="rounded-full border border-[var(--border-hairline)] px-2 py-0.5 text-xs text-[var(--text-secondary)]">
										{outlineResult.mode === "local" ? "本地整理" : "按目标提取"}
									</span>
									{outlineResult.partial ? (
										<span
											data-testid="course-outline-partial"
											className="inline-flex items-center gap-1 text-xs font-medium text-[var(--semantic-stuck)]"
										>
											<AlertTriangleIcon className="size-3.5" />
											部分覆盖（非全书）
										</span>
									) : (
										<span
											data-testid="course-outline-complete"
											className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)]"
										>
											<CheckCircle2Icon className="size-3.5" />
											全书覆盖
										</span>
									)}
									<span className="lh-tabular ml-auto font-mono text-xs text-[var(--text-muted)]">
										{outlineResult.topics.length} 个知识点
									</span>
								</div>

								{outlineResult.topics.length > 0 ? (
									<ol className="max-h-40 space-y-1 overflow-y-auto pr-1" data-testid="course-outline-topics">
										{outlineResult.topics.map((topic, index) => (
											<li key={`${topic.line}-${topic.title}-${index}`}>
												<a
													href={buildMaterialUrl({
														id: material.id,
														line: topic.line,
														...(topic.page !== undefined ? { page: topic.page } : {}),
													})}
													data-testid={`course-outline-anchor-${index}`}
													aria-label={`定位原页：${topic.title}，${topic.page !== undefined ? `第 ${topic.page} 页，` : ""}第 ${topic.line} 行`}
													className="flex min-h-11 items-start justify-between gap-2 rounded-md px-1 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:min-h-7"
												>
													<span className="min-w-0 flex-1 break-words">
														<span className="lh-tabular mr-1.5 font-mono text-[var(--text-muted)]">
															{String(index + 1).padStart(2, "0")}
														</span>
														{topic.title}
													</span>
													<span className="lh-tabular inline-flex shrink-0 items-center gap-1 font-mono text-[var(--text-muted)]">
														<MapPinIcon className="size-3.5" />
														{topic.page !== undefined ? `第 ${topic.page} 页 · ` : ""}L{topic.line}
													</span>
												</a>
											</li>
										))}
									</ol>
								) : (
									<p className="text-xs text-[var(--text-muted)]">当前资料没有整理出可用的章节。</p>
								)}

								<div className="flex flex-wrap items-center gap-2">
									<Button
										type="button"
										variant="outline"
										size="sm"
										data-testid="course-outline-apply-btn"
										disabled={outlineResult.topics.length === 0 || submitting || outlineBusy !== null}
										onClick={applyOutline}
										className="min-h-11 sm:min-h-8"
									>
										替换当前章节
									</Button>
									{outlineRestore && (
										<Button
											type="button"
											variant="ghost"
											size="sm"
											data-testid="course-outline-restore-btn"
											disabled={submitting}
											onClick={restoreOutlineTopics}
											className="min-h-11 sm:min-h-8"
										>
											<Undo2Icon className="size-4" />
											恢复原有章节
										</Button>
									)}
									<span className="text-xs text-[var(--text-muted)]">
										只替换章节，保留课程名称、目标、日期与时长。
									</span>
								</div>
							</div>
						)}
					</div>

					<ul className="space-y-2" data-testid="course-topics-list">
						{topics.map((item, index) => (
							<li
								key={item.key}
								className={cn(
									"flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-2 transition-colors",
									!item.selected && "opacity-60",
								)}
							>
								<button
									type="button"
									aria-label={item.selected ? `取消勾选章节 ${item.title}` : `勾选章节 ${item.title}`}
									aria-pressed={item.selected}
									data-testid={`course-topic-toggle-${index}`}
									onClick={() =>
										setTopics((prev) =>
											prev.map((row) => (row.key === item.key ? { ...row, selected: !row.selected } : row)),
										)
									}
									className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:min-h-8 sm:min-w-8"
								>
									{item.selected ? (
										<CheckSquareIcon className="size-4 text-[var(--accent-primary)]" />
									) : (
										<SquareIcon className="size-4" />
									)}
								</button>

								<span className="lh-tabular w-6 shrink-0 text-right font-mono text-xs text-[var(--text-muted)]">
									{String(index + 1).padStart(2, "0")}
								</span>

								<input
									type="text"
									aria-label={`章节 ${index + 1} 名称`}
									data-testid={`course-topic-input-${index}`}
									value={item.title}
									onChange={(event) =>
										setTopics((prev) =>
											prev.map((row) => (row.key === item.key ? { ...row, title: event.target.value } : row)),
										)
									}
									className="h-9 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)] focus:bg-[var(--bg-canvas)]"
								/>

								<div className="flex shrink-0 items-center gap-1">
									<button
										type="button"
										aria-label={`上移章节 ${index + 1}`}
										disabled={index === 0}
										onClick={() => moveTopic(index, -1)}
										className="inline-flex min-h-11 min-w-9 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-30 sm:min-h-8 sm:min-w-8"
									>
										<ArrowUpIcon className="size-3.5" />
									</button>
									<button
										type="button"
										aria-label={`下移章节 ${index + 1}`}
										disabled={index === topics.length - 1}
										onClick={() => moveTopic(index, 1)}
										className="inline-flex min-h-11 min-w-9 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-30 sm:min-h-8 sm:min-w-8"
									>
										<ArrowDownIcon className="size-3.5" />
									</button>
									<button
										type="button"
										aria-label={`移除章节 ${index + 1}`}
										data-testid={`course-topic-remove-${index}`}
										onClick={() => setTopics((prev) => prev.filter((row) => row.key !== item.key))}
										className="inline-flex min-h-11 min-w-9 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--semantic-stuck)] sm:min-h-8 sm:min-w-8"
									>
										<Trash2Icon className="size-3.5" />
									</button>
								</div>
							</li>
						))}
					</ul>

					<div className="flex items-center gap-2">
						<input
							type="text"
							data-testid="course-new-topic-input"
							value={newTopic}
							onChange={(event) => setNewTopic(event.target.value)}
							onCompositionStart={() => {
								newTopicComposingRef.current = true;
							}}
							onCompositionEnd={() => {
								newTopicComposingRef.current = false;
							}}
							onKeyDown={(event) => {
								// IME 组词或确认候选时 Enter 只交给输入法，不追加章节也不阻止默认选词。
								if (newTopicComposingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
								if (event.key === "Enter") {
									event.preventDefault();
									addTopic();
								}
							}}
							placeholder="补充一个章节名称，回车加入"
							className="h-11 min-w-0 flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] sm:h-9"
						/>
						<Button
							type="button"
							variant="outline"
							data-testid="course-add-topic-btn"
							disabled={!newTopic.trim()}
							onClick={addTopic}
							className="min-h-11 sm:min-h-9"
						>
							<PlusIcon className="size-4" />
							添加章节
						</Button>
					</div>
				</div>

				{error && (
					<p
						role="alert"
						data-testid="course-create-error"
						className="rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-3.5 py-2.5 text-sm text-[var(--semantic-stuck)]"
					>
						{error}
					</p>
				)}
			</div>

			<div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-6 py-4">
				<span className="text-xs text-[var(--text-muted)]">创建后将直接进入课程学习页</span>
				<div className="flex items-center gap-2">
					<Button
						type="button"
						variant="outline"
						disabled={submitting}
						onClick={handleClose}
						className="min-h-11 sm:min-h-9"
					>
						取消
					</Button>
					<Button
						type="button"
						data-testid="course-submit-btn"
						disabled={submitting || reviewPending}
						onClick={() => void handleSubmit()}
						className="min-h-11 sm:min-h-9"
					>
						{submitting && <Loader2Icon className="size-4 animate-spin" />}
						{submitting ? "正在生成课程…" : "生成课程并进入"}
					</Button>
				</div>
			</div>
		</HostDialog>
	);
}
