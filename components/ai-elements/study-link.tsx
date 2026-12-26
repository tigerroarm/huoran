"use client";

import type { ComponentProps } from "react";
import type { Element, Root } from "hast";
import { defaultComponents, type ExtraProps } from "streamdown";
import { cn } from "@/lib/utils";
// 复用既有纯核心日期校验，确保建议链接与学习档案使用同一套有效自然日规则。
// eslint-disable-next-line import/no-restricted-paths -- 本次批准范围直接复用纯核心日期校验
import { validStudyDate } from "@/src/core/study-stats";

// 普通聊天里的学习路径只放行这两条站内路由；不把 `/` 或其他页面整体加白。
const STUDY_ORIGIN = "https://huoran.local";
const STUDY_ID = /^[A-Za-z0-9_-]{1,128}$/;
const STUDY_MINUTES = /^[1-9][0-9]{0,2}$/;
const REVIEW_ID_KEYS = new Set(["question", "topic", "course"]);
export const STUDY_LINK_MARKER = "data-lh-study-link";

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

/** 在 harden 之前标记原始 href 合法的链接：harden 会把点路径规范化为 `/review`，
 *  仅在最终组件里校验会漏掉原始路径。只写标记，不改写链接或跳过任何安全插件。 */
export function rehypeMarkStudyLinks() {
	return (tree: Root) => {
		const walk = (container: Root | Element) => {
			for (const child of container.children) {
				if (child.type !== "element") continue;
				if (child.tagName === "a") {
					const href = child.properties?.href;
					if (typeof href === "string" && allowedStudyHref(href)) {
						child.properties[STUDY_LINK_MARKER] = "true";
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
