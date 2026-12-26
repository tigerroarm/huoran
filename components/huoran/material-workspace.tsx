"use client";

import { useRouter } from "next/navigation";
import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type ChangeEvent,
	type DragEvent,
} from "react";
import {
	AlertCircleIcon,
	BookOpenIcon,
	FileTextIcon,
	FolderOpenIcon,
	Loader2Icon,
	MessageSquareTextIcon,
	RefreshCwIcon,
	SearchIcon,
	UploadIcon,
	XIcon,
} from "lucide-react";
import { SetupDialog } from "@/components/setup-dialog";
import { selectedModelUnavailable, useModelSetup } from "@/components/setup-cta";
import { SessionStarter } from "@/components/start-session";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { KbSearchResult } from "@/src/core";
import { MaterialCourseDialog } from "./material-course-dialog";
import { MaterialReader } from "./material-reader";
import {
	buildMaterialChatPrompt,
	buildMaterialUrl,
	extractLineNeighborhood,
	findPageForLine,
	findSectionForLine,
	formatMaterialSize,
	isSupportedMaterialFile,
	MATERIAL_ACCEPT_ATTR,
	parseMaterialDocument,
	parseMaterialLocationParams,
	SUPPORTED_MATERIAL_LABELS,
	type KnowledgeSearchResponse,
	type MaterialDetailResponse,
	type MaterialItem,
	type MaterialListResponse,
	type MaterialLocationParams,
	type MaterialTextSelection,
	type MaterialUploadResponse,
} from "./material-types";

export interface MaterialModelSetupOverride {
	configured: boolean;
	zeroKeys: boolean;
	unavailable?: boolean;
	strongSlotIdentity?: string;
}

export interface MaterialWorkspaceProps {
	initialConfigured: boolean;
	initialLocation?: MaterialLocationParams;
	/** 允许由路由壳注入 Next `router.push`，也在单测中无路由器依赖直接断言跳转目标。 */
	navigate?: (href: string) => void;
	/** 仅测试注入模型就绪态时使用；生产环境默认读取全局 ModelCatalogProvider。 */
	modelSetupOverride?: MaterialModelSetupOverride;
}

/**
 * 生产路由客户端包装：向 `MaterialWorkspace` 注入 Next.js App Router 导航。
 */
export function MaterialWorkspacePageClient({
	initialConfigured,
	initialLocation,
}: {
	initialConfigured: boolean;
	initialLocation?: MaterialLocationParams;
}) {
	const router = useRouter();
	const navigate = useCallback((href: string) => {
		router.push(href);
	}, [router]);

	return (
		<MaterialWorkspace
			initialConfigured={initialConfigured}
			initialLocation={initialLocation}
			navigate={navigate}
		/>
	);
}

/**
 * 学习资料主工作区：
 * 左侧负责上传/拖放、资料库浏览与全库检索；右侧聚焦当前资料的目录、按页/按行阅读、
 * 原件下载、选中文本定向问答、以及基于目录生成课程。
 */
export function MaterialWorkspace({
	initialConfigured,
	initialLocation,
	navigate,
	modelSetupOverride,
}: MaterialWorkspaceProps) {
	const modelSetup = useModelSetup(initialConfigured);
	const starterRef = useRef(new SessionStarter());
	const fileInputRef = useRef<HTMLInputElement>(null);
	const detailReqRef = useRef(0);
	const searchReqRef = useRef(0);

	const [materials, setMaterials] = useState<MaterialItem[]>([]);
	const [listLoading, setListLoading] = useState(true);
	const [listError, setListError] = useState<string | null>(null);
	const [filterText, setFilterText] = useState("");

	const [leftTab, setLeftTab] = useState<"library" | "search">(initialLocation?.q ? "search" : "library");
	const [selectedId, setSelectedId] = useState<string | null>(initialLocation?.id ?? null);
	const [activeMaterial, setActiveMaterial] = useState<MaterialItem | null>(null);
	const [activeText, setActiveText] = useState("");
	const [detailLoading, setDetailLoading] = useState(Boolean(initialLocation?.id));
	const [detailError, setDetailError] = useState<string | null>(null);

	const [highlightedLine, setHighlightedLine] = useState<number | null>(initialLocation?.line ?? null);
	const [pendingPage, setPendingPage] = useState<number | null>(
		initialLocation?.line ? null : (initialLocation?.page ?? null),
	);
	const [selection, setSelection] = useState<MaterialTextSelection | null>(null);

	const [dragOver, setDragOver] = useState(false);
	const [uploading, setUploading] = useState(false);
	const [uploadNotice, setUploadNotice] = useState<string | null>(null);
	const [uploadError, setUploadError] = useState<string | null>(null);

	const [searchQuery, setSearchQuery] = useState(initialLocation?.q ?? "");
	const [searchLoading, setSearchLoading] = useState(false);
	const [searchError, setSearchError] = useState<string | null>(null);
	const [searchHits, setSearchHits] = useState<KbSearchResult[]>([]);
	const [hasSearched, setHasSearched] = useState(false);

	const [chatBusy, setChatBusy] = useState(false);
	const [chatError, setChatError] = useState<string | null>(null);
	const [setupOpen, setSetupOpen] = useState(false);
	const [courseDialogOpen, setCourseDialogOpen] = useState(false);

	const goTo = useCallback(
		(href: string) => {
			if (navigate) {
				navigate(href);
				return;
			}
			if (typeof window !== "undefined") {
				window.location.assign(href);
			}
		},
		[navigate],
	);

	// 同步浏览器地址栏为规范的引用定位链接 `/materials?id=...&line=...`，便于复制与刷新还原。
	const syncUrl = useCallback((id: string | null, line?: number | null) => {
		if (typeof window === "undefined" || !window.history?.replaceState) return;
		const nextUrl = id ? buildMaterialUrl({ id, ...(line ? { line } : {}) }) : "/materials";
		try {
			window.history.replaceState(null, "", nextUrl);
		} catch {
			// 受限历史环境中静默跳过。
		}
	}, []);

	const loadMaterialDetail = useCallback(
		async (id: string, opts?: { line?: number | null; page?: number | null; sync?: boolean }) => {
			const reqId = ++detailReqRef.current;
			setSelectedId(id);
			setDetailLoading(true);
			setDetailError(null);
			setSelection(null);
			setChatError(null);
			const nextLine = opts?.line ?? null;
			const nextPage = nextLine ? null : (opts?.page ?? null);
			setHighlightedLine(nextLine);
			setPendingPage(nextPage);

			if (opts?.sync !== false) {
				syncUrl(id, nextLine);
			}

			try {
				const response = await fetch(`/api/huoran/materials?id=${encodeURIComponent(id)}`);
				const data = (await response.json().catch(() => ({}))) as Partial<MaterialDetailResponse> & { error?: string };
				if (reqId !== detailReqRef.current) return;
				if (!response.ok || !data.material) {
					setActiveText("");
					setDetailError(data.error ?? "没能读取这份资料的原文，请稍后重试。");
					setDetailLoading(false);
					return;
				}
				const text = typeof data.text === "string" ? data.text : "";
				setActiveMaterial(data.material);
				setActiveText(text);
				setMaterials((prev) => {
					const exists = prev.some((item) => item.id === data.material!.id);
					return exists
						? prev.map((item) => (item.id === data.material!.id ? data.material! : item))
						: [data.material!, ...prev];
				});

				// 如果 URL 仅指定了页码，原文就绪后自动定位到该页首行。
				if (!nextLine && nextPage) {
					const parsed = parseMaterialDocument(text, data.material.sections);
					const anchor = parsed.pages.find((p) => p.page === nextPage);
					if (anchor) {
						const lineNo = parsed.pageBreakAtLine.has(anchor.startLine)
							? Math.min(parsed.totalLines, anchor.startLine + 1)
							: anchor.startLine;
						setHighlightedLine(lineNo);
						setPendingPage(null);
						syncUrl(id, lineNo);
					}
				}
				setDetailLoading(false);
			} catch {
				if (reqId !== detailReqRef.current) return;
				setActiveText("");
				setDetailError("网络异常，暂时无法读取资料原文。");
				setDetailLoading(false);
			}
		},
		[syncUrl],
	);

	const loadMaterialsList = useCallback(
		async (preferredId?: string | null) => {
			setListLoading(true);
			setListError(null);
			try {
				const response = await fetch("/api/huoran/materials");
				const data = (await response.json().catch(() => ({}))) as Partial<MaterialListResponse> & { error?: string };
				if (!response.ok || !Array.isArray(data.materials)) {
					setListError(data.error ?? "资料列表加载失败，请重试。");
					setListLoading(false);
					return;
				}
				setMaterials(data.materials);
				setListLoading(false);

				const targetId = preferredId ?? selectedId;
				if (targetId) {
					const matched = data.materials.find((item) => item.id === targetId);
					if (matched) setActiveMaterial((prev) => (prev?.id === matched.id ? prev : matched));
					return;
				}
				if (data.materials.length > 0) {
					const first = data.materials[0]!;
					setActiveMaterial(first);
					void loadMaterialDetail(first.id, { sync: false });
				}
			} catch {
				setListError("网络异常，未能获取资料列表。");
				setListLoading(false);
			}
		},
		[loadMaterialDetail, selectedId],
	);

	const runKnowledgeSearch = useCallback(async (rawQuery: string) => {
		const q = rawQuery.trim();
		const reqId = ++searchReqRef.current;
		if (!q) {
			setSearchHits([]);
			setSearchError(null);
			setHasSearched(false);
			setSearchLoading(false);
			return;
		}
		setSearchLoading(true);
		setSearchError(null);
		setHasSearched(true);
		try {
			const response = await fetch(`/api/huoran/knowledge?q=${encodeURIComponent(q)}`);
			const data = (await response.json().catch(() => ({}))) as Partial<KnowledgeSearchResponse> & { error?: string };
			if (reqId !== searchReqRef.current) return;
			if (!response.ok || !Array.isArray(data.results)) {
				setSearchHits([]);
				setSearchError(data.error ?? "检索暂时失败，请稍后再试。");
				setSearchLoading(false);
				return;
			}
			setSearchHits(data.results);
			setSearchLoading(false);
		} catch {
			if (reqId !== searchReqRef.current) return;
			setSearchHits([]);
			setSearchError("网络异常，检索未能完成。");
			setSearchLoading(false);
		}
	}, []);

	// 首次挂载：拉取列表；若 URL 带定位参数，同时加载指定资料并执行初始检索。
	const initializedRef = useRef(false);
	useEffect(() => {
		if (initializedRef.current) return;
		initializedRef.current = true;
		const initId = initialLocation?.id ?? null;
		void loadMaterialsList(initId);
		if (initId) {
			void loadMaterialDetail(initId, {
				line: initialLocation?.line ?? null,
				page: initialLocation?.page ?? null,
				sync: false,
			});
		}
		if (initialLocation?.q) {
			void runKnowledgeSearch(initialLocation.q);
		}
	}, [initialLocation, loadMaterialDetail, loadMaterialsList, runKnowledgeSearch]);

	// 响应浏览器前进/后退时的 `/materials?id=&line=` 定位切换。
	useEffect(() => {
		if (typeof window === "undefined") return;
		const onPopState = () => {
			const params = new URLSearchParams(window.location.search);
			const parsed = parseMaterialLocationParams({
				id: params.get("id"),
				line: params.get("line"),
				page: params.get("page"),
				q: params.get("q"),
			});
			if (parsed.id && parsed.id !== selectedId) {
				void loadMaterialDetail(parsed.id, { line: parsed.line ?? null, page: parsed.page ?? null, sync: false });
			} else if (parsed.id && parsed.line) {
				setHighlightedLine(parsed.line);
			}
		};
		window.addEventListener("popstate", onPopState);
		return () => window.removeEventListener("popstate", onPopState);
	}, [loadMaterialDetail, selectedId]);

	const handleUploadFiles = async (files: readonly File[]) => {
		if (files.length === 0 || uploading) return;
		setUploadError(null);
		setUploadNotice(null);

		const rejected: string[] = [];
		const accepted: File[] = [];
		for (const file of files) {
			if (isSupportedMaterialFile(file.name)) {
				accepted.push(file);
			} else {
				rejected.push(file.name);
			}
		}

		if (accepted.length === 0) {
			setUploadError(
				`暂不支持 ${rejected.join("、")}。请上传 ${SUPPORTED_MATERIAL_LABELS.join(" / ")} 格式的文件。`,
			);
			return;
		}

		setUploading(true);
		const failures: string[] = rejected.map((name) => `${name}（格式不支持）`);
		let lastUploaded: { material: MaterialItem; text?: string } | null = null;
		let successCount = 0;

		for (const file of accepted) {
			const formData = new FormData();
			formData.append("file", file);
			try {
				const response = await fetch("/api/huoran/materials", {
					method: "POST",
					body: formData,
				});
				const data = (await response.json().catch(() => ({}))) as Partial<MaterialUploadResponse> & { error?: string };
				if (!response.ok || !data.material) {
					failures.push(`${file.name}（${data.error ?? "上传失败"}）`);
					continue;
				}
				const uploaded = data.material;
				successCount += 1;
				lastUploaded = { material: uploaded, text: typeof data.text === "string" ? data.text : undefined };
				setMaterials((prev) => [uploaded, ...prev.filter((item) => item.id !== uploaded.id)]);
			} catch {
				failures.push(`${file.name}（网络异常）`);
			}
		}

		setUploading(false);
		if (failures.length > 0) {
			setUploadError(`部分文件未导入：${failures.join("；")}`);
		}
		if (successCount > 0 && lastUploaded) {
			setUploadNotice(`已导入 ${successCount} 份资料：${lastUploaded.material.title}`);
			setLeftTab("library");
			setActiveMaterial(lastUploaded.material);
			if (lastUploaded.text !== undefined) {
				setSelectedId(lastUploaded.material.id);
				setActiveText(lastUploaded.text);
				setDetailError(null);
				setDetailLoading(false);
				setHighlightedLine(null);
				setSelection(null);
				syncUrl(lastUploaded.material.id, null);
			} else {
				void loadMaterialDetail(lastUploaded.material.id);
			}
		}
	};

	const onFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
		const files = event.target.files ? Array.from(event.target.files) : [];
		event.target.value = "";
		if (files.length > 0) void handleUploadFiles(files);
	};

	const onDrop = (event: DragEvent<HTMLDivElement>) => {
		event.preventDefault();
		setDragOver(false);
		const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
		if (files.length > 0) void handleUploadFiles(files);
	};

	const handleDeleteActive = async () => {
		if (!activeMaterial) return;
		const targetId = activeMaterial.id;
		setDetailError(null);
		try {
			const response = await fetch(`/api/huoran/materials?id=${encodeURIComponent(targetId)}`, {
				method: "DELETE",
			});
			if (!response.ok) {
				const data = (await response.json().catch(() => ({}))) as { error?: string };
				setDetailError(data.error ?? "删除资料失败，请稍后再试。");
				return;
			}
			const remaining = materials.filter((item) => item.id !== targetId);
			setMaterials(remaining);
			setSelection(null);
			setHighlightedLine(null);
			if (remaining.length > 0) {
				const next = remaining[0]!;
				setActiveMaterial(next);
				void loadMaterialDetail(next.id);
			} else {
				setSelectedId(null);
				setActiveMaterial(null);
				setActiveText("");
				syncUrl(null, null);
			}
		} catch {
			setDetailError("网络异常，未能删除这份资料。");
		}
	};

	const handleJumpToLine = useCallback(
		(line: number) => {
			if (!selectedId) return;
			setHighlightedLine(line);
			setPendingPage(null);
			syncUrl(selectedId, line);
		},
		[selectedId, syncUrl],
	);

	// 复用现有聊天入口（SessionStarter -> POST /api/chats + stashOpeningPrompt -> /chat/<id>）
	const startMaterialChat = async (
		mode: "explain" | "practice",
		customQuote?: {
			materialTitle: string;
			selection?: MaterialTextSelection | null;
			fallbackExcerpt?: string;
			line?: number;
			page?: number;
			sectionTitle?: string;
		},
	) => {
		if (chatBusy) return;
		const configured = modelSetupOverride ? modelSetupOverride.configured : modelSetup.configured;
		const zeroKeys = modelSetupOverride ? modelSetupOverride.zeroKeys : modelSetup.zeroKeys;
		const strong = modelSetup.catalog?.slots.strong?.model;
		const unavailable = modelSetupOverride
			? Boolean(modelSetupOverride.unavailable)
			: selectedModelUnavailable(modelSetup.catalog, strong ? `${strong.provider}:${strong.id}` : undefined);

		if (!configured || zeroKeys || unavailable) {
			setSetupOpen(true);
			setChatError("请先连接并选择主力模型，再按资料开始讲解或出题。");
			return;
		}

		const targetMaterial = activeMaterial;
		if (!customQuote && !targetMaterial) return;

		let promptPayload: { prompt: string; truncated: boolean };
		if (customQuote) {
			promptPayload = buildMaterialChatPrompt({ mode, ...customQuote });
		} else {
			const parsed = parseMaterialDocument(activeText, targetMaterial!.sections);
			const anchorLine = selection?.lineStart ?? highlightedLine ?? pendingPage ?? 1;
			const fallbackExcerpt = selection
				? undefined
				: extractLineNeighborhood(parsed.lines, anchorLine, 10);
			promptPayload = buildMaterialChatPrompt({
				mode,
				materialTitle: targetMaterial!.title,
				selection,
				fallbackExcerpt,
				line: selection?.lineStart ?? highlightedLine ?? undefined,
				page: selection?.page ?? findPageForLine(parsed.pages, anchorLine),
				sectionTitle: selection?.sectionTitle ?? findSectionForLine(targetMaterial!.sections, anchorLine)?.title,
			});
		}

		setChatBusy(true);
		setChatError(null);
		try {
			const slotIdentity = modelSetupOverride
				? modelSetupOverride.strongSlotIdentity
				: JSON.stringify(modelSetup.catalog?.slots.strong);
			const target = await starterRef.current.start(
				{
					title: promptPayload.prompt,
					...(mode === "practice" ? { kind: "practice" as const } : {}),
				},
				fetch,
				slotIdentity,
			);
			setChatBusy(false);
			goTo(target);
		} catch {
			setChatBusy(false);
			setChatError("没能打开学习会话，选中的原文仍保留，请再试一次。");
		}
	};

	const handleOpenSearchHit = (hit: KbSearchResult) => {
		if (!hit.sourceId) return;
		const targetLine = hit.lineStart ?? 1;
		if (hit.sourceId === selectedId && !detailError && !detailLoading) {
			handleJumpToLine(targetLine);
			return;
		}
		const found = materials.find((item) => item.id === hit.sourceId);
		if (found) setActiveMaterial(found);
		void loadMaterialDetail(hit.sourceId, { line: targetLine, page: hit.page ?? null });
	};

	const filteredMaterials = useMemo(() => {
		const needle = filterText.trim().toLowerCase();
		if (!needle) return materials;
		return materials.filter(
			(item) =>
				item.title.toLowerCase().includes(needle)
				|| item.sections.some((sec) => sec.title.toLowerCase().includes(needle)),
		);
	}, [materials, filterText]);

	const currentMaterial = activeMaterial ?? materials.find((item) => item.id === selectedId) ?? null;

	return (
		<div className="pt-8">
			<input
				ref={fileInputRef}
				type="file"
				multiple
				accept={MATERIAL_ACCEPT_ATTR}
				data-testid="material-file-input"
				onChange={onFileInputChange}
				className="sr-only"
			/>

			{/* 桌面端两栏精密工作台；窄屏与移动端垂直堆叠，不发生整页横向溢出 */}
			<div className="grid gap-6 lg:grid-cols-[296px_minmax(0,1fr)]">
				{/* 左栏：上传拖放区 + 资料库/检索面板 */}
				<aside className="min-w-0 space-y-4">
					<div
						data-testid="material-dropzone"
						onDragOver={(event) => {
							event.preventDefault();
							setDragOver(true);
						}}
						onDragLeave={() => setDragOver(false)}
						onDrop={onDrop}
						className={cn(
							"rounded-xl border border-dashed p-4 transition-colors",
							dragOver
								? "border-[var(--accent-primary)] bg-[var(--bg-hover)]"
								: "border-[var(--border-strong)] bg-[var(--bg-canvas)]",
						)}
					>
						<div className="flex items-start gap-3">
							<div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
								{uploading ? <Loader2Icon className="size-4 animate-spin" /> : <UploadIcon className="size-4" />}
							</div>
							<div className="min-w-0 flex-1">
								<p className="text-sm font-medium text-[var(--text-primary)]">
									{uploading ? "正在解析并导入资料…" : "上传或拖放资料"}
								</p>
								<p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
									支持 {SUPPORTED_MATERIAL_LABELS.join("、")}
								</p>
							</div>
						</div>

						<div className="mt-3">
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="material-upload-btn"
								disabled={uploading}
								onClick={() => fileInputRef.current?.click()}
								className="min-h-11 w-full sm:min-h-8"
							>
								<UploadIcon className="size-4" />
								{uploading ? "导入中…" : "选择本地文件"}
							</Button>
						</div>

						{uploadNotice && (
							<p
								role="status"
								data-testid="material-upload-notice"
								className="mt-2.5 text-xs text-[var(--semantic-mastered)]"
							>
								{uploadNotice}
							</p>
						)}
						{uploadError && (
							<p
								role="alert"
								data-testid="material-upload-error"
								className="mt-2.5 text-xs text-[var(--semantic-stuck)]"
							>
								{uploadError}
							</p>
						)}
					</div>

					{/* 资料库 / 全库检索切换容器 */}
					<div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
						<div
							role="tablist"
							aria-label="资料导航与检索"
							className="grid grid-cols-2 border-b border-[var(--border-hairline)] p-1.5"
						>
							<button
								type="button"
								role="tab"
								aria-selected={leftTab === "library"}
								data-testid="material-tab-library"
								onClick={() => setLeftTab("library")}
								className={cn(
									"inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors sm:min-h-8",
									leftTab === "library"
										? "bg-[var(--bg-elevated)] text-[var(--text-primary)]"
										: "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
								)}
							>
								<FolderOpenIcon className="size-4" />
								资料库（{materials.length}）
							</button>
							<button
								type="button"
								role="tab"
								aria-selected={leftTab === "search"}
								data-testid="material-tab-search"
								onClick={() => setLeftTab("search")}
								className={cn(
									"inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors sm:min-h-8",
									leftTab === "search"
										? "bg-[var(--bg-elevated)] text-[var(--text-primary)]"
										: "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
								)}
							>
								<SearchIcon className="size-4" />
								全库检索
							</button>
						</div>

						{leftTab === "library" ? (
							<div className="p-3">
								{materials.length > 3 && (
									<div className="relative mb-2.5">
										<SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
										<input
											type="search"
											aria-label="筛选已上传资料"
											value={filterText}
											onChange={(event) => setFilterText(event.target.value)}
											placeholder="筛选资料或章节名…"
											className="h-11 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] pl-8 pr-3 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] sm:h-8"
										/>
									</div>
								)}

								{listLoading ? (
									<div data-testid="material-list-loading" className="space-y-2 py-2">
										<div className="h-12 rounded-lg bg-[var(--bg-elevated)]" />
										<div className="h-12 rounded-lg bg-[var(--bg-elevated)]" />
									</div>
								) : listError ? (
									<div data-testid="material-list-error" className="space-y-2.5 p-2">
										<p role="alert" className="flex items-start gap-2 text-xs text-[var(--semantic-stuck)]">
											<AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
											<span>{listError}</span>
										</p>
										<Button
											type="button"
											variant="outline"
											size="sm"
											onClick={() => void loadMaterialsList(selectedId)}
											className="min-h-11 w-full sm:min-h-8"
										>
											<RefreshCwIcon className="size-3.5" />
											重试加载
										</Button>
									</div>
								) : filteredMaterials.length === 0 ? (
									<div data-testid="material-list-empty" className="px-2 py-8 text-center text-xs text-[var(--text-muted)]">
										{materials.length === 0
											? "还没有上传资料。从上方选择或拖入课件、教材、字幕即可开始。"
											: "没有匹配该筛选词的资料。"}
									</div>
								) : (
									<ul data-testid="material-list" className="max-h-[60dvh] space-y-1 overflow-y-auto">
										{filteredMaterials.map((item) => {
											const active = item.id === selectedId;
											return (
												<li key={item.id}>
													<button
														type="button"
														data-testid={`material-item-${item.id}`}
														aria-current={active ? "true" : undefined}
														onClick={() => {
															if (item.id === selectedId && !detailError) return;
															setActiveMaterial(item);
															void loadMaterialDetail(item.id);
														}}
														className={cn(
															"flex min-h-11 w-full cursor-pointer flex-col items-start gap-1 rounded-lg px-3 py-2 text-left transition-colors sm:min-h-10",
															active
																? "bg-[var(--bg-elevated)] text-[var(--text-primary)] ring-1 ring-[var(--border-strong)]"
																: "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
														)}
													>
														<span className="line-clamp-2 w-full break-words text-sm font-medium text-[var(--text-primary)]">
															{item.title}
														</span>
														<span className="lh-tabular flex items-center gap-2 font-mono text-xs text-[var(--text-muted)]">
															<span>{formatMaterialSize(item.size)}</span>
															<span>·</span>
															<span>{item.sections.length} 节</span>
														</span>
													</button>
												</li>
											);
										})}
									</ul>
								)}
							</div>
						) : (
							<div className="space-y-3 p-3">
								<form
									className="flex items-center gap-1.5"
									onSubmit={(event) => {
										event.preventDefault();
										void runKnowledgeSearch(searchQuery);
									}}
								>
									<div className="relative min-w-0 flex-1">
										<SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
										<input
											type="search"
											aria-label="检索资料关键词或公式"
											data-testid="material-search-input"
											value={searchQuery}
											onChange={(event) => setSearchQuery(event.target.value)}
											placeholder="输入概念、术语或公式…"
											className="h-11 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] pl-8 pr-7 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] sm:h-9"
										/>
										{searchQuery && (
											<button
												type="button"
												aria-label="清空检索词"
												onClick={() => {
													setSearchQuery("");
													setSearchHits([]);
													setHasSearched(false);
													setSearchError(null);
												}}
												className="absolute right-1.5 top-1/2 inline-flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)]"
											>
												<XIcon className="size-3.5" />
											</button>
										)}
									</div>
									<Button
										type="submit"
										variant="default"
										size="sm"
										data-testid="material-search-submit"
										disabled={searchLoading || !searchQuery.trim()}
										className="min-h-11 shrink-0 sm:min-h-9"
									>
										{searchLoading ? <Loader2Icon className="size-4 animate-spin" /> : "检索"}
									</Button>
								</form>

								{searchError && (
									<p role="alert" data-testid="material-search-error" className="text-xs text-[var(--semantic-stuck)]">
										{searchError}
									</p>
								)}

								{!searchLoading && hasSearched && searchHits.length === 0 && !searchError && (
									<p data-testid="material-search-empty" className="py-6 text-center text-xs text-[var(--text-muted)]">
										没有找到与“{searchQuery.trim()}”相关的片段，换个关键词或公式符号试试。
									</p>
								)}

								{searchHits.length > 0 && (
									<ul data-testid="material-search-results" className="max-h-[56dvh] space-y-2 overflow-y-auto">
										{searchHits.map((hit, idx) => {
											const snippet = hit.excerpt || hit.statement;
											const canLocate = Boolean(hit.sourceId);
											return (
												<li
													key={`${hit.id}-${idx}`}
													className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3"
												>
													<button
														type="button"
														data-testid={`material-search-hit-${idx}`}
														disabled={!canLocate}
														onClick={() => handleOpenSearchHit(hit)}
														className={cn(
															"w-full text-left",
															canLocate ? "cursor-pointer" : "cursor-default",
														)}
													>
														<div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
															<span>{hit.kind}</span>
															{hit.lineStart !== undefined && (
																<span className="lh-tabular font-mono">
																	{hit.page !== undefined ? `p.${hit.page} · ` : ""}L{hit.lineStart}
																</span>
															)}
														</div>
														<p className="mt-1 line-clamp-1 break-words text-sm font-medium text-[var(--text-primary)]">
															{hit.title}
														</p>
														{hit.citation && (
															<p className="mt-0.5 truncate font-mono text-xs text-[var(--text-muted)]">
																{hit.citation}
															</p>
														)}
														{snippet && (
															<p className="mt-1.5 line-clamp-3 break-words text-xs leading-relaxed text-[var(--text-secondary)]">
																{snippet}
															</p>
														)}
													</button>

													<div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-[var(--border-hairline)] pt-2">
														{canLocate && (
															<Button
																type="button"
																variant="ghost"
																size="xs"
																onClick={() => handleOpenSearchHit(hit)}
																className="min-h-11 sm:min-h-6"
															>
																定位原文
															</Button>
														)}
														<Button
															type="button"
															variant="ghost"
															size="xs"
															disabled={chatBusy}
															onClick={() =>
																void startMaterialChat("explain", {
																	materialTitle: hit.title,
																	selection: snippet
																		? {
																				text: snippet,
																				lineStart: hit.lineStart,
																				lineEnd: hit.lineEnd,
																				page: hit.page,
																				sectionTitle: hit.headingPath?.[hit.headingPath.length - 1],
																			}
																		: null,
																})
															}
															className="min-h-11 sm:min-h-6"
														>
															<MessageSquareTextIcon className="size-3" />
															讲解
														</Button>
														<Button
															type="button"
															variant="ghost"
															size="xs"
															disabled={chatBusy}
															onClick={() =>
																void startMaterialChat("practice", {
																	materialTitle: hit.title,
																	selection: snippet
																		? {
																				text: snippet,
																				lineStart: hit.lineStart,
																				lineEnd: hit.lineEnd,
																				page: hit.page,
																				sectionTitle: hit.headingPath?.[hit.headingPath.length - 1],
																			}
																		: null,
																})
															}
															className="min-h-11 sm:min-h-6"
														>
															<BookOpenIcon className="size-3" />
															出题
														</Button>
													</div>
												</li>
											);
										})}
									</ul>
								)}
							</div>
						)}
					</div>
				</aside>

				{/* 右栏：当前资料阅读、定位与定向任务区 */}
				<div className="min-w-0">
					{currentMaterial ? (
						<MaterialReader
							material={currentMaterial}
							text={activeText}
							loading={detailLoading}
							error={detailError}
							highlightedLine={highlightedLine}
							selection={selection}
							chatBusy={chatBusy}
							chatError={chatError}
							onRetry={() => void loadMaterialDetail(currentMaterial.id, { line: highlightedLine })}
							onJumpToLine={handleJumpToLine}
							onSelectionChange={setSelection}
							onAskChat={(mode) => void startMaterialChat(mode)}
							onOpenCourseDialog={() => setCourseDialogOpen(true)}
							onDeleteMaterial={handleDeleteActive}
						/>
					) : detailLoading ? (
						<div
							data-testid="material-initial-loading"
							className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-8"
						>
							<div className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
								<Loader2Icon className="size-4 animate-spin" />
								<span>正在定位学习资料…</span>
							</div>
						</div>
					) : detailError ? (
						<div
							data-testid="material-initial-error"
							className="space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-8"
						>
							<p role="alert" className="text-sm text-[var(--semantic-stuck)]">
								{detailError}
							</p>
							{selectedId && (
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={() => void loadMaterialDetail(selectedId, { line: highlightedLine })}
									className="min-h-11 sm:min-h-8"
								>
									<RefreshCwIcon className="size-4" />
									重新加载资料
								</Button>
							)}
						</div>
					) : (
						<div
							data-testid="material-empty-stage"
							className="flex flex-col items-start gap-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-8"
						>
							<div className="flex size-10 items-center justify-center rounded-lg bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
								<FileTextIcon className="size-5" />
							</div>
							<div className="max-w-lg space-y-1.5">
								<h2 className="font-ui text-lg font-semibold text-[var(--text-primary)]">
									把课件、教材或讲义放进工作台
								</h2>
								<p className="text-sm leading-relaxed text-[var(--text-secondary)]">
									上传 PDF、Markdown、Word、PPT、网页或字幕后，你可以按目录和页/行快速定位原文、检索知识点、把章节整理成课程，或直接划选段落让豁然定向讲解与出题。
								</p>
							</div>
							<Button
								type="button"
								variant="default"
								onClick={() => fileInputRef.current?.click()}
								className="min-h-11 sm:min-h-9"
							>
								<UploadIcon className="size-4" />
								上传第一份资料
							</Button>
						</div>
					)}
				</div>
			</div>

			<MaterialCourseDialog
				open={courseDialogOpen}
				material={currentMaterial}
				onClose={() => setCourseDialogOpen(false)}
				onCreated={(courseId) => {
					setCourseDialogOpen(false);
					goTo(`/courses?id=${encodeURIComponent(courseId)}`);
				}}
			/>

			<SetupDialog
				open={setupOpen}
				onClose={() => setSetupOpen(false)}
				onDone={() => {
					setSetupOpen(false);
					setChatError(null);
				}}
			/>
		</div>
	);
}
