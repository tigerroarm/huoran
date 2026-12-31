"use client";

import Link from "next/link";
import { joinDictation, useDictation } from "@/components/dictation";
import { useLocalVoiceStatus } from "@/components/local-voice-client";
import { useRouter } from "next/navigation";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	type ChangeEvent,
	type ClipboardEvent,
	type DragEvent,
} from "react";
import {
	ArrowRightIcon,
	BookOpenIcon,
	CameraIcon,
	CalendarClockIcon,
	ClipboardCheckIcon,
	FolderOpenIcon,
	ImagePlusIcon,
	Loader2Icon,
	MicIcon,
	MicOffIcon,
	RefreshCwIcon,
	UploadIcon,
	XIcon,
} from "lucide-react";
import { SidebarToggle, useSidebar } from "@/components/sidebar";
import { openCommandPalette } from "@/components/command-palette";
import { HuoranThemeToggle } from "./theme-toggle";
import { SetupDialog } from "@/components/setup-dialog";
import { modelSupportsImage, selectedModelUnavailable, useModelSetup } from "@/components/setup-cta";
import { QuestionCamera } from "./question-camera";
import { SessionStarter } from "@/components/start-session";
import { prettyModel } from "@/components/usage-format";
import { Button } from "@/components/ui/button";
import { userFacingErrorMessage } from "@/components/network-failure";
import {
	HOME_IMAGE_MAX_COUNT,
	readHomeImageFile,
	stashOpeningImages,
	type HomeOpeningImage,
} from "./opening-prompt";
import {
	STUDY_TASK_KIND_LABEL,
	TIME_BUDGET_OPTIONS,
	buildDashboardApiUrl,
	buildLearningApiUrl,
	deriveHomeStats,
	deriveHomeView,
	describeModelEntry,
	detectLocalTimeZone,
	detectSpeechSupport,
	examSimulationHref,
	formatLocalCalendarDate,
	isScopedExamSnapshotValid,
	mapSpeechErrorMessage,
	parseDashboardRefreshPayload,
	parseHomeLearningSnapshot,
	pickStarterSuggestions,
	reviewPlanHref,
	reviewTaskHref,
	reviewTopicHref,
	selectActiveExam,
	snapshotNeedsExamScope,
	SPEECH_LANG,
	type BrowserSpeechRecognition,
	type BrowserSpeechRecognitionCtor,
	type HomeLearningSnapshot,
	type LearningFetchState,
	type SpeechMode,
} from "./home-state";
import { useLearningLiveRefresh, type LearningLiveRefreshController } from "./use-learning-live-refresh";
import { cn } from "@/lib/utils";
import { DEMO_LESSON_TITLE } from "./demo-lesson-data";
import { useFirstLessonOpened } from "./first-lesson-record-panel";
import {
	HOME_MATERIAL_MAX_FILE_BYTES,
	HOME_MATERIAL_ACCEPT_ATTR,
	classifyHomeFiles,
	readUploadedHomeMaterial,
} from "./home-material-import";
import {
	WEEKLY_MASTERY_CRITERIA_TEXT,
	WEEKLY_MASTERY_PANEL_ID,
	WEEKLY_MASTERY_ZERO_HELP_ID,
	WeeklyMasteryExplorer,
	WeeklyMasteryToggle,
	WeeklyMasteryZeroHelpToggle,
} from "./weekly-mastery-explorer";
import { useHomeComposerDraft } from "./home-composer-draft";
import { buildMaterialUrl, SUPPORTED_MATERIAL_LABELS } from "./material-types";
import {
	LEARNING_STAGE_LABEL,
	type HomeDashboardData,
	type RecentCanvasItem,
	type StudyTask,
} from "@/src/core";

type VoiceCapability = "unavailable" | SpeechMode;

type ComposerMode = "ask" | "whiteboard" | "course" | "practice";

const COMPOSER_MODE_OPTIONS = [
	{ value: "ask", label: "问答" },
	{ value: "whiteboard", label: "白板讲题" },
	{ value: "course", label: "系统课" },
	{ value: "practice", label: "刷题" },
] as const satisfies readonly { value: ComposerMode; label: string }[];

const COMPOSER_STARTER_KIND = {
	ask: "teach",
	whiteboard: "teach",
	course: "course",
	practice: "practice",
} as const satisfies Record<ComposerMode, "teach" | "course" | "practice">;

export function HuoranHome({
	initialConfigured,
	dashboard: initialDashboard,
	profileName: initialProfileName,
}: {
	initialConfigured: boolean;
	dashboard: HomeDashboardData;
	profileName?: string;
}) {
	const router = useRouter();
	const { open: sidebarOpen, overlay: sidebarOverlay } = useSidebar();
	const showCompactThemeToggle = !sidebarOpen || sidebarOverlay;
	const { catalog, configured, zeroKeys } = useModelSetup(initialConfigured);
	// 私人版首页首次真实可见挂载即记本浏览器首次打开时间（仅本机 localStorage，无网络请求）。
	useFirstLessonOpened();

	const [dashboard, setDashboard] = useState<HomeDashboardData>(initialDashboard);
	const [profileName, setProfileName] = useState<string | undefined>(initialProfileName);
	const [learning, setLearning] = useState<LearningFetchState>({ status: "loading" });
	const [selectedMinutes, setSelectedMinutes] = useState<number | null>(null);
	const [refreshingMinutes, setRefreshingMinutes] = useState(false);
	const [planRefreshError, setPlanRefreshError] = useState<string | null>(null);
	const [scopeError, setScopeError] = useState<string | null>(null);

	const {
		mode,
		setMode,
		topic,
		setTopic,
		images,
		setImages,
		importedMaterial,
		setImportedMaterial,
		clearDraft,
	} = useHomeComposerDraft();
	const [draggingFiles, setDraggingFiles] = useState(false);
	const [importingMaterialName, setImportingMaterialName] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [draftNotice, setDraftNotice] = useState<string | null>(null);
	const [setupOpen, setSetupOpen] = useState(false);
	const [cameraOpen, setCameraOpen] = useState(false);
	const [readingImages, setReadingImages] = useState(false);
	const readingImagesRef = useRef(false);

	// 语音能力默认不可用，探测到浏览器原生识别后才展示入口：
	// local = 可在本机识别；network = 录音会发往浏览器厂商的在线服务，须先由用户主动同意。
	const [voiceCapability, setVoiceCapability] = useState<VoiceCapability>("unavailable");
	const { status: localVoiceStatus } = useLocalVoiceStatus();
	const localMic = !!localVoiceStatus && localVoiceStatus.mode !== "cloud";
	const localDictation = useDictation({ append: spoken => setTopic(previous => joinDictation(previous, spoken)), destination: "explicit", localOnly: true, disabled: !localMic || busy });

	const [networkVoiceAsk, setNetworkVoiceAsk] = useState(false);
	const [networkVoiceConsented, setNetworkVoiceConsented] = useState(false);
	const [listening, setListening] = useState(false);
	const [micNotice, setMicNotice] = useState<string | null>(null);
	// 示例提问的轮换序号：SSR 与首次客户端渲染固定为 0，挂载后再按日期轮换，避免水合不一致。
	const [suggestionRotation, setSuggestionRotation] = useState(0);

	const starter = useRef(new SessionStarter());
	const fileInputRef = useRef<HTMLInputElement>(null);
	const cameraButtonRef = useRef<HTMLButtonElement>(null);
	const materialInputRef = useRef<HTMLInputElement>(null);
	const composerInputRef = useRef<HTMLTextAreaElement>(null);
	const importingMaterialRef = useRef(false);
	const dragDepthRef = useRef(0);
	const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
	const speechCtorRef = useRef<BrowserSpeechRecognitionCtor | null>(null);
	const speechBaseRef = useRef("");
	const learningAbortRef = useRef<AbortController | null>(null);
	const backgroundAbortRef = useRef<AbortController | null>(null);
	const dashboardAbortRef = useRef<AbortController | null>(null);
	const learningReqSeqRef = useRef(0);
	const dashboardSeqRef = useRef(0);
	const initialLoadInFlightRef = useRef(true);
	const foregroundInFlightRef = useRef(false);
	const busyRef = useRef(false);
	busyRef.current = busy;
	const composingRef = useRef(false);
	const selectedMinutesRef = useRef<number | null>(null);
	// 仅在用户显式点击时间预算按钮后记录，背景刷新必须保留用户手选时长。
	const userSelectedMinutesRef = useRef<number | null>(null);
	const syncedLocalDateRef = useRef<string | null>(null);
	const liveRefreshRef = useRef<LearningLiveRefreshController | null>(null);
	// 模式因实时刷新切换时，记录切换前输入框的光标选区以便无缝还原焦点。
	const pendingFocusRestoreRef = useRef<{ start: number | null; end: number | null } | null>(null);
	const localTimeZoneRef = useRef<string | null>(null);
	// 记录已按课程触发过范围刷新的考试课程，防止接口异常仍返回全量快照时反复请求。
	const examScopeRequestedRef = useRef<string | null>(null);

	// 当服务端 props 更新（如路由刷新）时同步基准数据。
	useEffect(() => {
		setDashboard(initialDashboard);
		setProfileName(initialProfileName);
	}, [initialDashboard, initialProfileName]);

	/** 静默刷新首页看板（7 日活跃与最近对话），迟到响应丢弃，失败保留当前看板。 */
	const refreshDashboardSilently = useCallback((tz: string | null) => {
		if (!tz) return;
		dashboardAbortRef.current?.abort();
		const controller = new AbortController();
		dashboardAbortRef.current = controller;
		const seq = ++dashboardSeqRef.current;
		void fetch(buildDashboardApiUrl(tz), { cache: "no-store", signal: controller.signal })
			.then((res) => (res.ok ? res.json() : null))
			.then((raw: unknown) => {
				if (controller.signal.aborted || seq !== dashboardSeqRef.current) return;
				const parsed = parseDashboardRefreshPayload(raw);
				if (!parsed) return;
				setDashboard(parsed.dashboard);
				if (parsed.profileName !== undefined) setProfileName(parsed.profileName);
			})
			.catch(() => {
				/* 接口尚未启用或网络波动时保留当前 dashboard，不误报。 */
			});
	}, []);

	/** 提交新快照前，若焦点位于主输入框，暂存光标位置以防三态切换导致失焦。 */
	const captureComposerFocus = useCallback(() => {
		const el = composerInputRef.current;
		if (!el || typeof document === "undefined" || document.activeElement !== el) return;
		pendingFocusRestoreRef.current = {
			start: el.selectionStart,
			end: el.selectionEnd,
		};
	}, []);

	// 拉取首页精简学习快照（view=home）：用于首屏加载、手动切时长、考试首屏限定和手动重试。
	// 兼容旧版全量响应但归一化丢弃题库/错题明细；前台请求优先于在途后台刷新，防止迟到覆盖。
	const fetchLearningSnapshot = useCallback(async (
		minutes: number | null,
		preserveExisting: boolean,
		courseId?: string | null,
		isUserBudgetSelection = false,
		isInitialMount = false,
	) => {
		learningAbortRef.current?.abort();
		backgroundAbortRef.current?.abort();
		const controller = new AbortController();
		learningAbortRef.current = controller;
		const seq = ++learningReqSeqRef.current;
		foregroundInFlightRef.current = true;
		if (isInitialMount) initialLoadInFlightRef.current = true;
		const scopedCourseId = courseId?.trim() || null;
		setPlanRefreshError(null);
		if (preserveExisting) {
			setRefreshingMinutes(true);
			if (scopedCourseId) setScopeError(null);
		} else {
			examScopeRequestedRef.current = null;
			setLearning({ status: "loading" });
			setScopeError(null);
		}
		const scopedPreserveMessage = scopedCourseId
			? "暂时无法读取本课程统计，已保留当前内容。"
			: "切换时段失败，已保留当前学习计划。";
		try {
			const tz = localTimeZoneRef.current ?? detectLocalTimeZone();
			localTimeZoneRef.current = tz;
			const res = await fetch(buildLearningApiUrl(tz, minutes, scopedCourseId), {
				cache: "no-store",
				signal: controller.signal,
			});
			if (controller.signal.aborted || seq !== learningReqSeqRef.current) return;
			if (!res.ok) {
				if (preserveExisting) {
					setPlanRefreshError(scopedPreserveMessage);
					if (scopedCourseId) setScopeError(scopedPreserveMessage);
				} else {
					setLearning({ status: "error", message: "暂时无法读取学习计划，请稍后重试。" });
				}
				return;
			}
			const data: unknown = await res.json();
			if (controller.signal.aborted || seq !== learningReqSeqRef.current) return;
			const snapshot = parseHomeLearningSnapshot(data);
			if (!snapshot) {
				if (preserveExisting) {
					setPlanRefreshError(scopedCourseId ? "本课程统计数据格式异常，已保留当前内容。" : "切换时段返回格式异常，已保留当前学习计划。");
					if (scopedCourseId) setScopeError("本课程统计数据格式异常，已保留当前内容。");
				} else {
					setLearning({ status: "error", message: "学习计划数据格式异常，请稍后重试。" });
				}
				return;
			}
			// 按考试课拉取时必须核对返回确实已收窄到目标课程且未混入归档历史，
			// 防止服务端异常仍返回全局/跨课数据时污染统计或卡在永久加载态。
			if (scopedCourseId && !isScopedExamSnapshotValid(snapshot, scopedCourseId)) {
				const message = "本课程统计范围异常，已保留当前内容。";
				if (preserveExisting) {
					setPlanRefreshError(message);
					setScopeError(message);
				} else {
					setLearning({ status: "error", message });
				}
				return;
			}
			captureComposerFocus();
			if (isUserBudgetSelection) {
				userSelectedMinutesRef.current = snapshot.minutes;
			}
			const nextMinutes = userSelectedMinutesRef.current ?? snapshot.minutes;
			selectedMinutesRef.current = nextMinutes;
			syncedLocalDateRef.current = formatLocalCalendarDate();
			liveRefreshRef.current?.markSyncedDate(syncedLocalDateRef.current);
			setLearning({ status: "ready", snapshot });
			setSelectedMinutes(nextMinutes);
			setScopeError(null);
		} catch (err) {
			if (
				controller.signal.aborted
				|| seq !== learningReqSeqRef.current
				|| (err instanceof Error && err.name === "AbortError")
			) {
				return;
			}
			if (preserveExisting) {
				setPlanRefreshError(scopedCourseId ? "网络异常，未能读取本课程统计。" : "网络异常，未能按所选时长刷新学习计划。");
				if (scopedCourseId) setScopeError("网络异常，未能读取本课程统计。");
			} else {
				setLearning({ status: "error", message: "暂时无法读取学习计划，请检查连接后重试。" });
			}
		} finally {
			if (seq === learningReqSeqRef.current) {
				foregroundInFlightRef.current = false;
				initialLoadInFlightRef.current = false;
				if (!controller.signal.aborted) {
					setRefreshingMinutes(false);
				}
				liveRefreshRef.current?.notifySettled();
			}
		}
	}, [captureComposerFocus]);

	/**
	 * 收到 learning-changed / 断线重连 / 跨本地日时的安静后台刷新：
	 * 1. 先请求全局 view=home（不带旧 courseId），避免原考试课程归档或取消考试日期后被旧范围卡住；
	 * 2. 若最新全局快照存在未过期考试且含其他可见课程或隐藏归档历史（hasArchivedHistory），
	 *    在同一刷新流程内立刻按新考试课程重新限定后再原子提交，防止其他/归档课程统计污染考试态或陷入重复限定循环；
	 * 3. 背景失败静默保留当前数据，不切 loading、不报切换时段错误，不丢失用户输入与手选时长。
	 */
	const refreshHomeInBackground = useCallback(async (): Promise<boolean> => {
		const tz = localTimeZoneRef.current ?? detectLocalTimeZone();
		localTimeZoneRef.current = tz;
		backgroundAbortRef.current?.abort();
		const controller = new AbortController();
		backgroundAbortRef.current = controller;
		const seq = ++learningReqSeqRef.current;
		// 仅在用户显式手选过时长时透传 minutes，避免旧默认值压过服务端最新默认排期。
		const requestMinutes = userSelectedMinutesRef.current;

		refreshDashboardSilently(tz);

		const readHomeSnapshot = async (courseId?: string | null): Promise<HomeLearningSnapshot | null> => {
			try {
				const res = await fetch(buildLearningApiUrl(tz, requestMinutes, courseId), {
					cache: "no-store",
					signal: controller.signal,
				});
				if (controller.signal.aborted || seq !== learningReqSeqRef.current || !res.ok) return null;
				const data: unknown = await res.json();
				if (controller.signal.aborted || seq !== learningReqSeqRef.current) return null;
				return parseHomeLearningSnapshot(data);
			} catch {
				return null;
			}
		};

		const globalSnapshot = await readHomeSnapshot(null);
		if (!globalSnapshot || controller.signal.aborted || seq !== learningReqSeqRef.current) {
			return false;
		}

		const nextExam = selectActiveExam(globalSnapshot);
		let finalSnapshot: HomeLearningSnapshot = globalSnapshot;
		if (nextExam && snapshotNeedsExamScope(globalSnapshot, nextExam)) {
			const scopedSnapshot = await readHomeSnapshot(nextExam.course.id);
			if (!scopedSnapshot || controller.signal.aborted || seq !== learningReqSeqRef.current) {
				// 范围限定未成功时保留当前已渲染数据，绝不用未限定全局快照污染考试态统计。
				return false;
			}
			if (!isScopedExamSnapshotValid(scopedSnapshot, nextExam.course.id)) {
				// 防守：服务端异常仍返回含归档历史/多课/跨课快照时拒绝污染当前统计，并记录已尝试范围避免请求循环。
				examScopeRequestedRef.current = nextExam.course.id;
				return false;
			}
			examScopeRequestedRef.current = nextExam.course.id;
			finalSnapshot = scopedSnapshot;
		} else {
			examScopeRequestedRef.current = nextExam ? nextExam.course.id : null;
		}

		captureComposerFocus();
		const nextMinutes = userSelectedMinutesRef.current ?? finalSnapshot.minutes;
		selectedMinutesRef.current = nextMinutes;
		const today = formatLocalCalendarDate();
		syncedLocalDateRef.current = today;
		liveRefreshRef.current?.markSyncedDate(today);
		setSuggestionRotation(Math.floor(Date.now() / (24 * 60 * 60 * 1000)));
		setLearning({ status: "ready", snapshot: finalSnapshot });
		setSelectedMinutes(nextMinutes);
		setPlanRefreshError(null);
		setScopeError(null);
		return true;
	}, [captureComposerFocus, refreshDashboardSilently]);

	const liveRefresh = useLearningLiveRefresh({
		onRefresh: refreshHomeInBackground,
		initialLoadInFlightRef,
		isDeferred: () =>
			foregroundInFlightRef.current
			|| busyRef.current
			|| composingRef.current
			|| importingMaterialRef.current,
		getSyncedLocalDate: () => syncedLocalDateRef.current,
	});
	liveRefreshRef.current = liveRefresh;

	// 客户端挂载后同步本地时区的 learning 快照与可选 dashboard 刷新。
	useEffect(() => {
		const tz = detectLocalTimeZone();
		localTimeZoneRef.current = tz;
		void fetchLearningSnapshot(null, false, null, false, true);
		refreshDashboardSilently(tz);

		return () => {
			learningAbortRef.current?.abort();
			backgroundAbortRef.current?.abort();
			dashboardAbortRef.current?.abort();
		};
	}, [fetchLearningSnapshot, refreshDashboardSilently]);

	// 会话提交结束（例如失败回落）后，立即补刷提交期间延后的事件。
	useEffect(() => {
		if (!busy) {
			liveRefreshRef.current?.notifySettled();
		}
	}, [busy]);

	// 语音能力探测：首页只使用浏览器原生识别，不探测也不暗示任何服务端转写
	// （服务端 Deepgram 听写只在会话页实现，首页没有对应流程，展示入口会是空承诺）。
	useEffect(() => {
		let cancelled = false;
		void detectSpeechSupport().then((support) => {
			if (cancelled || !support) return;
			speechCtorRef.current = support.ctor;
			setVoiceCapability(support.mode);
		});
		return () => {
			cancelled = true;
		};
	}, []);

	// Switching to an offline pack must never leave an old browser
	// network recognition recording while the local mic becomes available.
	useEffect(() => {
		if (localMic && recognitionRef.current) {
			try { recognitionRef.current.abort(); } catch { /* browser ended */ }
			recognitionRef.current = null; setListening(false);
		}
	}, [localMic]);
	// 日期轮换示例提问；仅在客户端挂载后生效（见 suggestionRotation 注释）。
	useEffect(() => {
		setSuggestionRotation(Math.floor(Date.now() / (24 * 60 * 60 * 1000)));
	}, []);

	// 卸载时清理仍在运行的原生语音识别实例。
	useEffect(() => {
		return () => {
			try {
				recognitionRef.current?.abort();
			} catch {
				/* ignore */
			}
			recognitionRef.current = null;
		};
	}, []);

	const strongModel = catalog?.slots.strong?.model;
	const strongModelLabel = useMemo(() => {
		if (!strongModel) return undefined;
		const entry = catalog?.models.find(
			(model) => model.provider === strongModel.provider && model.id === strongModel.id,
		);
		return entry?.name ?? prettyModel(strongModel.id);
	}, [catalog?.models, strongModel]);

	const modelEntry = useMemo(
		() => describeModelEntry(configured, zeroKeys, strongModelLabel),
		[configured, zeroKeys, strongModelLabel],
	);

	const view = useMemo(
		() => deriveHomeView(dashboard, learning),
		[dashboard, learning],
	);

	// 当后台刷新引起首页三态切换（如首次 -> 回访/考试）时，在新输入框挂载后还原焦点与光标选区。
	useLayoutEffect(() => {
		const saved = pendingFocusRestoreRef.current;
		if (!saved) return;
		pendingFocusRestoreRef.current = null;
		const el = composerInputRef.current;
		if (!el || typeof document === "undefined" || document.activeElement === el) return;
		el.focus();
		if (saved.start !== null && saved.end !== null && typeof el.setSelectionRange === "function") {
			try {
				el.setSelectionRange(saved.start, saved.end);
			} catch {
				/* 极简测试 DOM 不支持选区设置时仅恢复焦点。 */
			}
		}
	}, [view.mode, learning]);

	const activeMinutes = selectedMinutes
		?? (learning.status === "ready" ? learning.snapshot.minutes : null);
	const examCourseId = view.mode === "exam" && view.activeExam ? view.activeExam.course.id : null;
	const statsScopePending = learning.status === "ready"
		&& view.activeExam !== null
		&& snapshotNeedsExamScope(learning.snapshot, view.activeExam);

	// 考试态专用：首屏全量快照若含其他可见课程或隐藏归档历史，按当前考试课程重新拉取，统计与任务都不串课。
	useEffect(() => {
		if (learning.status !== "ready") return;
		const activeExam = view.activeExam;
		if (!activeExam) {
			examScopeRequestedRef.current = null;
			return;
		}
		if (!snapshotNeedsExamScope(learning.snapshot, activeExam)) return;
		if (examScopeRequestedRef.current === activeExam.course.id) return;
		examScopeRequestedRef.current = activeExam.course.id;
		// 范围刷新沿用当前有效时间预算，避免返回的课程默认时长覆盖已选值。
		void fetchLearningSnapshot(activeMinutes, true, activeExam.course.id);
	}, [learning, view.activeExam, activeMinutes, fetchLearningSnapshot]);

	const handleSelectMinutes = (minutes: number) => {
		if (minutes === activeMinutes && learning.status === "ready") return;
		void fetchLearningSnapshot(minutes, learning.status === "ready", examCourseId, true);
	};

	const addImageFiles = async (files: readonly File[]) => {
		if (files.length === 0) return;
		if (readingImagesRef.current || busy) {
			setError("正在处理上一次图片，请稍后再添加。");
			return;
		}
		const remaining = HOME_IMAGE_MAX_COUNT - images.length;
		if (remaining <= 0) {
			setError(`最多添加 ${HOME_IMAGE_MAX_COUNT} 张题目图片。`);
			return;
		}
		if (files.length > remaining) {
			setError(`最多添加 ${HOME_IMAGE_MAX_COUNT} 张题目图片，当前还可添加 ${remaining} 张；本次未添加任何图片。`);
			return;
		}
		readingImagesRef.current = true;
		setReadingImages(true);
		setError(null);
		try {
			const accepted = await Promise.all(files.map(readHomeImageFile));
			const valid: HomeOpeningImage[] = [];
			const failedNames: string[] = [];
			accepted.forEach((item, index) => {
				if (item) valid.push(item);
				else failedNames.push(files[index]?.name || `第 ${index + 1} 张图片`);
			});
			if (failedNames.length > 0) {
				setError(`未能添加 ${failedNames.join("、")}：仅支持 4MB 以内的 PNG、JPG、WebP 或 GIF 图片；本次未添加任何图片。`);
				return;
			}
			setImages((prev) => [...prev, ...valid].slice(0, HOME_IMAGE_MAX_COUNT));
		} catch {
			setError("图片读取失败，本次未添加；原有提问和图片仍保留。");
		} finally {
			readingImagesRef.current = false;
			setReadingImages(false);
		}
	};

	const importHomeMaterial = async (file: File) => {
		if (importingMaterialRef.current) {
			setError("正在导入上一份资料，请稍候；本次未导入任何文件。");
			return;
		}
		importingMaterialRef.current = true;
		setError(null);
		setImportedMaterial(null);
		const displayName = file.name || "未命名文件";
		if (file.size > HOME_MATERIAL_MAX_FILE_BYTES) {
			importingMaterialRef.current = false;
			setError(`文件过大，最大 25 MiB：《${displayName}》未导入。`);
			return;
		}
		setImportingMaterialName(displayName);
		try {
			const formData = new FormData();
			formData.append("file", file);
			let response: Response;
			try {
				response = await fetch("/api/huoran/materials", { method: "POST", body: formData });
			} catch {
				const offline = typeof navigator !== "undefined" && navigator.onLine === false;
				setError(
					`未确认《${displayName}》是否已导入：${offline ? "当前处于离线状态" : "网络连接失败"}。`
					+ "请检查连接后先到「我的资料」核对，避免重复导入；当前输入仍保留。",
				);
				return;
			}
			let payload: unknown = null;
			try {
				payload = await response.json();
			} catch {
				/* 非 JSON 响应仍按状态码给出明确反馈。 */
			}
			if (!response.ok) {
				const rawReason = payload && typeof payload === "object" && !Array.isArray(payload)
					? (payload as { error?: unknown }).error
					: undefined;
				const reason = typeof rawReason === "string"
					? rawReason.trim().replace(/[。.!！?？]+$/, "")
					: "";
				setError(
					reason
						? `《${displayName}》未导入：${reason}。`
						: `《${displayName}》未导入（服务器返回 ${response.status}）。`,
				);
				return;
			}
			const imported = readUploadedHomeMaterial(payload, file.name || "未命名资料");
			if (!imported) {
				setError(
					`《${displayName}》的上传结果无效，无法确认是否已导入。`
					+ "请先到「我的资料」核对，避免重复导入；当前输入仍保留。",
				);
				return;
			}
			setError(null);
			setImportedMaterial(imported);
		} finally {
			importingMaterialRef.current = false;
			setImportingMaterialName(null);
			liveRefreshRef.current?.notifySettled();
		}
	};

	const intakeHomeFiles = (files: readonly File[]) => {
		if (files.length === 0) return;
		const { images: imageFiles, materials, unsupported } = classifyHomeFiles(files);
		if (imageFiles.length === files.length) {
			void addImageFiles(files);
			return;
		}
		if (materials.length === files.length && materials.length === 1) {
			void importHomeMaterial(materials[0]!);
			return;
		}
		setImportedMaterial(null);
		if (imageFiles.length > 0 && materials.length > 0) {
			setError("一次只能添加题目图片，或导入一份文档 / 视频，请分开操作；本次未添加或导入任何文件。");
			return;
		}
		if (unsupported.length > 0) {
			const names = unsupported.map((file) => file.name || "未命名文件").join("、");
			setError(
				`暂不支持 ${names}；本次未添加或导入任何文件。`
				+ `支持图片，以及 ${SUPPORTED_MATERIAL_LABELS.join("、")} 资料。`,
			);
			return;
		}
		if (materials.length > 1) {
			setError(
				`一次只能导入一份文档或视频（本次选择了 ${materials.length} 份），未导入任何文件。`
				+ "多份资料可在「我的资料」中批量导入。",
			);
			return;
		}
		setError("无法识别拖入的文件；本次未添加或导入任何文件。");
	};

	const onFileChange = (event: ChangeEvent<HTMLInputElement>) => {
		const files = event.target.files ? Array.from(event.target.files) : [];
		event.target.value = "";
		if (files.length > 0) void addImageFiles(files);
	};

	const onMaterialFileChange = (event: ChangeEvent<HTMLInputElement>) => {
		const files = event.target.files ? Array.from(event.target.files) : [];
		event.target.value = "";
		if (files.length > 0) intakeHomeFiles(files);
	};

	const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
		const files = Array.from(event.clipboardData.files ?? []);
		if (!files.some((file) => file.type.startsWith("image/"))) return;
		event.preventDefault();
		intakeHomeFiles(files);
	};

	const onDragEnter = (event: DragEvent<HTMLDivElement>) => {
		if (!Array.from(event.dataTransfer.types ?? []).includes("Files")) return;
		event.preventDefault();
		dragDepthRef.current += 1;
		setDraggingFiles(true);
	};

	const onDragOver = (event: DragEvent<HTMLDivElement>) => {
		if (!Array.from(event.dataTransfer.types ?? []).includes("Files")) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = "copy";
	};

	const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
		if (!Array.from(event.dataTransfer.types ?? []).includes("Files")) return;
		event.preventDefault();
		dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
		if (dragDepthRef.current === 0) setDraggingFiles(false);
	};

	const onDrop = (event: DragEvent<HTMLDivElement>) => {
		event.preventDefault();
		dragDepthRef.current = 0;
		setDraggingFiles(false);
		const files = Array.from(event.dataTransfer.files ?? []);
		if (files.length === 0) return;
		intakeHomeFiles(files);
	};

	const startRecognition = () => {
		const SpeechCtor = speechCtorRef.current;
		if (!SpeechCtor) {
			setVoiceCapability("unavailable");
			return;
		}
		try {
			const recognition = new SpeechCtor();
			recognition.lang = SPEECH_LANG;
			recognition.continuous = false;
			recognition.interimResults = true;
			// 仅在探测确认可本机识别时要求 processLocally；联网模式不设置，也不会宣称本机。
			if (voiceCapability === "local") recognition.processLocally = true;
			speechBaseRef.current = topic.trimEnd();
			recognition.onresult = (event) => {
				const parts: string[] = [];
				for (let i = 0; i < event.results.length; i += 1) {
					const piece = event.results[i]?.[0]?.transcript?.trim();
					if (piece) parts.push(piece);
				}
				const spoken = parts.join("");
				if (!spoken) return;
				const prefix = speechBaseRef.current;
				setTopic(prefix ? `${prefix} ${spoken}` : spoken);
				setError(null);
			};
			recognition.onerror = (event) => {
				const msg = mapSpeechErrorMessage(event.error);
				if (msg) setMicNotice(msg);
				setListening(false);
			};
			recognition.onend = () => {
				setListening(false);
				recognitionRef.current = null;
			};
			recognitionRef.current = recognition;
			setListening(true);
			recognition.start();
		} catch {
			setListening(false);
			setMicNotice("无法启动语音识别，请直接输入文字。");
		}
	};

	const onMicClick = () => {
		setMicNotice(null);
		if (localMic) { localDictation.toggle(); return; }
		if (voiceCapability === "unavailable") return;

		if (listening && recognitionRef.current) {
			try {
				recognitionRef.current.stop();
			} catch {
				setListening(false);
			}
			return;
		}
		// 联网识别会把录音发到浏览器厂商的在线服务：必须由用户明确同意后才开始录音。
		if (voiceCapability === "network" && !networkVoiceConsented) {
			setNetworkVoiceAsk(true);
			return;
		}
		startRecognition();
	};

	const confirmNetworkVoice = () => {
		setNetworkVoiceAsk(false);
		setNetworkVoiceConsented(true);
		startRecognition();
	};

	const start = async (presetTopic?: string) => {
		if (readingImagesRef.current || localDictation.active || (mode === "whiteboard" && (cameraOpen || listening))) return;
		const text = (presetTopic ?? topic).trim();
		if ((!text && images.length === 0) || busy) return;
		if (presetTopic !== undefined) {
			setTopic(presetTopic);
		}
		// 未配置密钥或主力模型不可用时，完整保留当前草稿与图片，再打开连接窗口。
		if (!configured || zeroKeys) {
			setDraftNotice("已保留输入内容，连接模型后即可直接开始。");
			setSetupOpen(true);
			return;
		}
		const strong = catalog?.slots.strong?.model;
		if (selectedModelUnavailable(catalog, strong ? `${strong.provider}:${strong.id}` : undefined)) {
			setDraftNotice("当前模型不可用，已保留输入内容，请先重新连接或切换模型。");
			setSetupOpen(true);
			return;
		}
		if (mode === "whiteboard" && images.length > 0 && !modelSupportsImage(catalog?.models, strong)) {
			setDraftNotice("白板读图需要支持图片输入的主力模型。原图和提问已保留，请切换模型，或移除题图后只用文字讲题。");
			setSetupOpen(true);
			return;
		}
		setBusy(true);
		setError(null);
		setDraftNotice(null);
		try {
			const title = text || "图片题目讲解";
			// 创建会话契约：问答直接答疑 { title, direct: true }；系统课保持 { title }；刷题带 kind。
			const target = await starter.current.start(
				{
					title,
					...(mode === "ask" || mode === "whiteboard" ? { direct: true as const } : {}),
					...(mode === "whiteboard" ? { whiteboard: true as const } : {}),
					...(mode === "practice" ? { kind: "practice" as const } : {}),
				},
				fetch,
				JSON.stringify(catalog?.slots.strong),
			);
			const match = /^\/chat\/([^/?#]+)/.exec(target);
			// 保留图片交接存储失败守卫，避免打开会话后图片静默丢失。
			if (match?.[1] && images.length > 0 && !stashOpeningImages(match[1], images)) {
				setBusy(false);
				setError("图片没能保存到本次学习中（可能图片过大或存储空间不足）。请移除部分图片后重试，或开始学习后再上传。");
				return;
			}
			// 成功创建会话且图片交接完成后清除同标签页草稿，返回首页不再复活已发送内容。
			clearDraft();
			router.push(target);
		} catch (err) {
			setBusy(false);
			// 网络失败显示重连与核对送达提示；服务端/存储等实际错误原样保留，且不清理草稿。
			setError(userFacingErrorMessage(err, "没能打开这次学习记录。你写的内容还在，再发一次就行。"));
		}
	};

	const hasRecentCanvases = dashboard.recentCanvases.length > 0;

	const knownTitles = useMemo(
		() => [
			...dashboard.recentCanvases.map((canvas) => canvas.title),
			...dashboard.stuckPoints.map((item) => item.title),
			...(learning.status === "ready" ? learning.snapshot.topics.map((t) => t.title) : []),
		],
		[dashboard.recentCanvases, dashboard.stuckPoints, learning],
	);
	const starterSuggestions = useMemo(
		() => pickStarterSuggestions(COMPOSER_STARTER_KIND[mode], suggestionRotation, knownTitles),
		[mode, suggestionRotation, knownTitles],
	);

	// 首次访问只说明数据归属，不渲染空“暂无/尚无”统计占位；云模型会收到发送内容。
	const firstRunSummaryText = "对话与学习记录保存在当前学习空间；使用云模型时，发送的内容会传给模型服务。";

	const voiceLabel = localMic ? "离线听写" : voiceCapability === "network" ? "联网语音输入" : "语音输入";
	const voiceActive = localMic ? localDictation.active : listening;
	const submitLabel = mode === "whiteboard" ? "开始白板讲题" : mode === "practice" ? "开始刷题" : mode === "course" ? "开始学习" : "开始问答";

	// 三种首页状态共用的输入反馈区；联网语音同意提示紧贴输入框，未同意前不会开始录音。
	const composerNotices = (
		<>
			{draftNotice && (
				<p role="status" data-testid="home-draft-notice" className="mt-2 px-1 text-sm text-[var(--text-secondary)]">
					{draftNotice}
				</p>
			)}
			{networkVoiceAsk && (
				<div
					role="group"
					aria-label="联网语音识别确认"
					data-testid="home-voice-consent"
					className="mt-2 flex flex-col gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3 sm:flex-row sm:items-center sm:justify-between"
				>
					<p className="font-ui text-sm text-[var(--text-secondary)]">
						此浏览器的语音识别会把录音发送到浏览器厂商的在线服务，并非离线识别。要继续吗？
					</p>
					<div className="flex shrink-0 items-center gap-2">
						<Button type="button" size="sm" onClick={confirmNetworkVoice} className="min-h-11 sm:min-h-8">
							同意并开始
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={() => setNetworkVoiceAsk(false)}
							className="min-h-11 sm:min-h-8"
						>
							取消
						</Button>
					</div>
				</div>
			)}
			{(micNotice || (localMic && localDictation.error)) && (
				<p role="status" className="mt-2 px-1 text-sm text-[var(--text-secondary)]">
					{localMic ? localDictation.error ?? micNotice : micNotice}
				</p>
			)}
			{importingMaterialName && (
				<p role="status" data-testid="home-material-importing" className="mt-2 px-1 text-sm text-[var(--text-secondary)]">
					正在导入《{importingMaterialName}》，请稍候…
				</p>
			)}
			{importedMaterial && (
				<div
					role="status"
					data-testid="home-material-notice"
					className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-sm text-[var(--text-secondary)]"
				>
					<span className="min-w-0 break-words">
						已导入《{importedMaterial.title}》，未加入当前提问；当前输入仍保留。
					</span>
					<Link
						href={buildMaterialUrl({ id: importedMaterial.id })}
						data-testid="home-material-read-link"
						className="inline-flex min-h-11 shrink-0 items-center rounded-md px-1 font-ui font-medium text-[var(--text-primary)] underline decoration-[var(--accent-primary)] underline-offset-4 outline-none transition-colors duration-150 hover:text-[var(--accent-primary)] focus-visible:ring-2 focus-visible:ring-ring/60 sm:min-h-8"
					>
						阅读
					</Link>
				</div>
			)}
			{error && (
				<p role="alert" className="mt-2 px-1 text-sm text-[var(--semantic-stuck)]">
					{error}
				</p>
			)}
		</>
	);

	const composerBlock = (
		<div
			data-testid="home-composer"
			onDragEnter={onDragEnter}
			onDragOver={onDragOver}
			onDragLeave={onDragLeave}
			onDrop={onDrop}
			className={cn(
				"lh-ask relative transition-colors duration-150",
				draggingFiles && "border-[var(--accent-primary)] bg-[var(--bg-elevated)]",
			)}
		>
			{draggingFiles && (
				<div
					aria-live="polite"
					className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-[var(--bg-elevated)]/95 px-4 text-center text-sm font-medium text-[var(--text-primary)]"
				>
					松开即可添加图片，或导入一份文档 / 视频
				</div>
			)}

			{/* 学习方式切换（问答默认；系统课保留完整课程；Enter 提交、Shift+Enter 换行为通用输入习惯） */}
			<div className="flex min-w-0 items-center gap-3 px-4 pt-3.5 pb-1 sm:px-5">
				<div
					role="radiogroup"
					aria-label="学习方式"
					className="inline-flex max-w-full items-center gap-1 rounded-full bg-[var(--bg-hover)] p-1"
				>
					{COMPOSER_MODE_OPTIONS.map(({ value, label }) => {
						const active = mode === value;
						return (
							<button
								key={value}
								type="button"
								role="radio"
								aria-checked={active}
								onClick={() => { setCameraOpen(false); setMode(value); }}
								className={cn(
									"inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-full px-3 font-ui text-sm font-medium transition-colors duration-150 sm:min-h-8 sm:px-4",
									active
										? "bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs"
										: "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
								)}
							>
								{label}
							</button>
						);
					})}
				</div>
			</div>

			{mode === "whiteboard" && (
				<div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-2 sm:px-5" data-testid="home-whiteboard-entry">
					<p className="min-w-0 flex-1 text-xs leading-relaxed text-[var(--text-secondary)]">添加题图或直接输入问题。发送后逐步讲解，可在板书上圈选追问、复述。</p>
					<Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-8" data-testid="home-whiteboard-camera" ref={cameraButtonRef}
						disabled={cameraOpen || voiceActive || busy || readingImages || images.length >= HOME_IMAGE_MAX_COUNT} onClick={() => setCameraOpen(true)}>
						<CameraIcon className="size-4" />拍题
					</Button>
				</div>
			)}
			{mode === "whiteboard" && cameraOpen && (
				<QuestionCamera onPhoto={file => addImageFiles([file])} onClose={() => { setCameraOpen(false); requestAnimationFrame(() => { if (cameraButtonRef.current?.disabled) composerInputRef.current?.focus(); else cameraButtonRef.current?.focus(); }); }} />
			)}
			{/* 已附加图片预览 */}
			{readingImages && <p className="px-4 pt-2 text-xs text-[var(--text-secondary)] sm:px-5" role="status">正在添加题图，请稍候…</p>}
			{mode === "whiteboard" && images.length > 0 && (
				<p data-testid="home-whiteboard-image-source" className="px-4 pt-2 text-xs text-[var(--text-secondary)] sm:px-5">
					{!catalog || !configured || zeroKeys
						? "题图已保留；需连接支持图片输入的主力模型后才能讲题。"
						: !modelSupportsImage(catalog.models, catalog.slots.strong?.model)
						? "当前主力模型不支持读图，需切换支持图片输入的主力模型。"
						: "题图仅在你点击开始后交给所选主力模型读取；不自动识别或上传。"}
				</p>
			)}
			{images.length > 0 && (
				<div className="flex flex-wrap gap-2 px-4 pt-2.5 sm:px-5" data-testid="home-composer-images">
					{images.map((image, index) => (
						<div
							key={`${image.mimeType}-${index}`}
							className="group relative size-14 overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
						>
							<img
								src={`data:${image.mimeType};base64,${image.data}`}
								alt={`已添加图片 ${index + 1}`}
								className="size-full object-cover"
							/>
							<button
								type="button"
								aria-label={`移除第 ${index + 1} 张图片`}
								onClick={() => setImages((prev) => prev.filter((_, i) => i !== index))}
								className="absolute top-1 right-1 grid size-5 cursor-pointer place-items-center rounded-full bg-[var(--accent-ink)] text-[var(--bg-canvas)] transition-transform hover:scale-105"
							>
								<XIcon className="size-3" />
							</button>
						</div>
					))}
				</div>
			)}

			{/* 主输入框 */}
			<textarea
				ref={composerInputRef}
				value={topic}
				onChange={(event) => {
					setTopic(event.target.value);
					if (error) setError(null);
					if (draftNotice) setDraftNotice(null);
				}}
				onCompositionStart={() => {
					composingRef.current = true;
				}}
				onCompositionEnd={() => {
					composingRef.current = false;
					liveRefreshRef.current?.notifySettled();
				}}
				onPaste={onPaste}
				onKeyDown={(event) => {
					// IME 组词或确认候选时 Enter 属于输入法，不提交，也不能 preventDefault 破坏选词。
					if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
					if (event.key === "Enter" && !event.shiftKey) {
						event.preventDefault();
						void start();
					}
				}}
				rows={3}
				aria-label="输入问题、题目或课件片段"
				data-testid="home-composer-input"
				placeholder={
					mode === "whiteboard"
						? "输入题目，或说明题图中想讲清的部分…"
						: mode === "practice"
						? "输入想练的章节或题型，也可以拖入图片或一份资料…"
						: mode === "course"
							? "输入想系统学习的内容，也可以拖入图片或一份资料…"
							: "输入一道题或概念，也可以直接拖入图片或一份资料…"
				}
				className="w-full resize-none bg-transparent px-4 py-3 font-ui text-base leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] sm:px-5"
			/>

			{/* 输入栏底部工具条：按工具条自身宽度收敛为图标或完整文字，始终保留 44px 触控目标且不挤压主按钮。 */}
			<div className="@container flex flex-nowrap items-center justify-between gap-2 px-3 pb-3 pt-1 sm:px-4">
				<div className="flex min-w-0 flex-1 items-center gap-1">
					<input
						ref={fileInputRef}
						type="file"
						accept="image/png,image/jpeg,image/webp,image/gif"
						multiple
						className="hidden"
						onChange={onFileChange}
					/>
					<input
						ref={materialInputRef}
						type="file"
						accept={HOME_MATERIAL_ACCEPT_ATTR}
						data-testid="home-material-input"
						tabIndex={-1}
						aria-hidden="true"
						className="hidden"
						onChange={onMaterialFileChange}
					/>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={() => fileInputRef.current?.click()}
						aria-label="拖图或拍照上传题目"
						title="拖图或拍照上传题目"
						className="min-h-11 min-w-11 px-2 text-[var(--text-secondary)] sm:min-h-8 sm:min-w-0 sm:px-2.5"
					>
						<ImagePlusIcon className="size-4" />
						<span className="hidden @xl:inline">拖图 / 拍照</span>
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						data-testid="home-material-pick"
						disabled={importingMaterialName !== null}
						onClick={() => materialInputRef.current?.click()}
						aria-label={importingMaterialName ? "正在导入资料" : "导入一份文档或视频"}
						title={importingMaterialName ? "正在导入资料" : "导入一份文档或视频（PDF、PPTX、Word、笔记、字幕或视频）"}
						className="min-h-11 min-w-11 px-2 text-[var(--text-secondary)] sm:min-h-8 sm:min-w-0 sm:px-2.5"
					>
						{importingMaterialName
							? <Loader2Icon className="size-4 animate-spin" />
							: <UploadIcon className="size-4" />}
						<span className="hidden @xl:inline">{importingMaterialName ? "导入中…" : "导入资料"}</span>
					</Button>

					<Button
						asChild
						variant="ghost"
						size="sm"
						className="min-h-11 min-w-11 px-2 text-[var(--text-secondary)] sm:min-h-8 sm:min-w-0 sm:px-2.5"
					>
						<Link href="/materials" data-testid="home-materials-link" aria-label="我的资料" title="我的资料">
							<FolderOpenIcon className="size-4" />
							<span className="hidden @xl:inline">我的资料</span>
						</Link>
					</Button>

					{(localMic || voiceCapability !== "unavailable") && (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={onMicClick}
							aria-label={voiceActive ? "停止语音输入" : voiceLabel}
							aria-pressed={voiceActive}
							disabled={cameraOpen || (localMic && localDictation.phase === "stopping")}
							title={
								voiceActive
									? "停止语音输入"
									: localMic || voiceCapability === "local"
										? `${voiceLabel} · 在本机识别，录音不外发`
										: `${voiceLabel} · 录音会发送到浏览器的在线语音服务`
							}
							data-testid="home-voice-button"
							data-voice-mode={localMic ? "offline-tinyasr" : voiceCapability}
							className={cn(
								"min-h-11 min-w-11 px-2 sm:min-h-8 sm:min-w-0 sm:px-2.5",
								voiceActive
									? "text-[var(--accent-primary)]"
									: "text-[var(--text-secondary)]",
							)}
						>
							{voiceActive ? <MicOffIcon className="size-4" /> : <MicIcon className="size-4" />}
							<span className="hidden @xl:inline">{localMic && localDictation.phase === "stopping" ? "正在识别…" : voiceActive ? "正在听写…" : voiceLabel}</span>
						</Button>
					)}
				</div>

				<Button
					type="button"
					data-testid="home-composer-submit"
					onClick={() => void start()}
					disabled={busy || readingImages || localDictation.active || (mode === "whiteboard" && (cameraOpen || listening)) || (!topic.trim() && images.length === 0)}
					aria-label={submitLabel}
					title={submitLabel}
					className="ml-auto min-h-11 min-w-11 shrink-0 px-2 sm:min-h-9 @xl:px-4"
				>
					{busy ? (
						<Loader2Icon className="size-4 animate-spin" />
					) : (
						<>
							<span className="hidden @xl:inline">{submitLabel}</span>
							<ArrowRightIcon className="size-4" />
						</>
					)}
				</Button>
			</div>
		</div>
	);

	return (
		<div className="min-h-dvh overflow-x-hidden bg-[var(--bg-shell)]">
			{/* 顶部栏：左侧导航与品牌，右侧收敛为唯一的模型配置入口 + 主题切换。
			    品牌不参与收缩，手机用短状态保留空间；完整模型名留在桌面与可访问名称中。 */}
			<header className="border-b border-[var(--border-hairline)] bg-[var(--bg-shell)]">
				<div className="mx-auto flex h-13 w-full max-w-[1160px] items-center justify-between gap-2 px-4 sm:gap-3 md:px-10">
					<div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-3">
						<SidebarToggle />
						<span className="shrink-0 whitespace-nowrap font-ui text-base font-semibold text-[var(--text-primary)]">
							豁然
						</span>
						{profileName && (
							<span className="hidden min-w-0 truncate font-ui text-xs text-[var(--text-muted)] sm:inline">
								· {profileName}
							</span>
						)}
					</div>
					<div className="flex shrink-0 items-center gap-1 sm:gap-2">
						{/* 收敛为全页唯一的模型配置入口；保留 smoke 依赖的 home-model-status span:last-child 与 setup-cta-keys */}
						<div data-testid="home-model-status" className="inline-flex min-w-0 items-center">
							<button
								type="button"
								data-testid={modelEntry.testId}
								onClick={() => setSetupOpen(true)}
								aria-label={modelEntry.ready ? `已连接：${modelEntry.label}` : modelEntry.label}
								title={modelEntry.ready ? `已连接：${modelEntry.label}` : modelEntry.label}
								className="inline-flex min-h-11 min-w-0 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--bg-hover)] px-2 font-ui text-sm text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--border-hairline)] hover:text-[var(--text-primary)] sm:min-h-8 sm:gap-2 sm:px-3"
							>
								<span
									aria-hidden="true"
									className={cn(
										"size-2 shrink-0 rounded-full",
										modelEntry.ready
											? "bg-[var(--semantic-mastered)]"
											: "bg-[var(--semantic-stuck)]",
									)}
								/>
								{modelEntry.ready ? (
									<>
										<span className="lh-tabular truncate font-ui text-sm sm:hidden">已连接</span>
										<span className="lh-tabular hidden max-w-[200px] truncate font-ui text-sm sm:inline">
											{modelEntry.label}
										</span>
									</>
								) : (
									<span className="lh-tabular truncate font-ui text-sm">
										{modelEntry.label}
									</span>
								)}
							</button>
						</div>
						{showCompactThemeToggle && (
							<HuoranThemeToggle
								compact
								className={cn(sidebarOverlay && "[&_button]:size-11", "max-sm:gap-0")}
							/>
						)}
					</div>
				</div>
			</header>

			<main
				data-home-mode={view.mode}
				className="mx-auto w-full max-w-[1060px] px-4 pb-12 pt-8 md:px-10 md:pt-12"
			>
				{/* ════════════════════ 态一：首次访问 ════════════════════ */}
				{view.mode === "first" && (
					<div className="mx-auto max-w-[740px]">
						{/* 页眉与侧栏已有品牌，这里只保留一个任务标题，不再重复品牌与产品说明 */}
						<h1 className="text-center font-ui text-2xl font-semibold text-[var(--text-primary)] text-balance md:text-3xl">
							今天想学点什么？
						</h1>

						<section className="mt-6">
							{composerBlock}
							{composerNotices}

							{/* 免费体验入口：紧跟输入框提高首屏显著性；标题直接使用真实示范课标题，/demo?step=practice 保留为次级入口 */}
							<section
								aria-label="免费体验示范课"
								data-testid="home-demo-strip"
								className="mt-4 flex flex-col gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
							>
								<div className="min-w-0">
									<p className="font-ui text-xs text-[var(--text-muted)]">
										免费体验 · 约 1 分钟 · 无需密钥
									</p>
									<p className="mt-1 font-ui text-sm font-medium text-[var(--text-primary)] text-balance">
										{DEMO_LESSON_TITLE}
									</p>
								</div>
								<div className="flex flex-wrap items-center gap-2">
									<Button asChild size="sm" className="min-h-11 sm:min-h-9">
										<Link href="/demo" data-testid="home-demo-lesson">
											<BookOpenIcon className="size-4" />
											<span>开始示范课</span>
										</Link>
									</Button>
									<Button asChild variant="ghost" size="sm" className="min-h-11 sm:min-h-9">
										<Link href="/demo?step=practice" data-testid="home-demo-practice">
											<ClipboardCheckIcon className="size-4" />
											<span>直接做题</span>
										</Link>
									</Button>
								</div>
							</section>

							{/* 示例提问：按题型与已有主题轮换，SSR 阶段固定为序号 0 */}
							<div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
								{starterSuggestions.map((suggestion) => (
									<button
										key={suggestion}
										type="button"
										data-testid="home-suggestion"
										onClick={() => setTopic(suggestion)}
										className="min-h-11 cursor-pointer truncate rounded-lg border border-[var(--border-hairline)] bg-transparent px-3 py-2 text-left font-ui text-sm text-[var(--text-secondary)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)] sm:min-h-9"
										title={suggestion}
									>
										{suggestion}
									</button>
								))}
							</div>
						</section>

						{/* 稳定保留 smoke 依赖的 home-rhythm-summary（含中文字形用于生产字体探针）。 */}
						<p
							data-testid="home-rhythm-summary"
							className="mt-6 text-center font-ui text-xs text-[var(--text-muted)]"
						>
							{firstRunSummaryText}
						</p>
					</div>
				)}

				{/* ════════════════════ 态二：回访状态 ════════════════════ */}
				{/* 统一 740px 内容列：计划、输入框、到期与统计左右对齐；仅输入框保留浮层阴影。 */}
				{view.mode === "returning" && (
					<div className="mx-auto max-w-[740px] space-y-7">
						<h1 className="sr-only">学习首页</h1>

						<section aria-label="继续学习与今日安排" className="space-y-7">
							{/* 没有最近对话时不渲染空卡片，把首屏让给下一个可执行任务 */}
							{hasRecentCanvases && (
								<RecentSessionsCard recentCanvases={dashboard.recentCanvases} highlightContinue />
							)}
							<PlanCard
								learning={learning}
								tasks={view.priorityTasks}
								activeMinutes={activeMinutes}
								refreshing={refreshingMinutes}
								refreshError={planRefreshError}
								openMistakeCount={view.openMistakeCount}
								onSelectMinutes={handleSelectMinutes}
								onRetry={() => void fetchLearningSnapshot(selectedMinutes, false, examCourseId)}
							/>
						</section>

						<section aria-label="随时提问或刷题">
							<h2 className="pb-3 font-ui text-base font-semibold text-[var(--text-primary)]">
								随时提问
							</h2>
							{composerBlock}
							{composerNotices}
						</section>

						{/* 次要重点区：仅保留未在今日安排中出现的到期/待纠错知识点，不再展示独立卡点卡 */}
						{view.extraDueTopics.length > 0 && (
							<section aria-label="其他到期与易错点">
								<div data-testid="home-due-section" className="flex flex-col">
									<div className="flex items-center justify-between gap-2 pb-3">
										<h2 className="font-ui text-base font-semibold text-[var(--text-primary)]">
											其他到期与易错点
										</h2>
										<Link
											href="/mistakes"
											className="lh-tabular group inline-flex min-h-11 items-center gap-1 font-ui text-xs text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] sm:min-h-8"
										>
											错题本{view.openMistakeCount > 0 ? ` (${view.openMistakeCount})` : ""}
											<ArrowRightIcon className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
										</Link>
									</div>

									<div className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
										{view.extraDueTopics.slice(0, 4).map((item) => (
											<Link
												key={item.id}
												href={reviewTopicHref(item.id, { minutes: activeMinutes })}
												className="-mx-2 flex min-h-11 items-center justify-between gap-3 rounded-lg px-2 py-2.5 transition-colors duration-150 hover:bg-[var(--bg-hover)]"
											>
												<div className="min-w-0 flex-1">
													<div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
														<p className="truncate font-ui text-sm font-medium text-[var(--text-primary)]">{item.title}</p>
														<TaskCourseName learning={learning} topicId={item.id} />
													</div>
													<p className="mt-0.5 truncate font-ui text-xs text-[var(--text-muted)]">
														{LEARNING_STAGE_LABEL[item.stage]}
														{item.activeErrors > 0 ? ` · ${item.activeErrors} 道待纠错` : " · 到期复习"}
													</p>
												</div>
												<ArrowRightIcon className="size-4 shrink-0 text-[var(--text-muted)]" />
											</Link>
										))}
									</div>
								</div>
							</section>
						)}

						{/* 统计与 7 日活跃位于底部，使用真实学习档案字段，不再以全时聊天数冒充学习次数 */}
						<BottomStatsSection
							dashboard={dashboard}
							learning={learning}
							scope="all"
							minutes={activeMinutes}
						/>
					</div>
				)}

				{/* ════════════════════ 态三：考试状态 ════════════════════ */}
				{view.mode === "exam" && view.activeExam && (
					<div className="space-y-7">
						<section
							aria-label="考试倒计时与优先任务"
							data-testid="home-exam-section"
							className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 shadow-[var(--shadow-card)] md:p-6"
						>
							<div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
								<div className="min-w-0 flex-1">
									<div className="flex flex-wrap items-center gap-2 font-ui text-xs text-[var(--text-muted)]">
										<span className="inline-flex items-center gap-1.5 text-[var(--semantic-stuck)]">
											<CalendarClockIcon className="size-3.5" />
											<span className="lh-tabular font-medium" data-testid="home-exam-countdown">
												{view.activeExam.daysLeft === 0
													? "今日考试"
													: `距离考试 ${view.activeExam.daysLeft} 天`}
											</span>
										</span>
										{view.activeExam.course.examDate && (
											<span className="lh-tabular font-mono">
												({view.activeExam.course.examDate})
											</span>
										)}
									</div>

									<h1 className="mt-2 font-ui text-2xl font-semibold text-[var(--text-primary)] text-balance md:text-3xl">
										{view.activeExam.course.title}
									</h1>
									{view.activeExam.course.goal && (
										<p className="mt-1 font-ui text-sm text-[var(--text-secondary)]">
											{view.activeExam.course.goal}
										</p>
									)}

									{/* 真实掌握进度：仅在课程包含知识点时显示百分比，避免除零伪造 */}
									<div className="mt-4 max-w-md" data-testid="home-exam-progress">
										<div className="flex items-baseline justify-between gap-2 font-ui text-xs text-[var(--text-secondary)]">
											<span>
												{view.activeExam.totalTopics > 0
													? `已掌握 ${view.activeExam.masteredTopics} / ${view.activeExam.totalTopics} 个知识点`
													: "尚未添加知识点"}
											</span>
											{view.activeExam.progressPct !== null && (
												<span className="lh-tabular font-mono font-medium text-[var(--text-primary)]">
													{view.activeExam.progressPct}%
												</span>
											)}
										</div>
										{view.activeExam.progressPct !== null && (
											<div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
												<div
													className="h-full rounded-full bg-[var(--semantic-mastered)] transition-[width] duration-300"
													style={{ width: `${view.activeExam.progressPct}%` }}
												/>
											</div>
										)}
									</div>
								</div>

								{/* 考试状态直达动作：模拟 / 完整计划 / 错题 */}
								<div className="flex flex-wrap items-center gap-2">
									<Button asChild size="sm" className="min-h-11 sm:min-h-9">
										<Link
											href={examSimulationHref(view.activeExam.course.id, activeMinutes)}
											data-testid="home-exam-sim-link"
										>
											<span>模拟自测</span>
											<ArrowRightIcon className="size-4" />
										</Link>
									</Button>
									<Button asChild variant="outline" size="sm" className="min-h-11 sm:min-h-9">
										<Link
											href={reviewPlanHref({ courseId: view.activeExam.course.id, minutes: activeMinutes })}
											data-testid="home-exam-courses-link"
										>
											完整计划
										</Link>
									</Button>
									<Button asChild variant="outline" size="sm" className="min-h-11 sm:min-h-9">
										<Link href="/mistakes" data-testid="home-exam-mistakes-link">
											错题本{view.activeExam.openErrors > 0 ? ` (${view.activeExam.openErrors})` : ""}
										</Link>
									</Button>
								</div>
							</div>

							{/* 优先任务 + 时间选择 */}
							<div className="mt-6 border-t border-[var(--border-hairline)] pt-5" data-testid="home-exam-tasks">
								<div className="flex flex-wrap items-center justify-between gap-3">
									<div className="flex items-center gap-2">
										<h2 className="font-ui text-base font-semibold text-[var(--text-primary)]">
											{priorityTasksHeading(view.priorityTasks.length)}
										</h2>
										{refreshingMinutes && (
											<Loader2Icon aria-label="更新计划中" className="size-3.5 animate-spin text-[var(--text-muted)]" />
										)}
									</div>
									<TimeBudgetSelector
										activeMinutes={activeMinutes}
										disabled={refreshingMinutes}
										onSelect={handleSelectMinutes}
									/>
								</div>
								{planRefreshError && (
									<p role="alert" data-testid="home-plan-refresh-error" className="mt-2 font-ui text-xs text-[var(--semantic-stuck)]">
										{planRefreshError}
									</p>
								)}

								<div className="mt-3">
									{view.priorityTasks.length > 0 ? (
										<ol className="divide-y divide-[var(--border-hairline)]">
											{view.priorityTasks.slice(0, 3).map((task, idx) => (
												<li key={`${task.topicId}-${task.kind}-${idx}`}>
													<Link
														href={reviewTaskHref(task, activeMinutes, examCourseId)}
														className="-mx-2 flex min-h-11 items-center justify-between gap-3 rounded-lg px-2 py-2.5 transition-colors duration-150 hover:bg-[var(--bg-hover)]"
													>
														<div className="flex min-w-0 flex-1 items-start gap-3">
															<span
																aria-hidden="true"
																className="lh-tabular mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border border-[var(--border-hairline)] font-mono text-xs text-[var(--text-muted)]"
															>
																{idx + 1}
															</span>
															<div className="min-w-0 flex-1">
																<div className="flex flex-wrap items-center gap-2">
																	<span className="truncate font-ui text-sm font-medium text-[var(--text-primary)]">
																		{task.title}
																	</span>
																	<span className="rounded-sm bg-[var(--bg-hover)] px-1.5 py-0.5 font-ui text-xs text-[var(--text-secondary)]">
																		{STUDY_TASK_KIND_LABEL[task.kind]}
																	</span>
																</div>
																{task.reason && (
																	<p className="mt-0.5 truncate font-ui text-xs text-[var(--text-muted)]">
																		{task.reason}
																	</p>
																)}
															</div>
														</div>
														<span className="lh-tabular shrink-0 font-mono text-xs text-[var(--text-muted)]">
															{task.minutes} 分钟
														</span>
													</Link>
												</li>
											))}
										</ol>
									) : (
										<p className="font-ui text-sm text-[var(--text-secondary)]">
											当前时段暂无排期任务，可直接开始模拟自测或查看完整计划。
										</p>
									)}
								</div>
							</div>
						</section>

						{/* 备考随时提问 / 拍题区 */}
						<section aria-label="随时提问或刷题" className="mx-auto max-w-[740px]">
							{composerBlock}
							{composerNotices}
						</section>

						{/* 有真实历史时只展示最近对话；倒计时与任务已限定本课程 */}
						{dashboard.recentCanvases.length > 0 && (
							<section aria-label="最近对话" className="mx-auto max-w-[740px]">
								<RecentSessionsCard recentCanvases={dashboard.recentCanvases} />
							</section>
						)}

						{/* 统计仅取本课程快照；未完成范围切换前不展示全局数字 */}
						<BottomStatsSection
							dashboard={dashboard}
							learning={learning}
							scope="exam"
							minutes={activeMinutes}
							scopePending={statsScopePending}
							scopeError={scopeError}
						/>
					</div>
				)}
			</main>

			<SetupDialog
				open={setupOpen}
				onClose={() => setSetupOpen(false)}
				onDone={() => {
					setSetupOpen(false);
					if (topic.trim() || images.length > 0) {
						setDraftNotice("模型已连接，点击开始即可发送你刚才输入的内容。");
					}
				}}
			/>
		</div>
	);
}

/** 考试态优先任务标题随实际任务数变化，不再固定写「三项」。 */
function priorityTasksHeading(count: number): string {
	if (count <= 0) return "优先任务";
	if (count === 1) return "一项优先任务";
	if (count === 2) return "两项优先任务";
	if (count === 3) return "三项优先任务";
	return `${count} 项优先任务`;
}

function TimeBudgetSelector({
	activeMinutes,
	disabled,
	onSelect,
}: {
	activeMinutes: number | null;
	disabled: boolean;
	onSelect: (minutes: number) => void;
}) {
	const options =
		activeMinutes !== null
		&& activeMinutes > 0
		&& !(TIME_BUDGET_OPTIONS as readonly number[]).includes(activeMinutes)
			? [...TIME_BUDGET_OPTIONS, activeMinutes].sort((a, b) => a - b)
			: TIME_BUDGET_OPTIONS;
	return (
		<div
			role="radiogroup"
			aria-label="可用学习时间"
			data-testid="home-time-selector"
			className="inline-flex flex-wrap items-center gap-1"
		>
			{options.map((mins) => {
				const selected = activeMinutes === mins;
				return (
					<button
						key={mins}
						type="button"
						role="radio"
						aria-checked={selected}
						disabled={disabled}
						onClick={() => onSelect(mins)}
						className={cn(
							"lh-tabular inline-flex min-h-11 cursor-pointer items-center rounded-md border px-2.5 font-ui text-xs transition-colors duration-150 disabled:opacity-60 sm:min-h-7",
							selected
								? "border-[var(--border-strong)] bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)]"
								: "border-[var(--border-hairline)] bg-transparent text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]",
						)}
					>
						{mins} 分钟
					</button>
				);
			})}
		</div>
	);
}

/** 回访首屏主卡：首个可执行任务 + 明确的开始按钮与估时，可用时间选择与错题本入口放在其后。 */
function PlanCard({
	learning,
	tasks,
	activeMinutes,
	refreshing,
	refreshError,
	openMistakeCount,
	onSelectMinutes,
	onRetry,
}: {
	learning: LearningFetchState;
	tasks: readonly StudyTask[];
	activeMinutes: number | null;
	refreshing: boolean;
	refreshError: string | null;
	openMistakeCount: number;
	onSelectMinutes: (minutes: number) => void;
	onRetry: () => void;
}) {
	return (
		<div data-testid="home-plan-section" className="flex flex-col">
			<div className="flex flex-wrap items-center justify-between gap-2 pb-3">
				<div className="flex items-center gap-2">
					<h2 className="font-ui text-base font-semibold text-[var(--text-primary)]">今日安排</h2>
					{refreshing && (
						<Loader2Icon aria-label="更新计划中" className="size-3.5 animate-spin text-[var(--text-muted)]" />
					)}
				</div>
				<Link
					href={reviewPlanHref({ minutes: activeMinutes })}
					data-testid="home-plan-full-link"
					className="group inline-flex min-h-11 items-center gap-1 font-ui text-xs text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] sm:min-h-8"
				>
					完整计划
					<ArrowRightIcon className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
				</Link>
			</div>

			<div className="flex-1 border-t border-[var(--border-hairline)] pt-4">
				<PlanTaskList learning={learning} tasks={tasks} minutes={activeMinutes} onRetry={onRetry} />
			</div>

			{refreshError && (
				<p role="alert" data-testid="home-plan-refresh-error" className="mt-3 font-ui text-xs text-[var(--semantic-stuck)]">
					{refreshError}
				</p>
			)}

			{/* 时间选择：按实际分钟数向后端重新请求排期；错题本入口仅在确有未解错题时出现，不额外占卡片 */}
			<div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-[var(--border-hairline)] pt-3">
				<div className="flex flex-wrap items-center gap-2">
					<span className="font-ui text-xs text-[var(--text-muted)]">可用时间</span>
					<TimeBudgetSelector
						activeMinutes={activeMinutes}
						disabled={refreshing}
						onSelect={onSelectMinutes}
					/>
				</div>
				{openMistakeCount > 0 && (
					<Link
						href="/mistakes"
						className="lh-tabular group inline-flex min-h-11 items-center gap-1 font-ui text-xs text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] sm:min-h-8"
					>
						错题本 ({openMistakeCount})
						<ArrowRightIcon className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
					</Link>
				)}
			</div>
		</div>
	);
}

/** 跨课程计划中的同名知识点只靠标题无法区分，单门课程不重复标注。 */
function TaskCourseName({ learning, topicId }: { learning: LearningFetchState; topicId: string }) {
	if (learning.status !== "ready" || learning.snapshot.courses.length < 2) return null;
	const { topics, courses } = learning.snapshot;
	const courseId = topics.find(topic => topic.id === topicId)?.courseId;
	const title = courses.find(course => course.id === courseId)?.title;
	return title ? <span title={title} className="min-w-0 truncate font-ui text-xs text-[var(--text-muted)]">{title}</span> : null;
}

function PlanTaskList({
	learning,
	tasks,
	minutes,
	onRetry,
}: {
	learning: LearningFetchState;
	tasks: readonly StudyTask[];
	minutes: number | null;
	onRetry: () => void;
}) {
	// 后端数据未到或出错时绝不误报为“无任务”。
	if (learning.status === "loading") {
		return (
			<p data-testid="home-plan-loading" className="font-ui text-sm text-[var(--text-muted)]">
				正在读取今日学习计划…
			</p>
		);
	}
	if (learning.status === "error") {
		return (
			<div data-testid="home-plan-error" className="flex flex-wrap items-center justify-between gap-2">
				<p className="font-ui text-sm text-[var(--text-secondary)]">{learning.message}</p>
				<Button type="button" variant="outline" size="sm" onClick={onRetry} className="min-h-11 sm:min-h-8">
					<RefreshCwIcon className="size-3.5" />
					<span>重试</span>
				</Button>
			</div>
		);
	}
	const [next, ...rest] = tasks;
	if (!next) {
		const hasCourses = learning.snapshot.courses.length > 0;
		return (
			<div data-testid="home-plan-empty" className="flex flex-wrap items-center justify-between gap-2">
				<p className="font-ui text-sm text-[var(--text-secondary)]">
					{hasCourses ? "当前时段暂无待安排任务。" : "尚未建立课程与学习计划。"}
				</p>
				<Button asChild variant="outline" size="sm" className="min-h-11 sm:min-h-8">
					<Link href="/courses">{hasCourses ? "查看课程" : "创建学习计划"}</Link>
				</Button>
			</div>
		);
	}
	return (
		<div data-testid="home-plan-list">
			{/* 首个任务：标题、原因、估时与唯一主按钮；其余任务只作为后续列表，同一知识点不重复 */}
			<div data-testid="home-plan-next" className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
				<div className="min-w-0 flex-1">
					<div className="flex min-w-0 flex-wrap items-baseline gap-x-2 font-ui text-xs text-[var(--text-muted)]">
						<span>下一项 · {STUDY_TASK_KIND_LABEL[next.kind]}</span>
						<TaskCourseName learning={learning} topicId={next.topicId} />
					</div>
					<p className="mt-1 font-ui text-xl font-semibold break-words text-[var(--text-primary)] text-balance">
						{next.title}
					</p>
					{next.reason && (
						<p className="mt-1 font-ui text-sm text-[var(--text-secondary)]">{next.reason}</p>
					)}
				</div>
				<Button asChild className="min-h-11 shrink-0 sm:min-h-9">
					<Link href={reviewTaskHref(next, minutes)} data-testid="home-plan-start">
						<span className="lh-tabular">开始 · {next.minutes} 分钟</span>
						<ArrowRightIcon className="size-4" />
					</Link>
				</Button>
			</div>

			{rest.length > 0 && (
				<div className="mt-4 divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
					{rest.map((task, idx) => (
						<Link
							key={`${task.topicId}-${task.kind}-${idx}`}
							href={reviewTaskHref(task, minutes)}
							className="-mx-2 flex min-h-11 items-center justify-between gap-3 rounded-lg px-2 py-2.5 transition-colors duration-150 hover:bg-[var(--bg-hover)]"
						>
							<div className="min-w-0 flex-1">
								<div className="flex flex-wrap items-center gap-2">
									<span className="truncate font-ui text-sm font-medium text-[var(--text-primary)]">
										{task.title}
									</span>
									<span className="rounded-sm bg-[var(--bg-hover)] px-1.5 py-0.5 font-ui text-xs text-[var(--text-secondary)]">
										{STUDY_TASK_KIND_LABEL[task.kind]}
									</span>
									<TaskCourseName learning={learning} topicId={task.topicId} />
								</div>
								{task.reason && (
									<p className="mt-0.5 truncate font-ui text-xs text-[var(--text-muted)]">
										{task.reason}
									</p>
								)}
							</div>
							<span className="lh-tabular shrink-0 font-mono text-xs text-[var(--text-muted)]">
								{task.minutes} 分钟
							</span>
						</Link>
					))}
				</div>
			)}
		</div>
	);
}

function RecentSessionsCard({
	recentCanvases,
	highlightContinue = false,
}: {
	recentCanvases: readonly RecentCanvasItem[];
	highlightContinue?: boolean;
}) {
	return (
		<div data-testid="home-continue-section" className="flex flex-col">
			<div className="flex items-center justify-between gap-2 pb-3">
				<h2 className="font-ui text-base font-semibold text-[var(--text-primary)]">
					{highlightContinue ? "继续学习" : "最近对话"}
				</h2>
				<button
					type="button"
					onClick={openCommandPalette}
					className="group inline-flex min-h-11 cursor-pointer items-center gap-1 font-ui text-xs text-[var(--text-muted)] transition-colors duration-150 hover:text-[var(--text-primary)] sm:min-h-8"
				>
					查看全部
					<ArrowRightIcon className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
				</button>
			</div>

			<div className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
				{recentCanvases.map((canvas, idx) => (
					<Link
						key={canvas.id}
						href={`/chat/${canvas.id}`}
						className="group -mx-2 flex min-h-11 items-center justify-between gap-3 rounded-lg px-2 py-2.5 transition-colors duration-150 hover:bg-[var(--bg-hover)]"
					>
						<div className="min-w-0 flex-1">
							<div className="flex items-center gap-2">
								<h3 className="truncate font-ui text-sm font-medium text-[var(--text-primary)]">
									{canvas.title}
								</h3>
								{highlightContinue && idx === 0 && (
									<span className="shrink-0 rounded-sm bg-[var(--bg-hover)] px-1.5 py-0.5 font-ui text-xs text-[var(--text-secondary)]">
										继续
									</span>
								)}
							</div>
							<p suppressHydrationWarning className="lh-tabular mt-1 truncate font-mono text-xs text-[var(--text-muted)]">
								{canvas.kind === "practice" ? "刷题" : "讲解"} · {formatRelative(canvas.updatedAt)} · {canvas.messageCount} 条记录
							</p>
						</div>
						<CanvasMotif canvas={canvas} />
					</Link>
				))}
			</div>
		</div>
	);
}

function BottomStatsSection({
	dashboard,
	learning,
	scope,
	minutes = null,
	scopePending = false,
	scopeError = null,
}: {
	dashboard: HomeDashboardData;
	learning: LearningFetchState;
	scope: "all" | "exam";
	minutes?: number | null;
	scopePending?: boolean;
	scopeError?: string | null;
}) {
	// 考试态范围刷新完成前不展示全局数字，避免其他课程统计冒泡进来。
	const stats = scope === "exam" && (scopePending || scopeError)
		? null
		: deriveHomeStats(dashboard, learning);
	const activeDays = dashboard.counts.activeDaysCount;
	const loading = learning.status === "loading" || (scope === "exam" && scopePending && !scopeError);
	const error = learning.status === "error" || (scope === "exam" && Boolean(scopeError));
	const errorText = scope === "exam" && scopeError ? scopeError : "暂时无法读取学习统计。";

	// 考试态核对明细必须携带当前唯一考试课程；普通态绝不传 courseId。
	const hasMasteryCount = stats !== null && stats.masteredWeek > 0;
	const activeExamCourse = scope === "exam" && hasMasteryCount && learning.status === "ready"
		? selectActiveExam(learning.snapshot)?.course ?? null
		: null;
	const masteryCourseId = scope === "exam" ? activeExamCourse?.id ?? null : null;
	const masteryCourseTitle = scope === "exam" ? activeExamCourse?.title ?? null : null;
	const showMasteryExplorer = hasMasteryCount && (scope !== "exam" || masteryCourseId !== null);
	const showZeroMasteryHelp = stats !== null && stats.masteredWeek === 0;
	const [masteryOpen, setMasteryOpen] = useState(false);
	const [zeroHelpOpen, setZeroHelpOpen] = useState(false);

	useEffect(() => {
		if (!showMasteryExplorer) setMasteryOpen(false);
	}, [showMasteryExplorer]);

	useEffect(() => {
		setZeroHelpOpen(false);
	}, [scope, showZeroMasteryHelp]);

	const metrics = [
		{
			key: "corrected",
			label: "今天独立订正",
			value: stats ? stats.correctedToday : "—",
			hint: "今天把此前做错的题独立订正正确的题数，不含看过提示或答案。",
			testId: "home-stat-corrected-today",
		},
		{
			key: "masteredWeek",
			label: "7 天新增掌握",
			value: stats ? stats.masteredWeek : "—",
			hint: `近 7 个自然日内首次达到稳定掌握的知识点数：${WEEKLY_MASTERY_CRITERIA_TEXT}`,
			testId: "home-stat-mastered-week",
		},
		{
			key: "due",
			label: "待复习",
			value: stats ? stats.due : "—",
			hint: "已到延迟复习时间、等待复习的知识点数，不含短时学习步骤与待订正错题。",
			testId: "home-stat-due",
		},
		{
			key: "activeDays",
			label: "7 天活跃天数",
			value: activeDays,
			hint: "近 7 个自然日中有真实对话或作答记录的天数。",
			testId: "home-stat-active-days",
		},
	] as const;

	return (
		<section
			aria-label={scope === "exam" ? "当前考试课程学习统计" : "学习统计"}
			aria-describedby="home-stats-scope-note"
			data-testid="home-stats-section"
			className="mx-auto flex w-full max-w-[740px] flex-col"
		>
			<div className="flex flex-wrap items-baseline justify-between gap-2 pb-3">
				<h2 className="font-ui text-base font-semibold text-[var(--text-primary)]">学习统计</h2>
				{scope === "exam" && (
					<span className="font-ui text-xs text-[var(--text-muted)]">当前考试课程</span>
				)}
			</div>

			<div className="border-t border-[var(--border-hairline)] pt-4">
				{loading && (
					<p role="status" data-testid="home-stats-loading" className="mb-3 font-ui text-xs text-[var(--text-muted)]">
						{scope === "exam" ? "正在按当前考试课程读取统计…" : "正在读取学习统计…"}
					</p>
				)}
				{!loading && error && (
					<p role="alert" data-testid="home-stats-error" className="mb-3 font-ui text-xs text-[var(--semantic-stuck)]">
						{errorText}
					</p>
				)}

				<div className="grid grid-cols-1 items-center gap-5 sm:grid-cols-12">
					<div className="sm:col-span-5">
						<RhythmChart days={dashboard.rhythm.days} />
					</div>
					<div className="sm:col-span-7">
						<div className="grid grid-cols-2 gap-x-4 gap-y-4">
							{metrics.map((metric) => {
								const isMasteredWeek = metric.key === "masteredWeek";
								const zeroMasteryHelp = isMasteredWeek && showZeroMasteryHelp;
								return (
									<div key={metric.key} className="min-w-0">
										<div className="flex flex-wrap items-end gap-x-2 gap-y-1">
											<dl className="min-w-0">
												<dt title={metric.hint} className="font-ui text-xs text-[var(--text-muted)]">
													{metric.label}
												</dt>
												<dd
													data-testid={metric.testId}
													className="lh-tabular mt-1 font-mono text-xl font-semibold text-[var(--text-primary)]"
												>
													{metric.value}
												</dd>
											</dl>
											{isMasteredWeek && showMasteryExplorer && (
												<WeeklyMasteryToggle
													open={masteryOpen}
													onToggle={() => setMasteryOpen((value) => !value)}
													controlsId={WEEKLY_MASTERY_PANEL_ID}
												/>
											)}
											{zeroMasteryHelp && (
												<WeeklyMasteryZeroHelpToggle
													open={zeroHelpOpen}
													onToggle={() => setZeroHelpOpen((value) => !value)}
													controlsId={WEEKLY_MASTERY_ZERO_HELP_ID}
												/>
											)}
										</div>
									</div>
								);
							})}
						</div>

						{showZeroMasteryHelp && (
							<p
								id={WEEKLY_MASTERY_ZERO_HELP_ID}
								hidden={!zeroHelpOpen}
								className="mt-3 font-ui text-xs text-[var(--text-muted)]"
							>
								7 天新增掌握为 0：{WEEKLY_MASTERY_CRITERIA_TEXT}
							</p>
						)}

						<div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[var(--border-hairline)] pt-3 font-ui text-xs text-[var(--text-muted)]">
							<dl className="flex items-baseline gap-1.5">
								<dt title="今天首次达到稳定掌握的知识点数。">今日新掌握</dt>
								<dd data-testid="home-stat-mastered-today" className="lh-tabular font-mono text-[var(--text-primary)]">
									{stats ? stats.masteredToday : "—"}
								</dd>
							</dl>
							<dl className="flex items-baseline gap-1.5">
								<dt title="全部历史中，间隔至少 7 天的独立复习答对次数 / 独立复习总次数。">延迟复习答对</dt>
								<dd className="flex items-baseline gap-1.5">
									累计
									<span data-testid="home-stat-delayed" className="lh-tabular font-mono text-[var(--text-primary)]">
										{stats ? `${stats.delayedCorrect} / ${stats.delayedTotal}` : "—"}
									</span>
								</dd>
							</dl>
						</div>
					</div>
				</div>

				{showMasteryExplorer && (
					<WeeklyMasteryExplorer
						open={masteryOpen}
						panelId={WEEKLY_MASTERY_PANEL_ID}
						scope={scope}
						courseId={masteryCourseId}
						courseTitle={masteryCourseTitle}
						minutes={minutes}
						refreshKey={learning.status === "ready" ? learning.snapshot : null}
					/>
				)}

				<p
					id="home-stats-scope-note"
					data-testid="home-rhythm-summary"
					className="mt-4 border-t border-[var(--border-hairline)] pt-3 font-ui text-xs text-[var(--text-muted)]"
				>
					{scope === "exam"
						? "订正、掌握与待复习仅统计当前考试课程；活跃按近 7 个自然日的全部对话与作答计。"
						: "活跃按近 7 个自然日的真实对话与作答计；延迟复习指间隔 7 天后的独立复习。"}
				</p>
			</div>
		</section>
	);
}

/** 根据真实会话元数据渲染的极简小图。 */
function CanvasMotif({ canvas }: { canvas: RecentCanvasItem }) {
	const boxClass =
		"flex h-11 w-[68px] shrink-0 items-center justify-center rounded-lg bg-[var(--bg-elevated)]";
	if (canvas.hasStudyUi) {
		return (
			<div className={boxClass} aria-hidden="true">
				<svg viewBox="0 0 64 40" className="h-8 w-12" fill="none">
					<line x1="6" y1="34" x2="58" y2="34" stroke="var(--border-strong)" strokeWidth="1" />
					<line x1="10" y1="6" x2="10" y2="36" stroke="var(--border-strong)" strokeWidth="1" />
					<path
						d="M12 31 C 22 29, 34 20, 52 8"
						stroke="var(--text-secondary)"
						strokeWidth="1.4"
						strokeLinecap="round"
					/>
					<line
						x1="22"
						y1="30"
						x2="48"
						y2="11"
						stroke="var(--accent-primary)"
						strokeWidth="1.2"
						strokeDasharray="2 2"
					/>
					<circle cx="35" cy="20.5" r="2.2" fill="var(--accent-primary)" />
				</svg>
			</div>
		);
	}
	if (canvas.kind === "practice") {
		return (
			<div className={boxClass} aria-hidden="true">
				<svg viewBox="0 0 64 40" className="h-8 w-12" fill="none">
					<rect x="8" y="9" width="22" height="4" rx="2" fill="var(--border-strong)" />
					<rect x="8" y="18" width="44" height="4" rx="2" fill="var(--semantic-stuck)" opacity="0.7" />
					<rect x="8" y="27" width="34" height="4" rx="2" fill="var(--semantic-mastered)" opacity="0.75" />
				</svg>
			</div>
		);
	}
	return (
		<div className={boxClass} aria-hidden="true">
			<svg viewBox="0 0 64 40" className="h-8 w-12" fill="none">
				<line x1="10" y1="11" x2="40" y2="11" stroke="var(--text-secondary)" strokeWidth="1.6" strokeLinecap="round" />
				<line x1="10" y1="19" x2="54" y2="19" stroke="var(--border-strong)" strokeWidth="1.4" strokeLinecap="round" />
				<line x1="10" y1="27" x2="46" y2="27" stroke="var(--border-strong)" strokeWidth="1.4" strokeLinecap="round" />
			</svg>
		</div>
	);
}

/** 轻量内联 SVG 节奏图，严格反映真实时间戳分布。 */
function RhythmChart({ days }: { days: HomeDashboardData["rhythm"]["days"] }) {
	const max = Math.max(1, ...days.map((d) => d.count));
	const width = 280;
	const height = 78;
	const padX = 20;
	const padTop = 10;
	const padBottom = 22;
	const plotW = width - padX * 2;
	const plotH = height - padTop - padBottom;
	const step = days.length > 1 ? plotW / (days.length - 1) : plotW;
	const baselineY = padTop + plotH;

	const points = days.map((day, idx) => {
		const x = padX + idx * step;
		const y = padTop + plotH - (day.count / max) * plotH;
		return { x, y, day };
	});

	const linePath = points
		.map((pt, i) => `${i === 0 ? "M" : "L"} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
		.join(" ");
	const areaPath = `${linePath} L ${(padX + plotW).toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${padX.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`;

	return (
		<svg
			viewBox={`0 0 ${width} ${height}`}
			className="h-20 w-full overflow-visible"
			role="img"
			aria-label="近 7 日对话与作答活动分布"
		>
			<line
				x1={padX}
				y1={padTop + plotH}
				x2={padX + plotW}
				y2={padTop + plotH}
				stroke="var(--border-hairline)"
				strokeWidth="1"
			/>
			<line
				x1={padX}
				y1={padTop + plotH / 2}
				x2={padX + plotW}
				y2={padTop + plotH / 2}
				stroke="var(--border-hairline)"
				strokeWidth="1"
				strokeDasharray="2 4"
			/>
			<path d={areaPath} fill="var(--accent-primary)" opacity="0.08" />
			{points.map((pt) =>
				pt.day.count > 0 ? (
					<rect
						key={pt.day.dateKey}
						x={pt.x - 4.5}
						y={pt.y}
						width="9"
						height={Math.max(2, baselineY - pt.y)}
						rx="2.5"
						fill="var(--accent-primary)"
						opacity="0.22"
					/>
				) : null,
			)}
			<path
				d={linePath}
				fill="none"
				stroke="var(--accent-primary)"
				strokeWidth="1.85"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
			{points.map((pt, idx) => (
				<g key={`pt-${pt.day.dateKey}`}>
					{pt.day.count > 0 && (
						<circle cx={pt.x} cy={pt.y} r="3" fill="var(--bg-canvas)" stroke="var(--accent-primary)" strokeWidth="1.75" />
					)}
					<text
						x={pt.x}
						y={height - 4}
						textAnchor="middle"
						className={cn(
							"font-mono text-xs",
							idx === days.length - 1
								? "fill-[var(--text-secondary)] font-medium"
								: "fill-[var(--text-muted)]",
						)}
					>
						{pt.day.label}
					</text>
				</g>
			))}
		</svg>
	);
}

function formatRelative(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "";
	const diff = Date.now() - date.getTime();
	if (diff < 60_000) return "刚刚";
	const min = Math.floor(diff / 60_000);
	if (min < 60) return `${min} 分钟前`;
	const hour = Math.floor(min / 60);
	if (hour < 24) return `${hour} 小时前`;
	const day = Math.floor(hour / 24);
	if (day < 7) return `${day} 天前`;
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
