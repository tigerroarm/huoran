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
	AlertTriangleIcon,
	BookOpenIcon,
	CameraIcon,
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
import { MaterialKindIcon } from "./material-kind-icon";
import { MaterialReader } from "./material-reader";
import {
	buildMaterialChatPrompt,
	buildMaterialUrl,
	describeKnowledgeSearchHit,
	extractLineNeighborhood,
	findPageForLine,
	findSectionForLine,
	formatMaterialSearchAnchor,
	formatMaterialSize,
	isMaterialKind,
	isMaterialRevisionTrusted,
	isSupportedMaterialFile,
	MATERIAL_ACCEPT_ATTR,
	MATERIAL_CAPTURE_ACCEPT_ATTR,
	MATERIAL_KIND_LABELS,
	parseMaterialDocument,
	parseMaterialLocationParams,
	resolveMaterialKind,
	resolveMaterialRevision,
	resolveMaterialSearchLocation,
	SUPPORTED_MATERIAL_LABELS,
	withMaterialKind,
	withMaterialKindHint,
	withResolvedMaterialRevision,
	type KnowledgeSearchResponse,
	type MaterialDetailResponse,
	type MaterialItem,
	type MaterialListResponse,
	type MaterialLocationParams,
	type MaterialSearchLocation,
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
	const cameraInputRef = useRef<HTMLInputElement>(null);
	const searchInputRef = useRef<HTMLInputElement>(null);
	const detailReqRef = useRef(0);
	const listReqRef = useRef(0);
	const searchReqRef = useRef(0);
	// 用户显式切换选择（点资料/搜索结果/跳行等）时递增，避免更早发起的慢响应覆盖。
	const selectionIntentRef = useRef(0);
	const activeMaterialRef = useRef<MaterialItem | null>(null);
	const pendingDetailIdRef = useRef<string | null>(null);
	const selectedIdRef = useRef<string | null>(initialLocation?.id ?? null);
	const activeTextRef = useRef("");
	const materialsRef = useRef<MaterialItem[]>([]);
	const urlLocationRef = useRef<{
		id: string | null;
		line: number | null;
		page: number | null;
		revision: string | null;
	}>({
		id: initialLocation?.id ?? null,
		line: initialLocation?.line ?? null,
		page: initialLocation?.line ? null : (initialLocation?.page ?? null),
		revision: initialLocation?.revision ?? null,
	});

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
	const [failedLoad, setFailedLoad] = useState<{
		id: string;
		title?: string;
		line: number | null;
		page: number | null;
		revision: string | null;
	} | null>(null);
	const [revisionNotice, setRevisionNotice] = useState<{
		id: string;
		requestedRevision: string;
		currentRevision: string | null;
		line: number | null;
		page: number | null;
	} | null>(null);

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
	const [searchCurrent, setSearchCurrent] = useState(false);
	const searchSourceRef = useRef<string | null>(null);
	const currentSearchId = activeMaterial && activeMaterial.needsReview !== true ? activeMaterial.id : null;
	const [searchLoading, setSearchLoading] = useState(false);
	const [searchError, setSearchError] = useState<string | null>(null);
	const [searchHits, setSearchHits] = useState<KbSearchResult[]>([]);
	const [hasSearched, setHasSearched] = useState(false);

	const [chatBusy, setChatBusy] = useState(false);
	const [chatError, setChatError] = useState<string | null>(null);
	const [setupOpen, setSetupOpen] = useState(false);
	const [courseDialogOpen, setCourseDialogOpen] = useState(false);

	activeTextRef.current = activeText;
	materialsRef.current = materials;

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

	const commitSelectedId = useCallback((id: string | null) => {
		selectedIdRef.current = id;
		setSelectedId(id);
	}, []);

	const commitActiveMaterial = useCallback((material: MaterialItem | null) => {
		activeMaterialRef.current = material;
		setActiveMaterial(material);
	}, []);

	const replaceUrl = useCallback((nextUrl: string) => {
		if (typeof window === "undefined" || !window.history?.replaceState) return;
		try {
			window.history.replaceState(null, "", nextUrl);
		} catch {
			// 受限历史环境中静默跳过。
		}
	}, []);

	const buildUrlForLocation = useCallback((location: {
		id: string | null;
		line?: number | null;
		page?: number | null;
		revision?: string | null;
	}) => {
		if (!location.id) return "/materials";
		return buildMaterialUrl({
			id: location.id,
			...(location.line ? { line: location.line } : {}),
			...(location.line ? {} : location.page ? { page: location.page } : {}),
			...(location.revision ? { revision: location.revision } : {}),
		});
	}, []);

	// 同步浏览器地址栏为规范的引用定位链接；仍匹配当前校对版本的 revision 在跳行时保留。
	const syncUrl = useCallback((
		id: string | null,
		line?: number | null,
		page?: number | null,
		revision?: string | null,
	) => {
		const existingRevision = id && urlLocationRef.current.id === id ? urlLocationRef.current.revision : null;
		const active = activeMaterialRef.current;
		const activeRevision = active?.id === id ? resolveMaterialRevision(active) : null;
		const trustedExisting = existingRevision && activeRevision === existingRevision
			? existingRevision
			: null;
		const nextRevision = revision === undefined ? trustedExisting : revision;
		const nextLocation = {
			id,
			line: line ?? null,
			page: line ? null : (page ?? null),
			revision: nextRevision ?? null,
		};
		urlLocationRef.current = nextLocation;
		if (typeof window === "undefined" || !window.history?.replaceState) return;
		replaceUrl(buildUrlForLocation(nextLocation));
	}, [buildUrlForLocation, replaceUrl]);

	// 取消挂起的原文加载：用户重新选择或跳行时，旧请求不得晚到覆盖当前阅读内容。
	const cancelPendingDetail = useCallback(() => {
		detailReqRef.current += 1;
		pendingDetailIdRef.current = null;
		setDetailLoading(false);
		setDetailError(null);
		setFailedLoad(null);
	}, []);

	const loadMaterialDetail = useCallback(
		async (
			id: string,
			opts?: {
				line?: number | null;
				page?: number | null;
				revision?: string | null;
				sync?: boolean;
				fromHistory?: boolean;
				restoreUrl?: string;
				title?: string;
			},
		) => {
			const reqId = ++detailReqRef.current;
			// 旧接口不回传 kind 时，保留上传时由文件名推断的类型，避免正文加载后图标丢失。
			const kindHint = materialsRef.current.find((item) => item.id === id)?.kind
				?? (activeMaterialRef.current?.id === id ? activeMaterialRef.current.kind : undefined);
			pendingDetailIdRef.current = id;
			setDetailLoading(true);
			setDetailError(null);
			setFailedLoad(null);
			setChatError(null);
			const nextLine = opts?.line ?? null;
			const nextPage = nextLine ? null : (opts?.page ?? null);
			const requestedRevision = typeof opts?.revision === "string" && opts.revision.trim()
				? opts.revision.trim()
				: null;
			const targetTitle = opts?.title
				?? materialsRef.current.find((item) => item.id === id)?.title
				?? (activeMaterialRef.current?.id === id ? activeMaterialRef.current.title : undefined);

			try {
				const response = await fetch(`/api/huoran/materials?id=${encodeURIComponent(id)}`);
				const data = (await response.json().catch(() => ({}))) as Partial<MaterialDetailResponse> & { error?: string };
				if (reqId !== detailReqRef.current) return;
				if (!response.ok || !data.material) {
					pendingDetailIdRef.current = null;
					const reason = typeof data.error === "string" ? data.error.trim() : "";
					const message = response.status === 404
						? `无法打开原文：${(reason || "没有找到这份资料").replace(/[。.!！]+$/u, "")}。这份资料可能已被删除，未自动显示其他资料。`
						: reason || "没能读取这份资料，请稍后重试。";
					setDetailError(message);
					setFailedLoad({
						id,
						line: nextLine,
						page: nextPage,
						revision: requestedRevision,
						...(targetTitle ? { title: targetTitle } : {}),
					});
					setDetailLoading(false);
					if (opts?.restoreUrl) replaceUrl(opts.restoreUrl);
					return;
				}
				const saved = withResolvedMaterialRevision(
					withMaterialKind(data.material, kindHint),
					data.sourceRevision,
				);
				const text = typeof data.text === "string" ? data.text : "";
				const revisionMismatch = !isMaterialRevisionTrusted(saved, requestedRevision);
				let resolvedLine = revisionMismatch ? null : nextLine;
				let resolvedPage = revisionMismatch ? null : nextPage;

				// 原文成功返回后才提交正文、高亮与地址栏，失败时保留上一份资料与定位。
				setMaterials((prev) => {
					const exists = prev.some((item) => item.id === saved.id);
					return exists ? prev.map((item) => (item.id === saved.id ? saved : item)) : [saved, ...prev];
				});
				commitActiveMaterial(saved);
				commitSelectedId(saved.id);
				setActiveText(text);
				setSelection(null);
				setChatError(null);
				setRevisionNotice(
					revisionMismatch && requestedRevision
						? {
								id: saved.id,
								requestedRevision,
								currentRevision: resolveMaterialRevision(saved),
								line: nextLine,
								page: nextPage,
							}
						: null,
				);

				// 只给了页码时，原文就绪后自动定位到该页首行；旧版本的定位一律不信任。
				if (!revisionMismatch && resolvedLine === null && resolvedPage !== null) {
					const parsed = parseMaterialDocument(text, saved.sections);
					const anchor = parsed.pages.find((p) => p.page === resolvedPage);
					if (anchor) {
						resolvedLine = parsed.pageBreakAtLine.has(anchor.startLine)
							? Math.min(parsed.totalLines, anchor.startLine + 1)
							: anchor.startLine;
						resolvedPage = null;
					}
				}
				setHighlightedLine(resolvedLine);
				setPendingPage(resolvedPage);
				setDetailLoading(false);
				setFailedLoad(null);
				pendingDetailIdRef.current = null;

				if (opts?.sync !== false) {
					syncUrl(saved.id, resolvedLine, resolvedPage, revisionMismatch ? null : undefined);
				} else if (opts?.fromHistory) {
					urlLocationRef.current = {
						id: saved.id,
						line: revisionMismatch ? nextLine : resolvedLine,
						page: revisionMismatch ? nextPage : (resolvedLine ? null : resolvedPage),
						revision: requestedRevision,
					};
				}
			} catch {
				if (reqId !== detailReqRef.current) return;
				pendingDetailIdRef.current = null;
				setDetailError("网络异常，暂时无法读取资料。");
				setFailedLoad({
					id,
					line: nextLine,
					page: nextPage,
					revision: requestedRevision,
					...(targetTitle ? { title: targetTitle } : {}),
				});
				setDetailLoading(false);
				if (opts?.restoreUrl) replaceUrl(opts.restoreUrl);
			}
		},
		[commitActiveMaterial, commitSelectedId, replaceUrl, syncUrl],
	);

	const loadMaterialsList = useCallback(
		async (preferredId?: string | null) => {
			const reqId = ++listReqRef.current;
			setListLoading(true);
			setListError(null);
			try {
				const response = await fetch("/api/huoran/materials");
				const data = (await response.json().catch(() => ({}))) as Partial<MaterialListResponse> & { error?: string };
				if (reqId !== listReqRef.current) return;
				if (!response.ok || !Array.isArray(data.materials)) {
					setListError(data.error ?? "资料列表没能加载，请重试。");
					setListLoading(false);
					return;
				}
				const active = activeMaterialRef.current;
				const knownKinds = new Map(
					materialsRef.current
						.filter((item) => isMaterialKind(item.kind))
						.map((item) => [item.id, item.kind] as const),
				);
				const serverList = data.materials.map((item) => withMaterialKind(item, knownKinds.get(item.id)));
				const mergedList = active && !serverList.some((item) => item.id === active.id)
					? [active, ...serverList]
					: serverList;
				setMaterials(mergedList);
				setListLoading(false);

				const targetId = preferredId ?? selectedIdRef.current;
				// 已经加载正文、正在加载指定目标，或用户已选中过资料时，列表返回不得再抢占选择。
				if (active || targetId || detailReqRef.current > 0) return;
				if (mergedList.length > 0) {
					const first = mergedList[0]!;
					void loadMaterialDetail(first.id, { sync: false, title: first.title });
				}
			} catch {
				if (reqId !== listReqRef.current) return;
				setListError("网络异常，资料列表没能加载。");
				setListLoading(false);
			}
		},
		[loadMaterialDetail],
	);

	const clearSearchResults = useCallback(() => {
		searchReqRef.current += 1;
		searchSourceRef.current = null;
		setSearchLoading(false);
		setSearchHits([]);
		setHasSearched(false);
		setSearchError(null);
	}, []);

	// 单份检索以已打开的资料为准。切换或删除时作废旧请求，不自动放宽检索范围。
	useEffect(() => {
		if (searchSourceRef.current && searchSourceRef.current !== currentSearchId) clearSearchResults();
	}, [currentSearchId, clearSearchResults]);

	const runKnowledgeSearch = useCallback(async (rawQuery: string, sourceId: string | null = null) => {
		const q = rawQuery.trim();
		clearSearchResults();
		if (!q) return;
		const reqId = ++searchReqRef.current;
		searchSourceRef.current = sourceId;
		setSearchLoading(true);
		setHasSearched(true);
		try {
			const filter = sourceId ? `&kind=${encodeURIComponent("资料")}&sourceId=${encodeURIComponent(sourceId)}` : "";
			const response = await fetch(`/api/huoran/knowledge?q=${encodeURIComponent(q)}${filter}`);
			const data = (await response.json().catch(() => ({}))) as Partial<KnowledgeSearchResponse> & { error?: string };
			if (reqId !== searchReqRef.current) return;
			if (!response.ok || !Array.isArray(data.results)) {
				setSearchHits([]);
				setSearchError(data.error ?? "搜索暂时失败，请稍后再试。");
				setSearchLoading(false);
				return;
			}
			setSearchHits(sourceId ? data.results.filter(hit => hit.sourceId === sourceId && hit.kind === "资料") : data.results);
			setSearchLoading(false);
		} catch {
			if (reqId !== searchReqRef.current) return;
			setSearchHits([]);
			setSearchError("网络异常，搜索没能完成。");
			setSearchLoading(false);
		}
	}, [clearSearchResults]);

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
				revision: initialLocation?.revision ?? null,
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
				revision: params.get("revision"),
				q: params.get("q"),
			});
			const currentId = activeMaterialRef.current?.id ?? selectedIdRef.current;
			if (parsed.id) selectionIntentRef.current += 1;
			if (parsed.id && parsed.id !== currentId) {
				const restoreUrl = buildUrlForLocation(urlLocationRef.current);
				void loadMaterialDetail(parsed.id, {
					line: parsed.line ?? null,
					page: parsed.page ?? null,
					revision: parsed.revision ?? null,
					sync: false,
					fromHistory: true,
					restoreUrl,
				});
				return;
			}
			if (parsed.id && parsed.id === currentId) {
				const active = activeMaterialRef.current;
				if (active) cancelPendingDetail();
				const activeRevision = active ? resolveMaterialRevision(active) : null;
				const revisionMismatch = Boolean(
					parsed.revision && active && activeRevision !== parsed.revision,
				);
				if (revisionMismatch && parsed.revision) {
					setRevisionNotice({
						id: parsed.id,
						requestedRevision: parsed.revision,
						currentRevision: activeRevision,
						line: parsed.line ?? null,
						page: parsed.page ?? null,
					});
					setHighlightedLine(null);
					setPendingPage(null);
					urlLocationRef.current = {
						id: parsed.id,
						line: parsed.line ?? null,
						page: parsed.line ? null : (parsed.page ?? null),
						revision: parsed.revision,
					};
					return;
				}
				setRevisionNotice(null);
				if (parsed.line) {
					setHighlightedLine(parsed.line);
					setPendingPage(null);
					urlLocationRef.current = {
						id: parsed.id,
						line: parsed.line,
						page: null,
						revision: parsed.revision ?? null,
					};
				} else if (parsed.page) {
					const parsedDoc = active && activeTextRef.current
						? parseMaterialDocument(activeTextRef.current, active.sections)
						: null;
					const anchor = parsedDoc?.pages.find((p) => p.page === parsed.page);
					if (parsedDoc && anchor) {
						const lineNo = parsedDoc.pageBreakAtLine.has(anchor.startLine)
							? Math.min(parsedDoc.totalLines, anchor.startLine + 1)
							: anchor.startLine;
						setHighlightedLine(lineNo);
						setPendingPage(null);
						urlLocationRef.current = {
							id: parsed.id,
							line: lineNo,
							page: null,
							revision: parsed.revision ?? null,
						};
					} else {
						setPendingPage(parsed.page);
						urlLocationRef.current = {
							id: parsed.id,
							line: null,
							page: parsed.page,
							revision: parsed.revision ?? null,
						};
					}
				} else {
					setHighlightedLine(null);
					setPendingPage(null);
					urlLocationRef.current = {
						id: parsed.id,
						line: null,
						page: null,
						revision: parsed.revision ?? null,
					};
				}
			}
		};
		window.addEventListener("popstate", onPopState);
		return () => window.removeEventListener("popstate", onPopState);
	}, [buildUrlForLocation, cancelPendingDetail, loadMaterialDetail]);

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

		const intentAtStart = selectionIntentRef.current;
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
					const reason = data.error?.trim() || (response.status === 413 ? "文件过大，最大 25 MiB。" : "上传失败");
					failures.push(`${file.name}（${reason}）`);
					continue;
				}
				const uploaded = withMaterialKindHint(data.material, file.name);
				clearSearchResults();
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
			const uploaded = lastUploaded;
			// 上传是慢请求：期间用户若已主动切换/跳行，只把新资料放进列表，不抢当前阅读内容。
			if (selectionIntentRef.current !== intentAtStart) return;
			setLeftTab("library");
			cancelPendingDetail();
			if (uploaded.text !== undefined) {
				commitActiveMaterial(uploaded.material);
				commitSelectedId(uploaded.material.id);
				setActiveText(uploaded.text);
				setSelection(null);
				setRevisionNotice(null);
				setChatError(null);
				setHighlightedLine(null);
				setPendingPage(null);
				syncUrl(uploaded.material.id, null, null, null);
			} else {
				// 上传已成功，先把新资料作为当前资料展示并加载正文；正文失败时仍保留该资料与一致地址。
				commitActiveMaterial(uploaded.material);
				commitSelectedId(uploaded.material.id);
				setActiveText("");
				setSelection(null);
				setRevisionNotice(null);
				setChatError(null);
				setHighlightedLine(null);
				setPendingPage(null);
				syncUrl(uploaded.material.id, null, null, null);
				void loadMaterialDetail(uploaded.material.id, {
					title: uploaded.material.title,
					sync: false,
				});
			}
		}
	};

	const onFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
		const target = event.currentTarget;
		const files = target.files ? Array.from(target.files) : [];
		// 选完立即清空 input 值，保证同名文件可以再次选择并触发 change。
		target.value = "";
		if (files.length > 0) void handleUploadFiles(files);
	};

	const onDrop = (event: DragEvent<HTMLDivElement>) => {
		event.preventDefault();
		setDragOver(false);
		const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
		if (files.length > 0) void handleUploadFiles(files);
	};

	const handleDeleteActive = async () => {
		const target = activeMaterialRef.current ?? activeMaterial;
		if (!target) return;
		const targetId = target.id;
		const intentAtStart = selectionIntentRef.current;
		setDetailError(null);
		setFailedLoad(null);
		try {
			const response = await fetch(`/api/huoran/materials?id=${encodeURIComponent(targetId)}`, {
				method: "DELETE",
			});
			if (!response.ok) {
				const data = (await response.json().catch(() => ({}))) as { error?: string };
				setDetailError(data.error ?? "删除资料失败，请稍后再试。");
				return;
			}
			const remaining = materialsRef.current.filter((item) => item.id !== targetId);
			clearSearchResults();
			materialsRef.current = remaining;
			setMaterials(remaining);
			// 删除请求期间用户若已切到别份资料或取消挂起加载，不覆盖新的选择。
			if (activeMaterialRef.current && activeMaterialRef.current.id !== targetId) return;
			if (pendingDetailIdRef.current && pendingDetailIdRef.current !== targetId) return;
			if (selectionIntentRef.current !== intentAtStart && pendingDetailIdRef.current === null && activeMaterialRef.current === null) return;
			cancelPendingDetail();
			setSelection(null);
			setRevisionNotice(null);
			setHighlightedLine(null);
			setPendingPage(null);
			if (remaining.length > 0) {
				const next = remaining[0]!;
				commitActiveMaterial(null);
				commitSelectedId(next.id);
				activeTextRef.current = "";
				setActiveText("");
				syncUrl(next.id, null, null, null);
				void loadMaterialDetail(next.id, { sync: false, title: next.title });
			} else {
				commitSelectedId(null);
				commitActiveMaterial(null);
				activeTextRef.current = "";
				setActiveText("");
				syncUrl(null, null, null, null);
			}
		} catch {
			setDetailError("网络异常，未能删除这份资料。");
		}
	};

	const handleJumpToLine = useCallback(
		(line: number) => {
			const id = activeMaterialRef.current?.id ?? selectedIdRef.current;
			if (!id) return;
			selectionIntentRef.current += 1;
			cancelPendingDetail();
			setRevisionNotice(null);
			setHighlightedLine(line);
			setPendingPage(null);
			syncUrl(id, line, null);
		},
		[cancelPendingDetail, syncUrl],
	);

	// 核对确认成功后只更新对应资料；若用户已切换到别份资料，只刷新清单，绝不覆盖当前正文。
	const handleMaterialUpdated = useCallback(
		(updatedMaterial: MaterialItem, updatedText: string) => {
			clearSearchResults();
			const active = activeMaterialRef.current;
			const kindHint = materialsRef.current.find((item) => item.id === updatedMaterial.id)?.kind
				?? (active?.id === updatedMaterial.id ? active.kind : undefined);
			const saved = withMaterialKind(updatedMaterial, kindHint);
			materialsRef.current = materialsRef.current.map((item) => (item.id === saved.id ? saved : item));
			setMaterials((prev) => prev.map((item) => (item.id === saved.id ? saved : item)));
			if (!active || active.id !== saved.id) return;
			// 同一资料确认识别文字后，作废先前发起且可能迟到的原文读取，避免旧响应覆盖新正文。
			if (pendingDetailIdRef.current === saved.id) cancelPendingDetail();
			commitActiveMaterial(saved);
			activeTextRef.current = updatedText;
			setActiveText(updatedText);
			setSelection(null);
			setRevisionNotice(null);
			setDetailError(null);
			setFailedLoad(null);
			setChatError(null);
		},
		[cancelPendingDetail, commitActiveMaterial, clearSearchResults],
	);

	// 复用现有聊天入口（SessionStarter -> POST /api/chats + stashOpeningPrompt -> /chat/<id>）
	const startMaterialChat = async (
		mode: "explain" | "practice",
		customQuote?: {
			materialId?: string;
			materialTitle: string;
			selection?: MaterialTextSelection | null;
			fallbackExcerpt?: string;
			line?: number;
			page?: number;
			sectionTitle?: string;
		},
	) => {
		if (chatBusy) return;
		const guardMaterial = customQuote
			? (customQuote.materialId
				? materialsRef.current.find((item) => item.id === customQuote.materialId)
				: undefined)
			: activeMaterialRef.current;
		if (guardMaterial?.needsReview === true) {
			setChatError("请先核对并确认这份资料的文字，再向模型讲解或出题。");
			return;
		}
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
			const { materialId: _materialId, ...quote } = customQuote;
			promptPayload = buildMaterialChatPrompt({ mode, ...quote });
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

	const handleOpenSearchHit = (hit: KbSearchResult, targetOverride?: MaterialSearchLocation) => {
		const target = targetOverride ?? resolveMaterialSearchLocation(hit, materialsRef.current);
		if (!target) return;
		const line = target.line ?? null;
		const page = line === null ? (target.page ?? null) : null;
		const found = materialsRef.current.find((item) => item.id === target.materialId);
		const active = activeMaterialRef.current;
		selectionIntentRef.current += 1;

		// 已加载同一份资料时直接按行/页定位，不重复请求原文。
		if (active?.id === target.materialId) {
			if (line !== null) {
				cancelPendingDetail();
				setRevisionNotice(null);
				setHighlightedLine(line);
				setPendingPage(null);
				syncUrl(active.id, line, null);
				return;
			}
			if (page !== null) {
				const parsed = parseMaterialDocument(activeTextRef.current, active.sections);
				const anchor = parsed.pages.find((entry) => entry.page === page);
				if (anchor) {
					const lineNo = parsed.pageBreakAtLine.has(anchor.startLine)
						? Math.min(parsed.totalLines, anchor.startLine + 1)
						: anchor.startLine;
					cancelPendingDetail();
					setRevisionNotice(null);
					setHighlightedLine(lineNo);
					setPendingPage(null);
					syncUrl(active.id, lineNo, null);
					return;
				}
			}
		}

		void loadMaterialDetail(target.materialId, {
			line,
			page,
			sync: true,
			title: found?.title ?? (active?.id === target.materialId ? active.title : undefined),
		});
	};

	const openCourseDialog = useCallback(() => {
		if (activeMaterialRef.current?.needsReview === true) {
			setChatError("请先核对并确认这份资料的文字，再生成课程。");
			return;
		}
		setCourseDialogOpen(true);
	}, []);

	const filteredMaterials = useMemo(() => {
		const needle = filterText.trim().toLowerCase();
		if (!needle) return materials;
		return materials.filter(
			(item) =>
				item.title.toLowerCase().includes(needle)
				|| item.sections.some((sec) => sec.title.toLowerCase().includes(needle)),
		);
	}, [materials, filterText]);

	const currentMaterial = activeMaterial;

	return (
		<div className="pt-8">
			<input
				ref={fileInputRef}
				type="file"
				multiple
				accept={MATERIAL_ACCEPT_ATTR}
				data-testid="material-file-input"
				tabIndex={-1}
				aria-hidden="true"
				onChange={onFileInputChange}
				className="sr-only"
			/>
			<input
				ref={cameraInputRef}
				type="file"
				accept={MATERIAL_CAPTURE_ACCEPT_ATTR}
				capture="environment"
				data-testid="material-capture-input"
				tabIndex={-1}
				aria-hidden="true"
				onChange={onFileInputChange}
				className="sr-only"
			/>

			{/* 桌面端两栏精密工作台；窄屏与移动端垂直堆叠，不发生整页横向溢出 */}
			<div className="grid gap-6 lg:grid-cols-[296px_minmax(0,1fr)]">
				{/* 左栏：上传拖放区 + 资料库/检索面板 */}
				<aside className="min-w-0 space-y-4">
					<div
						data-testid="material-dropzone"
						aria-busy={uploading || undefined}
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
									{uploading ? "提取中…" : "添加资料"}
								</p>
								<p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
									支持 PDF、Office、字幕、照片与视频
								</p>
							</div>
						</div>

						<div className="mt-3 grid gap-2 sm:block">
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="material-capture-btn"
								disabled={uploading}
								onClick={() => cameraInputRef.current?.click()}
								className="min-h-11 w-full sm:hidden"
							>
								<CameraIcon className="size-4" />
								拍板书
							</Button>
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="material-upload-btn"
								disabled={uploading}
								onClick={() => fileInputRef.current?.click()}
								className="min-h-11 w-full sm:min-h-8"
							>
								{uploading ? <Loader2Icon className="size-4 animate-spin" /> : <UploadIcon className="size-4" />}
								{uploading ? "提取中…" : "选择文件"}
							</Button>
						</div>

						{uploading && (
							<span role="status" data-testid="material-extracting-status" className="sr-only">
								正在提取资料文字，请稍候。
							</span>
						)}

						{uploadNotice && (
							<p
								role="status"
								data-testid="material-upload-notice"
								className="mt-2.5 break-words text-xs text-[var(--semantic-mastered)]"
							>
								{uploadNotice}
							</p>
						)}
						{uploadError && (
							<p
								role="alert"
								data-testid="material-upload-error"
								className="mt-2.5 flex items-start gap-1.5 break-words text-xs text-[var(--semantic-stuck)]"
							>
								<AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" />
								<span>{uploadError}</span>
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
								{searchCurrent ? "当前资料检索" : "全库检索"}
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
											placeholder="筛选资料或章节…"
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
											重试
										</Button>
									</div>
								) : filteredMaterials.length === 0 ? (
									<div data-testid="material-list-empty" className="px-2 py-6 text-center text-xs text-[var(--text-muted)]">
										{materials.length === 0 ? "还没有资料，可在上方添加。" : "没有匹配的资料。"}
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
															selectionIntentRef.current += 1;
															if (activeMaterialRef.current?.id === item.id) {
																cancelPendingDetail();
																return;
															}
															void loadMaterialDetail(item.id, { title: item.title });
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
														<span className="lh-tabular flex items-center gap-2 text-xs text-[var(--text-muted)]">
															<MaterialKindIcon material={item} className="size-3.5" />
															<span>{MATERIAL_KIND_LABELS[resolveMaterialKind(item)]}</span>
															<span aria-hidden="true">·</span>
															<span className="font-mono">{formatMaterialSize(item.size)}</span>
															<span>·</span>
															<span className="font-mono">{item.sections.length}</span>
															<span>节</span>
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
										if (searchCurrent && (!currentSearchId || detailLoading)) return;
										void runKnowledgeSearch(searchQuery, searchCurrent ? currentSearchId : null);
									}}
								>
									<div className="relative min-w-0 flex-1">
										<SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
										<input
											type="search"
											aria-label="搜索概念、术语或公式"
											ref={searchInputRef}
											data-testid="material-search-input"
											value={searchQuery}
											onChange={(event) => {
												clearSearchResults();
												setSearchQuery(event.target.value);
											}}
											placeholder="搜索概念、术语或公式…"
											className="h-11 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] pl-8 pr-10 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] sm:h-9 sm:pr-7 [&::-webkit-search-cancel-button]:hidden"
										/>
										{searchQuery && (
											<button
												type="button"
												aria-label="清空搜索词"
												title="清空搜索词"
												onClick={() => {
													clearSearchResults();
													setSearchQuery("");
													searchInputRef.current?.focus();
												}}
												className="absolute right-0 top-1/2 inline-flex size-11 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] sm:right-1.5 sm:size-6"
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
										disabled={searchLoading || !searchQuery.trim() || (searchCurrent && (!currentSearchId || detailLoading))}
										className="min-h-11 shrink-0 sm:min-h-9"
									>
										{searchLoading ? <Loader2Icon className="size-4 animate-spin" /> : "检索"}
									</Button>
								</form>

								{(currentSearchId || searchCurrent) && (
									<label className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)] sm:min-h-8">
										<input
											type="checkbox"
											data-testid="material-search-current"
											checked={searchCurrent}
											disabled={!searchCurrent && (detailLoading || !currentSearchId)}
											className="size-3.5 shrink-0 accent-primary"
											onChange={event => {
												const checked = event.target.checked;
												setSearchCurrent(checked);
												if (hasSearched) void runKnowledgeSearch(searchQuery, checked ? currentSearchId : null);
											}}
										/>
										<span className="shrink-0">只搜当前资料</span>
										<span className="min-w-0 truncate text-[var(--text-muted)]" title={activeMaterial?.title}>
											{detailLoading ? "正在打开…" : currentSearchId ? activeMaterial?.title : activeMaterial?.needsReview ? "待校对" : "未选择"}
										</span>
									</label>
								)}

								{searchError && (
									<p role="alert" data-testid="material-search-error" className="text-xs text-[var(--semantic-stuck)]">
										{searchError}
									</p>
								)}

								{!searchLoading && hasSearched && searchHits.length === 0 && !searchError && (
									<p data-testid="material-search-empty" className="py-6 text-center text-xs text-[var(--text-muted)]">
										{searchCurrent ? "当前资料中" : ""}没有找到与“{searchQuery.trim()}”相关的内容，换个关键词试试。
									</p>
								)}

								{searchHits.length > 0 && (
									<ul data-testid="material-search-results" className="max-h-[56dvh] space-y-2 overflow-y-auto">
										{searchHits.map((hit, idx) => {
											const target = resolveMaterialSearchLocation(hit, materials);
											const canLocate = target !== null;
											const { source, summary } = describeKnowledgeSearchHit(hit);
											const snippet = summary;
											const anchorLabel = target ? formatMaterialSearchAnchor(target) : "";
											const chatQuote = {
												...(typeof hit.sourceId === "string" ? { materialId: hit.sourceId } : {}),
												materialTitle: hit.title,
												selection: snippet
													? {
															text: snippet,
															...(target?.line !== undefined ? { lineStart: hit.lineStart } : {}),
															...(target?.line !== undefined
																&& typeof hit.lineEnd === "number"
																&& Number.isSafeInteger(hit.lineEnd)
																&& hit.lineEnd >= target.line
																? { lineEnd: hit.lineEnd }
																: {}),
															...(target?.page !== undefined ? { page: target.page } : {}),
															...(hit.headingPath?.length
																? { sectionTitle: hit.headingPath[hit.headingPath.length - 1] }
																: {}),
														}
													: null,
											};
											return (
												<li
													key={`${hit.id}-${idx}`}
													className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3"
												>
													<button
														type="button"
														data-testid={`material-search-hit-${idx}`}
														data-locatable={canLocate ? "true" : "false"} aria-disabled={!canLocate} tabIndex={canLocate ? undefined : -1}
														onClick={() => handleOpenSearchHit(hit)}
														className={cn(
															"w-full text-left",
															canLocate ? "cursor-pointer" : "cursor-default",
														)}
													>
														<div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
															<span>{hit.kind}</span>
															{canLocate && anchorLabel && (
																<span className="lh-tabular font-mono">
																	{anchorLabel}
																</span>
															)}
														</div>
														<p className="mt-1 line-clamp-1 break-words text-sm font-medium text-[var(--text-primary)]">
															{hit.title}
														</p>
														{source && (
															<p className="mt-0.5 line-clamp-2 break-words text-xs text-[var(--text-secondary)]">
																来源：{source}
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
															onClick={() => void startMaterialChat("explain", chatQuote)}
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
															onClick={() => void startMaterialChat("practice", chatQuote)}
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
						<>
							{revisionNotice && revisionNotice.id === currentMaterial.id && (
								<div
									role="status"
									data-testid="material-revision-notice"
									className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-4 py-3 text-sm text-[var(--semantic-stuck)]"
								>
									<AlertTriangleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
									<p className="min-w-0 break-words leading-relaxed">
										这份资料的校对文字已更新，与链接记录的旧版本不一致；旧行号或页码可能已变化，已停止高亮旧定位，请按当前正文重新定位。
									</p>
								</div>
							)}
							{detailError && (
								<div
									data-testid="material-reader-error"
									className="mb-4 flex flex-col gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 sm:flex-row sm:items-center sm:justify-between"
								>
									<p role="alert" className="flex min-w-0 items-start gap-2 break-words text-sm text-[var(--semantic-stuck)]">
										<AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
										<span>
											{failedLoad?.title ? `未能读取《${failedLoad.title}》：${detailError}` : detailError}
										</span>
									</p>
									{failedLoad && (
										<Button
											type="button"
											variant="outline"
											size="sm"
											onClick={() =>
												void loadMaterialDetail(failedLoad.id, {
													line: failedLoad.line,
													page: failedLoad.page,
													revision: failedLoad.revision,
													sync: true,
													title: failedLoad.title,
												})
											}
											className="min-h-11 shrink-0 sm:min-h-8"
										>
											<RefreshCwIcon className="size-4" />
											重试
										</Button>
									)}
								</div>
							)}
							<MaterialReader
								material={currentMaterial}
								text={activeText}
								loading={detailLoading}
								error={null}
								highlightedLine={highlightedLine}
								lineFocus={initialLocation?.id === currentMaterial.id && initialLocation.line === highlightedLine
									&& initialLocation.revision === resolveMaterialRevision(currentMaterial) ? initialLocation.focus : undefined}
								selection={selection}
								chatBusy={chatBusy}
								chatError={chatError}
								onRetry={() =>
									void loadMaterialDetail(currentMaterial.id, {
										line: highlightedLine,
										title: currentMaterial.title,
									})
								}
								onJumpToLine={handleJumpToLine}
								onSelectionChange={setSelection}
								onAskChat={(mode) => void startMaterialChat(mode)}
								onOpenCourseDialog={openCourseDialog}
								onDeleteMaterial={handleDeleteActive}
								onMaterialUpdated={handleMaterialUpdated}
							/>
						</>
					) : detailLoading || listLoading ? (
						<div
							data-testid="material-initial-loading"
							className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 sm:p-8"
						>
							<div className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
								<Loader2Icon className="size-4 animate-spin" />
								<span>正在读取资料…</span>
							</div>
						</div>
					) : detailError ? (
						<div
							data-testid="material-initial-error"
							className="space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 sm:p-8"
						>
							<p role="alert" className="text-sm text-[var(--semantic-stuck)]">
								{failedLoad?.title ? `未能读取《${failedLoad.title}》：${detailError}` : detailError}
							</p>
							{(failedLoad || selectedId) && (
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={() => {
										const retry = failedLoad ?? {
											id: selectedId!,
											line: highlightedLine,
											page: pendingPage,
											revision: null,
											title: undefined,
										};
										void loadMaterialDetail(retry.id, {
											line: retry.line,
											page: retry.page,
											revision: retry.revision,
											sync: true,
											title: retry.title,
										});
									}}
									className="min-h-11 sm:min-h-8"
								>
									<RefreshCwIcon className="size-4" />
									重试
								</Button>
							)}
						</div>
					) : (
						<div
							data-testid="material-empty-stage"
							className="px-1 py-2 text-sm leading-relaxed text-[var(--text-muted)]"
						>
							添加课件、教材或字幕后，可在这里阅读、搜索和生成课程。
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
