"use client";

import type { ComponentProps } from "react";
import type { Element, Root } from "hast";
import { defaultComponents, type ExtraProps } from "streamdown";
import { cn } from "@/lib/utils";
import { validStudyDate } from "@/src/core";

// 普通聊天里的学习路径只放行这两条站内路由；不把 `/` 或其他页面整体加白。
const STUDY_ORIGIN = "https://huoran.local";
const STUDY_ID = /^[A-Za-z0-9_-]{1,128}$/;
const STUDY_MINUTES = /^[1-9][0-9]{0,2}$/;
const REVIEW_ID_KEYS = new Set(["question", "topic", "course"]);
export const STUDY_LINK_MARKER = "data-lh-study-link";

const STUDY_PLAN_STATUSES = new Set([
	"ok",
	"no_plan",
	"no_courses",
	"course_not_found",
	"ambiguous_course",
	"unavailable",
]);

/** 校验已经由 Markdown 解析出来的链接目标；绝不扫描或替换原始 Markdown 文本。
 *  返回原 href 仅供在组件中生成同 tab 的普通 `<a>`，无效/未知/不完整链接返回 null。 */
export function allowedStudyHref(href: string | undefined): string | null {
	if (typeof href !== "string" || !href || !href.startsWith("/") || href.startsWith("//") || href.includes("\\")) return null;
	if (/[\u0000-\u001f\u007f\s]/.test(href)) return null;
	let url: URL;
	try {
		url = new URL(href, STUDY_ORIGIN);
	} catch {
		return null;
	}
	if (url.origin !== STUDY_ORIGIN || url.username || url.password || url.hash) return null;
	// 规范化前的原始形式必须是精确的站内路径，拒绝 `/review/../review`、`/./review` 等点路径。
	if (url.pathname + url.search !== href) return null;
	if (url.pathname !== "/courses" && url.pathname !== "/review") return null;
	const query = url.search ? url.search.slice(1) : "";
	if (query && query.split("&").some((part) => part.length === 0)) return null;
	const seen = new Set<string>();
	let hasCourseId = false;
	let hasExamDate = false;
	for (const [key, value] of url.searchParams) {
		if (seen.has(key)) return null;
		seen.add(key);
		if (url.pathname === "/courses") {
			if (key === "id") {
				if (!STUDY_ID.test(value)) return null;
				hasCourseId = true;
				continue;
			}
			if (key === "examDate") {
				if (!validStudyDate(value)) return null;
				hasExamDate = true;
				continue;
			}
			return null;
		}
		if (REVIEW_ID_KEYS.has(key)) {
			if (!STUDY_ID.test(value)) return null;
		} else if (key === "minutes") {
			if (!STUDY_MINUTES.test(value)) return null;
			const minutes = Number(value);
			if (minutes < 1 || minutes > 480) return null;
		} else {
			return null;
		}
	}
	if (url.pathname === "/courses" && hasExamDate && !hasCourseId) return null;
	return href;
}

/** 从真实完成的 study_plan 结构化结果里读取可展示入口；只读结果也必须带
 *  readOnly=true 和已知 status，避免把错误/伪造/旧格式 payload 当成链接来源。 */
export interface StudyPlanTaskLink {
	title: string;
	minutes: number | null;
	href: string;
}
export interface StudyPlanChoiceLink {
	title: string;
	href: string;
}
export interface StudyPlanNamedLink {
	label: string;
	href: string;
}
export interface StudyPlanExamSuggestionLink {
	date: string;
	href: string;
}
export interface StudyPlanResultLinks {
	tasks: StudyPlanTaskLink[];
	courses: StudyPlanChoiceLink[];
	choices: StudyPlanChoiceLink[];
	links: StudyPlanNamedLink[];
	examSuggestion: StudyPlanExamSuggestionLink | null;
}

/** 只保证当前消息里由真实工具结果确认过的站内链接与编号；不跨消息传播。 */
export interface StudyPlanLinkContext {
	links: readonly string[];
	ids: readonly string[];
}

type StudyPlanPartLike = { type?: unknown; state?: unknown; output?: unknown };
type UnknownRecord = Record<string, unknown>;

function recordOf(value: unknown): UnknownRecord | null {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as UnknownRecord : null;
}

function textOf(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

function allowedLinkOf(value: unknown): string | null {
	return typeof value === "string" ? allowedStudyHref(value) : null;
}

/** 解析 tool-study_plan 的 details；返回值里的每个 href 都已通过 allowedStudyHref。 */
export function readStudyPlanResultLinks(output: unknown): StudyPlanResultLinks | null {
	const root = recordOf(output);
	if (!root || root.readOnly !== true) return null;
	if (typeof root.status !== "string" || !STUDY_PLAN_STATUSES.has(root.status)) return null;
	const tasks: StudyPlanTaskLink[] = [];
	for (const value of Array.isArray(root.tasks) ? root.tasks : []) {
		const item = recordOf(value);
		if (!item) continue;
		const href = allowedLinkOf(item.link);
		if (!href) continue;
		const minutes = typeof item.minutes === "number" && Number.isInteger(item.minutes) && item.minutes >= 1 && item.minutes <= 480 ? item.minutes : null;
		tasks.push({ title: textOf(item.title) || "学习任务", minutes, href });
	}
	const courses: StudyPlanChoiceLink[] = [];
	for (const value of Array.isArray(root.courses) ? root.courses : []) {
		const item = recordOf(value);
		if (!item) continue;
		const href = allowedLinkOf(item.link);
		if (!href) continue;
		courses.push({ title: textOf(item.title) || "课程", href });
	}
	const choices: StudyPlanChoiceLink[] = [];
	for (const value of Array.isArray(root.choices) ? root.choices : []) {
		const item = recordOf(value);
		if (!item) continue;
		const href = allowedLinkOf(item.link);
		if (!href) continue;
		choices.push({ title: textOf(item.title) || "选择课程", href });
	}
	const links: StudyPlanNamedLink[] = [];
	for (const value of Array.isArray(root.links) ? root.links : []) {
		const item = recordOf(value);
		if (!item) continue;
		const href = allowedLinkOf(item.url);
		if (!href) continue;
		links.push({ label: textOf(item.label) || "学习入口", href });
	}
	let examSuggestion: StudyPlanExamSuggestionLink | null = null;
	const exam = recordOf(root.examSuggestion);
	if (exam) {
		const href = allowedLinkOf(exam.link);
		if (href) examSuggestion = { date: textOf(exam.date), href };
	}
	return { tasks, courses, choices, links, examSuggestion };
}

/** 站内题/课程/主题编号也从已验证的原生链接解析，供外部错链隐私拦截。 */
function studyLinkIds(href: string): string[] {
	let url: URL;
	try {
		url = new URL(href, STUDY_ORIGIN);
	} catch {
		return [];
	}
	const keys = url.pathname === "/review" ? ["question", "topic", "course"] : url.pathname === "/courses" ? ["id"] : [];
	const ids: string[] = [];
	for (const key of keys) {
		const value = url.searchParams.get(key);
		if (value) ids.push(value);
	}
	return ids;
}

function planLinksOf(plan: StudyPlanResultLinks): string[] {
	const out: string[] = [];
	for (const task of plan.tasks) out.push(task.href);
	for (const course of plan.courses) out.push(course.href);
	for (const choice of plan.choices) out.push(choice.href);
	for (const link of plan.links) out.push(link.href);
	if (plan.examSuggestion) out.push(plan.examSuggestion.href);
	return out;
}

/** 仅聚合同一条 assistant 消息内已完成的 tool-study_plan 结果；错误、未完成、
 *  readOnly 缺失或状态未知的结果不会成为可确认链接。 */
export function studyPlanLinkContextFromParts(parts: readonly StudyPlanPartLike[] | undefined): StudyPlanLinkContext | undefined {
	const links = new Set<string>();
	const ids = new Set<string>();
	for (const part of parts ?? []) {
		if (part.type !== "tool-study_plan" || part.state !== "output-available") continue;
		const plan = readStudyPlanResultLinks(part.output);
		if (!plan) continue;
		for (const href of planLinksOf(plan)) {
			const safe = allowedStudyHref(href);
			if (!safe) continue;
			links.add(safe);
			for (const id of studyLinkIds(safe)) ids.add(id);
		}
	}
	if (links.size === 0) return undefined;
	return { links: [...links], ids: [...ids] };
}

function isStudyIdBoundary(code: number): boolean {
	return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

function containsIdToken(text: string, ids: readonly string[]): boolean {
	for (const id of ids) {
		if (!id) continue;
		let index = text.indexOf(id);
		while (index !== -1) {
			const before = index === 0 ? -1 : text.charCodeAt(index - 1);
			const after = index + id.length >= text.length ? -1 : text.charCodeAt(index + id.length);
			if (!isStudyIdBoundary(before) && !isStudyIdBoundary(after)) return true;
			index = text.indexOf(id, index + 1);
		}
	}
	return false;
}

function decodePart(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function containsProtectedStudyId(url: URL, ids: readonly string[]): boolean {
	if (ids.length === 0) return false;
	const pieces: string[] = [];
	for (const label of url.hostname.split(".")) pieces.push(decodePart(label));
	for (const segment of url.pathname.split("/")) pieces.push(decodePart(segment));
	for (const [key, value] of url.searchParams) pieces.push(key, value);
	if (url.username) pieces.push(decodePart(url.username));
	if (url.password) pieces.push(decodePart(url.password));
	if (url.hash.length > 1) {
		for (const part of url.hash.slice(1).split("/")) {
			for (const sub of part.split("&")) {
				for (const piece of sub.split("=")) pieces.push(decodePart(piece));
			}
		}
	}
	return pieces.some((piece) => containsIdToken(piece, ids));
}

function querySignature(params: URLSearchParams): string[] | null {
	const seen = new Set<string>();
	const entries: string[] = [];
	for (const [key, value] of params) {
		if (seen.has(key)) return null;
		seen.add(key);
		entries.push(`${key}\u0000${value}`);
	}
	entries.sort();
	return entries;
}

/** 从绝对 URL 文本取出原始 path 段，避免 `new URL` 把 `/review/../review`
 *  规范化后又误当成工具返回的原路径。只做字符串切分，不改写 Markdown 文本。 */
function rawAbsolutePath(href: string): string | null {
	const trimmed = href.trim();
	const scheme = trimmed.indexOf("://");
	if (scheme <= 0) return null;
	let index = scheme + 3;
	while (index < trimmed.length && trimmed[index] !== "/" && trimmed[index] !== "?" && trimmed[index] !== "#") index++;
	if (index >= trimmed.length || trimmed[index] !== "/") return "";
	let end = index;
	while (end < trimmed.length && trimmed[end] !== "?" && trimmed[end] !== "#") end++;
	return trimmed.slice(index, end);
}

type ExternalStudyLinkResolution = { kind: "local"; href: string } | { kind: "suppress" };

/** 外部学习链接只做两种基于结构化上下文的安全处理：
 *  1. 原始路径与参数和本轮工具确认的站内链接完全等价 → 改回已验证的站内地址；
 *  2. 携带本轮本地题/课程编号但路径或参数不匹配 → 不生成任何外链。 */
function resolveExternalStudyHref(href: string, context: StudyPlanLinkContext): ExternalStudyLinkResolution | null {
	const trimmed = href.trim();
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		return null;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return null;
	const blockedShape = Boolean(url.username || url.password || url.hash) || trimmed.includes("\\");
	if (!blockedShape) {
		const path = rawAbsolutePath(trimmed);
		const candidateQuery = querySignature(url.searchParams);
		if (path !== null && candidateQuery) {
			for (const localHref of context.links) {
				const safeLocal = allowedStudyHref(localHref);
				if (!safeLocal) continue;
				let localUrl: URL;
				try {
					localUrl = new URL(safeLocal, STUDY_ORIGIN);
				} catch {
					continue;
				}
				if (path !== localUrl.pathname || url.pathname !== localUrl.pathname) continue;
				const localQuery = querySignature(localUrl.searchParams);
				if (!localQuery || localQuery.length !== candidateQuery.length) continue;
				if (!candidateQuery.every((entry, index) => entry === localQuery[index])) continue;
				return { kind: "local", href: safeLocal };
			}
		}
	}
	if (containsProtectedStudyId(url, context.ids)) return { kind: "suppress" };
	return null;
}

/** 在 harden 之前标记原始 href 合法的链接：harden 会把点路径规范化为 `/review`，
 *  仅在最终组件里校验会漏掉原始路径。同一条消息内已由 study_plan 确认的站内
 *  路径也在这里改回本地地址并标记；带本地编号的错链降为纯文字。只改 AST
 *  属性/标签，不改写原始 Markdown 文本，也不跳过任何安全插件。 */
export function rehypeMarkStudyLinks(context?: StudyPlanLinkContext) {
	return (tree: Root) => {
		const walk = (container: Root | Element) => {
			for (const child of container.children) {
				if (child.type !== "element") continue;
				if (child.tagName === "a") {
					const href = child.properties?.href;
					if (typeof href === "string") {
						const local = allowedStudyHref(href);
						if (local) {
							child.properties[STUDY_LINK_MARKER] = "true";
						} else if (context) {
							const resolution = resolveExternalStudyHref(href, context);
							if (resolution?.kind === "local") {
								const verified = allowedStudyHref(resolution.href);
								if (verified) {
									child.properties.href = verified;
									child.properties[STUDY_LINK_MARKER] = "true";
								}
							} else if (resolution?.kind === "suppress") {
								child.tagName = "span";
								child.properties = {};
							}
						}
					}
				}
				walk(child);
			}
		};
		walk(tree);
	};
}

type StudyLinkProps = ComponentProps<"a"> & ExtraProps & {
	"data-lh-study-link"?: string;
};

/** 只有通过预检且在 harden 后仍合法的学习路径才渲染真实的同 tab 站内链接；
 *  其余链接原样交回 Streamdown 默认链接组件，保留外链确认与阻断行为。 */
export function StudyMarkdownLink(props: StudyLinkProps) {
	const {
		children,
		className,
		href,
		node,
		"data-lh-study-link": marked,
		...rest
	} = props;
	const safeHref =
		marked === "true" && node?.properties?.[STUDY_LINK_MARKER] === "true"
			? allowedStudyHref(href)
			: null;
	if (!safeHref) {
		const DefaultLink = defaultComponents.a;
		return marked === undefined ? (
			<DefaultLink {...props} />
		) : (
			<DefaultLink {...rest} className={className} href={href} node={node}>
				{children}
			</DefaultLink>
		);
	}
	// 同 tab 打开：不让 harden 注入的 target/rel 落回站内普通链接。
	const { target: _target, rel: _rel, ...linkProps } = rest;
	return (
		<a
			{...linkProps}
			className={cn("wrap-anywhere font-medium text-primary underline", className)}
			data-incomplete="false"
			data-streamdown="link"
			href={safeHref}
		>
			{children}
		</a>
	);
}
