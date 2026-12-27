"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	ArchiveIcon,
	ArchiveRestoreIcon,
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
import { validStudyDate } from "@/src/core";
import type {
	LearningCommand,
	LearningCourse,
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
	isCourseArchived,
	learningSnapshotUrl,
	readApiError,
	readCourseIdFromWindow,
	resolveSelectedCourseId,
	splitCourses,
	summarizeCourse,
	syncCourseIdToUrl,
} from "./course-helpers";
import { ArchiveConfirmPanel, ArchivedCourseList } from "./course-archive";
import { ExamAgenda } from "./exam-agenda";
import {
	CourseCreateForm,
	CourseEditForm,
	CourseImportForm,
	courseEditDraftFrom,
	emptyCourseCreateDraft,
	type CourseCreateDraft,
	type CourseEditDraft,
	type CourseEditExamSuggestion,
} from "./course-forms";
import { CourseTopicList } from "./course-topic-list";
import { CoursePracticeManager } from "./course-practice-manager";
import { courseAtlasHref } from "./course-atlas-model";
import { StudentCourseCoach } from "./course-coach";
import { TeacherCourseCoach } from "./course-coach-teacher";
import { useLearningLiveRefresh, type LearningLiveRefreshController } from "./use-learning-live-refresh";
import { continueBuiltinCourse } from "./continue-calculus";
import {
	BuiltinCoursePicker,
	DEFAULT_BUILTIN_COURSE_PACK,
	getBuiltinCourseOption,
	type BuiltinCoursePack,
} from "./builtin-course-picker";
import { buildMaterialUrl } from "./material-types";

type OpenPanel = "none" | "create" | "import";

type EditExamSuggestion = CourseEditExamSuggestion & { courseId: string };

interface IncomingExamSuggestion {
	courseId: string;
	examDate: string;
}

// 仅解析合法的 id + examDate 到达参数；null 表示地址栏不可信，不再回退读取。
function resolveIncomingExamSuggestion(
	initialCourseId: string | undefined,
	initialExamDate: string | null | undefined,
): IncomingExamSuggestion | null {
	let rawDate: string | null = null;
	if (typeof initialExamDate === "string") {
		rawDate = initialExamDate;
	} else if (initialExamDate === undefined && typeof window !== "undefined") {
		const params = new URLSearchParams(window.location.search);
		const keys = [...new Set(params.keys())];
		if (!keys.every((key) => key === "id" || key === "examDate")) return null;
		if (params.getAll("id").length !== 1 || params.getAll("examDate").length !== 1) return null;
		rawDate = params.get("examDate");
	}
	if (typeof rawDate !== "string" || !validStudyDate(rawDate)) return null;
	let courseId = initialCourseId?.trim() ?? "";
	if (!courseId && typeof window !== "undefined") {
		courseId = new URLSearchParams(window.location.search).get("id")?.trim() ?? "";
	}
	if (!courseId) return null;
	return { courseId, examDate: rawDate };
}

// 建议参数只消费一次：清理地址栏，避免刷新、切课或前进后退时重复触发。
function clearExamDateParamFromUrl(): void {
	if (typeof window === "undefined" || !window.history) return;
	const replace = window.history.replaceState;
	if (typeof replace !== "function") return;
	try {
		const url = new URL(window.location.href);
		if (url.protocol !== "http:" && url.protocol !== "https:") return;
		if (!url.searchParams.has("examDate")) return;
		url.searchParams.delete("examDate");
		const next = `${url.pathname}${url.search}${url.hash}`;
		if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
			replace.call(window.history, null, "", next);
		}
	} catch {
		// 非标准 URL 环境下忽略地址栏同步，不影响建议展示与编辑流程。
	}
}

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
 * - 支持课程包 JSON 导出/导入与免配置载入三门内置离线课程（导数、欧姆定律、二分查找）
 * - 支持 /courses?id=xxx 直达与选中同步
 */
export function CourseWorkspace({
	initialCourseId,
	initialExamDate,
	timeZone: explicitTimeZone,
}: {
	initialCourseId?: string;
	initialExamDate?: string | null;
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
	const [pendingExamSuggestion, setPendingExamSuggestion] = useState<IncomingExamSuggestion | null>(() =>
		resolveIncomingExamSuggestion(initialCourseId, initialExamDate),
	);
	const [editExamSuggestion, setEditExamSuggestion] = useState<EditExamSuggestion | null>(null);
	const initialArrivalToken = pendingExamSuggestion
		? `${pendingExamSuggestion.courseId}\n${pendingExamSuggestion.examDate}`
		: null;
	const handledArrivalRef = useRef<string | null>(initialArrivalToken);

	const [selectedBuiltinPack, setSelectedBuiltinPack] = useState<BuiltinCoursePack>(
		DEFAULT_BUILTIN_COURSE_PACK,
	);
	const [builtinBusy, setBuiltinBusy] = useState(false);
	const [pageError, setPageError] = useState<string | null>(null);
	const [statusMessage, setStatusMessage] = useState<string | null>(null);
	const [focusRestoreNonce, setFocusRestoreNonce] = useState(0);
	const [agendaRefreshKey, setAgendaRefreshKey] = useState(0);

	const [generatingIds, setGeneratingIds] = useState<Set<string>>(() => new Set());
	const [topicErrors, setTopicErrors] = useState<Record<string, string>>({});
	const [highlightedTopicId, setHighlightedTopicId] = useState<string | null>(null);
	const [archiveConfirmingId, setArchiveConfirmingId] = useState<string | null>(null);
	const [archiveBusyId, setArchiveBusyId] = useState<string | null>(null);
	const [archiveErrors, setArchiveErrors] = useState<Record<string, string>>({});

	const createTriggerRef = useRef<HTMLButtonElement>(null);
	const importTriggerRef = useRef<HTMLButtonElement>(null);
	const editTriggerRef = useRef<HTMLButtonElement>(null);
	const archiveTriggerRef = useRef<HTMLButtonElement>(null);
	const archiveConfirmRef = useRef<HTMLButtonElement>(null);
	const archiveFocusReturnRef = useRef(false);
	const pendingFocusCourseIdRef = useRef<string | null>(null);
	const selectedIdRef = useRef<string | null>(selectedId);
	selectedIdRef.current = selectedId;
	const snapshotRequestSeqRef = useRef(0);
	const snapshotAbortRef = useRef<AbortController | null>(null);
	const backgroundAbortRef = useRef<AbortController | null>(null);
	// 前台写操作与显式读取优先：期间延后实时刷新，并让其序号失效，防止迟到后台快照覆盖结果。
	const foregroundInFlightRef = useRef(0);
	const initialLoadInFlightRef = useRef(true);
	const liveRefreshRef = useRef<LearningLiveRefreshController | null>(null);
	const archiveBusyRef = useRef<string | null>(null);
	const builtinBusyRef = useRef(false);
	const builtinAbortRef = useRef<AbortController | null>(null);
	const unmountedRef = useRef(false);

	const beginForegroundActivity = useCallback(() => {
		backgroundAbortRef.current?.abort();
		backgroundAbortRef.current = null;
		foregroundInFlightRef.current += 1;
		snapshotRequestSeqRef.current += 1;
	}, []);

	const endForegroundActivity = useCallback(() => {
		foregroundInFlightRef.current = Math.max(0, foregroundInFlightRef.current - 1);
		if (foregroundInFlightRef.current === 0) {
			liveRefreshRef.current?.notifySettled();
		}
	}, []);

	const fetchSnapshot = useCallback(
		async (preferredId?: string | null) => {
			const requestId = ++snapshotRequestSeqRef.current;
			backgroundAbortRef.current?.abort();
			backgroundAbortRef.current = null;
			snapshotAbortRef.current?.abort();
			const controller = new AbortController();
			snapshotAbortRef.current = controller;
			setLoadError(null);
			try {
				const response = await fetch(learningSnapshotUrl(timeZone, "all"), {
					cache: "no-store",
					signal: controller.signal,
				});
				if (requestId !== snapshotRequestSeqRef.current) return null;
				if (!response.ok) {
					const message = await readApiError(response, "无法载入课程数据");
					if (requestId !== snapshotRequestSeqRef.current) return null;
					setLoadError(message);
					return null;
				}
				const data = (await response.json()) as LearningSnapshot;
				// 慢回包不得覆盖更新的快照与选中态。
				if (requestId !== snapshotRequestSeqRef.current) return null;
				setSnapshot(data);
				const nextId = resolveSelectedCourseId(
					data.courses,
					preferredId ?? readCourseIdFromWindow(),
					selectedIdRef.current,
				);
				selectedIdRef.current = nextId;
				setSelectedId(nextId);
				if (nextId) syncCourseIdToUrl(nextId);
				liveRefreshRef.current?.markSyncedDate();
				return data;
			} catch {
				if (requestId !== snapshotRequestSeqRef.current || controller.signal.aborted) return null;
				setLoadError("网络连接失败，暂时无法载入课程数据。");
				return null;
			} finally {
				if (requestId === snapshotRequestSeqRef.current) {
					setLoading(false);
					snapshotAbortRef.current = null;
				}
			}
		},
		[timeZone],
	);

	/**
	 * 收到 learning-changed / 重连 / 隐藏恢复时的静默刷新：
	 * - 不切换 loading、不报错、不重置创建/导入/编辑草稿或当前打开面板；
	 * - 不改动用户当前选中的课程，只更新快照并保留原焦点与滚动位置；
	 * - 请求期间若出现前台动作、课程上下文已失效或组件卸载，丢弃迟到结果。
	 */
	const refreshSnapshotInBackground = useCallback(async (): Promise<boolean> => {
		backgroundAbortRef.current?.abort();
		const controller = new AbortController();
		backgroundAbortRef.current = controller;
		const requestSeq = snapshotRequestSeqRef.current;
		const isStale = () =>
			unmountedRef.current
			|| controller.signal.aborted
			|| foregroundInFlightRef.current > 0
			|| requestSeq !== snapshotRequestSeqRef.current;
		try {
			const response = await fetch(learningSnapshotUrl(timeZone, "all"), {
				cache: "no-store",
				signal: controller.signal,
			});
			if (isStale() || !response.ok) return false;
			const data = (await response.json()) as LearningSnapshot;
			if (isStale()) return false;
			setSnapshot(data);
			setLoadError(null);
			const preferredId = selectedIdRef.current ?? readCourseIdFromWindow();
			const nextId = resolveSelectedCourseId(data.courses, preferredId, selectedIdRef.current);
			selectedIdRef.current = nextId;
			setSelectedId(nextId);
			if (nextId) syncCourseIdToUrl(nextId);
			liveRefreshRef.current?.markSyncedDate();
			return true;
		} catch {
			// 后台刷新失败时保留当前快照、草稿与打开状态；offline 恢复后由 hook 补刷。
			return false;
		} finally {
			if (backgroundAbortRef.current === controller) backgroundAbortRef.current = null;
		}
	}, [timeZone]);

	const liveRefresh = useLearningLiveRefresh({
		onRefresh: refreshSnapshotInBackground,
		initialLoadInFlightRef,
		isDeferred: () => foregroundInFlightRef.current > 0,
	});
	liveRefreshRef.current = liveRefresh;

	// 题目暂停/恢复成功后的回调只刷新快照与已展开的考前安排，不清空任何课程表单草稿。
	const handleQuestionChanged = useCallback(async () => {
		beginForegroundActivity();
		try {
			const updated = await fetchSnapshot();
			if (updated && !unmountedRef.current) {
				setAgendaRefreshKey((value) => value + 1);
			}
		} finally {
			endForegroundActivity();
		}
	}, [beginForegroundActivity, endForegroundActivity, fetchSnapshot]);

	const retryLoadSnapshot = useCallback(() => {
		beginForegroundActivity();
		setLoading(true);
		void fetchSnapshot().finally(() => endForegroundActivity());
	}, [beginForegroundActivity, endForegroundActivity, fetchSnapshot]);

	useEffect(() => {
		const requested = initialCourseId?.trim() || readCourseIdFromWindow();
		let active = true;
		void (async () => {
			try {
				await fetchSnapshot(requested);
			} finally {
				initialLoadInFlightRef.current = false;
				if (active) liveRefreshRef.current?.notifySettled();
			}
		})();
		return () => {
			active = false;
		};
	}, [fetchSnapshot, initialCourseId]);

	useEffect(() => {
		unmountedRef.current = false;
		return () => {
			unmountedRef.current = true;
			snapshotAbortRef.current?.abort();
			backgroundAbortRef.current?.abort();
			backgroundAbortRef.current = null;
			snapshotRequestSeqRef.current += 1;
			builtinAbortRef.current?.abort();
			builtinAbortRef.current = null;
			builtinBusyRef.current = false;
		};
	}, []);

	// 捕获新到达的合法考试日期建议，并立即从地址栏移除参数只消费一次。
	useEffect(() => {
		const incoming = resolveIncomingExamSuggestion(initialCourseId, initialExamDate);
		if (incoming) {
			const token = `${incoming.courseId}\n${incoming.examDate}`;
			if (handledArrivalRef.current !== token) {
				handledArrivalRef.current = token;
				setPendingExamSuggestion(incoming);
			}
		}
		clearExamDateParamFromUrl();
	}, [initialCourseId, initialExamDate]);

	// 快照到位后仅对目标在学课程核对建议；无效、过期、已归档或找不到时丢弃，绝不套到其他课程。
	useEffect(() => {
		if (!pendingExamSuggestion || !snapshot) return;
		const incoming = pendingExamSuggestion;
		setPendingExamSuggestion(null);
		clearExamDateParamFromUrl();
		// 用户正在编辑时保留原草稿与焦点，不被到达建议覆盖。
		if (editingCourseId !== null) return;
		const target = snapshot.courses.find((course) => course.id === incoming.courseId);
		if (!target || isCourseArchived(target) || selectedIdRef.current !== target.id) return;
		if (incoming.examDate < snapshot.date) return;
		if ((target.examDate ?? "") === incoming.examDate) return;
		setEditingCourseId(target.id);
		setEditDraft({ ...courseEditDraftFrom(target), examDate: incoming.examDate });
		setEditError(null);
		setEditExamSuggestion({
			courseId: target.id,
			suggestedExamDate: incoming.examDate,
			savedExamDate: target.examDate,
		});
	}, [pendingExamSuggestion, snapshot, editingCourseId]);

	// 响应浏览器前进/后退对 ?id= 的切换，并为缺失/失效的 id 回退到在学课程。
	useEffect(() => {
		const onPopState = () => {
			if (!snapshot) return;
			const urlId = readCourseIdFromWindow();
			const resolvedId = resolveSelectedCourseId(snapshot.courses, urlId, null);
			if (!resolvedId) return;
			selectedIdRef.current = resolvedId;
			setSelectedId(resolvedId);
			setEditingCourseId(null);
			setEditDraft(null);
			setEditError(null);
			setEditExamSuggestion(null);
			setPendingExamSuggestion(null);
			setArchiveConfirmingId(null);
			setHighlightedTopicId(null);
			if (resolvedId !== urlId) syncCourseIdToUrl(resolvedId);
			clearExamDateParamFromUrl();
		};
		window.addEventListener("popstate", onPopState);
		return () => window.removeEventListener("popstate", onPopState);
	}, [snapshot]);

	// 归档确认面板打开时聚焦确认按钮；取消或 Esc 关闭后归还触发按钮焦点。
	useEffect(() => {
		if (archiveConfirmingId) {
			archiveConfirmRef.current?.focus();
		} else if (archiveFocusReturnRef.current) {
			archiveFocusReturnRef.current = false;
			archiveTriggerRef.current?.focus();
		}
	}, [archiveConfirmingId]);

	useEffect(() => {
		if (archiveConfirmingId && archiveConfirmingId !== selectedId) {
			setArchiveConfirmingId(null);
		}
	}, [archiveConfirmingId, selectedId]);

	// 归档/恢复或接续已归档内置课后把焦点与视口带到可见课程入口，确保窄屏也能直接看到恢复按钮。
	useEffect(() => {
		const courseId = pendingFocusCourseIdRef.current;
		if (!courseId || archiveBusyId) return;
		const activeItem = document.getElementById(`course-item-${courseId}`);
		if (activeItem) {
			pendingFocusCourseIdRef.current = null;
			activeItem.focus();
			return;
		}
		const detailRestore = document.querySelector<HTMLButtonElement>(
			'[data-testid="course-detail-restore"]',
		);
		if (detailRestore && selectedId === courseId) {
			pendingFocusCourseIdRef.current = null;
			const archivedNotice = document.querySelector<HTMLElement>(
				'[data-testid="course-archived-notice"]',
			);
			(archivedNotice ?? detailRestore).scrollIntoView?.({ block: "nearest", behavior: "auto" });
			detailRestore.focus();
		}
	}, [snapshot, selectedId, archiveBusyId, focusRestoreNonce]);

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
		const changed = selectedIdRef.current !== courseId;
		selectedIdRef.current = courseId;
		setSelectedId(courseId);
		if (changed) syncCourseIdToUrl(courseId, "push");
		setEditingCourseId(null);
		setEditDraft(null);
		setEditError(null);
		setEditExamSuggestion(null);
		setArchiveConfirmingId(null);
		setHighlightedTopicId(null);
	};

	const clearArchiveError = (courseId: string) => {
		setArchiveErrors((prev) => {
			if (!(courseId in prev)) return prev;
			const next = { ...prev };
			delete next[courseId];
			return next;
		});
	};

	const closeArchiveConfirm = () => {
		if (archiveBusyId) return;
		archiveFocusReturnRef.current = true;
		if (archiveConfirmingId) clearArchiveError(archiveConfirmingId);
		setArchiveConfirmingId(null);
	};

	const handleArchiveCourse = async (course: LearningCourse, archived: boolean) => {
		if (archiveBusyRef.current) return;
		archiveBusyRef.current = course.id;
		beginForegroundActivity();
		if (!archived) setArchiveConfirmingId(null);
		setArchiveBusyId(course.id);
		clearArchiveError(course.id);
		setPageError(null);
		setStatusMessage(null);
		try {
			const res = await postCommand(
				{ action: "archive", courseId: course.id, archived },
				archived ? "归档课程失败" : "恢复课程失败",
			);
			if (!res.ok) {
				setArchiveErrors((prev) => ({ ...prev, [course.id]: res.error }));
				return;
			}
			await fetchSnapshot();
			if (archived) {
				if (selectedIdRef.current === course.id) {
					pendingFocusCourseIdRef.current = course.id;
				}
				setArchiveConfirmingId(null);
				setEditingCourseId(null);
				setEditDraft(null);
				setEditError(null);
				setEditExamSuggestion(null);
				setStatusMessage(`已归档课程「${course.title}」。`);
			} else {
				pendingFocusCourseIdRef.current = course.id;
				setStatusMessage(`已恢复课程「${course.title}」，已重新加入学习计划。`);
			}
		} catch {
			setArchiveErrors((prev) => ({
				...prev,
				[course.id]: archived
					? "网络连接失败，课程尚未归档，请重试。"
					: "网络连接失败，课程尚未恢复，请重试。",
			}));
		} finally {
			archiveBusyRef.current = null;
			setArchiveBusyId(null);
			endForegroundActivity();
		}
	};

	const closeTopPanel = (panel: OpenPanel) => {
		setOpenPanel("none");
		if (panel === "create") createTriggerRef.current?.focus();
		if (panel === "import") importTriggerRef.current?.focus();
	};

	const handleCreateCourse = async (course: LearningCourseInput) => {
		beginForegroundActivity();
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
			endForegroundActivity();
		}
	};

	const handleUpdateCourse = async (payload: {
		courseId: string;
		title: string;
		goal: string;
		examDate?: string;
		minutes: number;
	}) => {
		beginForegroundActivity();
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
			setEditExamSuggestion(null);
			await fetchSnapshot();
			setStatusMessage(`已更新课程「${payload.title}」的目标与计划。`);
			editTriggerRef.current?.focus();
		} catch {
			setEditError("网络连接失败，课程修改未保存。刚才填的内容已保留。");
		} finally {
			setEditBusy(false);
			endForegroundActivity();
		}
	};

	const handleImportPack = async (pack: unknown) => {
		beginForegroundActivity();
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
			endForegroundActivity();
		}
	};

	const handleStartBuiltinCourse = async (pack: BuiltinCoursePack) => {
		// 同步防双击锁：三门内置离线课入口统一走 continue-course，避免重复创建或并发连点。
		if (builtinBusyRef.current) return;
		const packMeta = getBuiltinCourseOption(pack);
		builtinBusyRef.current = true;
		beginForegroundActivity();
		setBuiltinBusy(true);
		setPageError(null);
		setStatusMessage(null);
		const controller = new AbortController();
		builtinAbortRef.current = controller;
		try {
			const res = await continueBuiltinCourse(pack, controller.signal);
			if (unmountedRef.current || controller.signal.aborted || builtinAbortRef.current !== controller) {
				return;
			}
			if (!res.ok) {
				if (!res.aborted) setPageError(res.error);
				return;
			}
			const { courseId, courseState } = res;
			setOpenPanel("none");
			setEditingCourseId(null);
			setEditDraft(null);
			setEditError(null);
			setEditExamSuggestion(null);
			setArchiveConfirmingId(null);
			setHighlightedTopicId(null);

			const updated = await fetchSnapshot(courseId);
			if (unmountedRef.current || controller.signal.aborted) return;
			const effectiveCourses = updated?.courses ?? snapshot?.courses ?? [];
			if (!effectiveCourses.some((item) => item.id === courseId)) {
				setPageError(`内置${packMeta.shortTitle}课程已就绪，但刷新课程列表失败，请稍后重试。`);
				return;
			}
			selectedIdRef.current = courseId;
			setSelectedId(courseId);
			syncCourseIdToUrl(courseId);

			const title =
				effectiveCourses.find((item) => item.id === courseId)?.title ?? packMeta.fallbackTitle;

			if (courseState === "created") {
				setStatusMessage(`已新建并打开内置课程「${title}」，免配置即可直接开始练习。`);
			} else if (courseState === "active") {
				setStatusMessage(`内置课程「${title}」已在学，已打开原课程（未重复创建）。`);
			} else {
				// 已归档时绝不自动恢复：选中该归档课并把视口与焦点直接带到「恢复课程」按钮。
				pendingFocusCourseIdRef.current = courseId;
				setFocusRestoreNonce((nonce) => nonce + 1);
				setStatusMessage(
					`内置课程「${title}」当前已归档，未自动恢复；可在下方直接点击「恢复课程」继续学习。`,
				);
			}
		} finally {
			if (builtinAbortRef.current === controller) {
				builtinAbortRef.current = null;
			}
			builtinBusyRef.current = false;
			if (!unmountedRef.current) {
				setBuiltinBusy(false);
			}
			endForegroundActivity();
		}
	};

	const handleGenerateQuestion = async (topicId: string) => {
		const currentCourse = snapshot?.courses.find((course) => course.id === selectedIdRef.current);
		if (currentCourse && isCourseArchived(currentCourse)) return;
		if (generatingIds.has(topicId)) return;
		beginForegroundActivity();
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
			const updated = await fetchSnapshot();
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
			endForegroundActivity();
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
	const { active: activeCourses, archived: archivedCourses } = useMemo(
		() => splitCourses(snapshot?.courses ?? []),
		[snapshot],
	);
	const selectedCourse =
		courses.find((course) => course.id === selectedId) ?? activeCourses[0] ?? archivedCourses[0] ?? null;
	const isSelectedArchived = Boolean(selectedCourse && isCourseArchived(selectedCourse));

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

	// 只包含报告可见字段的稳定签名：快照对象刷新但课程进度未变时，不触发报告重复请求。
	const selectedCoachSignature = useMemo(() => {
		if (!snapshot || !selectedCourse) return "";
		return JSON.stringify([
			selectedCourse.id,
			selectedCourse.title,
			snapshot.topics
				.filter((topic) => topic.courseId === selectedCourse.id)
				.map((topic) => [
					topic.id,
					topic.title,
					topic.stage,
					topic.attempts,
					topic.independentCorrect,
					topic.activeErrors,
				]),
		]);
	}, [snapshot, selectedCourse]);

	const isEditingSelected = Boolean(
		selectedCourse && !isSelectedArchived && editingCourseId === selectedCourse.id && editDraft,
	);
	const isArchiveConfirming = Boolean(
		selectedCourse && !isSelectedArchived && archiveConfirmingId === selectedCourse.id,
	);

	// scope=all 时服务端 stats.openErrors 已涵盖全部可见课程（含已归档），前端原样展示不自行加减。
	const hasHeaderStats = Boolean(snapshot && courses.length > 0 && activeCourses.length > 0);
	const headerSummary = useMemo(() => {
		if (!snapshot) return "正在读取课程…";
		if (courses.length === 0) return "还没有课程";
		if (activeCourses.length === 0) {
			return `在学课程已全部归档（${archivedCourses.length} 门） · 可在已归档课程中恢复`;
		}
		const archivedNote = archivedCourses.length > 0 ? ` · 已归档 ${archivedCourses.length} 门` : "";
		const archivedOpenErrorsNote = archivedCourses.length > 0 ? "（含已归档）" : "";
		return `共 ${activeCourses.length} 门课程${archivedNote} · 今日到期 ${snapshot.stats.due} 个知识点 · 未解决错题 ${snapshot.stats.openErrors} 道${archivedOpenErrorsNote}`;
	}, [activeCourses.length, archivedCourses.length, courses.length, snapshot]);
	const headerSummaryTitle = hasHeaderStats
		? archivedCourses.length > 0
			? "未解决错题含待订正和已订正待复习，并包含已归档课程的未解决错题"
			: "未解决错题含待订正和已订正待复习，稳定掌握后才算解决"
		: undefined;

	return (
		<div className="space-y-6">
			{/* 顶部标题与操作栏：与主内容区共享同一左右对齐线 */}
			<header className="flex flex-col gap-5 border-b border-[var(--border-hairline)] pb-6 lg:flex-row lg:items-end lg:justify-between">
				<div className="min-w-0 max-w-2xl">
					<h1 className="font-ui text-2xl font-semibold text-[var(--text-primary)] text-balance md:text-3xl">
						课程
					</h1>
					<p
						data-testid="course-header-summary"
						title={headerSummaryTitle}
						className="lh-tabular mt-2 text-sm leading-relaxed text-[var(--text-secondary)]"
					>
						{headerSummary}
						{hasHeaderStats && (
							<span className="sr-only">（未解决错题含待订正和已订正待复习）</span>
						)}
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

					{/* 空态时由下方唯一主行动载入内置离线课程，避免同一屏重复两个相同入口 */}
					{courses.length > 0 && (
						<BuiltinCoursePicker
							placement="header"
							selectedPack={selectedBuiltinPack}
							busy={builtinBusy}
							onSelectPack={setSelectedBuiltinPack}
							onStart={(pack) => void handleStartBuiltinCourse(pack)}
						/>
					)}
				</div>
			</header>

			{/* 同权关联学习入口：资料、讲义、地图、记忆；选中课程后地图带入课程 id */}
			<nav aria-label="关联学习工作区" className="flex flex-wrap items-center gap-2">
				{COURSE_RELATED_LINKS.map((item) => (
					<Link
						key={item.key}
						href={item.key === "atlas" ? courseAtlasHref(selectedCourse?.id) : item.href}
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
						onClick={() => void retryLoadSnapshot()}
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
						直接载入内置离线课程（导数、欧姆定律、二分查找，每门 4 个知识点、12 题）；也可以从上方新建课程或导入课程包。
					</p>
					<div className="mt-4 flex flex-wrap items-center gap-3">
						<BuiltinCoursePicker
							placement="empty"
							selectedPack={selectedBuiltinPack}
							busy={builtinBusy}
							onSelectPack={setSelectedBuiltinPack}
							onStart={(pack) => void handleStartBuiltinCourse(pack)}
						/>
					</div>
				</section>
			) : (
				<div className="grid gap-6 lg:grid-cols-[296px_minmax(0,1fr)] lg:items-start">
					{/* 左侧课程目录 */}
					<aside aria-label="课程列表" className="space-y-4 lg:sticky lg:top-6">
						<div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3">
							<div className="flex items-center justify-between px-2 pb-2">
								<h2 className="text-xs font-medium text-[var(--text-muted)]">
									{archivedCourses.length > 0 ? "在学课程" : "全部课程"}
								</h2>
								<span className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
									{activeCourses.length}
								</span>
							</div>

							{activeCourses.length === 0 ? (
								<p
									data-testid="course-active-empty"
									className="px-2 py-3 text-xs leading-relaxed text-[var(--text-secondary)]"
								>
									暂无在学课程。可从下方已归档课程恢复，或新建/导入课程。
								</p>
							) : (
								<ul data-testid="course-list" className="space-y-1">
									{activeCourses.map((course) => {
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
													id={`course-item-${course.id}`}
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
																<span
																	title="含待订正和已订正待复习的错题"
																	className="text-[var(--semantic-stuck)]"
																>
																	· 未解决错题 {summary.openErrorCount}
																	<span className="sr-only">（含待订正和已订正待复习）</span>
																</span>
															)}
														</span>
													)}
												</button>
											</li>
										);
									})}
								</ul>
							)}
						</div>

						<ArchivedCourseList
							courses={archivedCourses}
							selectedId={selectedCourse?.id ?? null}
							timeZone={timeZone}
							busyCourseId={archiveBusyId}
							errors={archiveErrors}
							onSelect={selectCourse}
							onRestore={(course) => handleArchiveCourse(course, false)}
						/>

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
									onClick={() => void retryLoadSnapshot()}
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
											{selectedCourse.goal.trim() ||
												(isSelectedArchived
													? "暂未填写学习目标。"
													: "暂未填写学习目标，点击编辑可补充。")}
										</p>
									</div>

									<div className="flex shrink-0 flex-wrap items-center gap-2">
										{!isSelectedArchived && (
											<>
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
															setEditExamSuggestion(null);
														} else {
															setEditingCourseId(selectedCourse.id);
															setEditDraft(courseEditDraftFrom(selectedCourse));
															setEditError(null);
															setEditExamSuggestion(null);
														}
													}}
													className="min-h-11 sm:min-h-9"
												>
													<PencilIcon aria-hidden="true" className="size-4" />
													<span>编辑计划</span>
												</Button>
											</>
										)}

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

										{!isSelectedArchived && (
											<Button
												ref={archiveTriggerRef}
												type="button"
												variant="outline"
												data-testid="course-archive-toggle"
												aria-expanded={isArchiveConfirming}
												aria-controls={
													isArchiveConfirming ? "course-archive-confirm-panel" : undefined
												}
												disabled={archiveBusyId !== null}
												onClick={() => {
													if (isArchiveConfirming) {
														closeArchiveConfirm();
														return;
													}
													clearArchiveError(selectedCourse.id);
													setArchiveConfirmingId(selectedCourse.id);
												}}
												className="min-h-11 sm:min-h-9"
											>
												<ArchiveIcon aria-hidden="true" className="size-4" />
												<span>归档课程</span>
											</Button>
										)}
									</div>
								</div>

								{isArchiveConfirming && (
									<ArchiveConfirmPanel
										confirmRef={archiveConfirmRef}
										courseTitle={selectedCourse.title}
										busy={archiveBusyId === selectedCourse.id}
										error={archiveErrors[selectedCourse.id] ?? null}
										onConfirm={() => void handleArchiveCourse(selectedCourse, true)}
										onCancel={closeArchiveConfirm}
									/>
								)}

								{isSelectedArchived && (
									<>
										<div
											role="status"
											data-testid="course-archived-notice"
											className="mt-5 flex flex-col gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
										>
											<div className="flex min-w-0 items-start gap-2">
												<ArchiveIcon
													aria-hidden="true"
													className="mt-0.5 size-4 shrink-0 text-[var(--text-muted)]"
												/>
												<div className="min-w-0">
													<p className="font-medium text-[var(--text-primary)]">
														课程已归档
													</p>
													<p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
														学习记录已保留，已从学习计划隐藏；恢复课程后才能继续新练习与模拟考试。
													</p>
												</div>
											</div>
											<Button
												type="button"
												data-testid="course-detail-restore"
												disabled={archiveBusyId !== null}
												onClick={() => void handleArchiveCourse(selectedCourse, false)}
												className="min-h-11 shrink-0 sm:min-h-9"
											>
												{archiveBusyId === selectedCourse.id ? (
													<Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
												) : (
													<ArchiveRestoreIcon aria-hidden="true" className="size-4" />
												)}
												<span>{archiveBusyId === selectedCourse.id ? "恢复中…" : "恢复课程"}</span>
											</Button>
										</div>
										{archiveErrors[selectedCourse.id] && (
											<div
												role="alert"
												data-testid="course-detail-restore-error"
												className="mt-2 flex items-start gap-2 rounded-lg border border-[var(--lh-error)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--lh-error)]"
											>
												<AlertCircleIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
												<span>{archiveErrors[selectedCourse.id]}</span>
											</div>
										)}
									</>
								)}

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

									{/* openErrorCount 统计本课全部未解决错题（含待订正与已订正待复习），区别于知识点行的待订正数。 */}
									<div
										className="space-y-1"
										title="未解决错题含待订正和已订正待复习，稳定掌握后才算解决"
									>
										<dt className="text-xs text-[var(--text-muted)]">待处理</dt>
										<dd
											data-testid="course-detail-pending"
											className="lh-tabular font-mono text-sm font-medium text-[var(--text-primary)]"
										>
											到期 {selectedSummary.dueCount} · 未解决错题 {selectedSummary.openErrorCount}
											<span className="sr-only">（未解决错题含待订正和已订正待复习）</span>
										</dd>
									</div>
								</dl>

								{selectedCourse.examDate && validStudyDate(selectedCourse.examDate) && (
									<div className="mt-4 min-w-0">
										<ExamAgenda
											courseId={selectedCourse.id}
											examDate={selectedCourse.examDate}
											courseMinutes={selectedCourse.minutes}
											minutes={selectedCourse.minutes}
											timeZone={timeZone}
											archived={isSelectedArchived}
											refreshKey={agendaRefreshKey}
											onChangeTarget={() => {
												if (editingCourseId === selectedCourse.id) return;
												setEditingCourseId(selectedCourse.id);
												setEditDraft(courseEditDraftFrom(selectedCourse));
												setEditError(null);
												setEditExamSuggestion(null);
											}}
										/>
									</div>
								)}

								{selectedCourse.sourceId && (
									<div className="mt-4 flex items-center gap-2 border-t border-[var(--border-hairline)] pt-3 text-xs text-[var(--text-secondary)]">
										<FolderOpenIcon aria-hidden="true" className="size-3.5 text-[var(--text-muted)]" />
										<span>此课程关联了本机学习资料，可在</span>
										<Link
											href={buildMaterialUrl({ id: selectedCourse.sourceId })}
											data-testid="course-source-material-link"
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
										examDateSuggestion={
											editExamSuggestion?.courseId === selectedCourse.id
												? editExamSuggestion
												: null
										}
										onSubmit={handleUpdateCourse}
										onCancel={() => {
											setEditingCourseId(null);
											setEditDraft(null);
											setEditError(null);
											setEditExamSuggestion(null);
											editTriggerRef.current?.focus();
										}}
									/>
								)}
							</div>

							{/* 同级组件必须使用互不冲突的独立 key，避免切课协调时漏卸载旧学习报告实例 */}
							<StudentCourseCoach
								key={`coach:${selectedCourse.id}`}
								courseId={selectedCourse.id}
								progressSignature={selectedCoachSignature}
							/>

							<CourseTopicList
								topics={selectedTopics}
								allTopics={snapshot.topics}
								questions={snapshot.questions}
								timeZone={timeZone}
								nowMs={nowMs}
								generatingIds={generatingIds}
								topicErrors={topicErrors}
								highlightedTopicId={highlightedTopicId}
								archived={isSelectedArchived}
								onGenerateQuestion={handleGenerateQuestion}
								onJumpToTopic={handleJumpToTopic}
							/>

							<CoursePracticeManager
								key={`practice:${selectedCourse.id}`}
								topics={selectedTopics}
								questions={snapshot.questions}
								onChanged={handleQuestionChanged}
							/>
						</section>
					)}
				</div>
			)}
		</div>
	);
}
