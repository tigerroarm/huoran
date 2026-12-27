"use client";

import {
	useCallback,
	useEffect,
	useId,
	useRef,
	useState,
	type ChangeEvent,
} from "react";
import {
	AlertCircleIcon,
	CheckCircle2Icon,
	DownloadIcon,
	FileTextIcon,
	FileUpIcon,
	InfoIcon,
	Loader2Icon,
	RefreshCwIcon,
	Trash2Icon,
	UploadIcon,
	XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
	LEARNING_STAGE_LABEL,
	type CourseFeedback,
	type CourseReport,
	parseCourseFeedback,
	parseCourseReport,
} from "@/src/core";

export type { CourseFeedback, CourseReport };
import { downloadFile } from "../artifacts/download";
import { readApiError, stageTone } from "./course-helpers";

export const MAX_COACHING_JSON_BYTES = 256 * 1024;
export const MAX_FEEDBACK_TEXT_LENGTH = 1000;

export interface CoachingPayload {
	report: CourseReport;
	feedback: CourseFeedback[];
}

/** 将未知错误整理成可安全展示的纯文本，不丢弃服务端或校验器的具体提示。 */
export function coachingErrorText(error: unknown, fallback: string): string {
	const message = error instanceof Error ? error.message.trim() : "";
	return message || fallback;
}

/** 统一校验过大输入，避免在客户端解析异常大的 JSON。 */
export function assertCoachingJsonSize(raw: string): void {
	if (new TextEncoder().encode(raw).byteLength > MAX_COACHING_JSON_BYTES) {
		throw new Error("内容过大（上限 256 KB），请缩小后重试。");
	}
}

/** 读取本地 JSON 文件前先检查大小，文件只停留在浏览器内存中。 */
export async function readCoachingJsonFile(file: File): Promise<string> {
	if (file.size > MAX_COACHING_JSON_BYTES) {
		throw new Error("文件过大（上限 256 KB），请选择更小的文件。");
	}
	const text = await file.text();
	assertCoachingJsonSize(text);
	return text;
}

export function parseCoachingJsonText(raw: string): unknown {
	if (!raw.trim()) throw new Error("请先选择文件或粘贴内容。");
	assertCoachingJsonSize(raw);
	try {
		return JSON.parse(raw) as unknown;
	} catch {
		throw new Error("内容格式有误，请确认复制完整后重试。");
	}
}

// 校验器会返回字段路径；界面只展示面向师生的说明，完整错误留在核心模块测试中。
export function parseReportJson(raw: string): CourseReport {
	const value = parseCoachingJsonText(raw);
	try {
		return parseCourseReport(value);
	} catch {
		throw new Error("这不是有效的学习报告，请确认选择了学生导出的报告文件。");
	}
}

export function parseFeedbackJson(raw: string): CourseFeedback {
	const value = parseCoachingJsonText(raw);
	try {
		return parseCourseFeedback(value);
	} catch {
		throw new Error("这不是有效的反馈内容，请确认选择了老师发来的反馈文件。");
	}
}

/** 验证 GET/POST 的共享响应结构，并拒绝混入其它课程反馈的响应。 */
export function parseCoachingPayload(
	value: unknown,
	expectedCourseRef?: string,
): CoachingPayload {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("学习报告响应格式无效。");
	}
	const record = value as Record<string, unknown>;
	let report: CourseReport;
	try {
		report = parseCourseReport(record.report);
	} catch {
		throw new Error("学习报告格式无效。");
	}
	if (expectedCourseRef && report.courseRef !== expectedCourseRef) {
		throw new Error("学习报告与当前课程不匹配。");
	}
	if (!Array.isArray(record.feedback)) {
		throw new Error("反馈列表格式无效。");
	}
	const feedback = record.feedback.map((item) => {
		let parsed: CourseFeedback;
		try {
			parsed = parseCourseFeedback(item);
		} catch {
			throw new Error("反馈内容格式无效。");
		}
		if (parsed.courseRef !== report.courseRef) {
			throw new Error("反馈与当前课程不匹配，已拒绝读取。");
		}
		return parsed;
	});
	return { report, feedback };
}

export function resolveCoachingTopicTitle(
	topics: readonly { ref: string; title: string }[],
	topicRef: string,
): string {
	const topic = topics.find((item) => item.ref === topicRef);
	return topic ? topic.title : "其他知识点";
}

export function formatCoachingTimestamp(ms: number): string {
	const date = new Date(ms);
	if (!Number.isFinite(date.getTime())) return "时间未知";
	try {
		return new Intl.DateTimeFormat("zh-CN", {
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
		}).format(date);
	} catch {
		return date.toISOString().slice(0, 16).replace("T", " ");
	}
}

function safeFilenamePart(value: string): string {
	const token = value
		.normalize("NFKC")
		.replace(/[^a-zA-Z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48);
	return token || "course";
}

export function reportFilename(courseRef: string): string {
	return `huoran-report-${safeFilenamePart(courseRef)}.json`;
}

export function feedbackFilename(courseRef: string): string {
	return `huoran-feedback-${safeFilenamePart(courseRef)}.json`;
}

export function downloadCoachingJson(fileName: string, value: unknown): void {
	downloadFile(fileName, JSON.stringify(value, null, 2), "application/json");
}

/** 仅按报告中已填写的知识点生成一条建议，忽略空白主题并拒绝超长文本。 */
export function buildTeacherFeedback({
	report,
	drafts,
	now,
}: {
	report: CourseReport;
	drafts: ReadonlyMap<string, string>;
	now: number;
}): CourseFeedback {
	const comments: CourseFeedback["comments"] = [];
	const seen = new Set<string>();
	for (const topic of report.topics) {
		if (seen.has(topic.ref)) continue;
		const raw = drafts.get(topic.ref) ?? "";
		if (!raw.trim()) continue;
		seen.add(topic.ref);
		const text = raw.trim();
		if (text.length > MAX_FEEDBACK_TEXT_LENGTH) {
			throw new Error(`「${topic.title}」的建议超过 1000 字，请缩短后再下载。`);
		}
		comments.push({ topicRef: topic.ref, text });
	}
	if (comments.length === 0) {
		throw new Error("请先选择至少一个知识点，填写一条 1–1000 字的建议。");
	}
	return parseCourseFeedback({
		kind: "huoran.feedback",
		version: 1,
		courseRef: report.courseRef,
		createdAt: now,
		comments,
	});
}

/** 行内两步移除确认：Esc 只取消当前确认，失败后归还焦点，移动端保持 44px。 */
function InlineRemoveConfirm({
	ariaLabel,
	testIdPrefix,
	disabled,
	onConfirm,
}: {
	ariaLabel: string;
	testIdPrefix: string;
	disabled: boolean;
	onConfirm: () => Promise<void> | void;
}) {
	const [confirming, setConfirming] = useState(false);
	const [busy, setBusy] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const confirmRef = useRef<HTMLButtonElement>(null);
	const restoreFocusRef = useRef(false);

	useEffect(() => {
		if (confirming) confirmRef.current?.focus();
		else if (restoreFocusRef.current) {
			restoreFocusRef.current = false;
			triggerRef.current?.focus();
		}
	}, [confirming]);

	const close = () => {
		if (busy) return;
		restoreFocusRef.current = true;
		setConfirming(false);
	};

	const handleConfirm = async () => {
		if (busy || disabled) return;
		setBusy(true);
		try {
			await onConfirm();
		} finally {
			setBusy(false);
			restoreFocusRef.current = true;
			setConfirming(false);
		}
	};

	if (!confirming) {
		return (
			<Button
				ref={triggerRef}
				type="button"
				variant="ghost"
				size="sm"
				data-testid={`${testIdPrefix}-trigger`}
				aria-label={ariaLabel}
				disabled={disabled}
				onClick={() => setConfirming(true)}
				className="min-h-11 text-[var(--text-secondary)] sm:min-h-8"
			>
				<Trash2Icon aria-hidden="true" className="size-3.5" />
				<span>移除</span>
			</Button>
		);
	}

	return (
		<span
			role="group"
			aria-label="确认移除反馈"
			data-testid={`${testIdPrefix}-confirm`}
			onKeyDown={(event) => {
				if (event.key === "Escape") {
					event.stopPropagation();
					close();
				}
			}}
			className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 text-xs"
		>
			<span className="px-0.5 text-[var(--text-secondary)]">移除这条反馈？</span>
			<Button
				ref={confirmRef}
				type="button"
				variant="destructive"
				size="sm"
				data-testid={`${testIdPrefix}-confirm-button`}
				disabled={busy || disabled}
				onClick={() => void handleConfirm()}
				className="min-h-11 sm:min-h-8"
			>
				{busy ? "移除中…" : "确认移除"}
			</Button>
			<Button
				type="button"
				variant="ghost"
				size="sm"
				data-testid={`${testIdPrefix}-cancel`}
				disabled={busy}
				onClick={close}
				className="min-h-11 sm:min-h-8"
			>
				取消
			</Button>
		</span>
	);
}

/**
 * 学生端学习报告与反馈面板：
 * - 通过 GET/POST /api/huoran/learning/coaching 读取当前课程报告与已存反馈
 * - 聚合报告仅在预览后由学生手动下载，不自动外发
 * - 导入反馈先校验并展示明细，只有确认保存才 POST 到个人课程实例
 */
export function StudentCourseCoach({
	courseId,
	progressSignature,
}: {
	courseId: string;
	/** 课程报告可见进度的稳定签名；变化时只静默刷新已展开报告，不重建面板或清空草稿。 */
	progressSignature?: string;
}) {
	const panelId = useId();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const parseButtonRef = useRef<HTMLButtonElement>(null);
	const abortRef = useRef<AbortController | null>(null);
	const backgroundAbortRef = useRef<AbortController | null>(null);
	const loadSeqRef = useRef(0);
	const silentSeqRef = useRef(0);
	const silentInFlightIdRef = useRef<number | null>(null);
	const silentPendingRef = useRef(false);
	const silentFailedSignatureRef = useRef<string | null>(null);
	const manualLoadInFlightRef = useRef(false);
	const openRef = useRef(false);
	const mutationRef = useRef<"save" | "remove" | null>(null);
	const progressSignatureRef = useRef(progressSignature ?? "");
	const loadedSignatureRef = useRef<string | null>(null);
	progressSignatureRef.current = progressSignature ?? "";
	const importSeqRef = useRef(0);
	const mountedRef = useRef(true);
	const focusParseAfterCancelRef = useRef(false);

	const [open, setOpen] = useState(false);
	const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
	const [report, setReport] = useState<CourseReport | null>(null);
	const [feedback, setFeedback] = useState<CourseFeedback[]>([]);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [reportStatus, setReportStatus] = useState<string | null>(null);
	const [feedbackStatus, setFeedbackStatus] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [mutation, setMutation] = useState<"save" | "remove" | null>(null);

	const [importOpen, setImportOpen] = useState(false);
	const [importDraft, setImportDraft] = useState("");
	const [importFileName, setImportFileName] = useState<string | null>(null);
	const [importError, setImportError] = useState<string | null>(null);
	const [importBusy, setImportBusy] = useState(false);
	const [preview, setPreview] = useState<CourseFeedback | null>(null);

	const cancelSilentRefresh = useCallback(() => {
		silentSeqRef.current += 1;
		silentInFlightIdRef.current = null;
		silentPendingRef.current = false;
		silentFailedSignatureRef.current = null;
		backgroundAbortRef.current?.abort();
		backgroundAbortRef.current = null;
	}, []);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			openRef.current = false;
			mutationRef.current = null;
			cancelSilentRefresh();
			abortRef.current?.abort();
			loadSeqRef.current += 1;
		};
	}, [cancelSilentRefresh]);

	useEffect(() => {
		if (!preview && focusParseAfterCancelRef.current) {
			focusParseAfterCancelRef.current = false;
			parseButtonRef.current?.focus();
		}
	}, [preview]);

	const resetImportState = useCallback(() => {
		importSeqRef.current += 1;
		setImportOpen(false);
		setImportDraft("");
		setImportFileName(null);
		setImportError(null);
		setImportBusy(false);
		setPreview(null);
	}, []);

	const loadReport = useCallback(async () => {
		cancelSilentRefresh();
		manualLoadInFlightRef.current = true;
		loadedSignatureRef.current = null;
		abortRef.current?.abort();
		const controller = new AbortController();
		abortRef.current = controller;
		const requestId = ++loadSeqRef.current;
		const signatureAtStart = progressSignatureRef.current;
		setPhase("loading");
		setLoadError(null);
		setReport(null);
		setFeedback([]);
		setActionError(null);
		setImportError(null);
		setPreview(null);
		try {
			const response = await fetch(
				`/api/huoran/learning/coaching?courseId=${encodeURIComponent(courseId)}`,
				{ cache: "no-store", signal: controller.signal },
			);
			if (!response.ok) {
				const error = await readApiError(response, "读取学习报告失败");
				if (!mountedRef.current || requestId !== loadSeqRef.current) return;
				setPhase("error");
				setLoadError(error);
				return;
			}
			let payload: CoachingPayload;
			try {
				const data: unknown = await response.json();
				payload = parseCoachingPayload(data);
			} catch (error) {
				if (!mountedRef.current || requestId !== loadSeqRef.current) return;
				setPhase("error");
				setLoadError(
					error instanceof SyntaxError
						? "学习报告格式无效，请稍后重试。"
						: coachingErrorText(error, "无法解析返回内容。"),
				);
				return;
			}
			if (!mountedRef.current || requestId !== loadSeqRef.current) return;
			loadedSignatureRef.current = signatureAtStart;
			setReport(payload.report);
			setFeedback(payload.feedback);
			setPhase("ready");
		} catch (error) {
			if (controller.signal.aborted || !mountedRef.current || requestId !== loadSeqRef.current) {
				return;
			}
			setPhase("error");
			setLoadError(`无法读取学习报告：${coachingErrorText(error, "网络连接失败，请稍后重试。")}`);
		} finally {
			if (requestId === loadSeqRef.current) manualLoadInFlightRef.current = false;
		}
	}, [cancelSilentRefresh, courseId]);

	/**
	 * 已展开报告在课程进度变化后的静默刷新：
	 * - 保留当前报告直到新数据成功返回，不切 loading、不报错；
	 * - 不清空反馈输入草稿、导入预览、状态提示、打开状态或焦点；
	 * - 请求中收到更新签名时合并为完成后的一次追刷，失败后不在同签名上循环重试。
	 */
	const refreshReportSilentlyRef = useRef<() => Promise<void>>(async () => {});
	const refreshReportSilently = useCallback(async () => {
		if (!mountedRef.current || !openRef.current || mutationRef.current) return;
		const targetSignature = progressSignatureRef.current;
		if (
			targetSignature === loadedSignatureRef.current
			|| targetSignature === silentFailedSignatureRef.current
		) return;
		if (silentInFlightIdRef.current !== null) {
			silentPendingRef.current = true;
			return;
		}
		if (manualLoadInFlightRef.current) return;
		const silentId = ++silentSeqRef.current;
		silentInFlightIdRef.current = silentId;
		silentPendingRef.current = false;
		silentFailedSignatureRef.current = null;
		backgroundAbortRef.current?.abort();
		const controller = new AbortController();
		backgroundAbortRef.current = controller;
		const requestId = loadSeqRef.current;
		try {
			const response = await fetch(
				`/api/huoran/learning/coaching?courseId=${encodeURIComponent(courseId)}`,
				{ cache: "no-store", signal: controller.signal },
			);
			if (
				!mountedRef.current
				|| !openRef.current
				|| controller.signal.aborted
				|| silentId !== silentSeqRef.current
				|| requestId !== loadSeqRef.current
				|| mutationRef.current
			) return;
			if (!response.ok) {
				silentFailedSignatureRef.current = targetSignature;
				return;
			}
			let payload: CoachingPayload;
			try {
				const data: unknown = await response.json();
				payload = parseCoachingPayload(data);
			} catch {
				if (silentId === silentSeqRef.current) silentFailedSignatureRef.current = targetSignature;
				return;
			}
			if (
				!mountedRef.current
				|| !openRef.current
				|| controller.signal.aborted
				|| silentId !== silentSeqRef.current
				|| requestId !== loadSeqRef.current
				|| mutationRef.current
			) return;
			loadedSignatureRef.current = targetSignature;
			setReport(payload.report);
			setFeedback(payload.feedback);
		} catch {
			if (silentId === silentSeqRef.current) silentFailedSignatureRef.current = targetSignature;
		} finally {
			if (backgroundAbortRef.current === controller) backgroundAbortRef.current = null;
			if (silentSeqRef.current === silentId) {
				silentInFlightIdRef.current = null;
				const needsLatest = progressSignatureRef.current !== loadedSignatureRef.current
					&& progressSignatureRef.current !== silentFailedSignatureRef.current;
				if (
					mountedRef.current
					&& openRef.current
					&& !mutationRef.current
					&& !manualLoadInFlightRef.current
					&& (silentPendingRef.current || needsLatest)
				) {
					silentPendingRef.current = false;
					void refreshReportSilentlyRef.current();
				}
			}
		}
	}, [courseId]);
	refreshReportSilentlyRef.current = refreshReportSilently;

	useEffect(() => {
		if (!open || phase !== "ready" || mutation !== null) return;
		if (progressSignature === loadedSignatureRef.current) return;
		if (progressSignature === silentFailedSignatureRef.current) return;
		void refreshReportSilentlyRef.current();
	}, [open, phase, mutation, progressSignature]);

	const openPanel = () => {
		openRef.current = true;
		loadedSignatureRef.current = null;
		silentFailedSignatureRef.current = null;
		setOpen(true);
		setReportStatus(null);
		setFeedbackStatus(null);
		setActionError(null);
		setMutation(null);
		resetImportState();
		void loadReport();
	};

	const closePanel = () => {
		if (mutation || mutationRef.current) return;
		openRef.current = false;
		manualLoadInFlightRef.current = false;
		loadedSignatureRef.current = null;
		silentFailedSignatureRef.current = null;
		cancelSilentRefresh();
		abortRef.current?.abort();
		loadSeqRef.current += 1;
		setOpen(false);
		setPhase("loading");
		setReport(null);
		setFeedback([]);
		setLoadError(null);
		setReportStatus(null);
		setFeedbackStatus(null);
		setActionError(null);
		resetImportState();
		triggerRef.current?.focus();
	};

	const previewFeedbackFromText = (raw: string): CourseFeedback => {
		if (!report) throw new Error("当前还没有可用的学习报告。");
		const parsed = parseFeedbackJson(raw);
		if (parsed.courseRef !== report.courseRef) {
			throw new Error("这份反馈属于另一门课程，无法保存到当前课程。");
		}
		if (parsed.comments.length === 0) {
			throw new Error("这份反馈没有可保存的建议。");
		}
		return parsed;
	};

	const handlePreviewFeedback = () => {
		if (importBusy || mutation) return;
		setImportError(null);
		setFeedbackStatus(null);
		try {
			setPreview(previewFeedbackFromText(importDraft));
		} catch (error) {
			setPreview(null);
			setImportError(coachingErrorText(error, "无法读取反馈内容，请检查后重试。"));
		}
	};

	const handleFeedbackFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file || importBusy || mutation) return;
		setImportError(null);
		setFeedbackStatus(null);
		setPreview(null);
		setImportBusy(true);
		const seq = importSeqRef.current;
		try {
			const text = await readCoachingJsonFile(file);
			if (!mountedRef.current || seq !== importSeqRef.current) return;
			setImportDraft("");
			setImportFileName(file.name);
			const next = previewFeedbackFromText(text);
			if (!mountedRef.current || seq !== importSeqRef.current) return;
			setPreview(next);
		} catch (error) {
			if (mountedRef.current && seq === importSeqRef.current) {
				setImportError(coachingErrorText(error, "读取反馈文件失败，请确认选择了老师发来的反馈文件。"));
			}
		} finally {
			if (mountedRef.current && seq === importSeqRef.current) setImportBusy(false);
		}
	};

	const mutateFeedback = async (action: "save" | "remove", target: CourseFeedback) => {
		if (mutation || !report) return;
		const currentReport = report;
		let validated: CourseFeedback;
		try {
			validated = parseCourseFeedback(target);
		} catch (error) {
			const message = coachingErrorText(error, "反馈内容格式无效。");
			if (action === "save") setImportError(message);
			else setActionError(message);
			return;
		}
		if (validated.courseRef !== currentReport.courseRef) {
			const message = "这份反馈属于另一门课程，无法保存到当前课程。";
			if (action === "save") setImportError(message);
			else setActionError(message);
			return;
		}
		const signatureAtStart = progressSignatureRef.current;
		cancelSilentRefresh();
		mutationRef.current = action === "save" ? "save" : "remove";
		setMutation(action === "save" ? "save" : "remove");
		setFeedbackStatus(null);
		if (action === "save") {
			setImportError(null);
			setActionError(null);
		} else {
			setActionError(null);
		}
		try {
			const response = await fetch("/api/huoran/learning/coaching", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ action, courseId, feedback: validated }),
			});
			if (!response.ok) {
				const error = await readApiError(
					response,
					action === "save" ? "保存反馈失败" : "移除反馈失败",
				);
				if (!mountedRef.current) return;
				if (action === "save") setImportError(error);
				else setActionError(error);
				return;
			}
			let next: CoachingPayload;
			try {
				const data: unknown = await response.json();
				next = parseCoachingPayload(data, currentReport.courseRef);
			} catch (error) {
				if (!mountedRef.current) return;
				const message = `服务器返回的反馈数据无效：${coachingErrorText(error, "格式错误。")}`;
				if (action === "save") setImportError(message);
				else setActionError(message);
				return;
			}
			if (!mountedRef.current) return;
			// POST 响应已包含操作完成时的最新报告；期间若进度未再变化，无需再追发一次静默读取。
			if (progressSignatureRef.current === signatureAtStart) {
				loadedSignatureRef.current = signatureAtStart;
				silentFailedSignatureRef.current = null;
			}
			setReport(next.report);
			setFeedback(next.feedback);
			if (action === "save") {
				setPreview(null);
				setImportDraft("");
				setImportFileName(null);
				setImportError(null);
				setImportOpen(false);
				setFeedbackStatus(`已保存反馈到当前课程（共 ${next.feedback.length} 条）。`);
			} else {
				setFeedbackStatus("已从当前课程移除该条反馈。");
			}
		} catch {
			if (!mountedRef.current) return;
			const message =
				action === "save"
					? "网络连接失败，反馈尚未保存。草稿已保留，请检查网络后重试。"
					: "网络连接失败，反馈尚未移除。请稍后重试。";
			if (action === "save") setImportError(message);
			else setActionError(message);
		} finally {
			mutationRef.current = null;
			if (mountedRef.current) setMutation(null);
		}
	};

	const cancelPreview = () => {
		if (mutation === "save") return;
		focusParseAfterCancelRef.current = true;
		setPreview(null);
		setImportError(null);
	};

	const handleDownloadReport = () => {
		if (!report) return;
		downloadCoachingJson(reportFilename(report.courseRef), report);
		setReportStatus("已下载学习报告。");
	};

	return (
		<div className="mt-4">
			<Button
				ref={triggerRef}
				type="button"
				variant="outline"
				data-testid="course-report-toggle"
				aria-expanded={open}
				aria-controls={open ? panelId : undefined}
				disabled={mutation !== null}
				onClick={() => (open ? closePanel() : openPanel())}
				className="min-h-11 sm:min-h-9"
			>
				<FileTextIcon aria-hidden="true" className="size-4" />
				<span>学习报告</span>
			</Button>

			{open && (
				<section
					id={panelId}
					aria-label="学习报告与反馈"
					data-testid="course-coach-panel"
					onKeyDown={(event) => {
						if (event.key === "Escape") {
							if (mutation) return;
							event.stopPropagation();
							closePanel();
						}
					}}
					className="mt-3 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-4 shadow-[var(--shadow-card)] md:p-5"
				>
					<header className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
						<div className="min-w-0">
							<h3 className="font-ui text-lg font-semibold text-[var(--text-primary)]">
								学习报告
							</h3>
							<p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">
								查看当前课程的掌握进度，下载学习报告或导入老师反馈。
							</p>
						</div>
						<Button
							type="button"
							variant="ghost"
							size="icon"
							data-testid="course-report-close"
							aria-label="关闭学习报告"
							disabled={mutation !== null}
							onClick={closePanel}
							className="min-h-11 min-w-11 shrink-0 sm:min-h-9 sm:min-w-9"
						>
							<XIcon className="size-4" />
						</Button>
					</header>

					{phase === "loading" ? (
						<div
							role="status"
							data-testid="course-report-loading"
							className="flex items-center gap-2 py-6 text-sm text-[var(--text-secondary)]"
						>
							<Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
							<span>正在读取学习报告…</span>
						</div>
					) : phase === "error" ? (
						<div role="alert" data-testid="course-report-error" className="mt-4 space-y-3">
							<div className="flex items-start gap-2 rounded-lg border border-[var(--lh-error)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm text-[var(--lh-error)]">
								<AlertCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
								<span>{loadError ?? "无法读取学习报告。"}</span>
							</div>
							<Button
								type="button"
								variant="outline"
								data-testid="course-report-retry"
								onClick={() => void loadReport()}
								className="min-h-11 sm:min-h-9"
							>
								<RefreshCwIcon aria-hidden="true" className="size-4" />
								<span>重试读取</span>
							</Button>
						</div>
					) : report ? (
						<div className="mt-4 space-y-4">
							<div data-testid="course-report-preview" className="space-y-4">
								<div className="flex flex-wrap items-start justify-between gap-3">
									<div className="min-w-0">
										<h4 className="break-words text-base font-semibold text-[var(--text-primary)]">
											{report.title}
										</h4>
										<p className="lh-tabular mt-1 break-words text-xs text-[var(--text-muted)]">
											生成于 {formatCoachingTimestamp(report.generatedAt)}
										</p>
									</div>
									<Button
										type="button"
										data-testid="course-report-download"
										onClick={handleDownloadReport}
										className="min-h-11 sm:min-h-9"
									>
										<DownloadIcon aria-hidden="true" className="size-4" />
										<span>下载学习报告</span>
									</Button>
								</div>

								<div
									data-testid="course-report-sharing-note"
									className="flex items-start gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]"
								>
									<InfoIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-[var(--text-muted)]" />
									<p className="min-w-0">
										报告只包含课程名称、生成时间和各知识点的学习阶段、作答次数、独立答对数与待订正错题数；不含姓名、账号、题目原文、作答明细或对话记录。文件无身份签名，下载后由你决定交给谁。
									</p>
								</div>

								{reportStatus && (
									<div
										role="status"
										data-testid="course-report-status"
										className="flex items-start gap-2 text-xs text-[var(--text-secondary)]"
									>
										<CheckCircle2Icon
											aria-hidden="true"
											className="mt-0.5 size-3.5 shrink-0 text-[var(--semantic-mastered)]"
										/>
										<span>{reportStatus}</span>
									</div>
								)}

								<div>
									{/* 报告里的 activeErrors 仅统计尚未独立答对的原错题（待订正），不含已订正待复习的题。 */}
									<div className="flex flex-wrap items-baseline justify-between gap-2">
										<h5 className="lh-tabular text-xs font-medium text-[var(--text-muted)]">
											知识点聚合（{report.topics.length}）
										</h5>
										<p
											data-testid="course-report-term-note"
											className="text-xs text-[var(--text-muted)]"
										>
											待订正错题只计尚未独立答对的原题，为 0 不代表已稳定掌握。
										</p>
									</div>
									{report.topics.length === 0 ? (
										<p className="mt-2 text-sm text-[var(--text-secondary)]">
											这份报告没有知识点记录。
										</p>
									) : (
										<ul className="mt-2 max-h-72 divide-y divide-[var(--border-hairline)] overflow-y-auto rounded-lg border border-[var(--border-hairline)]">
											{report.topics.map((topic, index) => {
												const tone = stageTone(topic.stage);
												return (
													<li
														key={`${topic.ref}-${index}`}
														data-testid={`course-report-topic-${index}`}
														className="flex flex-col gap-1.5 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
													>
														<div className="flex min-w-0 flex-wrap items-center gap-2">
															<span className="break-words text-sm font-medium text-[var(--text-primary)]">
																{topic.title}
															</span>
															<span
																className="inline-flex shrink-0 items-center rounded-full border border-[var(--border-hairline)] px-2 py-0.5 text-xs font-medium"
																style={{ color: tone.color, backgroundColor: tone.bg }}
															>
																{LEARNING_STAGE_LABEL[topic.stage]}
															</span>
														</div>
														<span
															title="仅统计尚未独立答对的原题；待订正为 0 不代表已稳定掌握"
															className="lh-tabular shrink-0 text-xs text-[var(--text-muted)]"
														>
															作答 {topic.attempts} · 独立答对 {topic.independentCorrect} · 待订正错题 {topic.activeErrors}
														</span>
													</li>
												);
											})}
										</ul>
									)}
								</div>
							</div>

							<div className="border-t border-[var(--border-hairline)] pt-4">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<div className="min-w-0">
										<h4 className="lh-tabular text-base font-semibold text-[var(--text-primary)]">
											已保存的反馈（{feedback.length}）
										</h4>
										<p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
											反馈只保存在当前课程，不会自动外发。
										</p>
									</div>
									<Button
										type="button"
										variant="outline"
										data-testid="course-feedback-import-toggle"
										aria-expanded={importOpen}
										onClick={() => {
											setImportOpen((current) => !current);
											setImportError(null);
											if (importOpen) {
												setPreview(null);
												focusParseAfterCancelRef.current = false;
											}
										}}
										disabled={mutation !== null}
										className="min-h-11 sm:min-h-9"
									>
										<UploadIcon aria-hidden="true" className="size-4" />
										<span>导入老师反馈</span>
									</Button>
								</div>

								{feedbackStatus && (
									<div
										role="status"
										data-testid="course-feedback-status"
										className="mt-3 flex items-start gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]"
									>
										<CheckCircle2Icon
											aria-hidden="true"
											className="mt-0.5 size-3.5 shrink-0 text-[var(--semantic-mastered)]"
										/>
										<span>{feedbackStatus}</span>
									</div>
								)}

								{importOpen && (
									<div
										data-testid="course-feedback-import-form"
										className="mt-3 space-y-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3.5"
									>
										<p className={preview ? "hidden" : "text-xs leading-relaxed text-[var(--text-secondary)]"}>
											选择老师发来的反馈文件，或粘贴反馈内容，核对后确认保存。
										</p>
										<div className={preview ? "hidden" : "flex flex-wrap items-center gap-2"}>
											<input
												ref={fileInputRef}
												type="file"
												accept=".json,application/json"
												aria-label="选择反馈文件"
												data-testid="course-feedback-import-file"
												className="sr-only"
												onChange={(event) => void handleFeedbackFileChange(event)}
											/>
											<Button
												type="button"
												variant="outline"
												data-testid="course-feedback-import-file-button"
												disabled={importBusy || mutation !== null}
												onClick={() => fileInputRef.current?.click()}
												className="min-h-11 sm:min-h-9"
											>
												{importBusy ? (
													<Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
												) : (
													<FileUpIcon aria-hidden="true" className="size-4" />
												)}
												<span>{importBusy ? "读取中…" : "选择反馈文件"}</span>
											</Button>
											{importFileName && (
												<span className="min-w-0 truncate font-mono text-xs text-[var(--text-secondary)]">
													已载入：{importFileName}
												</span>
											)}
										</div>
										<div className={preview ? "hidden" : "space-y-1.5"}>
											<label
												htmlFor={`${panelId}-feedback-json`}
												className="block text-sm font-medium text-[var(--text-primary)]"
											>
												反馈内容
											</label>
											<Textarea
												id={`${panelId}-feedback-json`}
												data-testid="course-feedback-import-textarea"
												rows={4}
												value={importDraft}
												disabled={mutation !== null}
												onChange={(event) => {
													setImportDraft(event.target.value);
													setImportFileName(null);
													setImportError(null);
													setFeedbackStatus(null);
													setPreview(null);
												}}
												placeholder="粘贴反馈内容…"
												className="min-h-28 font-mono text-xs"
											/>
										</div>
										{importError && (
											<div
												role="alert"
												data-testid="course-feedback-import-error"
												className="flex items-start gap-2 rounded-lg border border-[var(--lh-error)] bg-[var(--bg-canvas)] px-3 py-2.5 text-sm text-[var(--lh-error)]"
											>
												<AlertCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
												<span>{importError}</span>
											</div>
										)}
										{preview ? (
											<div
												data-testid="course-feedback-preview"
												className="space-y-3"
											>
												<div>
													<h5 className="text-sm font-semibold text-[var(--text-primary)]">
														确认反馈内容
													</h5>
													<p className="lh-tabular mt-1 break-words text-xs text-[var(--text-muted)]">
														生成于 {formatCoachingTimestamp(preview.createdAt)}{importFileName ? ` · 已载入：${importFileName}` : ""}
													</p>
												</div>
												<ul className="space-y-2">
													{preview.comments.map((comment, index) => (
														<li
															key={`${comment.topicRef}-${index}`}
															className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2"
														>
															<p className="break-words text-xs font-medium text-[var(--text-muted)]">
																{resolveCoachingTopicTitle(report.topics, comment.topicRef)}
															</p>
															<p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--text-primary)]">
																{comment.text}
															</p>
														</li>
													))}
												</ul>
												<div className="flex flex-wrap items-center justify-end gap-2">
													<Button
														type="button"
														variant="ghost"
														data-testid="course-feedback-cancel-preview"
														disabled={mutation === "save"}
														onClick={cancelPreview}
														className="min-h-11 sm:min-h-9"
													>
														取消
													</Button>
													<Button
														type="button"
														data-testid="course-feedback-confirm-save"
														disabled={mutation !== null}
														onClick={() => {
															if (preview) void mutateFeedback("save", preview);
														}}
														className="min-h-11 sm:min-h-9"
													>
														{mutation === "save" ? (
															<Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
														) : (
															<CheckCircle2Icon aria-hidden="true" className="size-4" />
														)}
														<span>{mutation === "save" ? "保存中…" : "确认保存到当前课程"}</span>
													</Button>
												</div>
											</div>
										) : (
											<div className="flex flex-wrap items-center justify-end gap-2">
												<Button
													ref={parseButtonRef}
													type="button"
													variant="outline"
													data-testid="course-feedback-parse"
													disabled={importBusy || mutation !== null}
													onClick={handlePreviewFeedback}
													className="min-h-11 sm:min-h-9"
												>
													{importBusy && (
														<Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
													)}
													<span>{importBusy ? "读取中…" : "预览反馈"}</span>
												</Button>
											</div>
										)}
									</div>
								)}

								{actionError && (
									<div
										role="alert"
										data-testid="course-feedback-action-error"
										className="mt-3 flex items-start gap-2 rounded-lg border border-[var(--lh-error)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm text-[var(--lh-error)]"
									>
										<AlertCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
										<span>{actionError}</span>
									</div>
								)}

								<div data-testid="course-feedback-list" className="mt-3">
									{feedback.length === 0 ? (
										<p className="text-sm text-[var(--text-secondary)]">
											还没有保存的反馈。
										</p>
									) : (
										<div className="divide-y divide-[var(--border-hairline)] rounded-lg border border-[var(--border-hairline)]">
											{feedback.map((item, index) => (
												<article
													key={`${item.createdAt}-${index}`}
													data-testid={`course-feedback-item-${index}`}
													className="space-y-2 px-3.5 py-3"
												>
													<div className="flex flex-wrap items-start justify-between gap-2">
														<p className="lh-tabular text-xs text-[var(--text-muted)]">
															{formatCoachingTimestamp(item.createdAt)}
														</p>
														<InlineRemoveConfirm
															ariaLabel={`移除第 ${index + 1} 条反馈`}
															testIdPrefix={`course-feedback-remove-${index}`}
															disabled={mutation !== null}
															onConfirm={() => mutateFeedback("remove", item)}
														/>
													</div>
													{item.comments.length === 0 ? (
														<p className="text-xs text-[var(--text-muted)]">这条反馈没有建议内容。</p>
													) : (
														<ul className="space-y-2">
															{item.comments.map((comment, commentIndex) => (
																<li key={`${comment.topicRef}-${commentIndex}`}>
																	<p className="break-words text-xs font-medium text-[var(--text-muted)]">
																		{resolveCoachingTopicTitle(report.topics, comment.topicRef)}
																	</p>
																	<p className="mt-0.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--text-primary)]">
																		{comment.text}
																	</p>
																</li>
															))}
														</ul>
													)}
												</article>
											))}
										</div>
									)}
								</div>
							</div>
						</div>
					) : null}
				</section>
			)}
		</div>
	);
}
