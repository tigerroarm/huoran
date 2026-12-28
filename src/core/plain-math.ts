/** Display-only plain text + math scanning and historical undelimited ASCII
 * superscript recovery such as `x^2` or `(3x^2+1)^4`. Source text, math
 * delimiters, code, URLs and Python/JavaScript bitwise XOR expressions stay
 * byte-for-byte intact; every scan runs in linear O(n) time without global
 * caches or a Markdown AST parser. */

export type PlainMathSpan =
	| { kind: "prose"; raw: string }
	| { kind: "code"; raw: string; text: string; fenced: boolean }
	| { kind: "math"; raw: string; open: string; body: string; close: string; display: boolean };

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

const MATH_FUNCTIONS = new Set([
	"sin",
	"cos",
	"tan",
	"cot",
	"sec",
	"csc",
	"ln",
	"log",
	"lg",
	"exp",
	"sinh",
	"cosh",
	"tanh",
	"arcsin",
	"arccos",
	"arctan",
]);

const CODE_KEYWORDS = new Set([
	"return",
	"yield",
	"await",
	"typeof",
	"elif",
	"def",
	"lambda",
]);

const CODE_GROUP_PATTERN = /[&|~%'"`;:?]|<<|>>|==|!=|\*\*|\/\/|=>|[ \t]\^[ \t]/;
const URL_CHAR = /[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%^|]/;
const MAX_GROUP_SCAN = 256;

interface CodeRange {
	start: number;
	end: number;
	text: string;
	fenced: boolean;
}

function isWhitespace(char: string | undefined): boolean {
	return char === " " || char === "\t" || char === "\n" || char === "\r";
}

function isAsciiDigit(char: string | undefined): boolean {
	return char !== undefined && char >= "0" && char <= "9";
}

function isAsciiLetter(char: string | undefined): boolean {
	return char !== undefined && ((char >= "A" && char <= "Z") || (char >= "a" && char <= "z"));
}

function isAsciiWordChar(char: string | undefined): boolean {
	return isAsciiLetter(char) || isAsciiDigit(char) || char === "_";
}

function countRun(text: string, index: number, char: string, limit = text.length): number {
	let n = 0;
	while (index + n < limit && text[index + n] === char) n++;
	return n;
}

function isBlankLineAt(text: string, index: number, limit = text.length): boolean {
	let i = index;
	if (i < limit && text[i] === "\r") i++;
	if (i >= limit || text[i] !== "\n") return false;
	i++;
	while (i < limit && (text[i] === " " || text[i] === "\t")) i++;
	if (i < limit && text[i] === "\r") i++;
	return i < limit && text[i] === "\n";
}

function lineStartOf(text: string, index: number): number {
	const nl = text.lastIndexOf("\n", index - 1);
	return nl < 0 ? 0 : nl + 1;
}

function lineEndOf(text: string, index: number, limit = text.length): number {
	const nl = text.indexOf("\n", index);
	return nl < 0 || nl > limit ? limit : nl;
}

function isIndentOnly(text: string, start: number, end: number): boolean {
	if (end - start > 3) return false;
	for (let i = start; i < end; i++) {
		if (text[i] !== " " && text[i] !== "\t") return false;
	}
	return true;
}

function isHorizontalSpaceOnly(text: string, start: number, end: number): boolean {
	for (let i = start; i < end; i++) {
		const ch = text[i];
		if (ch !== " " && ch !== "\t" && ch !== "\r") return false;
	}
	return true;
}

/** Find line-start fenced code blocks (``` or ~~~) in a single O(n) pass. */
function findFencedCodeRanges(text: string): CodeRange[] {
	if (!text.includes("```") && !text.includes("~~~")) return [];
	const ranges: CodeRange[] = [];
	let i = 0;
	while (i < text.length) {
		const lineStart = i;
		const lineEnd = lineEndOf(text, lineStart);
		let pos = lineStart;
		let indent = 0;
		while (pos < lineEnd && text[pos] === " " && indent < 3) {
			pos++;
			indent++;
		}
		const fenceChar = text[pos];
		if (fenceChar === "`" || fenceChar === "~") {
			const fenceLen = countRun(text, pos, fenceChar, lineEnd);
			if (fenceLen >= 3) {
				const info = text.slice(pos + fenceLen, lineEnd);
				if (fenceChar === "~" || !info.includes("`")) {
					const bodyStart = lineEnd < text.length ? lineEnd + 1 : text.length;
					let cursor = bodyStart;
					let closeStart = text.length;
					let closeEnd = text.length;
					while (cursor < text.length) {
						const curEnd = lineEndOf(text, cursor);
						let cpos = cursor;
						let cindent = 0;
						while (cpos < curEnd && text[cpos] === " " && cindent < 3) {
							cpos++;
							cindent++;
						}
						if (text[cpos] === fenceChar) {
							const clen = countRun(text, cpos, fenceChar, curEnd);
							if (clen >= fenceLen && isHorizontalSpaceOnly(text, cpos + clen, curEnd)) {
								closeStart = cursor;
								closeEnd = curEnd;
								break;
							}
						}
						cursor = curEnd < text.length ? curEnd + 1 : text.length;
					}
					let bodyEnd = closeStart;
					if (bodyEnd > bodyStart && text[bodyEnd - 1] === "\n") bodyEnd--;
					if (bodyEnd > bodyStart && text[bodyEnd - 1] === "\r") bodyEnd--;
					ranges.push({
						start: lineStart,
						end: closeEnd,
						text: bodyStart <= bodyEnd ? text.slice(bodyStart, bodyEnd) : "",
						fenced: true,
					});
					i = closeEnd < text.length ? closeEnd + 1 : text.length;
					continue;
				}
			}
		}
		i = lineEnd < text.length ? lineEnd + 1 : text.length;
	}
	return ranges;
}

/** Collect inline backtick code spans inside [segStart, segEnd) in strict O(n)
 * time using per-run-length monotonic cursors and paragraph IDs. */
function collectInlineCodeRanges(text: string, segStart: number, segEnd: number, out: CodeRange[]): void {
	if (text.indexOf("`", segStart) < 0 || text.indexOf("`", segStart) >= segEnd) return;
	interface TickRun {
		start: number;
		end: number;
		len: number;
		paragraph: number;
		escapedOpener: boolean;
	}
	const runs: TickRun[] = [];
	const byLen = new Map<number, number[]>();
	let paragraph = 0;
	let i = segStart;
	let oddSlash = false;
	while (i < segEnd) {
		const ch = text[i]!;
		if (ch === "\\") {
			const slashes = countRun(text, i, "\\", segEnd);
			oddSlash = slashes % 2 === 1;
			i += slashes;
			continue;
		}
		if (ch === "`") {
			const len = countRun(text, i, "`", segEnd);
			const idx = runs.length;
			runs.push({ start: i, end: i + len, len, paragraph, escapedOpener: oddSlash });
			let bucket = byLen.get(len);
			if (!bucket) {
				bucket = [];
				byLen.set(len, bucket);
			}
			bucket.push(idx);
			oddSlash = false;
			i += len;
			continue;
		}
		oddSlash = false;
		if ((ch === "\n" || ch === "\r") && isBlankLineAt(text, i, segEnd)) {
			paragraph++;
		}
		i++;
	}
	if (runs.length < 2) return;
	const cursors = new Map<number, number>();
	for (let r = 0; r < runs.length; r++) {
		const open = runs[r]!;
		if (open.escapedOpener) continue;
		const bucket = byLen.get(open.len)!;
		let ptr = cursors.get(open.len) ?? 0;
		while (ptr < bucket.length && bucket[ptr]! <= r) ptr++;
		cursors.set(open.len, ptr);
		if (ptr >= bucket.length) continue;
		const closeIdx = bucket[ptr]!;
		const close = runs[closeIdx]!;
		if (close.paragraph !== open.paragraph) continue;
		out.push({
			start: open.start,
			end: close.end,
			text: text.slice(open.end, close.start),
			fenced: false,
		});
		r = closeIdx;
	}
}

function findCodeRanges(text: string): CodeRange[] {
	const fenced = findFencedCodeRanges(text);
	if (!text.includes("`")) return fenced;
	const all: CodeRange[] = [];
	let cursor = 0;
	for (const block of fenced) {
		if (cursor < block.start) collectInlineCodeRanges(text, cursor, block.start, all);
		all.push(block);
		cursor = block.end;
	}
	if (cursor < text.length) collectInlineCodeRanges(text, cursor, text.length, all);
	return all;
}

/** Linear-time scanner for plain-text math (`$...$`, `$$...$$`, `\(...\)`,
 * `\[...\]`) and code spans/fences. Enforces Pandoc-style single-dollar
 * boundaries so currency pairs like `$5 and $10` or `$5-$10` stay prose.
 * When `isValidMath` rejects a candidate, only the opening delimiter is left as
 * prose so later valid math on the same line still renders. */
export function readPlainMathSpans(
	text: string,
	isValidMath?: (body: string, display: boolean) => boolean,
): PlainMathSpan[] {
	if (text.length === 0) return [];
	const codes = findCodeRanges(text);
	const spans: PlainMathSpan[] = [];
	let codeIdx = 0;
	let i = 0;
	let plain = 0;

	// Monotonic miss watermarks keep unmatched delimiters strictly O(n).
	let noParenCloseBefore = -1;
	let noBracketCloseBefore = -1;
	let noSingleDollarBefore = -1;
	let noDoubleInlineBefore = -1;
	let noDoubleBlockBefore = -1;

	const flushProse = (end: number) => {
		if (plain < end) {
			const raw = text.slice(plain, end);
			const prev = spans.at(-1);
			if (prev && prev.kind === "prose") prev.raw += raw;
			else spans.push({ kind: "prose", raw });
		}
	};

	while (i < text.length) {
		while (codeIdx < codes.length && codes[codeIdx]!.end <= i) codeIdx++;
		const nextCode = codes[codeIdx];
		const barrier = nextCode ? nextCode.start : text.length;
		if (i >= barrier && nextCode) {
			flushProse(nextCode.start);
			spans.push({
				kind: "code",
				raw: text.slice(nextCode.start, nextCode.end),
				text: nextCode.text,
				fenced: nextCode.fenced,
			});
			i = plain = nextCode.end;
			continue;
		}

		const ch = text[i]!;
		if (ch === "\\") {
			const run = countRun(text, i, "\\", barrier);
			if (run % 2 === 0) {
				i += run;
				continue;
			}
			const afterSlash = i + run;
			const next = afterSlash < barrier ? text[afterSlash] : undefined;
			if (next === "(" || next === "[") {
				const display = next === "[";
				const openPos = afterSlash - 1;
				const closeChar = display ? "]" : ")";
				const watermark = display ? noBracketCloseBefore : noParenCloseBefore;
				if (watermark > openPos) {
					i = afterSlash + 1;
					continue;
				}
				let j = afterSlash + 1;
				let closePos = -1;
				while (j < barrier) {
					if (!display && (text[j] === "\n" || text[j] === "\r") && isBlankLineAt(text, j, barrier)) {
						break;
					}
					if (text[j] === "\\") {
						const innerRun = countRun(text, j, "\\", barrier);
						if (innerRun % 2 === 1 && j + innerRun < barrier && text[j + innerRun] === closeChar) {
							closePos = j + innerRun - 1;
							break;
						}
						j += innerRun + (innerRun % 2 === 1 && j + innerRun < barrier ? 1 : 0);
						continue;
					}
					j++;
				}
				if (closePos >= 0) {
					const body = text.slice(openPos + 2, closePos);
					if (body.trim().length > 0 && (!isValidMath || isValidMath(body, display))) {
						flushProse(openPos);
						spans.push({
							kind: "math",
							raw: text.slice(openPos, closePos + 2),
							open: display ? "\\[" : "\\(",
							body,
							close: display ? "\\]" : "\\)",
							display,
						});
						i = plain = closePos + 2;
						continue;
					}
					i = openPos + 2;
					continue;
				}
				if (display) noBracketCloseBefore = j;
				else noParenCloseBefore = j;
				i = afterSlash + 1;
				continue;
			}
			// Escaped single character (e.g. \$, \^, \`).
			i = afterSlash < barrier ? afterSlash + 1 : barrier;
			continue;
		}

		if (ch === "$") {
			const size = countRun(text, i, "$", barrier);
			if (size > 2) {
				i += size;
				continue;
			}

			if (size === 2) {
				const lStart = lineStartOf(text, i);
				const lEnd = lineEndOf(text, i + 2, barrier);
				const startsLine = isIndentOnly(text, lStart, i);
				const restOfLineHasDollar = text.indexOf("$", i + 2) >= 0 && text.indexOf("$", i + 2) < lEnd;
				const isMultiLineBlock = startsLine && !restOfLineHasDollar && lEnd < barrier;

				if (isMultiLineBlock) {
					if (noDoubleBlockBefore <= i) {
						let cursor = lEnd + 1;
						let closePos = -1;
						let closeLen = 0;
						while (cursor < barrier) {
							const curEnd = lineEndOf(text, cursor, barrier);
							let pos = cursor;
							while (pos < curEnd && pos - cursor < 3 && (text[pos] === " " || text[pos] === "\t")) pos++;
							if (text[pos] === "$") {
								const len = countRun(text, pos, "$", curEnd);
								if (len >= 2 && isHorizontalSpaceOnly(text, pos + len, curEnd)) {
									closePos = pos;
									closeLen = len;
									break;
								}
							}
							cursor = curEnd < barrier ? curEnd + 1 : barrier;
						}
						if (closePos >= 0) {
							const body = text.slice(i + 2, closePos);
							if (body.trim().length > 0 && (!isValidMath || isValidMath(body, true))) {
								flushProse(i);
								spans.push({
									kind: "math",
									raw: text.slice(i, closePos + closeLen),
									open: "$$",
									body,
									close: text.slice(closePos, closePos + closeLen),
									display: true,
								});
								i = plain = closePos + closeLen;
								continue;
							}
							i += 2;
							continue;
						}
						noDoubleBlockBefore = barrier;
					}
				}

				if (noDoubleInlineBefore > i) {
					i += 2;
					continue;
				}
				let j = i + 2;
				let closePos = -1;
				while (j < barrier) {
					if ((text[j] === "\n" || text[j] === "\r") && isBlankLineAt(text, j, barrier)) break;
					if (text[j] === "\\") {
						const innerRun = countRun(text, j, "\\", barrier);
						j += innerRun + (innerRun % 2 === 1 && j + innerRun < barrier ? 1 : 0);
						continue;
					}
					if (text[j] === "$") {
						const cLen = countRun(text, j, "$", barrier);
						if (cLen === 2) {
							closePos = j;
							break;
						}
						j += cLen;
						continue;
					}
					j++;
				}
				if (closePos >= 0) {
					const body = text.slice(i + 2, closePos);
					const closeLineEnd = lineEndOf(text, closePos + 2, barrier);
					const standaloneLine = startsLine && isHorizontalSpaceOnly(text, closePos + 2, closeLineEnd);
					const display = standaloneLine;
					if (body.trim().length > 0 && (!isValidMath || isValidMath(body, display))) {
						flushProse(i);
						spans.push({
							kind: "math",
							raw: text.slice(i, closePos + 2),
							open: "$$",
							body,
							close: "$$",
							display,
						});
						i = plain = closePos + 2;
						continue;
					}
					i += 2;
					continue;
				}
				noDoubleInlineBefore = j;
				i += 2;
				continue;
			}

			// Single-dollar inline math: opening `$` cannot precede whitespace;
			// closing `$` cannot follow whitespace or precede a digit.
			if (i + 1 >= barrier || isWhitespace(text[i + 1]) || noSingleDollarBefore > i) {
				i += 1;
				continue;
			}
			let j = i + 1;
			let closePos = -1;
			let closeLen = 0;
			while (j < barrier) {
				if ((text[j] === "\n" || text[j] === "\r") && isBlankLineAt(text, j, barrier)) break;
				if (text[j] === "\\") {
					const innerRun = countRun(text, j, "\\", barrier);
					j += innerRun + (innerRun % 2 === 1 && j + innerRun < barrier ? 1 : 0);
					continue;
				}
				if (text[j] === "$") {
					closePos = j;
					closeLen = countRun(text, j, "$", barrier);
					break;
				}
				j++;
			}
			if (closePos < 0) {
				noSingleDollarBefore = j;
				i += 1;
				continue;
			}
			const validSingleCloser =
				closeLen === 1
				&& closePos > i + 1
				&& !isWhitespace(text[closePos - 1])
				&& !isAsciiDigit(text[closePos + 1]);
			if (validSingleCloser) {
				const body = text.slice(i + 1, closePos);
				if (!isValidMath || isValidMath(body, false)) {
					flushProse(i);
					spans.push({
						kind: "math",
						raw: text.slice(i, closePos + 1),
						open: "$",
						body,
						close: "$",
						display: false,
					});
					i = plain = closePos + 1;
					continue;
				}
			}
			i += 1;
			continue;
		}

		i++;
	}

	flushProse(text.length);
	return spans;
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
	if (start > 0 && isAsciiWordChar(text[start - 1])) return -1;
	if (text.slice(start, start + 7).toLowerCase() === "mailto:") {
		let end = start + 7;
		while (end < text.length && URL_CHAR.test(text[end]!)) end++;
		return end;
	}
	let schemeEnd = start;
	if (isAsciiLetter(text[schemeEnd])) {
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

function isAllowedMathIdentifier(token: string): boolean {
	if (token.length === 0 || token.includes("_")) return false;
	if (/^0[xXbBoO][0-9A-Fa-f]*$/.test(token)) return false;
	if (/^[0-9]+$/.test(token)) return true;
	if (/^[0-9]*[A-Za-z]$/.test(token)) return true;
	return MATH_FUNCTIONS.has(token);
}

/** Validate the base immediately preceding `^` at `caretIndex`, returning the
 * base's start offset, or -1 if it looks like a Python/JavaScript expression. */
function resolveMathBaseStart(prose: string, caretIndex: number): number {
	if (caretIndex <= 0) return -1;
	const prev = prose[caretIndex - 1]!;

	if (prev === ")") {
		const minPos = Math.max(0, caretIndex - 1 - MAX_GROUP_SCAN);
		let depth = 0;
		let openIdx = -1;
		for (let k = caretIndex - 1; k >= minPos; k--) {
			const c = prose[k]!;
			if (c === "\n" || c === "\r") return -1;
			if (c === ")") depth++;
			else if (c === "(") {
				depth--;
				if (depth === 0) {
					openIdx = k;
					break;
				}
			}
		}
		if (openIdx < 0 || openIdx === caretIndex - 2) return -1;
		const inner = prose.slice(openIdx + 1, caretIndex - 1);
		if (CODE_GROUP_PATTERN.test(inner)) return -1;
		if (openIdx > 0 && isAsciiWordChar(prose[openIdx - 1])) {
			let wordStart = openIdx - 1;
			while (wordStart > 0 && isAsciiWordChar(prose[wordStart - 1])) wordStart--;
			if (wordStart > 0 && prose[wordStart - 1] === ".") return -1;
			const caller = prose.slice(wordStart, openIdx);
			if (!isAllowedMathIdentifier(caller)) return -1;
		}
		return openIdx;
	}

	if (prev === "]") {
		const minPos = Math.max(0, caretIndex - 1 - MAX_GROUP_SCAN);
		let depth = 0;
		let openIdx = -1;
		for (let k = caretIndex - 1; k >= minPos; k--) {
			const c = prose[k]!;
			if (c === "\n" || c === "\r") return -1;
			if (c === "]") depth++;
			else if (c === "[") {
				depth--;
				if (depth === 0) {
					openIdx = k;
					break;
				}
			}
		}
		if (openIdx < 0 || openIdx === caretIndex - 2) return -1;
		// Reject array/dictionary indexing such as `arr[i]^1` or `nums[0]^1`.
		if (openIdx > 0 && /[A-Za-z0-9_$)\]]/.test(prose[openIdx - 1]!)) return -1;
		const inner = prose.slice(openIdx + 1, caretIndex - 1);
		if (CODE_GROUP_PATTERN.test(inner) || inner.includes(",")) return -1;
		return openIdx;
	}

	if (isAsciiLetter(prev) || isAsciiDigit(prev)) {
		let start = caretIndex - 1;
		while (start > 0 && isAsciiWordChar(prose[start - 1])) start--;
		if (start > 0 && (prose[start - 1] === "." || prose[start - 1] === "$" || prose[start - 1] === "~")) {
			return -1;
		}
		const token = prose.slice(start, caretIndex);
		if (!isAllowedMathIdentifier(token)) return -1;
		return start;
	}

	return -1;
}

function hasAdjacentCodeContext(prose: string, baseStart: number, expEnd: number): boolean {
	let prev = baseStart - 1;
	while (prev >= 0 && (prose[prev] === " " || prose[prev] === "\t")) prev--;
	if (prev >= 0) {
		const pChar = prose[prev]!;
		if (pChar === "^" || pChar === "&" || pChar === "|" || pChar === "~" || pChar === "%") {
			return true;
		}
		if (prev >= 1) {
			const pair = prose.slice(prev - 1, prev + 1);
			if (
				pair === "<<" || pair === ">>" || pair === "==" || pair === "!="
				|| pair === "**" || pair === "//" || pair === ":=" || pair === "=>"
				|| pair === "^=" || pair === "&=" || pair === "|="
			) {
				return true;
			}
		}
		if (isAsciiLetter(pChar)) {
			let wordStart = prev;
			while (wordStart > 0 && isAsciiWordChar(prose[wordStart - 1])) wordStart--;
			if (CODE_KEYWORDS.has(prose.slice(wordStart, prev + 1))) return true;
		}
		// Reject non-math function calls wrapping an XOR expression, e.g. `print(x^1)` or `console.log(x^1)`.
		if (pChar === "(" && prev > 0 && isAsciiWordChar(prose[prev - 1])) {
			let wordStart = prev - 1;
			while (wordStart > 0 && isAsciiWordChar(prose[wordStart - 1])) wordStart--;
			if (wordStart > 0 && prose[wordStart - 1] === ".") return true;
			const caller = prose.slice(wordStart, prev);
			if (!isAllowedMathIdentifier(caller)) return true;
		}
	}

	let next = expEnd;
	while (next < prose.length && (prose[next] === " " || prose[next] === "\t")) next++;
	if (next < prose.length) {
		const nChar = prose[next]!;
		if (nChar === "^" || nChar === "&" || nChar === "|" || nChar === "~" || nChar === "%") {
			return true;
		}
		const pair = prose.slice(next, next + 2);
		if (
			pair === "<<" || pair === ">>" || pair === "==" || pair === "!="
			|| pair === "**" || pair === "//" || pair === ":=" || pair === "=>"
			|| pair === "^=" || pair === "&=" || pair === "|="
		) {
			return true;
		}
	}

	return false;
}

function convertPlainProse(prose: string): string {
	let out = "";
	let i = 0;
	let oddSlash = false;
	// Monotonic watermarks keep unclosed `<!--` and `](` strictly linear.
	let nextCommentClose = -2; // -2: unknown, -1: none in remainder
	let noLinkCloseBefore = -1;

	const findLinkEnd = (openParen: number): number => {
		if (openParen < noLinkCloseBefore) return -1;
		const lineEnd = lineEndOf(prose, openParen + 1);
		const firstClose = prose.indexOf(")", openParen + 1);
		if (firstClose < 0 || firstClose >= lineEnd) {
			noLinkCloseBefore = lineEnd;
			return -1;
		}
		const limit = Math.min(lineEnd, openParen + 2048);
		let depth = 1;
		let quote: string | null = null;
		let k = openParen + 1;
		while (k < limit) {
			const char = prose[k]!;
			if (char === "\\") {
				k += 2;
				continue;
			}
			if (quote !== null) {
				if (char === quote) quote = null;
				k++;
				continue;
			}
			if ((char === "\"" || char === "'") && k > openParen + 1 && isWhitespace(prose[k - 1])) {
				quote = char;
				k++;
				continue;
			}
			if (char === "(") depth++;
			else if (char === ")") {
				depth--;
				if (depth === 0) return k + 1;
			}
			k++;
		}
		return -1;
	};

	const findAngleEnd = (start: number): number => {
		const limit = Math.min(prose.length, start + 4096);
		if (prose.startsWith("<!--", start)) {
			if (nextCommentClose === -1) return -1;
			if (nextCommentClose < start + 4) {
				nextCommentClose = prose.indexOf("-->", start + 4);
			}
			return nextCommentClose >= 0 && nextCommentClose + 3 <= limit ? nextCommentClose + 3 : -1;
		}
		let schemeEnd = start + 1;
		if (isAsciiLetter(prose[schemeEnd])) {
			schemeEnd++;
			while (schemeEnd < limit && schemeEnd - (start + 1) <= 32 && /[A-Za-z0-9+.-]/.test(prose[schemeEnd]!)) {
				schemeEnd++;
			}
			if (prose[schemeEnd] === ":") {
				let end = schemeEnd + 1;
				while (end < limit && !isWhitespace(prose[end]) && prose[end] !== "<" && prose[end] !== ">") end++;
				if (prose[end] === ">") return end + 1;
			}
		}
		let emailEnd = start + 1;
		let hasAt = false;
		while (emailEnd < limit && !isWhitespace(prose[emailEnd]) && prose[emailEnd] !== "<" && prose[emailEnd] !== ">") {
			if (prose[emailEnd] === "@") hasAt = true;
			emailEnd++;
		}
		if (prose[emailEnd] === ">" && emailEnd > start + 1 && hasAt) return emailEnd + 1;

		let tag = start + 1;
		if (prose[tag] === "/") tag++;
		if (!isAsciiLetter(prose[tag])) return -1;
		tag++;
		while (tag < limit && (isAsciiLetter(prose[tag]) || isAsciiDigit(prose[tag]) || prose[tag] === "-")) tag++;
		const afterName = prose[tag];
		if (afterName !== ">" && afterName !== "/" && !isWhitespace(afterName)) return -1;
		let quote: string | null = null;
		for (let k = tag; k < limit; k++) {
			const char = prose[k]!;
			if (char === "\n" || char === "\r" || char === "<") return -1;
			if (quote !== null) {
				if (char === quote) quote = null;
				continue;
			}
			if (char === "\"" || char === "'") {
				quote = char;
				continue;
			}
			if (char === ">") return k + 1;
		}
		return -1;
	};

	while (i < prose.length) {
		const char = prose[i]!;
		if (char === "\\") {
			const slashes = countRun(prose, i, "\\");
			out += prose.slice(i, i + slashes);
			oddSlash = slashes % 2 === 1;
			i += slashes;
			continue;
		}
		const escapedHere = oddSlash;
		oddSlash = false;

		if (char === "<") {
			const end = findAngleEnd(i);
			if (end > i) {
				out += prose.slice(i, end);
				i = end;
				continue;
			}
		}
		if (char === "[" && !escapedHere) {
			const end = referenceDefinitionEnd(prose, i);
			if (end > i) {
				out += prose.slice(i, end);
				i = end;
				continue;
			}
		}
		// Keep Markdown link targets opaque so nested parentheses and carets
		// inside URLs are never touched.
		if (char === "]" && prose[i + 1] === "(" && !escapedHere) {
			const end = findLinkEnd(i + 1);
			if (end > i) {
				out += prose.slice(i, end);
				i = end;
				continue;
			}
		}
		if (isAsciiLetter(char)) {
			const urlEnd = urlTokenEnd(prose, i);
			if (urlEnd > i) {
				out += prose.slice(i, urlEnd);
				i = urlEnd;
				continue;
			}
		}
		if (char !== "^" || escapedHere) {
			out += char;
			i++;
			continue;
		}

		const baseStart = resolveMathBaseStart(prose, i);
		if (baseStart < 0) {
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
				const expEnd = j + 1;
				if (!hasAdjacentCodeContext(prose, baseStart, expEnd)) {
					const mapped = mapExponent(prose.slice(i + 2, j));
					if (mapped !== null) {
						out += mapped;
						i = expEnd;
						continue;
					}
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
		while (j < prose.length && isAsciiDigit(prose[j])) j++;
		if (j === digitStart) {
			if (j < prose.length && (prose[j] === "n" || prose[j] === "i")) j++;
			else j = -1;
		}
		const followedByDecimal = j > 0 && prose[j] === "." && isAsciiDigit(prose[j + 1]);
		if (j > i + 1 && !isAsciiWordChar(prose[j]) && !followedByDecimal && !hasAdjacentCodeContext(prose, baseStart, j)) {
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
 * link targets, reference definitions, autolinks/HTML tags, URLs and code XOR. */
export function convertPlainProseSuperscripts(text: string): string {
	return text.includes("^") ? convertPlainProse(text) : text;
}

/** Pure display projection: math/code spans stay byte-for-byte untouched,
 * while plain prose superscripts become Unicode characters. Stored
 * question/attempt text is never modified. */
export function convertPlainMathSuperscripts(text: string): string {
	if (!text.includes("^")) return text;
	return readPlainMathSpans(text)
		.map((span) => (span.kind === "prose" ? convertPlainProse(span.raw) : span.raw))
		.join("");
}
