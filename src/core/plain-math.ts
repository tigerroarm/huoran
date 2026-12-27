/** Display-only recovery for historical undelimited ASCII math such as
 * `x^2` or `(3x^2+1)^4`. Source text, math delimiters, code and URLs stay
 * byte-for-byte intact; only clear superscripts in ordinary prose become
 * Unicode superscript characters. */
import { readContentSpans } from "./content-reader.ts";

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

function convertPlainProse(prose: string): string {
	let out = "";
	let i = 0;
	while (i < prose.length) {
		const char = prose[i]!;
		// Keep Markdown link targets opaque so URL carets are never touched.
		if (char === "]" && prose[i + 1] === "(") {
			const close = prose.indexOf(")", i + 2);
			const lineEnd = prose.indexOf("\n", i + 2);
			if (close >= 0 && (lineEnd < 0 || close < lineEnd)) {
				out += prose.slice(i, close + 1);
				i = close + 1;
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

/** Pure display projection: math/code spans are forwarded untouched to the
 * existing HostMarkdown pipeline, while plain prose superscripts are rendered
 * with Unicode characters. Stored question/attempt text is never modified. */
export function convertPlainMathSuperscripts(text: string): string {
	if (!text.includes("^")) return text;
	return readContentSpans(text)
		.map((span) => (span.kind === "prose" ? convertPlainProse(span.raw) : span.raw))
		.join("");
}
