"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	BookOpenIcon,
	BrainIcon,
	CalendarIcon,
	CheckCircle2Icon,
	ClipboardCheckIcon,
	ClockIcon,
	DownloadIcon,
	FileSearchIcon,
	FolderOpenIcon,
	Loader2Icon,
	NetworkIcon,
	PencilIcon,
	PlusIcon,
	RefreshCwIcon,
	UploadIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type {
	LearningCommand,
	LearningCourseInput,
	LearningResult,
	LearningSnapshot,
	LearningTopic,
} from "@/src/core";
import {
	COURSE_RELATED_LINKS,
	courseExamHref,
	coursePackDownloadUrl,
	detectTimeZone,
	formatExamCountdown,
	learningSnapshotUrl,
	readApiError,
	readCourseIdFromWindow,
	resolveSelectedCourseId,
	summarizeCourse,
	syncCourseIdToUrl,
} from "./course-helpers";
import {
	CourseCreateForm,
	CourseEditForm,
	CourseImportForm,
	courseEditDraftFrom,
	emptyCourseCreateDraft,
	type CourseCreateDraft,
	type CourseEditDraft,
} from "./course-forms";
import { CourseTopicList } from "./course-topic-list";
import { StudentCourseCoach } from "./course-coach";
import { TeacherCourseCoach } from "./course-coach-teacher";

type OpenPanel = "none" | "create" | "import";

function RelatedLinkIcon({ linkKey }: { linkKey: (typeof COURSE_RELATED_LINKS)[number]["key"] }) {
	switch (linkKey) {
		case "materials":
			return <FolderOpenIcon aria-hidden="true" className="size-4 shrink-0 text-[var(--text-muted)]" />;
		case "handbooks":
			return <BookOpenIcon aria-hidden="true" className="size-4 shrink-0 text-[var(--text-muted)]" />;
		case "atlas":
			return <NetworkIcon aria-hidden="true" className="size-4 shrink-0 text-[var(--text-muted)]" />;
		case "memory":
			return <BrainIcon aria-hidden="true" className="size-4 shrink-0 text-[var(--text-muted)]" />;
	}
}

/**
 * 课程学习主工作台：
 * - 读写 /api/huoran/learning（GET 快照，POST LearningCommand）
 * - 支持新建/编辑课程、浏览知识点前置关系与真实掌握证据、按需生成练习题
 * - 支持课程包 JSON 导出/导入与免配置载入内置导数课程
 * - 支持 /courses?id=xxx 直达与选中同步
 */
export function CourseWorkspace({
	initialCourseId,
	timeZone: explicitTimeZone,
}: {
	initialCourseId?: string;
	timeZone?: string;
}) {
	const timeZone = useMemo(() => explicitTimeZone ?? detectTimeZone(), [explicitTimeZone]);

	const [snapshot, setSnapshot] = useState<LearningSnapshot | null>(null);
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [selectedId, setSelectedId] = useState<string | null>(() => {
		const normalized = initialCourseId?.trim();
		return normalized && normalized.length > 0 ? normalized : readCourseIdFromWindow();
	});

	const [openPanel, setOpenPanel] = useState<OpenPanel>("none");
	const [teacherOpen, setTeacherOpen] = useState(false);
	const teacherTriggerRef = useRef<HTMLButtonElement>(null);
	const [createDraft, setCreateDraft] = useState<CourseCreateDraft>(() => emptyCourseCreateDraft());
	const [createBusy, setCreateBusy] = useState(false);
	const [createError, setCreateError] = useState<string | null>(null);

	const [importDraft, setImportDraft] = useState("");
	const [importBusy, setImportBusy] = useState(false);
	const [importError, setImportError] = useState<string | null>(null);

	const [editingCourseId, setEditingCourseId] = useState<string | null>(null);
	const [editDraft, setEditDraft] = useState<CourseEditDraft | null>(null);
	const [editBusy, setEditBusy] = useState(false);
	const [editError, setEditError] = useState<string | null>(null);

	const [calculusBusy, setCalculusBusy] = useState(false);
	const [pageError, setPageError] = useState<string | null>(null);
	const [statusMessage, setStatusMessage] = useState<string | null>(null);

	const [generatingIds, setGeneratingIds] = useState<Set<string>>(() => new Set());
	const [topicErrors, setTopicErrors] = useState<Record<string, string>>({});
	const [highlightedTopicId, setHighlightedTopicId] = useState<string | null>(null);

	const createTriggerRef = useRef<HTMLButtonElement>(null);
	const importTriggerRef = useRef<HTMLButtonElement>(null);
	const editTriggerRef = useRef<HTMLButtonElement>(null);
	const selectedIdRef = useRef<string | null>(selectedId);
	selectedIdRef.current = selectedId;

	const fetchSnapshot = useCallback(
		async (preferredId?: string | null) => {
			setLoadError(null);
			try {
				const response = await fetch(learningSnapshotUrl(timeZone), { cache: "no-store" });
				if (!response.ok) {
					setLoadError(await readApiError(response, "无法载入课程数据"));
					return null;
				}
				const data = (await response.json()) as LearningSnapshot;
				setSnapshot(data);
				const nextId = resolveSelectedCourseId(
					data.courses,
					preferredId ?? readCourseIdFromWindow(),
					selectedIdRef.current,
				);
				setSelectedId(nextId);
				if (nextId) syncCourseIdToUrl(nextId);
				return data;
			} catch {
				setLoadError("网络连接失败，暂时无法载入课程数据。");
				return null;
			} finally {
				setLoading(false);
			}
		},
		[timeZone],
	);

	useEffect(() => {
		const requested = initialCourseId?.trim() || readCourseIdFromWindow();
		void fetchSnapshot(requested);
	}, [fetchSnapshot, initialCourseId]);

	// 响应浏览器前进/后退对 ?id= 的切换。
	useEffect(() => {
		const onPopState = () => {
			const urlId = readCourseIdFromWindow();
			if (!urlId || !snapshot) return;
			if (snapshot.courses.some((course) => course.id === urlId)) {
				setSelectedId(urlId);
				setEditingCourseId(null);
				setEditError(null);
			}
		};
		window.addEventListener("popstate", onPopState);
		return () => window.removeEventListener("popstate", onPopState);
	}, [snapshot]);

	const postCommand = useCallback(async (command: LearningCommand, fallbackError: string) => {
		const response = await fetch("/api/huoran/learning", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(command),
		});
		if (!response.ok) {
			return { ok: false as const, error: await readApiError(response, fallbackError) };
		}
		const result = (await response.json()) as LearningResult;
		return { ok: true as const, result };
	}, []);

	const selectCourse = (courseId: string) => {
		setSelectedId(courseId);
		syncCourseIdToUrl(courseId);
		setEditingCourseId(null);
		setEditDraft(null);
		setEditError(null);
		setHighlightedTopicId(null);
	};

	const closeTopPanel = (panel: OpenPanel) => {
		setOpenPanel("none");
		if (panel === "create") createTriggerRef.current?.focus();
		if (panel === "import") importTriggerRef.current?.focus();
	};

	const handleCreateCourse = async (course: LearningCourseInput) => {
		setCreateBusy(true);
		setCreateError(null);
		setPageError(null);
		setStatusMessage(null);
		try {
			const res = await postCommand({ action: "create", course }, "创建课程失败");
			if (!res.ok) {
				setCreateError(res.error);
				return;
			}
			const createdId = res.result.courseId ?? null;
			setCreateDraft(emptyCourseCreateDraft());
			setOpenPanel("none");
			const updated = await fetchSnapshot(createdId);
			if (createdId) {
				setSelectedId(createdId);
				syncCourseIdToUrl(createdId);
			}
			const createdTitle =
				updated?.courses.find((item) => item.id === createdId)?.title ?? course.title;
			setStatusMessage(`已创建课程「${createdTitle}」并自动选中。`);
		} catch {
			setCreateError("网络连接失败，课程尚未创建。刚才填的内容已保留。");
		} finally {
			setCreateBusy(false);
		}
	};

	const handleUpdateCourse = async (payload: {
		courseId: string;
		title: string;
		goal: string;
		examDate?: string;
		minutes: number;
	}) => {
		setEditBusy(true);
		setEditError(null);
		setPageError(null);
		setStatusMessage(null);
		try {
			const res = await postCommand({ action: "update", ...payload }, "保存课程设置失败");
			if (!res.ok) {
				setEditError(res.error);
				return;
			}
			setEditingCourseId(null);
			setEditDraft(null);
			await fetchSnapshot(payload.courseId);
			setStatusMessage(`已更新课程「${payload.title}」的目标与计划。`);
			editTriggerRef.current?.focus();
		} catch {
			setEditError("网络连接失败，课程修改未保存。刚才填的内容已保留。");
		} finally {
			setEditBusy(false);
		}
	};

	const handleImportPack = async (pack: unknown) => {
		setImportBusy(true);
		setImportError(null);
		setPageError(null);
		setStatusMessage(null);
		try {
			const res = await postCommand({ action: "import", pack }, "导入课程包失败");
			if (!res.ok) {
				setImportError(res.error);
				return;
			}
			const importedId = res.result.courseId ?? null;
			setImportDraft("");
			setOpenPanel("none");
			const updated = await fetchSnapshot(importedId);
			if (importedId) {
				setSelectedId(importedId);
				syncCourseIdToUrl(importedId);
			}
			const title = updated?.courses.find((item) => item.id === importedId)?.title;
			setStatusMessage(title ? `已导入课程「${title}」。` : "已导入课程包。");
		} catch {
			setImportError("网络连接失败，课程包未导入。刚才的 JSON 内容已保留。");
		} finally {
			setImportBusy(false);
		}
	};

	const handleStartCalculus = async () => {
		if (calculusBusy) return;
		setCalculusBusy(true);
		setPageError(null);
		setStatusMessage(null);
		try {
			const res = await postCommand({ action: "import", pack: "calculus" }, "载入内置导数课程失败");
			if (!res.ok) {
				setPageError(res.error);
				return;
			}
			const importedId = res.result.courseId ?? null;
			setOpenPanel("none");
			const updated = await fetchSnapshot(importedId);
			if (importedId) {
				setSelectedId(importedId);
				syncCourseIdToUrl(importedId);
			}
			const title = updated?.courses.find((item) => item.id === importedId)?.title ?? "导数基础";
			setStatusMessage(`已载入内置课程「${title}」，免配置即可直接开始练习。`);
		} catch {
			setPageError("网络连接失败，未能载入内置导数课程。");
		} finally {
			setCalculusBusy(false);
		}
	};

	const handleGenerateQuestion = async (topicId: string) => {
		if (generatingIds.has(topicId)) return;
		setGeneratingIds((prev) => new Set(prev).add(topicId));
		setTopicErrors((prev) => {
			if (!(topicId in prev)) return prev;
			const next = { ...prev };
			delete next[topicId];
			return next;
		});
		setStatusMessage(null);
		try {
			const res = await postCommand({ action: "generate", topicId }, "生成练习题失败");
			if (!res.ok) {
				setTopicErrors((prev) => ({ ...prev, [topicId]: res.error }));
				return;
			}
			const updated = await fetchSnapshot(selectedIdRef.current);
			const topicTitle = updated?.topics.find((item) => item.id === topicId)?.title;
			setStatusMessage(topicTitle ? `已为「${topicTitle}」生成练习题，可直接进入练习。` : "已生成练习题。");
		} catch {
			setTopicErrors((prev) => ({ ...prev, [topicId]: "网络连接失败，练习题未能生成，请重试。" }));
		} finally {
			setGeneratingIds((prev) => {
				const next = new Set(prev);
				next.delete(topicId);
				return next;
			});
		}
	};

	const handleJumpToTopic = (target: LearningTopic) => {
		if (target.courseId !== selectedIdRef.current) {
			selectCourse(target.courseId);
		}
		setHighlightedTopicId(target.id);
		const focusRow = () => {
			const row = document.getElementById(`course-topic-${target.id}`);
			if (row) {
				row.scrollIntoView?.({ behavior: "smooth", block: "center" });
				row.focus?.();
			}
		};
		if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
			window.requestAnimationFrame(focusRow);
		} else {
			focusRow();
		}
	};

	const nowMs = Date.now();
	const courses = snapshot?.courses ?? [];
	const selectedCourse = courses.find((course) => course.id === selectedId) ?? courses[0] ?? null;

	const selectedTopics = useMemo(() => {
		if (!snapshot || !selectedCourse) return [];
		return snapshot.topics.filter((topic) => topic.courseId === selectedCourse.id);
	}, [snapshot, selectedCourse]);

	const selectedSummary = useMemo(() => {
		if (!snapshot || !selectedCourse) return null;
		return summarizeCourse(
			selectedCourse,
			snapshot.topics,
			snapshot.questions,
			snapshot.mistakes,
			snapshot.date,
			nowMs,
		);
	}, [snapshot, selectedCourse, nowMs]);

	const isEditingSelected = Boolean(selectedCourse && editingCourseId === selectedCourse.id && editDraft);

	const headerSummary = useMemo(() => {
		if (!snapshot) return "正在读取课程…";
		if (snapshot.courses.length === 0) return "还没有课程";
		return `共 ${snapshot.courses.length} 门课程 · 今日到期 ${snapshot.stats.due} 个知识点 · 未解决错题 ${snapshot.stats.openErrors} 道`;
	}, [snapshot]);

	return (
		<div className="space-y-6">
			{/* 顶部标题与操作栏：与主内容区共享同一左右对齐线 */}
			<header className="flex flex-col gap-5 border-b border-[var(--border-hairline)] pb-6 lg:flex-row lg:items-end lg:justify-between">
				<div className="min-w-0 max-w-2xl">
					<h1 className="font-ui text-2xl font-semibold text-[var(--text-primary)] text-balance md:text-3xl">
						课程
					</h1>
					<p className="lh-tabular mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
						{headerSummary}
					</p>
				</div>

				<div className="flex flex-wrap items-center gap-2">
					<Button
						ref={createTriggerRef}
						type="button"
						data-testid="course-open-create"
						onClick={() => {
							setCreateError(null);
							setTeacherOpen(false);
							setOpenPanel((current) => (current === "create" ? "none" : "create"));
						}}
						aria-expanded={openPanel === "create"}
						className="min-h-11 sm:min-h-9"
					>
						<PlusIcon aria-hidden="true" className="size-4" />
						<span>新建课程</span>
					</Button>

					<Button
						ref={importTriggerRef}
						type="button"
						variant="outline"
						data-testid="course-open-import"
						onClick={() => {
							setImportError(null);
							setTeacherOpen(false);
							setOpenPanel((current) => (current === "import" ? "none" : "import"));
						}}
						aria-expanded={openPanel === "import"}
						className="min-h-11 sm:min-h-9"
					>
						<UploadIcon aria-hidden="true" className="size-4" />
						<span>导入课程包</span>
					</Button>

					<Button
						ref={teacherTriggerRef}
						type="button"
						variant="outline"
						data-testid="course-coach-teacher-toggle"
						onClick={() => {
							setOpenPanel("none");
							setTeacherOpen((current) => !current);
						}}
						aria-expanded={teacherOpen}
						className="min-h-11 sm:min-h-9"
					>
						<FileSearchIcon aria-hidden="true" className="size-4" />
						<span>批阅报告</span>
					</Button>

					{/* 空态时由下方唯一主行动载入内置课程，避免同一屏重复两个相同入口 */}
					{courses.length > 0 && (
						<Button
							type="button"
							variant="outline"
							data-testid="course-start-calculus-header"
							disabled={calculusBusy}
							onClick={() => void handleStartCalculus()}
							className="min-h-11 sm:min-h-9"
						>
							{calculusBusy ? (
								<Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
							) : (
								<BookOpenIcon aria-hidden="true" className="size-4" />
							)}
							<span>{calculusBusy ? "载入中…" : "内置导数课程"}</span>
						</Button>
					)}
				</div>
			</header>

			{/* 同权关联学习入口：资料、讲义、地图、记忆 */}
			<nav aria-label="关联学习工作区" className="flex flex-wrap items-center gap-2">
				{COURSE_RELATED_LINKS.map((item) => (
					<Link
						key={item.key}
						href={item.href}
						data-testid={`course-link-${item.key}`}
						className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2 text-sm font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] sm:min-h-9"
					>
						<RelatedLinkIcon linkKey={item.key} />
						<span>{item.label}</span>
					</Link>
				))}
			</nav>

			{/* 页面级状态与错误反馈 */}
			{statusMessage && (
				<div
					role="status"
					data-testid="course-status-banner"
					className="flex items-start gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-3 text-sm text-[var(--text-primary)]"
				>
					<CheckCircle2Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-[var(--semantic-mastered)]" />
					<span>{statusMessage}</span>
				</div>
			)}

			{pageError && (
				<div
					role="alert"
					data-testid="course-error-banner"
					className="flex items-start gap-2 rounded-lg border border-[var(--lh-error)] bg-[var(--bg-elevated)] px-4 py-3 text-sm text-[var(--lh-error)]"
				>
					<AlertCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
					<span>{pageError}</span>
				</div>
			)}

			{/* 展开中的创建或导入面板 */}
			{openPanel === "create" && (
				<CourseCreateForm
					draft={createDraft}
					onDraftChange={setCreateDraft}
					busy={createBusy}
					error={createError}
					onSubmit={handleCreateCourse}
					onCancel={() => closeTopPanel("create")}
				/>
			)}

			{openPanel === "import" && (
				<CourseImportForm
					draft={importDraft}
					onDraftChange={setImportDraft}
					busy={importBusy}
					error={importError}
					onSubmit={handleImportPack}
					onCancel={() => closeTopPanel("import")}
				/>
			)}

			{teacherOpen && (
				<TeacherCourseCoach
					onClose={() => {
						setTeacherOpen(false);
						teacherTriggerRef.current?.focus();
					}}
				/>
			)}

			{/* 主体内容：加载态 / 加载失败态 / 空态 / 双栏课程工作台 */}
			{loading && !snapshot ? (
				<div
					role="status"
					aria-live="polite"
					data-testid="course-loading"
					className="grid gap-6 lg:grid-cols-[296px_minmax(0,1fr)]"
				>
					<div className="space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4">
						<p className="text-sm text-[var(--text-secondary)]">正在载入课程…</p>
						<div className="h-14 rounded-lg bg-[var(--bg-canvas)]" />
						<div className="h-14 rounded-lg bg-[var(--bg-canvas)]" />
					</div>
					<div className="space-y-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-6">
						<div className="h-7 w-48 rounded-md bg-[var(--bg-elevated)]" />
						<div className="h-4 w-72 rounded-md bg-[var(--bg-elevated)]" />
						<div className="h-24 rounded-lg bg-[var(--bg-elevated)]" />
					</div>
				</div>
			) : loadError && !snapshot ? (
				<section
					role="alert"
					data-testid="course-load-error"
					className="rounded-xl border border-[var(--lh-error)] bg-[var(--bg-canvas)] p-6"
				>
					<div className="flex items-start gap-2.5 text-[var(--lh-error)]">
						<AlertCircleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
						<div>
							<h2 className="text-base font-semibold">无法载入课程列表</h2>
							<p className="mt-1 text-sm">{loadError}</p>
						</div>
					</div>
					<Button
						type="button"
						variant="outline"
						data-testid="course-retry-load"
						onClick={() => {
							setLoading(true);
							void fetchSnapshot(selectedId);
						}}
						className="mt-4 min-h-11 sm:min-h-9"
					>
						<RefreshCwIcon aria-hidden="true" className="size-4" />
						<span>重新载入</span>
					</Button>
				</section>
			) : courses.length === 0 ? (
				<section
					aria-label="开始第一门课程"
					data-testid="course-empty-state"
					className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 md:p-6"
				>
					<h2 className="font-ui text-xl font-semibold text-[var(--text-primary)]">开始第一门课程</h2>
					<p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)]">
						先载入内置导数课程；也可以从上方新建课程或导入课程包。
					</p>
					<div className="mt-4 flex flex-wrap items-center gap-3">
						<Button
							type="button"
							data-testid="course-empty-start-calculus"
							disabled={calculusBusy}
							onClick={() => void handleStartCalculus()}
							className="min-h-11 sm:min-h-9"
						>
							{calculusBusy ? (
								<Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
							) : (
								<BookOpenIcon aria-hidden="true" className="size-4" />
							)}
							<span>{calculusBusy ? "正在载入…" : "载入内置导数课程"}</span>
						</Button>
					</div>
				</section>
			) : (
				<div className="grid gap-6 lg:grid-cols-[296px_minmax(0,1fr)] lg:items-start">
					{/* 左侧课程目录 */}
					<aside aria-label="课程列表" className="space-y-4 lg:sticky lg:top-6">
						<div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3">
							<div className="flex items-center justify-between px-2 pb-2">
								<h2 className="text-xs font-medium text-[var(--text-muted)]">全部课程</h2>
								<span className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
									{courses.length}
								</span>
							</div>

							<ul data-testid="course-list" className="space-y-1">
								{courses.map((course) => {
									const active = selectedCourse?.id === course.id;
									const summary = snapshot
										? summarizeCourse(
												course,
												snapshot.topics,
												snapshot.questions,
												snapshot.mistakes,
												snapshot.date,
												nowMs,
											)
										: null;
									return (
										<li key={course.id}>
											<button
												type="button"
												data-testid={`course-item-${course.id}`}
												aria-current={active ? "true" : undefined}
												onClick={() => selectCourse(course.id)}
												className={cn(
													"flex min-h-11 w-full cursor-pointer flex-col gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors",
													active
														? "border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-[var(--shadow-card)]"
														: "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
												)}
											>
												<span className="break-words text-sm font-medium leading-snug text-[var(--text-primary)]">
													{course.title}
												</span>
												{summary && (
													<span className="lh-tabular flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-xs text-[var(--text-muted)]">
														<span>
															已掌握 {summary.masteredCount}/{summary.totalTopics}
														</span>
														<span>· {course.minutes} 分钟/天</span>
														{summary.dueCount > 0 && (
															<span className="text-[var(--semantic-stuck)]">
																· 到期 {summary.dueCount}
															</span>
														)}
														{summary.openErrorCount > 0 && (
															<span className="text-[var(--semantic-stuck)]">
																· 错题 {summary.openErrorCount}
															</span>
														)}
													</span>
												)}
											</button>
										</li>
									);
								})}
							</ul>
						</div>

						{loadError && (
							<div
								role="alert"
								className="rounded-lg border border-[var(--lh-error)] bg-[var(--bg-elevated)] p-3 text-xs text-[var(--lh-error)]"
							>
								<p>{loadError}</p>
								<Button
									type="button"
									variant="ghost"
									size="xs"
									onClick={() => void fetchSnapshot(selectedId)}
									className="mt-2 min-h-9 text-[var(--text-primary)]"
								>
									重新同步
								</Button>
							</div>
						)}
					</aside>

					{/* 右侧课程详情与知识点推进 */}
					{selectedCourse && selectedSummary && snapshot && (
						<section aria-label="当前课程详情" data-testid="course-detail" className="min-w-0">
							<div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 shadow-[var(--shadow-card)] md:p-6">
								<div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
									<div className="min-w-0 flex-1">
										<h2
											data-testid="course-detail-title"
											className="break-words font-ui text-xl font-semibold text-[var(--text-primary)] md:text-2xl"
										>
											{selectedCourse.title}
										</h2>
										<p
											data-testid="course-detail-goal"
											className="mt-1.5 break-words text-sm leading-relaxed text-[var(--text-secondary)]"
										>
											{selectedCourse.goal.trim() || "暂未填写学习目标，点击编辑可补充。"}
										</p>
									</div>

									<div className="flex shrink-0 flex-wrap items-center gap-2">
										<Button asChild className="min-h-11 sm:min-h-9">
											<Link
												href={courseExamHref(selectedCourse.id)}
												data-testid="course-exam-link"
											>
												<ClipboardCheckIcon aria-hidden="true" className="size-4" />
												<span>模拟考试</span>
											</Link>
										</Button>

										<Button
											ref={editTriggerRef}
											type="button"
											variant="outline"
											data-testid="course-edit-toggle"
											aria-expanded={isEditingSelected}
											onClick={() => {
												if (isEditingSelected) {
													setEditingCourseId(null);
													setEditDraft(null);
													setEditError(null);
												} else {
													setEditingCourseId(selectedCourse.id);
													setEditDraft(courseEditDraftFrom(selectedCourse));
													setEditError(null);
												}
											}}
											className="min-h-11 sm:min-h-9"
										>
											<PencilIcon aria-hidden="true" className="size-4" />
											<span>编辑计划</span>
										</Button>

										<Button asChild variant="outline" className="min-h-11 sm:min-h-9">
											<a
												href={coursePackDownloadUrl(selectedCourse.id)}
												download={`huoran-course-${selectedCourse.id}.json`}
												data-testid="course-export-pack"
											>
												<DownloadIcon aria-hidden="true" className="size-4" />
												<span>导出 JSON</span>
											</a>
										</Button>
									</div>
								</div>

								{/* 真实进度与计划参数（克制行内事实，不堆砌指标卡） */}
								<dl className="mt-5 grid gap-3 border-t border-[var(--border-hairline)] pt-4 text-sm sm:grid-cols-2 xl:grid-cols-4">
									<div className="space-y-1">
										<dt className="text-xs text-[var(--text-muted)]">掌握进度</dt>
										<dd
											data-testid="course-detail-progress"
											className="lh-tabular font-mono text-sm font-medium text-[var(--text-primary)]"
										>
											{selectedSummary.masteredCount} / {selectedSummary.totalTopics} 个知识点
										</dd>
									</div>

									<div className="space-y-1">
										<dt className="flex items-center gap-1 text-xs text-[var(--text-muted)]">
											<ClockIcon aria-hidden="true" className="size-3.5" />
											<span>每日时长</span>
										</dt>
										<dd
											data-testid="course-detail-minutes"
											className="lh-tabular font-mono text-sm font-medium text-[var(--text-primary)]"
										>
											{selectedCourse.minutes} 分钟 / 天
										</dd>
									</div>

									<div className="space-y-1">
										<dt className="flex items-center gap-1 text-xs text-[var(--text-muted)]">
											<CalendarIcon aria-hidden="true" className="size-3.5" />
											<span>目标日期</span>
										</dt>
										<dd
											data-testid="course-detail-exam-date"
											className="lh-tabular text-sm font-medium text-[var(--text-primary)]"
										>
											{formatExamCountdown(selectedCourse.examDate, snapshot.date)}
										</dd>
									</div>

									<div className="space-y-1">
										<dt className="text-xs text-[var(--text-muted)]">待处理</dt>
										<dd className="lh-tabular font-mono text-sm font-medium text-[var(--text-primary)]">
											到期 {selectedSummary.dueCount} · 错题 {selectedSummary.openErrorCount}
										</dd>
									</div>
								</dl>

								{selectedCourse.sourceId && (
									<div className="mt-4 flex items-center gap-2 border-t border-[var(--border-hairline)] pt-3 text-xs text-[var(--text-secondary)]">
										<FolderOpenIcon aria-hidden="true" className="size-3.5 text-[var(--text-muted)]" />
										<span>此课程关联了本机学习资料，可在</span>
										<Link
											href="/materials"
											className="font-medium text-[var(--accent-primary)] underline-offset-4 hover:underline"
										>
											资料库
										</Link>
										<span>查看原文。</span>
									</div>
								)}

								{isEditingSelected && editDraft && (
									<CourseEditForm
										course={selectedCourse}
										draft={editDraft}
										onDraftChange={setEditDraft}
										busy={editBusy}
										error={editError}
										onSubmit={handleUpdateCourse}
										onCancel={() => {
											setEditingCourseId(null);
											setEditDraft(null);
											setEditError(null);
											editTriggerRef.current?.focus();
										}}
									/>
								)}
							</div>

							<StudentCourseCoach key={selectedCourse.id} courseId={selectedCourse.id} />

							<CourseTopicList
								topics={selectedTopics}
								allTopics={snapshot.topics}
								questions={snapshot.questions}
								timeZone={timeZone}
								nowMs={nowMs}
								generatingIds={generatingIds}
								topicErrors={topicErrors}
								highlightedTopicId={highlightedTopicId}
								onGenerateQuestion={handleGenerateQuestion}
								onJumpToTopic={handleJumpToTopic}
							/>
						</section>
					)}
				</div>
			)}
		</div>
	);
}
