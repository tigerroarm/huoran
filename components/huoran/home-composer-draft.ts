/**
 * 首页输入区（有效文本、图片、学习模式和已导入资料提示）的同一标签页内存草稿。
 *
 * 关键约束：
 * - 仅保存在当前 window 内存的 WeakMap 中，不写 localStorage / sessionStorage、URL 或服务器；
 *   整页刷新、关闭窗口或新开标签页后自然丢弃，不跨账号、学习空间或窗口。
 * - Next.js 客户端路由会让首页组件卸载再挂载；以 window 为作用域让同一标签页返回首页时
 *   可恢复，窗口销毁后随垃圾回收释放，不会污染其他测试窗口。
 * - 只在输入确实有内容（有效文本、图片或已导入提示）时驻留；主动清空、成功发出后清除，
 *   刷新或失败时保留当前内容。恢复不触发自动发送或再次导入。
 * - 恢复和保存前都按首页现有导入规则校验结构，避免把损坏数据渲染进输入区。
 */
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	type Dispatch,
	type SetStateAction,
} from "react";
import type { HomeUploadedMaterial } from "./home-material-import";
import { toOpeningImageAttachments, type HomeOpeningImage } from "./opening-prompt";

export type HomeComposerMode = "ask" | "whiteboard" | "course" | "practice";

export interface HomeComposerDraft {
	mode: HomeComposerMode;
	topic: string;
	images: HomeOpeningImage[];
	importedMaterial: HomeUploadedMaterial | null;
}

const draftsByWindow = new WeakMap<object, HomeComposerDraft>();
const watchedWindows = new WeakSet<object>();

interface NavigationLike {
	currentEntry?: { url?: string };
	addEventListener?: (type: string, listener: () => void) => void;
}

/**
 * 监听当前窗口的 Navigation API 条目变化：用户主动“新建学习”（侧栏、命令面板、快捷键
 * 或历史前进后退进入 /chat/new）时清除首页草稿，避免之后回到首页复活旧输入。
 * 阅读资料等其它路由不清理。监听只挂在当前 window 上，随窗口销毁释放。
 */
function watchNewSessionNavigation(scope: object): void {
	if (watchedWindows.has(scope)) return;
	const navigation = (scope as { navigation?: NavigationLike }).navigation;
	if (typeof navigation?.addEventListener !== "function") return;
	watchedWindows.add(scope);
	navigation.addEventListener("currententrychange", () => {
		const currentUrl = navigation.currentEntry?.url;
		if (typeof currentUrl !== "string") return;
		try {
			if (new URL(currentUrl, "http://localhost").pathname === "/chat/new") {
				clearHomeComposerDraft(scope);
			}
		} catch {
			/* 忽略无法解析的 URL，不影响当前输入状态 */
		}
	});
}

function emptyHomeComposerDraft(): HomeComposerDraft {
	return { mode: "ask", topic: "", images: [], importedMaterial: null };
}

function isHomeComposerMode(value: unknown): value is HomeComposerMode {
	return value === "ask" || value === "whiteboard" || value === "course" || value === "practice";
}

function normalizeImportedMaterial(raw: unknown): HomeUploadedMaterial | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const id = (raw as { id?: unknown }).id;
	const title = (raw as { title?: unknown }).title;
	if (typeof id !== "string" || !id.trim()) return null;
	const trimmedId = id.trim();
	const trimmedTitle = typeof title === "string" && title.trim() ? title.trim() : trimmedId;
	return { id: trimmedId, title: trimmedTitle };
}

/** 校验并归一化草稿；空白文本不算有效内容，图片沿用首页题图校验与数量上限。 */
export function normalizeHomeComposerDraft(raw: unknown): HomeComposerDraft {
	const record = raw && typeof raw === "object" && !Array.isArray(raw)
		? raw as Record<string, unknown>
		: {};
	const rawTopic = typeof record.topic === "string" ? record.topic : "";
	return {
		mode: isHomeComposerMode(record.mode) ? record.mode : "ask",
		topic: rawTopic.trim() ? rawTopic : "",
		images: Array.isArray(record.images) ? toOpeningImageAttachments(record.images) : [],
		importedMaterial: normalizeImportedMaterial(record.importedMaterial),
	};
}

export function hasHomeComposerContent(draft: HomeComposerDraft): boolean {
	return draft.topic.trim().length > 0
		|| draft.images.length > 0
		|| draft.importedMaterial !== null;
}

function cloneHomeComposerDraft(draft: HomeComposerDraft): HomeComposerDraft {
	return {
		mode: draft.mode,
		topic: draft.topic,
		images: draft.images.map((image) => ({ ...image })),
		importedMaterial: draft.importedMaterial ? { ...draft.importedMaterial } : null,
	};
}

function resolveScope(scope?: object | null): object | null {
	if (scope !== undefined) return scope;
	if (typeof window === "undefined") return null;
	return window as unknown as object;
}

export function readHomeComposerDraft(scope?: object | null): HomeComposerDraft | null {
	const key = resolveScope(scope);
	if (!key) return null;
	const stored = draftsByWindow.get(key);
	if (!stored) return null;
	const normalized = normalizeHomeComposerDraft(stored);
	if (!hasHomeComposerContent(normalized)) {
		draftsByWindow.delete(key);
		return null;
	}
	return cloneHomeComposerDraft(normalized);
}

export function writeHomeComposerDraft(draft: HomeComposerDraft, scope?: object | null): void {
	const key = resolveScope(scope);
	if (!key) return;
	const normalized = normalizeHomeComposerDraft(draft);
	if (!hasHomeComposerContent(normalized)) {
		draftsByWindow.delete(key);
		return;
	}
	draftsByWindow.set(key, cloneHomeComposerDraft(normalized));
}

export function clearHomeComposerDraft(scope?: object | null): void {
	const key = resolveScope(scope);
	if (key) draftsByWindow.delete(key);
}

export interface HomeComposerDraftControls {
	mode: HomeComposerMode;
	setMode: Dispatch<SetStateAction<HomeComposerMode>>;
	topic: string;
	setTopic: Dispatch<SetStateAction<string>>;
	images: HomeOpeningImage[];
	setImages: Dispatch<SetStateAction<HomeOpeningImage[]>>;
	importedMaterial: HomeUploadedMaterial | null;
	setImportedMaterial: Dispatch<SetStateAction<HomeUploadedMaterial | null>>;
	clearDraft: () => void;
}

/**
 * 首页输入区的受控状态 + 内存草稿同步。
 *
 * 状态初始化保持默认值，在 layout effect 中恢复，避免与首次 SSR/水合输出不一致；
 * 每次变更同步写入当前 window 的内存草稿，内容为空时立即删除。卸载后的异步回调
 * 不再写回草稿，避免成功发出或清空后由迟到的导入/读取结果重新复活内容。
 */
export function useHomeComposerDraft(): HomeComposerDraftControls {
	const [mode, setModeState] = useState<HomeComposerMode>("ask");
	const [topic, setTopicState] = useState("");
	const [images, setImagesState] = useState<HomeOpeningImage[]>([]);
	const [importedMaterial, setImportedMaterialState] = useState<HomeUploadedMaterial | null>(null);
	const latestRef = useRef<HomeComposerDraft>(emptyHomeComposerDraft());
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		if (typeof window !== "undefined") watchNewSessionNavigation(window);
		return () => {
			mountedRef.current = false;
		};
	}, []);

	useLayoutEffect(() => {
		const restored = readHomeComposerDraft();
		if (!restored) return;
		latestRef.current = restored;
		setModeState(restored.mode);
		setTopicState(restored.topic);
		setImagesState(restored.images);
		setImportedMaterialState(restored.importedMaterial);
	}, []);

	const persistLatest = useCallback(() => {
		if (!mountedRef.current) return;
		const normalized = normalizeHomeComposerDraft(latestRef.current);
		if (hasHomeComposerContent(normalized)) writeHomeComposerDraft(normalized);
		else clearHomeComposerDraft();
	}, []);

	const setMode = useCallback<Dispatch<SetStateAction<HomeComposerMode>>>((action) => {
		if (!mountedRef.current) return;
		const current = latestRef.current;
		const next = typeof action === "function" ? action(current.mode) : action;
		latestRef.current = { ...current, mode: next };
		persistLatest();
		setModeState(next);
	}, [persistLatest]);

	const setTopic = useCallback<Dispatch<SetStateAction<string>>>((action) => {
		if (!mountedRef.current) return;
		const current = latestRef.current;
		const next = typeof action === "function" ? action(current.topic) : action;
		latestRef.current = { ...current, topic: next };
		persistLatest();
		setTopicState(next);
	}, [persistLatest]);

	const setImages = useCallback<Dispatch<SetStateAction<HomeOpeningImage[]>>>((action) => {
		if (!mountedRef.current) return;
		const current = latestRef.current;
		const next = typeof action === "function" ? action(current.images) : action;
		latestRef.current = { ...current, images: next };
		persistLatest();
		setImagesState(next);
	}, [persistLatest]);

	const setImportedMaterial = useCallback<Dispatch<SetStateAction<HomeUploadedMaterial | null>>>((action) => {
		if (!mountedRef.current) return;
		const current = latestRef.current;
		const next = typeof action === "function" ? action(current.importedMaterial) : action;
		latestRef.current = { ...current, importedMaterial: next };
		persistLatest();
		setImportedMaterialState(next);
	}, [persistLatest]);

	const clearDraft = useCallback(() => {
		latestRef.current = emptyHomeComposerDraft();
		clearHomeComposerDraft();
		if (!mountedRef.current) return;
		setModeState("ask");
		setTopicState("");
		setImagesState([]);
		setImportedMaterialState(null);
	}, []);

	return {
		mode,
		setMode,
		topic,
		setTopic,
		images,
		setImages,
		importedMaterial,
		setImportedMaterial,
		clearDraft,
	};
}
