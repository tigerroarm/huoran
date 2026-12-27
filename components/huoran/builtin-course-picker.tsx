"use client";

import {
	useEffect,
	useId,
	useRef,
	useState,
	type FocusEvent,
	type KeyboardEvent,
} from "react";
import { BookOpenIcon, CheckIcon, ChevronDownIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** 支持直接载入的三门内置离线课程包标识（与后端 continue-course 契约一致）。 */
export type BuiltinCoursePack = "calculus" | "ohms-law" | "binary-search";

export const DEFAULT_BUILTIN_COURSE_PACK: BuiltinCoursePack = "calculus";

export interface BuiltinCourseOption {
	pack: BuiltinCoursePack;
	subject: string;
	shortTitle: string;
	/** 有课时页头直接行动按钮文案；导数沿用既有文案。 */
	headerActionLabel: string;
	/** 空态主行动按钮文案；导数沿用既有文案。 */
	emptyActionLabel: string;
	/** 快照未匹配到课程标题时的回退名称。 */
	fallbackTitle: string;
	/** 每门离线课固定题量说明（纯事实信息）。 */
	scopeSummary: string;
}

export const BUILTIN_COURSE_OPTIONS: readonly BuiltinCourseOption[] = [
	{
		pack: "calculus",
		subject: "数学",
		shortTitle: "导数",
		headerActionLabel: "内置导数课程",
		emptyActionLabel: "载入内置导数课程",
		fallbackTitle: "导数基础",
		scopeSummary: "4 个知识点 · 12 题",
	},
	{
		pack: "ohms-law",
		subject: "物理",
		shortTitle: "欧姆定律",
		headerActionLabel: "内置欧姆定律课程",
		emptyActionLabel: "载入内置欧姆定律课程",
		fallbackTitle: "欧姆定律",
		scopeSummary: "4 个知识点 · 12 题",
	},
	{
		pack: "binary-search",
		subject: "编程",
		shortTitle: "二分查找",
		headerActionLabel: "内置二分查找课程",
		emptyActionLabel: "载入内置二分查找课程",
		fallbackTitle: "二分查找",
		scopeSummary: "4 个知识点 · 12 题",
	},
] as const;

export function getBuiltinCourseOption(pack: BuiltinCoursePack): BuiltinCourseOption {
	return BUILTIN_COURSE_OPTIONS.find((item) => item.pack === pack) ?? BUILTIN_COURSE_OPTIONS[0]!;
}

/** 菜单在桌面端宽度为 w-72（288px），预留 8px 视口安全边距用于防裁切翻转判断。 */
const DESKTOP_MENU_EDGE_THRESHOLD_PX = 296;

export interface BuiltinCoursePickerProps {
	placement: "header" | "empty";
	selectedPack: BuiltinCoursePack;
	busy: boolean;
	onSelectPack: (pack: BuiltinCoursePack) => void;
	onStart: (pack: BuiltinCoursePack) => void;
}

/**
 * 私人工作区内置离线课分体操作条：
 * - 左侧保留直接行动按钮（默认导数，沿用既有 testid 与点击语义），仅学生点击时触发请求；
 * - 右侧紧凑选课菜单用于在导数、欧姆定律、二分查找之间切换，切换不发网络请求；
 * - 支持键盘方向键、Home/End、Esc 归还焦点、失焦关闭与外部点击关闭，移动端保持 44px 触控高度且无横向溢出。
 */
export function BuiltinCoursePicker({
	placement,
	selectedPack,
	busy,
	onSelectPack,
	onStart,
}: BuiltinCoursePickerProps) {
	const [open, setOpen] = useState(false);
	const [desktopAlign, setDesktopAlign] = useState<"left" | "right">(
		placement === "header" ? "right" : "left",
	);
	const menuId = useId();
	const containerRef = useRef<HTMLDivElement>(null);
	const actionButtonRef = useRef<HTMLButtonElement>(null);
	const switcherButtonRef = useRef<HTMLButtonElement>(null);
	const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const pendingFocusIndexRef = useRef<number | null>(null);

	const activeOption = getBuiltinCourseOption(selectedPack);
	const isEmptyPlacement = placement === "empty";
	const actionTestId = isEmptyPlacement
		? "course-empty-start-calculus"
		: "course-start-calculus-header";
	const switcherTestId = isEmptyPlacement
		? "course-empty-builtin-switcher"
		: "course-header-builtin-switcher";
	const menuTestId = isEmptyPlacement
		? "course-empty-builtin-menu"
		: "course-header-builtin-menu";
	const pickerTestId = isEmptyPlacement
		? "course-empty-builtin-picker"
		: "course-header-builtin-picker";

	const menuVisible = open && !busy;

	// 开始载入时收起选单，避免在途期间切换状态造成误解。
	useEffect(() => {
		if (busy && open) {
			setOpen(false);
		}
	}, [busy, open]);

	// 展开菜单后：1）聚焦目标菜单项；2）检测容器距视口边缘距离，防止窄桌面换行时左/右溢出。
	useEffect(() => {
		if (!menuVisible) return;

		const container = containerRef.current;
		if (container && typeof window !== "undefined" && typeof container.getBoundingClientRect === "function") {
			const rect = container.getBoundingClientRect();
			if (rect.width > 0 && window.innerWidth > 0) {
				const preferred: "left" | "right" = isEmptyPlacement ? "left" : "right";
				if (preferred === "right" && rect.right < DESKTOP_MENU_EDGE_THRESHOLD_PX) {
					setDesktopAlign("left");
				} else if (
					preferred === "left" &&
					window.innerWidth - rect.left < DESKTOP_MENU_EDGE_THRESHOLD_PX &&
					rect.right >= DESKTOP_MENU_EDGE_THRESHOLD_PX
				) {
					setDesktopAlign("right");
				} else {
					setDesktopAlign(preferred);
				}
			}
		}

		const targetIndex =
			pendingFocusIndexRef.current ??
			BUILTIN_COURSE_OPTIONS.findIndex((item) => item.pack === selectedPack);
		pendingFocusIndexRef.current = null;
		const resolvedIndex = targetIndex >= 0 ? targetIndex : 0;
		itemRefs.current[resolvedIndex]?.focus();
	}, [menuVisible, isEmptyPlacement, selectedPack]);

	// 点击页面非聚焦空白区域时也关闭选单。
	useEffect(() => {
		if (!menuVisible) return;
		const handleOutsidePointer = (event: Event) => {
			const target = event.target as Node | null;
			if (target && containerRef.current?.contains(target)) return;
			setOpen(false);
		};
		document.addEventListener("pointerdown", handleOutsidePointer);
		document.addEventListener("mousedown", handleOutsidePointer);
		return () => {
			document.removeEventListener("pointerdown", handleOutsidePointer);
			document.removeEventListener("mousedown", handleOutsidePointer);
		};
	}, [menuVisible]);

	const openMenuWithFocus = (index: number) => {
		if (busy) return;
		pendingFocusIndexRef.current = index;
		setOpen(true);
	};

	const closeMenuAndRestoreTrigger = () => {
		setOpen(false);
		switcherButtonRef.current?.focus();
	};

	const handleSelectOption = (pack: BuiltinCoursePack) => {
		// 仅更新本地待载入课程，绝不发网络请求；焦点切到主按钮便于键盘回车直接载入。
		onSelectPack(pack);
		setOpen(false);
		actionButtonRef.current?.focus();
	};

	const handleContainerBlur = (event: FocusEvent<HTMLDivElement>) => {
		if (!menuVisible) return;
		const nextFocused = event.relatedTarget as Node | null;
		if (nextFocused && containerRef.current?.contains(nextFocused)) return;
		setOpen(false);
	};

	const handleSwitcherKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
		if (busy) return;
		if (event.key === "ArrowDown") {
			event.preventDefault();
			const selectedIndex = BUILTIN_COURSE_OPTIONS.findIndex((item) => item.pack === selectedPack);
			openMenuWithFocus(selectedIndex >= 0 ? selectedIndex : 0);
		} else if (event.key === "ArrowUp") {
			event.preventDefault();
			openMenuWithFocus(BUILTIN_COURSE_OPTIONS.length - 1);
		} else if (event.key === "Escape" && menuVisible) {
			event.preventDefault();
			event.stopPropagation();
			setOpen(false);
		}
	};

	const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		const count = BUILTIN_COURSE_OPTIONS.length;
		const currentIndex = itemRefs.current.findIndex((node) => node === document.activeElement);
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			closeMenuAndRestoreTrigger();
		} else if (event.key === "ArrowDown") {
			event.preventDefault();
			const next = currentIndex >= 0 ? (currentIndex + 1) % count : 0;
			itemRefs.current[next]?.focus();
		} else if (event.key === "ArrowUp") {
			event.preventDefault();
			const prev = currentIndex >= 0 ? (currentIndex - 1 + count) % count : count - 1;
			itemRefs.current[prev]?.focus();
		} else if (event.key === "Home") {
			event.preventDefault();
			itemRefs.current[0]?.focus();
		} else if (event.key === "End") {
			event.preventDefault();
			itemRefs.current[count - 1]?.focus();
		}
	};

	const buttonVariant = isEmptyPlacement ? "default" : "outline";
	const actionLabel = busy
		? isEmptyPlacement
			? "正在载入…"
			: "载入中…"
		: isEmptyPlacement
			? activeOption.emptyActionLabel
			: activeOption.headerActionLabel;

	return (
		<div
			ref={containerRef}
			data-testid={pickerTestId}
			data-selected-pack={selectedPack}
			onBlur={handleContainerBlur}
			className="relative inline-flex w-full max-w-full items-stretch sm:w-auto"
		>
			<Button
				ref={actionButtonRef}
				type="button"
				variant={buttonVariant}
				data-testid={actionTestId}
				data-pack={selectedPack}
				disabled={busy}
				onClick={() => {
					setOpen(false);
					onStart(selectedPack);
				}}
				className="min-h-11 min-w-0 flex-1 rounded-r-none focus-visible:z-10 sm:min-h-9 sm:flex-initial"
			>
				{busy ? (
					<Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
				) : (
					<BookOpenIcon aria-hidden="true" className="size-4" />
				)}
				<span className="truncate">{actionLabel}</span>
			</Button>

			<Button
				ref={switcherButtonRef}
				type="button"
				variant={buttonVariant}
				data-testid={switcherTestId}
				aria-label={`切换内置离线课程，当前已选${activeOption.shortTitle}`}
				aria-haspopup="menu"
				aria-expanded={menuVisible}
				aria-controls={menuVisible ? menuId : undefined}
				disabled={busy}
				onClick={() => {
					if (menuVisible) {
						setOpen(false);
						return;
					}
					const selectedIndex = BUILTIN_COURSE_OPTIONS.findIndex(
						(item) => item.pack === selectedPack,
					);
					openMenuWithFocus(selectedIndex >= 0 ? selectedIndex : 0);
				}}
				onKeyDown={handleSwitcherKeyDown}
				className={cn(
					"min-h-11 min-w-11 shrink-0 rounded-l-none px-2 focus-visible:z-10 sm:min-h-9 sm:min-w-9",
					isEmptyPlacement ? "border-l border-primary-foreground/20" : "border-l-0",
				)}
			>
				<ChevronDownIcon
					aria-hidden="true"
					className={cn("size-4 transition-transform duration-150", menuVisible && "rotate-180")}
				/>
			</Button>

			{menuVisible && (
				<div
					id={menuId}
					role="menu"
					aria-label="选择内置离线课程"
					data-testid={menuTestId}
					onKeyDown={handleMenuKeyDown}
					className={cn(
						"absolute inset-x-0 top-full z-30 mt-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-1.5 shadow-[var(--shadow-capsule)] sm:inset-x-auto sm:w-72",
						desktopAlign === "right" ? "sm:right-0 sm:left-auto" : "sm:left-0 sm:right-auto",
					)}
				>
					<p className="px-2.5 py-1.5 text-xs text-[var(--text-muted)]">
						选择离线课后点击左侧按钮载入
					</p>
					<div className="space-y-0.5">
						{BUILTIN_COURSE_OPTIONS.map((option, index) => {
							const selected = option.pack === selectedPack;
							return (
								<button
									key={option.pack}
									ref={(node) => {
										itemRefs.current[index] = node;
									}}
									type="button"
									role="menuitemradio"
									aria-checked={selected}
									tabIndex={selected ? 0 : -1}
									data-testid={`course-builtin-option-${option.pack}`}
									onClick={() => handleSelectOption(option.pack)}
									className={cn(
										"flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]",
										selected
											? "bg-[var(--bg-elevated)] text-[var(--text-primary)]"
											: "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
									)}
								>
									<span className="min-w-0 flex-1">
										<span className="block truncate text-sm font-medium text-[var(--text-primary)]">
											{option.subject} · {option.shortTitle}
										</span>
										<span className="lh-tabular mt-0.5 block font-mono text-xs text-[var(--text-muted)]">
											{option.scopeSummary}
										</span>
									</span>
									<span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
										{selected && <CheckIcon className="size-4 text-[var(--accent-primary)]" />}
									</span>
								</button>
							);
						})}
					</div>
				</div>
			)}
		</div>
	);
}
