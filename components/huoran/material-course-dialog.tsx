"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
	ArrowDownIcon,
	ArrowUpIcon,
	CheckSquareIcon,
	GraduationCapIcon,
	Loader2Icon,
	PlusIcon,
	SquareIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
	deriveInitialCourseTopics,
	type MaterialCourseCreateRequest,
	type MaterialCourseCreateResponse,
	type MaterialItem,
} from "./material-types";

interface EditableTopic {
	key: string;
	title: string;
	selected: boolean;
}

let topicSeq = 0;
function makeTopic(title: string, selected = true): EditableTopic {
	topicSeq += 1;
	return { key: `topic-${topicSeq}`, title, selected };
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

	// 仅在弹窗新打开或切换目标资料 ID 时初始化草稿，避免列表后台刷新冲掉用户正在编辑的内容。
	const materialRef = useRef<MaterialItem | null>(material);
	materialRef.current = material;
	const materialId = material?.id ?? null;
	useEffect(() => {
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

	if (!material) return null;

	const selectedTopics = topics
		.filter((item) => item.selected)
		.map((item) => item.title.trim())
		.filter((item) => item.length > 0);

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

		const payload: MaterialCourseCreateRequest = {
			action: "create",
			course: {
				title: cleanTitle,
				goal: cleanGoal,
				...(examDate.trim() ? { examDate: examDate.trim() } : {}),
				minutes: Math.round(parsedMinutes),
				sourceId: material.id,
				topics: selectedTopics,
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
			onClose={() => {
				if (!submitting) onClose();
			}}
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
					onClick={onClose}
					className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
				>
					<XIcon className="size-4" />
				</Button>
			</div>

			<div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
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
							onKeyDown={(event) => {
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
						onClick={onClose}
						className="min-h-11 sm:min-h-9"
					>
						取消
					</Button>
					<Button
						type="button"
						data-testid="course-submit-btn"
						disabled={submitting}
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
