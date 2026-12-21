/** Shared Markdown/TeX boundaries for legacy delimiter compatibility and
 * display-only tool-content recovery. Source arguments are never rewritten. */
import {
	canParseTex, knownTexCommand, mapMathContent, numericPercentEscape, outsideTexComments,
	readContentSpans, recoverDocumentLayout, texRanges,
} from "./content-reader.ts";

const escaped = (text: string, i: number) => {
	let n = 0; while (i > 0 && text[--i] === "\\") n++;
	return n % 2 === 1;
};

/** Preserve the legacy list-continuation policy: indented display math
 * degrades to inline rather than disrupting list structure. Literal code
 * indentation is already protected by the shared reader. */
function indented(text: string, i: number): boolean {
	const prefix = text.slice(text.lastIndexOf("\n", i - 1) + 1, i);
	return prefix.length > 0 && /^[ \t]+$/.test(prefix);
}
function blockPosition(text: string, i: number): boolean {
	return /^[ \t]*$/.test(text.slice(text.lastIndexOf("\n", i - 1) + 1, i));
}

/** micromark closes native single-dollar spans at escaped dollars too.
 * Replace an intended literal dollar with equivalent dollar-free TeX before
 * tokenization. Code, prose, unbalanced spans and display dollars stay raw. */
function replaceEscapedDollars(content: string): string {
	let out = "";
	for (let i = 0; i < content.length; i++) {
		if (content[i] === "\\" && content[i + 1] === "$" && !escaped(content, i)) {
			out += "\\text{\\textdollar}"; i++;
		} else out += content[i];
	}
	return out;
}

/** Read old \(...\)/\[...\] syntax without touching literal content or
 * reparsing native math as Markdown. Dollar authoring remains native. */
export function transformMathDelimiters(markdown: string): string {
	let offset = 0;
	return readContentSpans(markdown).map(span => {
		const start = offset; offset += span.raw.length;
		if (span.kind !== "math") return span.raw;
		if (span.open === "$") return "$" + replaceEscapedDollars(span.body) + span.close;
		if (span.open !== "\\(" && span.open !== "\\[") return span.raw;
		const body = span.body.trim();
		if (!body) return span.raw;
		if (span.open === "\\(") return `$$${body}$$`;
		if (indented(markdown, start)) return `$$${body.replace(/\s*\n\s*/g, " ")}$$`;
		const before = blockPosition(markdown, start) ? "" : "\n\n";
		const end = start + span.raw.length;
		const after = end === markdown.length || markdown[end] === "\n" ? "" : "\n\n";
		return `${before}$$\n${body}\n$$${after}`;
	}).join("");
}

const DEBRIS: Record<string, string> = {
	"\b": "\\b", "\t": "\\t", "\v": "\\v", "\f": "\\f", "\r": "\\r",
};

/** Recover JSON-swallowed command prefixes only in recognized math, never
 * in code or genuine TeX comments. Restore all debris in one pass. Physical
 * display newlines and CRLF remain source whitespace. Inline LF recovery is
 * limited to complete known n-command names. Under the approved typical-
 * model-authoring policy this includes newline+u→nu in inline math only;
 * already-correct commands are never decoded into whitespace. */
export function restoreMathEscapes(text: string): string {
	if (!/[\b\t\n\v\f\r]/.test(text)) return text;
	return mapMathContent(text, (body, display) => outsideTexComments(body, part => {
		const restored = part.replace(/[\b\t\v\f\r]/g, (char, offset: number) => {
			if (char === "\r" && part[offset + 1] === "\n") return char;
			const suffix = /^[A-Za-z]+/.exec(part.slice(offset + 1))?.[0];
			return suffix && knownTexCommand(DEBRIS[char]!.slice(1) + suffix) ? DEBRIS[char]! : char;
		});
		if (display) return restored;
		return restored.replace(/\n([A-Za-z]+)/g, (whole, suffix: string) =>
			knownTexCommand("n" + suffix) ? "\\n" + suffix : whole);
	}));
}

const commandSymbol = /[,;:!|{}%]/;
const UNIT_TEXT_COMMANDS = new Set([
	"text", "mathrm", "rm", "mathsf", "mathbf",
	"Omega", "mu", "circ", "degree",
]);

function isOverescapedControlSpace(
	inner: string,
	offset: number,
	runLength: number,
	allowBareInlineUnit: boolean,
): boolean {
	// A quantity followed by an equally encoded unit-like command is
	// evidence for a control space, not proof of the author's intent.
	if (!/[\d}\])][ \t]*$/.test(inner.slice(0, offset))) return false;
	const afterSpace = inner.slice(offset + runLength + 1);
	const follow = /^(\\+)([A-Za-z]+)/.exec(afterSpace);
	if (follow && follow[1]!.length === runLength) {
		return UNIT_TEXT_COMMANDS.has(follow[2]!) && knownTexCommand(follow[2]!);
	}
	// Bare unit symbols are less distinctive. Only infer them at the end of
	// an inline expression with independent evidence of the same escaping.
	return allowBareInlineUnit && /^[A-Za-z°Ωμ℃]{1,3}(?:\/[A-Za-z°Ωμ℃]{1,3})?(?:\^(?:\{[-+]?\d+\}|\d))?\s*$/.test(afterSpace);
}

/** Decode prefixes and row separators according to ORIGINAL TeX context.
 * A native pair is literal; an encoded pair supplies a factor, so an encoded
 * four-backslash row becomes TWO, never a command prefix. Unknown commands
 * without that structural evidence are left alone. */
function recoverCommandRuns(inner: string, display: boolean): string {
	const ranges = texRanges(inner);
	const inlineFactors = new Set<number>();
	if (!display) for (const m of inner.matchAll(/(\\+)([A-Za-z]+)/g)) {
		if (m[1]!.length % 2 !== 0 || m[2]!.length <= 1) continue;
		if (!ranges.some(r => m.index >= r.start && m.index < r.end) && knownTexCommand(m[2]!)) {
			inlineFactors.add(m[1]!.length);
		}
	}
	const recovered = inner.replace(/\\+/g, (run: string, offset: number) => {
		const contexts = ranges.filter(r => offset >= r.start && offset < r.end);
		if (contexts.some(r => r.kind === "row" || r.kind === "comment") || run.length % 2 !== 0) return run;
		const next = inner[offset + run.length] ?? "";
		const encoded = contexts.filter(r => r.kind === "encoded").at(-1);
		const word = /^[A-Za-z]+/.exec(inner.slice(offset + run.length))?.[0];
		if (encoded) {
			const factor = encoded.factor!;
			const rows = run.length % (2 * factor) === 0;
			const command = word
				? knownTexCommand(word)
				: next === " "
					? run.length === factor && isOverescapedControlSpace(inner, offset, run.length, false)
					: commandSymbol.test(next);
			if (run.length % factor === 0 && (rows || command)) return "\\".repeat(run.length / factor);
			return run;
		}
		if (next === "%") return numericPercentEscape(inner, offset + run.length) ? "\\" : run;
		if (word) return word.length > 1 && knownTexCommand(word) ? "\\" : run;
		if (next === " ") return isOverescapedControlSpace(inner, offset, run.length, inlineFactors.has(run.length)) ? "\\" : run;
		return next && commandSymbol.test(next) ? "\\" : run;
	});
	// Structural evidence is primary (parse success cannot prove row
	// preservation). As an additional guard, never turn parseable source into
	// a parse failure through partial command recovery.
	if (recovered !== inner && !canParseTex(recovered, display) && canParseTex(inner, display)) return inner;
	return recovered;
}

export function healOverescapedCommands(text: string): string {
	return text.includes("\\\\") ? mapMathContent(text, recoverCommandRuns) : text;
}

function skipBracedGroup(text: string, start: number): number {
	if (text[start] !== "{") return start;
	let depth = 0;
	for (let i = start; i < text.length; i++) {
		if (text[i] === "\\") { i++; continue; }
		if (text[i] === "{") depth++;
		else if (text[i] === "}") {
			depth--;
			if (depth === 0) return i + 1;
		}
	}
	return start;
}

/** Models sometimes write `\Delta t` in a quiz option and forget `$...$`.
 *  The option renderer only treats delimited spans as math, so the student
 *  sees the raw command. Wrap a known command, plus a short argument the
 *  command can parse, and leave ordinary prose alone. */
function wrapProseBareTex(prose: string): string {
	let out = "";
	let i = 0;
	while (i < prose.length) {
		const prev = i > 0 ? prose[i - 1]! : "";
		if (prose[i] === "\\" && prev !== "\\" && !/[A-Za-z0-9]/.test(prev)) {
			const name = /^[A-Za-z]{2,}/.exec(prose.slice(i + 1))?.[0];
			if (name && knownTexCommand(name)) {
				let end = i + 1 + name.length;
				let consumedBrace = false;
				while (prose[end] === "{") {
					const next = skipBracedGroup(prose, end);
					if (next === end) break;
					end = next;
					consumedBrace = true;
				}
				if (!consumedBrace) {
					const spaced = /^[ \t]+([A-Za-z])(?![A-Za-z])/.exec(prose.slice(end));
					if (spaced) end += spaced[0].length;
				}
				const equality = /^[ \t]*=[ \t]*-?\d+(?:\.\d+)?/.exec(prose.slice(end));
				if (equality) end += equality[0].length;
				const body = prose.slice(i, end);
				if (canParseTex(body, false)) {
					out += `$${body}$`;
					i = end;
					continue;
				}
				if (canParseTex(`\\${name}`, false)) {
					out += `$\\${name}$`;
					i += 1 + name.length;
					continue;
				}
			}
		}
		out += prose[i];
		i++;
	}
	return out;
}

export function wrapBareTexCommands(text: string): string {
	return readContentSpans(text).map((span) => span.kind === "prose" ? wrapProseBareTex(span.raw) : span.raw).join("");
}

/** Display math closes only when `$$` sits alone on its line. Models often
 *  open with `$$\bar v=...` and close with `=4+\Delta t$$`, which leaves the
 *  student looking at raw TeX. Put those fences on their own lines. */
export function frameDisplayMathFences(text: string): string {
	if (!text.includes("$$")) return text;
	const lines = text.split("\n");
	const out: string[] = [];
	let inDisplay = false;
	let inFence = false;
	for (const line of lines) {
		const trimmed = line.trim();
		if (/^(```|~~~)/.test(trimmed)) inFence = !inFence;
		if (inFence) { out.push(line); continue; }
		const indent = /^[ \t]*/.exec(line)?.[0] ?? "";
		if (!inDisplay && trimmed.startsWith("$$") && trimmed !== "$$" && !trimmed.endsWith("$$")) {
			out.push(`${indent}$$`, `${indent}${trimmed.slice(2)}`);
			inDisplay = true;
			continue;
		}
		if (!inDisplay && trimmed === "$$") {
			inDisplay = true;
			out.push(line);
			continue;
		}
		if (inDisplay && trimmed !== "$$" && trimmed.endsWith("$$")) {
			out.push(`${indent}${trimmed.slice(0, -2).trimEnd()}`, `${indent}$$`);
			inDisplay = false;
			continue;
		}
		if (inDisplay && trimmed === "$$") inDisplay = false;
		out.push(line);
	}
	return out.join("\n");
}

/** Presentation-only, language-independent recovery. Shape parsing, saved
 * identities, grading and model history must use the unprojected source. */
export function repairMathForDisplay(text: string): string {
	return wrapBareTexCommands(healOverescapedCommands(restoreMathEscapes(recoverDocumentLayout(frameDisplayMathFences(text)))));
}
