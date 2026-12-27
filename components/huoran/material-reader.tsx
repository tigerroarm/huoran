"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	AlertCircleIcon,
	AlertTriangleIcon,
	BookOpenIcon,
	CheckIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	ClipboardCheckIcon,
	DownloadIcon,
	GraduationCapIcon,
	Link2Icon,
	ListTreeIcon,
	Loader2Icon,
	MessageSquareTextIcon,
	PencilLineIcon,
	QuoteIcon,
	RefreshCwIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import { ConfirmInline } from "@/components/huoran/confirm-inline";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MaterialKindIcon } from "./material-kind-icon";
import {
	buildMaterialUrl,
	buildOriginalDownloadUrl,
	clampLine,
	computeLineWindow,
	DEFAULT_WINDOW_LINES,
	findPageForLine,
	findSectionForLine,
	formatMaterialSize,
	isMaterialTextReviewable,
	MATERIAL_KIND_LABELS,
	parseMaterialDocument,
	parseMaterialReviewNotice,
	requiresMaterialReview,
	resolveMaterialKind,
	resolveMaterialRevision,
	stripMaterialReviewNotice,
	validatePdfPageMarkers,
	withResolvedMaterialRevision,
	type MaterialDetailResponse,
	type MaterialItem,
	type MaterialLineFocus,
	type MaterialSection,
	type MaterialTextSelection,
} from "./material-types";

interface MaterialReviewDraft {
	baseRevision: string;
	/** 进入编辑或重新读取最新版本时的基线正文，用于扫描 PDF 提交前比对 --- Page N --- 分隔行。 */
	baselineText: string;
	text: string;
	saving: boolean;
	loadingLatest: boolean;
	error: string | null;
	conflict: boolean;
	pageMarkerIssue: boolean;
	notice: string | null;
}

/**
 * 资料原文阅读与定位区：
 * - 长文自动分窗渲染（默认每屏 200 行），同时支持精确按页、按行与按目录定位；
 * - 捕获阅读区实际选中的原文文本（并支持键盘选中单行/章节），用于定向讲解与出题；
 * - 严格遵守 DESIGN.md：纸墨哑光层次、4px 刻度、语义 token、移动端 44px 触控目标。
 */
export function MaterialReader({
	material,
	text,
	loading,
	error,
	highlightedLine,
	lineFocus,
	selection,
	chatBusy,
	chatError,
	onRetry,
	onJumpToLine,
	onSelectionChange,
	onAskChat,
	onOpenCourseDialog,
	onDeleteMaterial,
	onMaterialUpdated,
}: {
	material: MaterialItem;
	text: string;
	loading: boolean;
	error: string | null;
	highlightedLine: number | null;
	lineFocus?: MaterialLineFocus;
	selection: MaterialTextSelection | null;
	chatBusy: boolean;
	chatError: string | null;
	onRetry: () => void;
	onJumpToLine: (line: number, page?: number) => void;
	onSelectionChange: (next: MaterialTextSelection | null) => void;
	onAskChat: (mode: "explain" | "practice") => void;
	onOpenCourseDialog: () => void;
	onDeleteMaterial: () => Promise<void>;
	onMaterialUpdated: (material: MaterialItem, text: string) => void;
}) {
	const parsed = useMemo(
		() => parseMaterialDocument(text, material.sections),
		[text, material.sections],
	);
	const materialKind = resolveMaterialKind(material);
	const reviewPending = requiresMaterialReview(material);
	const reviewable = isMaterialTextReviewable(material);
	// 待核对状态只认服务端 needsReview；首行提示文字只用于展示与编辑时剔除，不参与状态推断。
	const reviewNoticeDetail = useMemo(() => {
		if (!reviewPending) return null;
		return parseMaterialReviewNotice(parsed.lines[0] ?? "");
	}, [reviewPending, parsed.lines]);

	const [reviewDrafts, setReviewDrafts] = useState<Record<string, MaterialReviewDraft>>({});
	const reviewDraftsRef = useRef(reviewDrafts);
	reviewDraftsRef.current = reviewDrafts;
	const saveSeqRef = useRef<Record<string, number>>({});
	const reloadSeqRef = useRef<Record<string, number>>({});
	const reviewTextareaRef = useRef<HTMLTextAreaElement>(null);
	const reviewTriggerRef = useRef<HTMLButtonElement>(null);
	const currentMaterialIdRef = useRef(material.id);
	currentMaterialIdRef.current = material.id;
	const activeReviewDraft = reviewDrafts[material.id] ?? null;
	const editingReview = activeReviewDraft !== null;

	const commitReviewDrafts = useCallback((next: Record<string, MaterialReviewDraft>) => {
		reviewDraftsRef.current = next;
		setReviewDrafts(next);
	}, []);

	const updateReviewDraft = useCallback(
		(id: string, updater: (draft: MaterialReviewDraft) => MaterialReviewDraft) => {
			const current = reviewDraftsRef.current[id];
			if (!current) return;
			commitReviewDrafts({ ...reviewDraftsRef.current, [id]: updater(current) });
		},
		[commitReviewDrafts],
	);

	// 切换资料时改稿仍按资料 id 留在各自槽位；重新进入编辑态时把焦点交回文本框。
	useEffect(() => {
		if (!editingReview) return;
		const input = reviewTextareaRef.current;
		if (input && typeof input.focus === "function") input.focus();
	}, [material.id, editingReview]);

	const startReviewEdit = () => {
		if (loading) return;
		const id = material.id;
		if (reviewDraftsRef.current[id]) return;
		const editableText = stripMaterialReviewNotice(text);
		commitReviewDrafts({
			...reviewDraftsRef.current,
			[id]: {
				baseRevision: typeof material.revision === "string" ? material.revision.trim() : "",
				baselineText: editableText,
				text: editableText,
				saving: false,
				loadingLatest: false,
				error: null,
				conflict: false,
				pageMarkerIssue: false,
				notice: null,
			},
		});
		onSelectionChange(null);
	};

	const cancelReviewEdit = () => {
		const draft = reviewDraftsRef.current[material.id];
		if (!draft || draft.saving || draft.loadingLatest) return;
		saveSeqRef.current[material.id] = (saveSeqRef.current[material.id] ?? 0) + 1;
		reloadSeqRef.current[material.id] = (reloadSeqRef.current[material.id] ?? 0) + 1;
		const next = { ...reviewDraftsRef.current };
		delete next[material.id];
		commitReviewDrafts(next);
		if (typeof window !== "undefined") {
			window.setTimeout(() => reviewTriggerRef.current?.focus(), 0);
		}
	};

	const updateReviewText = (value: string) => {
		const draft = reviewDraftsRef.current[material.id];
		if (!draft || draft.saving || draft.loadingLatest) return;
		updateReviewDraft(material.id, (current) => ({
			...current,
			text: value,
			error: current.conflict ? current.error : null,
			pageMarkerIssue: false,
			notice: null,
		}));
	};

	const confirmReviewText = async () => {
		const draft = reviewDraftsRef.current[material.id];
		if (!draft || draft.saving || draft.loadingLatest) return;
		const materialId = material.id;
		if (!draft.baseRevision) {
			updateReviewDraft(materialId, (current) => ({
				...current,
				error: "缺少资料版本信息，无法确认；请重新读取最新内容后再试。",
				conflict: false,
				pageMarkerIssue: false,
				notice: null,
			}));
			return;
		}
		// 扫描 PDF 提交前做轻量分隔行预检：明确识别误删/新增/重复/调换页眉时提示恢复，绝不修改草稿；后端仍做最终校验。
		if (materialKind === "pdf") {
			const pageIssue = validatePdfPageMarkers(draft.baselineText, draft.text);
			if (pageIssue) {
				updateReviewDraft(materialId, (current) => ({
					...current,
					error: pageIssue.message,
					conflict: false,
					pageMarkerIssue: true,
					notice: null,
				}));
				return;
			}
		}
		const seq = (saveSeqRef.current[materialId] ?? 0) + 1;
		saveSeqRef.current[materialId] = seq;
		const submittedText = draft.text;
		updateReviewDraft(materialId, (current) => ({
			...current,
			saving: true,
			error: null,
			conflict: false,
			pageMarkerIssue: false,
			notice: null,
		}));
		try {
			const response = await fetch("/api/huoran/materials", {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ id: materialId, revision: draft.baseRevision, text: submittedText }),
			});
			if (saveSeqRef.current[materialId] !== seq) return;
			const data = (await response.json().catch(() => null)) as
				| (Partial<MaterialDetailResponse> & { error?: unknown })
				| null;
			if (saveSeqRef.current[materialId] !== seq) return;
			if (response.status === 409) {
				updateReviewDraft(materialId, (current) => ({
					...current,
					saving: false,
					conflict: true,
					pageMarkerIssue: false,
					error: "另一个窗口已更新这份资料，当前改稿已保留；请先读取最新版本，再确认是否替换。",
					notice: null,
				}));
				return;
			}
			if (!response.ok) {
				const serverMessage = data && typeof data.error === "string" ? data.error.trim() : "";
				updateReviewDraft(materialId, (current) => ({
					...current,
					saving: false,
					pageMarkerIssue: false,
					error: serverMessage ? `${serverMessage}（改稿已保留）` : "保存失败，改稿已保留，请重试。",
				}));
				return;
			}
			if (
				!data
				|| !data.material
				|| data.material.id !== materialId
				|| typeof data.text !== "string"
			) {
				updateReviewDraft(materialId, (current) => ({
					...current,
					saving: false,
					pageMarkerIssue: false,
					error: "保存结果异常，改稿已保留，请重试。",
				}));
				return;
			}
			const confirmedBase = withResolvedMaterialRevision(data.material, data.sourceRevision);
			const confirmedRevision = typeof confirmedBase.revision === "string"
				? confirmedBase.revision
				: (typeof data.sourceRevision === "string" && data.sourceRevision.trim()
					? data.sourceRevision.trim()
					: draft.baseRevision);
			const confirmedMaterial: MaterialItem = {
				...confirmedBase,
				needsReview: false,
				...(confirmedRevision ? { revision: confirmedRevision } : {}),
			};
			const next = { ...reviewDraftsRef.current };
			delete next[materialId];
			commitReviewDrafts(next);
			onMaterialUpdated(confirmedMaterial, data.text);
			if (currentMaterialIdRef.current === materialId && typeof window !== "undefined") {
				window.setTimeout(() => reviewTriggerRef.current?.focus(), 0);
			}
		} catch {
			if (saveSeqRef.current[materialId] !== seq) return;
			updateReviewDraft(materialId, (current) => ({
				...current,
				saving: false,
				pageMarkerIssue: false,
				error: "网络异常，改稿已保留，请重试。",
			}));
		}
	};

	const reloadLatestReviewText = async () => {
		const draft = reviewDraftsRef.current[material.id];
		if (!draft || draft.saving || draft.loadingLatest) return;
		const materialId = material.id;
		const seq = (reloadSeqRef.current[materialId] ?? 0) + 1;
		reloadSeqRef.current[materialId] = seq;
		updateReviewDraft(materialId, (current) => ({
			...current,
			loadingLatest: true,
			error: null,
			pageMarkerIssue: false,
			notice: null,
		}));
		try {
			const response = await fetch(`/api/huoran/materials?id=${encodeURIComponent(materialId)}`);
			if (reloadSeqRef.current[materialId] !== seq) return;
			const data = (await response.json().catch(() => null)) as
				| (Partial<MaterialDetailResponse> & { error?: unknown })
				| null;
			if (reloadSeqRef.current[materialId] !== seq) return;
			if (
				!response.ok
				|| !data
				|| !data.material
				|| data.material.id !== materialId
				|| typeof data.text !== "string"
			) {
				const serverMessage = data && typeof data.error === "string" ? data.error.trim() : "";
				updateReviewDraft(materialId, (current) => ({
					...current,
					loadingLatest: false,
					conflict: true,
					pageMarkerIssue: false,
					error: serverMessage
						? `读取最新内容失败：${serverMessage}；改稿已保留。`
						: "读取最新内容失败，改稿已保留，请重试。",
					notice: null,
				}));
				return;
			}
			const latestMaterial = withResolvedMaterialRevision(data.material, data.sourceRevision);
			const latestBaseline = stripMaterialReviewNotice(data.text);
			updateReviewDraft(materialId, (current) => ({
				...current,
				baseRevision: typeof latestMaterial.revision === "string" ? latestMaterial.revision : "",
				baselineText: latestBaseline,
				loadingLatest: false,
				conflict: false,
				pageMarkerIssue: false,
				error: null,
				notice: "已读取最新版本，你的改稿仍保留；再次点击“确认无误”将用改稿替换。",
			}));
			onMaterialUpdated(latestMaterial, data.text);
		} catch {
			if (reloadSeqRef.current[materialId] !== seq) return;
			updateReviewDraft(materialId, (current) => ({
				...current,
				loadingLatest: false,
				conflict: true,
				pageMarkerIssue: false,
				error: "网络异常，未能读取最新内容，改稿已保留。",
				notice: null,
			}));
		}
	};

	// 窗口锚点独立受控，既响应外部 /materials?id=&line= 定位，也支持翻屏浏览长文。
	const [windowAnchor, setWindowAnchor] = useState<number>(highlightedLine ?? 1);
	const [lineInput, setLineInput] = useState<string>(highlightedLine ? String(highlightedLine) : "");
	const [tocOpen, setTocOpen] = useState(true);
	const [copiedLink, setCopiedLink] = useState(false);

	const contentRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		setWindowAnchor(highlightedLine ?? 1);
		setLineInput(highlightedLine ? String(highlightedLine) : "");
	}, [material.id, highlightedLine]);

	const lineWindow = useMemo(
		() => computeLineWindow(parsed.totalLines, windowAnchor, DEFAULT_WINDOW_LINES),
		[parsed.totalLines, windowAnchor],
	);

	const activeLine = highlightedLine ?? lineWindow.startLine;
	const activeSection = useMemo(
		() => findSectionForLine(material.sections, activeLine),
		[material.sections, activeLine],
	);
	const activePage = useMemo(
		() => findPageForLine(parsed.pages, activeLine),
		[parsed.pages, activeLine],
	);

	// 当外部或目录触发行定位且文本已就绪时，滚动到目标行。
	useEffect(() => {
		if (!highlightedLine || loading || !contentRef.current) return;
		const target = contentRef.current.querySelector<HTMLElement>(`[data-line="${highlightedLine}"]`);
		if (!target) return;
		const mark = target.querySelector<HTMLElement>("[data-line-focus]");
		const align = () => (mark ?? target).scrollIntoView?.({ block: "center", inline: "nearest", behavior: "auto" });
		align();
		if (!mark || typeof ResizeObserver === "undefined") return;

		// 初次加载时侧栏展开和字体替换会让同一长行重新换行。只跟随开场排版，不抢用户的滚动。
		const observer = new ResizeObserver(align);
		const interactions = ["wheel", "keydown", "pointerdown", "touchstart"];
		const stop = () => {
			observer.disconnect();
			window.clearTimeout(expiry);
			for (const event of interactions) window.removeEventListener(event, stop, true);
		};
		const expiry = window.setTimeout(stop, 1000);
		for (const event of interactions) window.addEventListener(event, stop, { capture: true, passive: true });
		observer.observe(target);
		return stop;
	}, [highlightedLine, lineFocus, loading, lineWindow.startLine, lineWindow.endLine]);

	// 捕获用户在阅读容器内实际划选的原文文本，同时解析所在行号、页码与章节。
	const captureDomSelection = useCallback(() => {
		const container = contentRef.current;
		if (!container || typeof window === "undefined" || !window.getSelection) return;
		const sel = window.getSelection();
		if (!sel || sel.isCollapsed) return;
		const raw = sel.toString().trim();
		if (!raw) return;

		const anchorNode = sel.anchorNode;
		const focusNode = sel.focusNode;
		if (!anchorNode || !focusNode) return;
		if (!container.contains(anchorNode) || !container.contains(focusNode)) return;

		const readLineNumber = (node: Node | null): number | undefined => {
			let current: Node | null = node;
			while (current && current !== container) {
				if (current instanceof HTMLElement) {
					const attr = current.getAttribute("data-line");
					if (attr && /^\d+$/.test(attr)) return Number(attr);
				}
				current = current.parentNode;
			}
			return undefined;
		};

		const aLine = readLineNumber(anchorNode);
		const fLine = readLineNumber(focusNode);
		const lineStart = aLine !== undefined && fLine !== undefined ? Math.min(aLine, fLine) : aLine ?? fLine;
		const lineEnd = aLine !== undefined && fLine !== undefined ? Math.max(aLine, fLine) : aLine ?? fLine;
		const page = lineStart !== undefined ? findPageForLine(parsed.pages, lineStart) : undefined;
		const sectionTitle = lineStart !== undefined ? findSectionForLine(material.sections, lineStart)?.title : undefined;

		onSelectionChange({
			text: raw,
			...(lineStart !== undefined ? { lineStart } : {}),
			...(lineEnd !== undefined ? { lineEnd } : {}),
			...(page !== undefined ? { page } : {}),
			...(sectionTitle ? { sectionTitle } : {}),
		});
	}, [material.sections, onSelectionChange, parsed.pages]);

	useEffect(() => {
		if (typeof document === "undefined") return;
		const onDocSelectionChange = () => captureDomSelection();
		document.addEventListener("selectionchange", onDocSelectionChange);
		return () => document.removeEventListener("selectionchange", onDocSelectionChange);
	}, [captureDomSelection]);

	const handleLineSubmit = () => {
		if (parsed.totalLines === 0) return;
		const parsedNum = Number(lineInput.trim());
		if (!Number.isFinite(parsedNum) || parsedNum < 1) return;
		const target = clampLine(parsedNum, parsed.totalLines);
		setWindowAnchor(target);
		onJumpToLine(target, findPageForLine(parsed.pages, target));
	};

	const handlePageSelect = (pageNumber: number) => {
		const targetPage = parsed.pages.find((item) => item.page === pageNumber);
		if (!targetPage) return;
		const firstContentLine = parsed.pageBreakAtLine.has(targetPage.startLine)
			? Math.min(parsed.totalLines, targetPage.startLine + 1)
			: targetPage.startLine;
		setWindowAnchor(firstContentLine);
		onJumpToLine(firstContentLine, pageNumber);
	};

	const handleSectionJump = (section: MaterialSection) => {
		const target = clampLine(section.line, Math.max(1, parsed.totalLines || section.line));
		setWindowAnchor(target);
		onJumpToLine(target, section.page ?? findPageForLine(parsed.pages, target));
	};

	const handleSelectSingleLine = (lineNo: number, content: string) => {
		const trimmed = content.trim();
		if (!trimmed) return;
		onSelectionChange({
			text: trimmed,
			lineStart: lineNo,
			lineEnd: lineNo,
			page: findPageForLine(parsed.pages, lineNo),
			sectionTitle: findSectionForLine(material.sections, lineNo)?.title,
		});
	};

	const handleCopyCitationLink = async () => {
		const currentRevision = resolveMaterialRevision(material);
		const relative = buildMaterialUrl({
			id: material.id,
			line: activeLine,
			...(currentRevision ? { revision: currentRevision } : {}),
		});
		const fullUrl = typeof window !== "undefined" && window.location?.origin
			? `${window.location.origin}${relative}`
			: relative;
		try {
			await navigator.clipboard?.writeText(fullUrl);
			setCopiedLink(true);
			window.setTimeout(() => setCopiedLink(false), 1600);
		} catch {
			// 无剪贴板权限时仍保持静默不报错，用户可从地址栏直接复制。
		}
	};

	const goPrevWindow = () => {
		if (lineWindow.startLine <= 1) return;
		const nextStart = Math.max(1, lineWindow.startLine - DEFAULT_WINDOW_LINES);
		setWindowAnchor(nextStart + Math.floor(DEFAULT_WINDOW_LINES * 0.25));
	};

	const goNextWindow = () => {
		if (lineWindow.endLine >= parsed.totalLines) return;
		const nextStart = Math.min(parsed.totalLines, lineWindow.endLine + 1);
		setWindowAnchor(nextStart + Math.floor(DEFAULT_WINDOW_LINES * 0.25));
	};

	const visibleLines = useMemo(() => {
		if (parsed.totalLines === 0 || lineWindow.endLine < lineWindow.startLine) return [];
		const slice: Array<{ lineNo: number; content: string; pageBreak?: number }> = [];
		for (let lineNo = lineWindow.startLine; lineNo <= lineWindow.endLine; lineNo++) {
			slice.push({
				lineNo,
				content: parsed.lines[lineNo - 1] ?? "",
				pageBreak: parsed.pageBreakAtLine.get(lineNo),
			});
		}
		return slice;
	}, [parsed.lines, parsed.pageBreakAtLine, parsed.totalLines, lineWindow.startLine, lineWindow.endLine]);

	return (
		<section
			aria-label={`资料阅读：${material.title}`}
			data-testid="material-reader"
			className="min-w-0 space-y-4"
		>
			{/* 资料头条与核心任务操作栏 */}
			<div className="min-w-0 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 sm:p-5">
				<div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
					<div className="min-w-0 space-y-1.5">
						<div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
							<MaterialKindIcon material={material} className="size-3.5" />
							<span>{MATERIAL_KIND_LABELS[materialKind]}</span>
							<span aria-hidden="true">·</span>
							<span className="lh-tabular font-mono">{formatMaterialSize(material.size)}</span>
							{material.sections.length > 0 && (
								<>
									<span aria-hidden="true">·</span>
									<span className="lh-tabular">{material.sections.length} 节</span>
								</>
							)}
							{parsed.totalLines > 0 && (
								<>
									<span aria-hidden="true">·</span>
									<span className="lh-tabular font-mono">{parsed.totalLines} 行</span>
								</>
							)}
							{parsed.pages.length > 0 && (
								<>
									<span aria-hidden="true">·</span>
									<span className="lh-tabular font-mono">{parsed.pages.length} 页</span>
								</>
							)}
							{reviewPending && (
								<span
									data-testid="material-review-badge"
									className="inline-flex items-center gap-1 rounded-md bg-[var(--semantic-stuck-bg)] px-1.5 py-0.5 font-medium text-[var(--semantic-stuck)]"
								>
									<AlertTriangleIcon className="size-3.5" />
									待核对
								</span>
							)}
						</div>
						<h2
							data-testid="material-active-title"
							className="break-words font-ui text-xl font-semibold text-[var(--text-primary)]"
						>
							{material.title}
						</h2>
					</div>

					<div className="flex flex-wrap items-center gap-2">
						<Button
							type="button"
							variant="default"
							size="sm"
							data-testid="material-create-course-btn"
							disabled={reviewPending || editingReview}
							onClick={onOpenCourseDialog}
							className="min-h-11 sm:min-h-8"
						>
							<GraduationCapIcon className="size-4" />
							生成课程
						</Button>

						<Button
							type="button"
							variant="outline"
							size="sm"
							data-testid="material-explain-btn"
							disabled={chatBusy || loading || reviewPending || editingReview}
							onClick={() => onAskChat("explain")}
							className="min-h-11 sm:min-h-8"
						>
							{chatBusy ? <Loader2Icon className="size-4 animate-spin" /> : <MessageSquareTextIcon className="size-4" />}
							讲解全文
						</Button>

						<Button
							type="button"
							variant="outline"
							size="sm"
							data-testid="material-practice-btn"
							disabled={chatBusy || loading || reviewPending || editingReview}
							onClick={() => onAskChat("practice")}
							className="min-h-11 sm:min-h-8"
						>
							<BookOpenIcon className="size-4" />
							出题
						</Button>

						{reviewable && !reviewPending && !editingReview && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								ref={reviewTriggerRef}
								data-testid="material-review-edit-btn"
								disabled={loading}
								onClick={startReviewEdit}
								className="min-h-11 sm:min-h-8"
							>
								<PencilLineIcon className="size-4" />
								修改文字
							</Button>
						)}

						<Button
							variant="outline"
							size="sm"
							asChild
							className="min-h-11 sm:min-h-8"
						>
							<a
								href={buildOriginalDownloadUrl(material.id)}
								download
								data-testid="material-download-link"
							>
								<DownloadIcon className="size-4" />
								下载原文件
							</a>
						</Button>

						<ConfirmInline
							trigger={
								<span className="inline-flex items-center gap-1.5">
									<Trash2Icon className="size-4" />
									<span className="sr-only sm:not-sr-only">删除</span>
								</span>
							}
							ariaLabel={`删除资料 ${material.title}`}
							prompt="删除后无法恢复"
							confirmLabel="确认删除"
							cancelLabel="取消"
							triggerClassName="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-sm font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--semantic-stuck)] sm:min-h-8"
							onConfirm={onDeleteMaterial}
						/>
					</div>
				</div>

				{reviewPending && !editingReview && (
					<div
						data-testid="material-review-banner"
						className="mt-4 flex flex-col gap-3 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] p-3 sm:flex-row sm:items-center sm:justify-between"
					>
						<div className="flex min-w-0 items-start gap-2">
							<AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-[var(--semantic-stuck)]" />
							<div className="min-w-0">
								<p className="text-sm font-medium text-[var(--semantic-stuck)]">识别文字待核对</p>
								<p className="mt-0.5 break-words text-xs leading-relaxed text-[var(--text-secondary)]">
									{materialKind === "image"
										? "请对照原图检查识别结果；"
										: materialKind === "pdf"
											? "识别文字可能有误，请下载原件对照核对，校对时不要修改分隔行 --- Page N ---；"
											: "请结合原视频检查转写结果；"}
									确认无误后才能用于讲解、出题和生成课程。
								</p>
							</div>
						</div>
						<Button
							type="button"
							variant="default"
							size="sm"
							ref={reviewTriggerRef}
							data-testid="material-review-start-btn"
							disabled={loading}
							onClick={startReviewEdit}
							className="min-h-11 shrink-0 sm:min-h-8"
						>
							<PencilLineIcon className="size-4" />
							核对文字
						</Button>
					</div>
				)}

				{/* 定位控制条：按页 / 按行 / 目录开关 / 复制引用链接 */}
				<div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] pt-4">
					{material.sections.length > 0 && (
						<Button
							type="button"
							variant={tocOpen ? "secondary" : "outline"}
							size="sm"
							aria-expanded={tocOpen}
							data-testid="material-toc-toggle"
							onClick={() => setTocOpen((prev) => !prev)}
							className="min-h-11 sm:min-h-8"
						>
							<ListTreeIcon className="size-4" />
							目录
						</Button>
					)}

					{parsed.pages.length > 0 && (
						<label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
							<span>页码</span>
							<select
								aria-label="按页码定位"
								data-testid="material-page-select"
								value={activePage ?? parsed.pages[0]?.page ?? ""}
								onChange={(event) => handlePageSelect(Number(event.target.value))}
								className="lh-tabular h-11 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)] sm:h-8"
							>
								{parsed.pages.map((p) => (
									<option key={p.page} value={p.page}>
										第 {p.page} 页
									</option>
								))}
							</select>
						</label>
					)}

					<form
						className="inline-flex items-center gap-1.5"
						onSubmit={(event) => {
							event.preventDefault();
							handleLineSubmit();
						}}
					>
						<label htmlFor="material-line-jump" className="text-xs text-[var(--text-secondary)]">
							行号
						</label>
						<input
							id="material-line-jump"
							type="number"
							min={1}
							max={Math.max(1, parsed.totalLines)}
							data-testid="material-line-input"
							value={lineInput}
							onChange={(event) => setLineInput(event.target.value)}
							placeholder={parsed.totalLines > 0 ? `1–${parsed.totalLines}` : "行号"}
							className="lh-tabular h-11 w-20 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 font-mono text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] sm:h-8 sm:w-24"
						/>
						<Button
							type="submit"
							variant="outline"
							size="sm"
							data-testid="material-line-jump-btn"
							disabled={parsed.totalLines === 0}
							className="min-h-11 sm:min-h-8"
						>
							定位
						</Button>
					</form>

					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={() => void handleCopyCitationLink()}
						className="ml-auto min-h-11 text-[var(--text-secondary)] sm:min-h-8"
					>
						{copiedLink ? <ClipboardCheckIcon className="size-4 text-[var(--semantic-mastered)]" /> : <Link2Icon className="size-4" />}
						{copiedLink ? "已复制链接" : "复制链接"}
					</Button>
				</div>

				{/* 选中文本定向问答状态栏 */}
				{selection && !loading && (
					<div
						data-testid="material-selection-bar"
						className="mt-4 flex flex-col gap-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3 sm:flex-row sm:items-center sm:justify-between sm:p-3.5"
					>
						<div className="min-w-0 flex-1 space-y-1">
							<div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
								<QuoteIcon className="size-3.5 text-[var(--accent-primary)]" />
								<span className="font-medium text-[var(--text-primary)]">已选原文</span>
								<span className="lh-tabular font-mono">{selection.text.length} 字</span>
								{selection.page !== undefined && <span className="lh-tabular">第 {selection.page} 页</span>}
								{selection.lineStart !== undefined && (
									<span className="lh-tabular font-mono">
										第 {selection.lineStart}{selection.lineEnd && selection.lineEnd > selection.lineStart ? `–${selection.lineEnd} 行` : " 行"}
									</span>
								)}
							</div>
							<p
								data-testid="material-selection-preview"
								className="line-clamp-2 break-words text-sm text-[var(--text-secondary)]"
							>
								{selection.text}
							</p>
						</div>

						<div className="flex shrink-0 flex-wrap items-center gap-2">
							<Button
								type="button"
								variant="default"
								size="sm"
								data-testid="material-selection-explain-btn"
								disabled={chatBusy || reviewPending || editingReview}
								onClick={() => onAskChat("explain")}
								className="min-h-11 sm:min-h-8"
							>
								讲解选中
							</Button>
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="material-selection-practice-btn"
								disabled={chatBusy || reviewPending || editingReview}
								onClick={() => onAskChat("practice")}
								className="min-h-11 sm:min-h-8"
							>
								出题
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								aria-label="清除选中文本"
								data-testid="material-selection-clear-btn"
								onClick={() => onSelectionChange(null)}
								className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8"
							>
								<XIcon className="size-4" />
							</Button>
						</div>
					</div>
				)}

				{chatError && (
					<p
						role="alert"
						data-testid="material-chat-error"
						className="mt-3 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-3.5 py-2 text-sm text-[var(--semantic-stuck)]"
					>
						{chatError}
					</p>
				)}
			</div>

			{/* 目录面板（按需展开，不挤占 1280px 下的阅读列宽） */}
			{tocOpen && material.sections.length > 0 && (
				<nav
					aria-label="资料目录"
					data-testid="material-toc"
					className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4"
				>
					<div className="mb-2.5 flex items-center justify-between gap-2">
						<span className="text-xs font-medium text-[var(--text-muted)]">目录</span>
						{activeSection && (
							<span className="min-w-0 flex-1 truncate text-right text-xs text-[var(--text-secondary)]">
								当前：{activeSection.title}
							</span>
						)}
					</div>
					<ol className="grid max-h-56 gap-1.5 overflow-y-auto sm:grid-cols-2">
						{material.sections.map((section, idx) => {
							const isCurrent = activeSection?.line === section.line && activeSection?.title === section.title;
							return (
								<li key={`${section.line}-${idx}`}>
									<button
										type="button"
										data-testid={`material-section-${idx}`}
										onClick={() => handleSectionJump(section)}
										className={cn(
											"flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-left text-sm transition-colors sm:min-h-9",
											isCurrent
												? "bg-[var(--bg-canvas)] font-medium text-[var(--text-primary)] ring-1 ring-[var(--border-strong)]"
												: "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
										)}
									>
										<span className="min-w-0 flex-1 truncate">{section.title}</span>
										<span className="lh-tabular shrink-0 font-mono text-xs text-[var(--text-muted)]">
											{section.page !== undefined ? `第 ${section.page} 页 · ` : ""}第 {section.line} 行
										</span>
									</button>
								</li>
							);
						})}
					</ol>
				</nav>
			)}

			{/* 原文阅读主面板 */}
			<div className="min-w-0 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
				<div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-2.5 text-xs text-[var(--text-muted)]">
					<span>
						{activeReviewDraft
							? "核对并编辑识别文字，确认后更新正文。"
							: reviewPending
								? "识别文字可先阅读；核对确认后再讲解、出题或生成课程。"
								: "划选原文即可讲解或出题，也可点右侧“选用”。"}
					</span>
					{lineWindow.windowed && (
						<span data-testid="material-window-status" className="lh-tabular font-mono text-[var(--text-secondary)]">
							第 {lineWindow.startLine}–{lineWindow.endLine} 行 · 共 {parsed.totalLines} 行
						</span>
					)}
				</div>

				{loading ? (
					<div data-testid="material-reader-loading" className="space-y-3 p-6">
						<div className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
							<Loader2Icon className="size-4 animate-spin" />
							<span>
								{materialKind === "image"
									? "正在识别图片文字…"
									: materialKind === "video"
										? "正在提取视频文字…"
										: "正在读取…"}
							</span>
						</div>
						<div className="h-4 w-3/4 rounded bg-[var(--bg-elevated)]" />
						<div className="h-4 w-full rounded bg-[var(--bg-elevated)]" />
						<div className="h-4 w-5/6 rounded bg-[var(--bg-elevated)]" />
					</div>
				) : activeReviewDraft ? (
					<div data-testid="material-review-editor" className="min-w-0 p-3 sm:p-5">
						<h3 className="text-sm font-medium text-[var(--text-primary)]">核对并编辑识别文字</h3>
						<p className="mt-0.5 break-words text-xs leading-relaxed text-[var(--text-muted)]">
							{materialKind === "pdf"
								? reviewPending
									? "识别文字可能有误，请下载原件对照修改；校对时不要修改分隔行 --- Page N ---，确认无误后会更新正文并保留原件。"
									: "可继续修改已确认的文字；校对时不要修改分隔行 --- Page N ---，确认后更新正文并保留原件。"
								: reviewPending
									? materialKind === "image"
										? "对照原图修改识别结果；确认无误后会更新正文并保留原件。"
										: "结合原视频修改转写结果；确认无误后会更新正文并保留原件。"
									: "可继续修改已确认的文字；确认后更新正文并保留原件。"}
						</p>
						<textarea
							ref={reviewTextareaRef}
							rows={12}
							aria-label="编辑识别文字"
							data-testid="material-review-textarea"
							value={activeReviewDraft.text}
							disabled={activeReviewDraft.saving || activeReviewDraft.loadingLatest}
							onChange={(event) => updateReviewText(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Escape" && !activeReviewDraft.saving && !activeReviewDraft.loadingLatest) {
									event.preventDefault();
									event.stopPropagation();
									cancelReviewEdit();
								}
							}}
							className="mt-3 min-h-40 max-h-[55dvh] w-full max-w-full min-w-0 resize-y overflow-x-auto rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2.5 font-prose text-sm leading-relaxed text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent-primary)] disabled:opacity-60"
						/>

						{activeReviewDraft.loadingLatest && (
							<p role="status" className="mt-2 text-xs text-[var(--text-muted)]">
								正在读取最新版本…
							</p>
						)}

						{activeReviewDraft.error && (
							<div
								role="alert"
								data-testid="material-review-error"
								data-conflict={activeReviewDraft.conflict ? "true" : undefined}
								data-page-marker-error={activeReviewDraft.pageMarkerIssue ? "true" : undefined}
								className="mt-3 flex flex-col gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-3 py-2.5 text-sm text-[var(--semantic-stuck)] sm:flex-row sm:items-center sm:justify-between"
							>
								<p className="flex min-w-0 items-start gap-2 break-words">
									<AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
									<span className="min-w-0 break-words">{activeReviewDraft.error}</span>
								</p>
								{activeReviewDraft.conflict && (
									<Button
										type="button"
										variant="outline"
										size="sm"
										data-testid="material-review-reload-btn"
										disabled={activeReviewDraft.saving || activeReviewDraft.loadingLatest}
										onClick={() => void reloadLatestReviewText()}
										className="min-h-11 shrink-0 sm:min-h-8"
									>
										{activeReviewDraft.loadingLatest
											? <Loader2Icon className="size-4 animate-spin" />
											: <RefreshCwIcon className="size-4" />}
										读取最新版本
									</Button>
								)}
							</div>
						)}

						{activeReviewDraft.notice && (
							<p
								role="status"
								data-testid="material-review-status"
								className="mt-2 text-xs text-[var(--text-muted)]"
							>
								{activeReviewDraft.notice}
							</p>
						)}

						<div className="mt-3 flex flex-wrap items-center justify-end gap-2">
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="material-review-cancel-btn"
								disabled={activeReviewDraft.saving || activeReviewDraft.loadingLatest}
								onClick={cancelReviewEdit}
								className="min-h-11 sm:min-h-8"
							>
								取消
							</Button>
							<Button
								type="button"
								variant="default"
								size="sm"
								data-testid="material-review-confirm-btn"
								disabled={activeReviewDraft.saving || activeReviewDraft.loadingLatest}
								onClick={() => void confirmReviewText()}
								className="min-h-11 sm:min-h-8"
							>
								{activeReviewDraft.saving
									? <Loader2Icon className="size-4 animate-spin" />
									: <CheckIcon className="size-4" />}
								{activeReviewDraft.saving ? "正在确认…" : "确认无误"}
							</Button>
						</div>
					</div>
				) : error ? (
					<div data-testid="material-reader-error" className="flex flex-col items-start gap-3 p-6">
						<p role="alert" className="text-sm text-[var(--semantic-stuck)]">
							{error}
						</p>
						<Button type="button" variant="outline" size="sm" onClick={onRetry} className="min-h-11 sm:min-h-8">
							<RefreshCwIcon className="size-4" />
							重试
						</Button>
					</div>
				) : parsed.totalLines === 0 ? (
					<div data-testid="material-reader-empty" className="p-5 sm:p-8 text-center text-sm text-[var(--text-muted)]">
						这份资料没有可读文字，可下载原文件查看。
					</div>
				) : (
					<>
						{lineWindow.windowed && lineWindow.startLine > 1 && (
							<div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2">
								<Button
									type="button"
									variant="outline"
									size="sm"
									data-testid="material-prev-window-btn"
									onClick={goPrevWindow}
									className="min-h-11 sm:min-h-8"
								>
									<ChevronLeftIcon className="size-4" />
									上一段
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									onClick={() => setWindowAnchor(1)}
									className="min-h-11 sm:min-h-8"
								>
									回到开头
								</Button>
							</div>
						)}

						<div
							ref={contentRef}
							data-testid="material-lines-container"
							onMouseUp={captureDomSelection}
							onKeyUp={captureDomSelection}
							className="lh-prose divide-y divide-[var(--border-hairline)]/40 px-2 py-2 sm:px-4"
						>
							{visibleLines.map(({ lineNo, content, pageBreak }) => {
								const isHighlighted = highlightedLine === lineNo;
								const focus = isHighlighted && lineFocus && lineFocus.end <= content.length
									&& !/[\uDC00-\uDFFF]/.test(content[lineFocus.start] ?? "")
									&& !/[\uDC00-\uDFFF]/.test(content[lineFocus.end] ?? "") ? lineFocus : undefined;
								const isSelectedLine = selection?.lineStart === lineNo && selection?.lineEnd === lineNo;
								if (pageBreak !== undefined) {
									return (
										<div
											key={lineNo}
											data-line={lineNo}
											data-page={pageBreak}
											className={cn(
												"flex items-center gap-2 px-1 py-2 text-xs font-medium text-[var(--text-muted)] sm:gap-3 sm:px-2",
												isHighlighted && "bg-[var(--bg-hover)] text-[var(--text-primary)]",
											)}
										>
											<span className="lh-tabular w-8 shrink-0 select-none text-right font-mono text-xs text-[var(--text-muted)] sm:w-12">
												{lineNo}
											</span>
											<span className="h-px flex-1 bg-[var(--border-hairline)]" />
											<span className="lh-tabular shrink-0 font-mono">第 {pageBreak} 页</span>
											<span className="h-px flex-1 bg-[var(--border-hairline)]" />
										</div>
									);
								}
								const reviewDetail = reviewPending && lineNo === 1 ? reviewNoticeDetail : null;
								if (reviewDetail !== null) {
									return (
										<div
											key={lineNo}
											data-line={lineNo}
											data-testid="material-review-notice"
											data-highlighted={isHighlighted ? "true" : undefined}
											className={cn(
												"flex items-start gap-2 rounded-md px-1 py-1.5 sm:gap-3 sm:px-2",
												isHighlighted && "bg-[var(--bg-hover)]",
											)}
										>
											<button
												type="button"
												aria-label={`定位到第 ${lineNo} 行`}
												onClick={() => onJumpToLine(lineNo, findPageForLine(parsed.pages, lineNo))}
												className="lh-tabular mt-1 min-h-11 w-8 shrink-0 cursor-pointer select-none text-right font-mono text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] sm:min-h-0 sm:w-12"
											>
												{lineNo}
											</button>
											<div
												role="note"
												className="flex min-w-0 flex-1 items-start gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--semantic-stuck-bg)] px-3 py-2 text-xs leading-relaxed text-[var(--semantic-stuck)]"
											>
												<AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
												<p className="min-w-0 flex-1 break-words">
													<span className="font-medium">待核对：</span>
													{reviewDetail}
												</p>
											</div>
										</div>
									);
								}
								return (
									<div
										key={lineNo}
										data-line={lineNo}
										data-highlighted={isHighlighted ? "true" : undefined}
										className={cn(
											"group flex items-start gap-2 rounded-md px-1 py-1 transition-colors sm:gap-3 sm:px-2",
											isHighlighted
												? "border-l-2 border-[var(--accent-primary)] bg-[var(--bg-hover)]"
												: "hover:bg-[var(--bg-hover)]/60",
										)}
									>
										<button
											type="button"
											aria-label={`定位到第 ${lineNo} 行`}
											onClick={() => onJumpToLine(lineNo, findPageForLine(parsed.pages, lineNo))}
											className="lh-tabular mt-0.5 min-h-11 w-8 shrink-0 cursor-pointer select-none text-right font-mono text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] sm:min-h-0 sm:w-12"
										>
											{lineNo}
										</button>

										<div className="min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap break-words text-[var(--text-primary)]">
											{focus ? (
												<>{content.slice(0, focus.start)}<mark data-line-focus className="bg-primary text-primary-foreground">{content.slice(focus.start, focus.end)}</mark>{content.slice(focus.end)}</>
											) : content || "\u00A0"}
										</div>

										<div className="flex shrink-0 items-center gap-1">
											{isHighlighted && (
												<span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-xs font-medium text-[var(--accent-primary)]">
													当前
												</span>
											)}
											{content.trim().length > 0 && (
												<button
													type="button"
													aria-label={`选中第 ${lineNo} 行用于问答`}
													data-testid={`material-pick-line-${lineNo}`}
													onClick={() => handleSelectSingleLine(lineNo, content)}
													className={cn(
														"inline-flex min-h-11 cursor-pointer items-center gap-1 rounded px-2 text-xs transition-opacity sm:min-h-7",
														isSelectedLine
															? "bg-[var(--bg-elevated)] text-[var(--accent-primary)] opacity-100"
															: "text-[var(--text-muted)] opacity-100 hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100",
													)}
												>
													{isSelectedLine ? <CheckIcon className="size-3.5" /> : null}
													{isSelectedLine ? "已选" : "选用"}
												</button>
											)}
										</div>
									</div>
								);
							})}
						</div>

						{lineWindow.windowed && lineWindow.endLine < parsed.totalLines && (
							<div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2">
								<span className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
									后面还有 {parsed.totalLines - lineWindow.endLine} 行
								</span>
								<Button
									type="button"
									variant="outline"
									size="sm"
									data-testid="material-next-window-btn"
									onClick={goNextWindow}
									className="min-h-11 sm:min-h-8"
								>
									下一段
									<ChevronRightIcon className="size-4" />
								</Button>
							</div>
						)}
					</>
				)}
			</div>
		</section>
	);
}
