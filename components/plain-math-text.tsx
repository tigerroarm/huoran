"use client";

import { Fragment, memo, useMemo } from "react";
import katex from "katex";
import { cn } from "@/lib/utils";
import {
	convertPlainProseSuperscripts,
	readPlainMathSpans,
} from "@/src/core";

type PlainSegment =
	| { kind: "text"; text: string }
	| { kind: "math"; html: string; display: boolean }
	| { kind: "code"; text: string };

function escapeHtmlAttr(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

function attachDataTex(html: string, body: string): string {
	return html.replace('<span class="katex">', `<span class="katex" data-tex="${escapeHtmlAttr(body)}">`);
}

/** Validate and render one TeX fragment with the safe, non-trusting profile.
 * Stateless (no module-level cache retaining learner stems across SSR requests
 * or users); outputs both HTML and MathML so formulas remain accessible inside
 * radio buttons, links and flashcards. */
export function renderPlainMathTex(body: string, display: boolean): string | null {
	try {
		const html = katex.renderToString(body, {
			throwOnError: true,
			trust: false,
			strict: "error",
			displayMode: display,
			output: "htmlAndMathml",
		});
		return attachDataTex(html, body);
	} catch {
		return null;
	}
}

function buildPlainSegments(text: string): PlainSegment[] {
	// Per-call local map avoids double-rendering during validation without
	// holding problem stems in a cross-user module cache.
	const rendered = new Map<string, string | null>();
	const renderOnce = (body: string, display: boolean): string | null => {
		const key = `${display ? "d" : "i"}:${body}`;
		if (rendered.has(key)) return rendered.get(key) ?? null;
		const html = renderPlainMathTex(body, display);
		rendered.set(key, html);
		return html;
	};

	const segments: PlainSegment[] = [];
	for (const span of readPlainMathSpans(text, (body, display) => renderOnce(body, display) !== null)) {
		if (span.kind === "code") {
			segments.push({ kind: "code", text: span.text });
			continue;
		}
		if (span.kind === "math") {
			const html = renderOnce(span.body, span.display);
			if (html !== null) {
				segments.push({ kind: "math", html, display: span.display });
				continue;
			}
			segments.push({ kind: "text", text: convertPlainProseSuperscripts(span.raw) });
			continue;
		}
		const projected = convertPlainProseSuperscripts(span.raw);
		if (projected.length > 0) segments.push({ kind: "text", text: projected });
	}
	return segments;
}

/** Display-only plain text + math for stored question/option/explanation
 * strings and interactive handbook phrases. Markdown, HTML tags and links stay
 * literal text nodes; only real delimited math reaches KaTeX. The root and
 * every wrapper are inline spans (plus phrase-level code/KaTeX spans), so it
 * is valid inside `<p>`, `<dd>`, `<a>` and `<button>` labels, while long
 * formulas scroll locally without clipping on narrow panes or flex items. */
export const PlainMathText = memo(function PlainMathText({
	text,
	className,
}: {
	text: string;
	className?: string;
}) {
	const segments = useMemo(() => buildPlainSegments(text), [text]);
	return (
		<span className={cn("lh-plain-math", className)}>
			{segments.map((segment, index) => {
				if (segment.kind === "math") {
					return (
						<span
							key={index}
							data-plain-math={segment.display ? "display" : "inline"}
							className={segment.display ? "lh-plain-math-display" : "lh-plain-math-inline"}
							// KaTeX output is generated locally with trust:false; source HTML is never injected.
							dangerouslySetInnerHTML={{ __html: segment.html }}
						/>
					);
				}
				if (segment.kind === "code") {
					return (
						<code
							key={index}
							data-streamdown="inline-code"
							className="rounded px-1.5 py-0.5 font-mono text-sm text-(--lh-ink-code) whitespace-pre-wrap break-words"
						>
							{segment.text}
						</code>
					);
				}
				return <Fragment key={index}>{segment.text}</Fragment>;
			})}
		</span>
	);
});
