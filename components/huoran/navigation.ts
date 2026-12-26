/**
 * 豁然全局导航契约与纯助手函数。
 *
 * 集中定义主导航、折叠学习工具、子页面外壳标题以及命令面板默认切片上限，
 * 让侧栏、页面外壳、命令面板与单元测试共用同一份事实来源。
 */

export type PrimaryNavHref = "/" | "/courses" | "/materials" | "/mistakes" | "/review";

export type LearningToolHref = "/atlas" | "/handbooks" | "/memory";

export type HuoranPageSection =
	| "/courses"
	| "/materials"
	| "/review"
	| "/mistakes"
	| "/demo"
	| "/classroom"
	| "/handbooks"
	| "/memory";

export interface PrimaryNavItem {
	href: PrimaryNavHref;
	label: string;
	keywords: string;
}

export interface LearningToolLinkItem {
	href: LearningToolHref;
	label: string;
	keywords: string;
	shortcutAction?: "jump-graph";
}

/** 侧栏顶部主导航：保持 5 项核心学习入口，旧高级工具收进折叠「学习工具」。 */
export const PRIMARY_NAV_ITEMS: readonly PrimaryNavItem[] = [
	{ href: "/", label: "首页", keywords: "首页 工作台 home dashboard" },
	{ href: "/courses", label: "我的课程", keywords: "我的课程 课程 课堂 courses classroom" },
	{ href: "/materials", label: "我的资料", keywords: "我的资料 资料 课件 笔记 materials sources" },
	{ href: "/mistakes", label: "错题本", keywords: "错题本 错题 订正 mistakes errors" },
	{ href: "/review", label: "复习", keywords: "复习 间隔复习 记忆复习 review" },
] as const;

/** 折叠「学习工具」与命令面板共用的既有功能入口，保证不删旧能力。 */
export const LEARNING_TOOL_LINKS: readonly LearningToolLinkItem[] = [
	{ href: "/atlas", label: "知识地图", keywords: "知识地图 图谱 学习工具 atlas graph", shortcutAction: "jump-graph" },
	{ href: "/handbooks", label: "智能讲义", keywords: "智能讲义 讲义 学习工具 handbook" },
	{ href: "/memory", label: "学习记忆", keywords: "学习记忆 卡点 学习工具 memory" },
] as const;

/** HuoranPageShell 顶栏面包屑名称，/demo 明确标示为免密钥示范课。 */
export const PAGE_SECTION_LABELS: Record<HuoranPageSection, string> = {
	"/courses": "我的课程",
	"/materials": "我的资料",
	"/mistakes": "错题本",
	"/review": "复习",
	"/demo": "免密钥示范课",
	"/classroom": "互动课堂",
	"/handbooks": "智能讲义",
	"/memory": "学习记忆",
};

/** 命令面板空查询时的默认展示条数，严格对齐 smoke-command-palette-print 的 [12, 8, 8] 门禁。 */
export const COMMAND_PALETTE_DEFAULT_LIMITS = {
	chats: 12,
	handbooks: 8,
	memory: 8,
} as const;

/** 命令面板「查看后台任务」通知侧栏展开学习工具并定位到后台任务区块的事件名。 */
export const OPEN_LEARNING_TOOLS_EVENT = "lh:open-learning-tools";

export interface OpenLearningToolsDetail {
	focusActivity?: boolean;
}

export function openLearningTools(detail: OpenLearningToolsDetail = {}): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent<OpenLearningToolsDetail>(OPEN_LEARNING_TOOLS_EVENT, { detail }));
}

/**
 * 路由激活判定：
 * - 首页 `/` 仅精确匹配，避免误高亮其他子路由；
 * - 其余路径匹配自身及子路径（如 `/courses/123` 高亮 `/courses`）；
 * - `/classroom` 归属课程学习主流程，在侧栏中高亮「我的课程」。
 */
export function isNavRouteActive(pathname: string, href: string): boolean {
	if (href === "/") return pathname === "/";
	if (href === "/courses" && (pathname === "/classroom" || pathname.startsWith("/classroom/"))) {
		return true;
	}
	return pathname === href || pathname.startsWith(`${href}/`);
}

/** 当前路由是否落在「学习工具」折叠分区内，用于自动展开保持当前位置可见。 */
export function isLearningToolPath(pathname: string): boolean {
	return LEARNING_TOOL_LINKS.some((item) => isNavRouteActive(pathname, item.href));
}

/** 空查询时截断默认推荐条数，输入关键词时返回全量集合交由 cmdk 检索历史数据。 */
export function slicePaletteCollection<T>(items: readonly T[], query: string, defaultLimit: number): readonly T[] {
	return query.trim().length > 0 ? items : items.slice(0, defaultLimit);
}
