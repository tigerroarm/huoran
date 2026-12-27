"use client";

import { Fragment, memo, useMemo } from "react";
import katex from "katex";
import {
	convertPlainProseSuperscripts,
	readContentSpans,
} from "@/src/core";

type PlainSegment =
	| { kind: "text"; text: string }
	| { kind: "math"; html: string }
	| { kind: "code"; text: string };

const TEX_CACHE_LIMIT = 512;
const texCache = new Map<string, string | null>();

/** Validate and render one TeX fragment with the safe, non-trusting profile.
 * Unparseable pairs (for example misread currency dollars) return null so the
 * caller can show the original text as prose instead of a KaTeX error. */
export function renderPlainMathTex(body: string, display: boolean): string | null {
	const key = `${display ? "d" : "i"}:${body}`;
	const cached = texCache.get(key);
	if (cached !== undefined) return cached;
	let html: string | null = null;
	try {
		html = katex.renderToString(body, {
			throwOnError: true,
			trust: false,
			strict: "error",
			displayMode: display,
			output: "html",
		});
	} catch {
		html = null;
	}
	if (texCache.size >= TEX_CACHE_LIMIT) texCache.clear();
	texCache.set(key, html);
	return html;
}

function codeLiteral(raw: string): string {
	const lines = raw.split("\n");
	if (lines.length >= 2) {
		const open = /^[ ]{0,3}(`{3,}|~{3,})/.exec(lines[0]!);
		const close = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*\r?$/.exec(lines.at(-1)!);
		if (open && close && open[1]![0] === close[1]![0] && close[1]!.length >= open[1]!.length) {
			return lines.slice(1, -1).join("\n");
		}
	}
	const inline = /^(`+)([\s\S]*)\1$/.exec(raw);
	if (inline) return inline[2] ?? "";
	return raw;
}

function buildPlainSegments(text: string): PlainSegment[] {
	const segments: PlainSegment[] = [];
	for (const span of readContentSpans(text)) {
		if (span.kind === "code") {
			segments.push({ kind: "code", text: codeLiteral(span.raw) });
			continue;
		}
		if (span.kind === "math") {
			const html = renderPlainMathTex(span.body, span.display);
			if (html !== null) {
				segments.push({ kind: "math", html });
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
 * strings. Markdown, HTML tags and links stay literal text nodes; only real
 * delimited math reaches KaTeX. The root and every wrapper are inline spans
 * (plus phrase-level code/KaTeX spans), so it is valid inside `<p>`, `<dd>`
 * and radio `<button>` labels. */
export const PlainMathText = memo(function PlainMathText({
	text,
	className,
}: {
	text: string;
	className?: string;
}) {
	const segments = useMemo(() => buildPlainSegments(text), [text]);
	return (
		<span className={className}>
			{segments.map((segment, index) => {
				if (segment.kind === "math") {
					return (
						<span
							key={index}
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
