/** Display-only recovery for historical undelimited ASCII math such as
 * `x^2` or `(3x^2+1)^4`. Source text, math delimiters, code and URLs stay
 * byte-for-byte intact; only clear superscripts in ordinary prose become
 * Unicode superscript characters. */
import { readContentSpans } from "./content-reader.ts";

export { readContentSpans } from "./content-reader.ts";
export type { ContentSpan } from "./content-reader.ts";

const SUPERSCRIPT: Record<string, string> = {
	"0": "⁰",
	"1": "¹",
	"2": "²",
	"3": "³",
	"4": "⁴",
	"5": "⁵",
	"6": "⁶",
	"7": "⁷",
	"8": "⁸",
	"9": "⁹",
	"+": "⁺",
	"-": "⁻",
	"−": "⁻",
	"=": "⁼",
	"(": "⁽",
	")": "⁾",
	"n": "ⁿ",
	"i": "ⁱ",
};

const URL_CHAR = /[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%^|]/;

function isEscaped(text: string, index: number): boolean {
	let slashes = 0;
	for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) slashes++;
	return slashes % 2 === 1;
}

function isBaseChar(char: string | undefined): boolean {
	return char !== undefined && /[A-Za-z0-9)\]]/.test(char);
}

function isAsciiWordChar(char: string | undefined): boolean {
	return char !== undefined && /[A-Za-z0-9_]/.test(char);
}

function mapExponent(raw: string): string | null {
	if (raw.length === 0 || raw.length > 12) return null;
	let out = "";
	for (const char of raw) {
		const mapped = SUPERSCRIPT[char];
		if (mapped === undefined) return null;
		out += mapped;
	}
	return out;
}

/** Return the end offset of a URL starting at `start`, or -1. */
function urlTokenEnd(text: string, start: number): number {
	if (text.slice(start, start + 7).toLowerCase() === "mailto:") {
		let end = start + 7;
		while (end < text.length && URL_CHAR.test(text[end]!)) end++;
		return end;
	}
	let schemeEnd = start;
	if (/[A-Za-z]/.test(text[schemeEnd] ?? "")) {
		while (schemeEnd < text.length && schemeEnd - start <= 16 && /[A-Za-z0-9+.-]/.test(text[schemeEnd]!)) {
			schemeEnd++;
		}
	}
	const hasScheme = schemeEnd > start && text.startsWith("://", schemeEnd);
	const hasWww = text.slice(start, start + 4).toLowerCase() === "www.";
	if (!hasScheme && !hasWww) return -1;
	let end = hasScheme ? schemeEnd + 3 : start + 4;
	while (end < text.length && URL_CHAR.test(text[end]!)) end++;
	return end;
}

/** End of an inline Markdown link destination after `](`, respecting nested
 * parentheses, escapes and quoted titles. Returns -1 without a same-line close. */
function markdownLinkEnd(text: string, openParen: number): number {
	const limit = Math.min(text.length, openParen + 4096);
	let depth = 1;
	let quote: string | null = null;
	let i = openParen + 1;
	while (i < limit) {
		const char = text[i]!;
		if (char === "\n" || char === "\r") return -1;
		if (char === "\\") {
			i += 2;
			continue;
		}
		if (quote !== null) {
			if (char === quote) quote = null;
			i++;
			continue;
		}
		if ((char === "\"" || char === "'") && i > openParen + 1 && /\s/.test(text[i - 1]!)) {
			quote = char;
			i++;
			continue;
		}
		if (char === "(") depth++;
		else if (char === ")") {
			depth--;
			if (depth === 0) return i + 1;
		}
		i++;
	}
	return -1;
}

function hasReferenceDefinitionIndent(text: string, index: number): boolean {
	let cursor = index - 1;
	let spaces = 0;
	while (cursor >= 0 && text[cursor] !== "\n" && text[cursor] !== "\r") {
		if (text[cursor] !== " " && text[cursor] !== "\t") return false;
		spaces++;
		if (spaces > 3) return false;
		cursor--;
	}
	return cursor < 0 || text[cursor] === "\n" || text[cursor] === "\r";
}

/** End of a line-start Markdown reference definition such as
 * `[ref]: /docs/x^2`, including its destination and optional title. */
function referenceDefinitionEnd(text: string, start: number): number {
	if (!hasReferenceDefinitionIndent(text, start)) return -1;
	let i = start + 1;
	const labelLimit = Math.min(text.length, start + 1024);
	while (i < labelLimit) {
		const char = text[i]!;
		if (char === "\n" || char === "\r" || char === "[") return -1;
		if (char === "\\") {
			i += 2;
			continue;
		}
		if (char === "]") {
			if (text[i + 1] !== ":") return -1;
			let end = i + 2;
			while (end < text.length && text[end] !== "\n" && text[end] !== "\r") end++;
			return end;
		}
		i++;
	}
	return -1;
}

/** End of a literal HTML/comment/autolink construct starting at `<`, or -1.
 * Only the markup itself is protected; visible text after the closing `>` is
 * still ordinary prose. */
function angleMarkupEnd(text: string, start: number): number {
	if (text[start] !== "<") return -1;
	const limit = Math.min(text.length, start + 4096);
	if (text.startsWith("<!--", start)) {
		const end = text.indexOf("-->", start + 4);
		return end >= 0 && end + 3 <= limit ? end + 3 : -1;
	}
	// Autolink with scheme, e.g. <mailto:a^2@b.com>.
	let schemeEnd = start + 1;
	if (/[A-Za-z]/.test(text[schemeEnd] ?? "")) {
		schemeEnd++;
		while (schemeEnd < limit && schemeEnd - (start + 1) <= 32 && /[A-Za-z0-9+.-]/.test(text[schemeEnd]!)) {
			schemeEnd++;
		}
		if (text[schemeEnd] === ":") {
			let end = schemeEnd + 1;
			while (end < limit && !/[\s<>]/.test(text[end]!)) end++;
			if (text[end] === ">") return end + 1;
		}
	}
	// Email autolink without a scheme.
	let emailEnd = start + 1;
	while (emailEnd < limit && !/[\s<>]/.test(text[emailEnd]!)) emailEnd++;
	if (text[emailEnd] === ">" && emailEnd > start + 1 && text.slice(start + 1, emailEnd).includes("@")) {
		return emailEnd + 1;
	}
	// HTML open or closing tag: tag name followed by whitespace, `/` or `>`.
	let tag = start + 1;
	if (text[tag] === "/") tag++;
	if (!/[A-Za-z]/.test(text[tag] ?? "")) return -1;
	tag++;
	while (tag < limit && /[A-Za-z0-9-]/.test(text[tag]!)) tag++;
	const afterName = text[tag];
	if (afterName !== ">" && afterName !== "/" && !/\s/.test(afterName ?? "")) return -1;
	let quote: string | null = null;
	for (let i = tag; i < limit; i++) {
		const char = text[i]!;
		if (char === "\n" || char === "\r" || char === "<") return -1;
		if (quote !== null) {
			if (char === quote) quote = null;
			continue;
		}
		if (char === "\"" || char === "'") {
			quote = char;
			continue;
		}
		if (char === ">") return i + 1;
	}
	return -1;
}

function convertPlainProse(prose: string): string {
	let out = "";
	let i = 0;
	while (i < prose.length) {
		const char = prose[i]!;
		if (char === "<") {
			const end = angleMarkupEnd(prose, i);
			if (end > i) {
				out += prose.slice(i, end);
				i = end;
				continue;
			}
		}
		if (char === "[" && !isEscaped(prose, i)) {
			const end = referenceDefinitionEnd(prose, i);
			if (end > i) {
				out += prose.slice(i, end);
				i = end;
				continue;
			}
		}
		// Keep Markdown link targets opaque so nested parentheses and carets
		// inside URLs are never touched.
		if (char === "]" && prose[i + 1] === "(" && !isEscaped(prose, i)) {
			const end = markdownLinkEnd(prose, i + 1);
			if (end > i) {
				out += prose.slice(i, end);
				i = end;
				continue;
			}
		}
		if (/[A-Za-z]/.test(char)) {
			const urlEnd = urlTokenEnd(prose, i);
			if (urlEnd > i) {
				out += prose.slice(i, urlEnd);
				i = urlEnd;
				continue;
			}
		}
		if (char !== "^" || isEscaped(prose, i) || !isBaseChar(prose[i - 1])) {
			out += char;
			i++;
			continue;
		}
		const next = prose[i + 1];
		if (next === "{") {
			let j = i + 2;
			while (j < prose.length && prose[j] !== "}") {
				if (prose[j] === "{" || prose[j] === "\n" || prose[j] === "\r" || j - (i + 2) >= 12) break;
				j++;
			}
			if (j < prose.length && prose[j] === "}") {
				const mapped = mapExponent(prose.slice(i + 2, j));
				if (mapped !== null) {
					out += mapped;
					i = j + 1;
					continue;
				}
			}
			out += char;
			i++;
			continue;
		}
		let j = i + 1;
		const sign = next === "+" || next === "-" || next === "−";
		if (sign) j++;
		const digitStart = j;
		while (j < prose.length && /[0-9]/.test(prose[j]!)) j++;
		if (j === digitStart) {
			if (j < prose.length && (prose[j] === "n" || prose[j] === "i")) j++;
			else j = -1;
		}
		if (j > i + 1 && !isAsciiWordChar(prose[j])) {
			const mapped = mapExponent(prose.slice(i + 1, j));
			if (mapped !== null) {
				out += mapped;
				i = j;
				continue;
			}
		}
		out += char;
		i++;
	}
	return out;
}

/** Convert clear ASCII superscripts in a prose fragment, protecting Markdown
 * link targets, reference definitions, autolinks/HTML tags and URLs. */
export function convertPlainProseSuperscripts(text: string): string {
	return text.includes("^") ? convertPlainProse(text) : text;
}

/** Pure display projection: math/code spans stay byte-for-byte untouched,
 * while plain prose superscripts become Unicode characters. Stored
 * question/attempt text is never modified. */
export function convertPlainMathSuperscripts(text: string): string {
	if (!text.includes("^")) return text;
	return readContentSpans(text)
		.map((span) => (span.kind === "prose" ? convertPlainProse(span.raw) : span.raw))
		.join("");
}
