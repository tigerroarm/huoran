/** Guard new static arbitrary UI styling; not a complete CSS parser or an accessibility audit.
 * Compare counts by file so moving a line with a legacy class does not make it a new violation.
 * Width constraints and dynamic geometry are reviewed visually; semantic var() expressions are allowed.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const tokenPattern = /(?:^|[\s"'`:(])((?:-?(?:p[trblxyse]?|m[trblxyse]?|gap(?:-[xy])?|space-[xy]|rounded(?:-[a-z]+)?|text|leading|size|min-h|max-h|h|bg|border|ring|fill|stroke))\[?-(?:\[[^\]\r\n]+?\]))/g;

function literals(line) {
	return [...line.matchAll(tokenPattern)].map((match) => match[1]).filter((token) => {
		const value = token.slice(token.indexOf("[") + 1, -1);
		if (value.includes("var(--") && !/#[0-9a-f]{3,8}\b/i.test(value)) return false;
		if (/^(?:bg|text|border|ring|fill|stroke)-\[/.test(token)) {
			// Most arbitrary color classes are semantic aliases; literal hex/rgb
			// (or raw font size in text-[...]) are the only deliberate blockers.
			return /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?)\(|^\d+(?:\.\d+)?(?:px|rem|em)$/i.test(value);
		}
		return /^-?\d+(?:\.\d+)?(?:px|rem|em)$/.test(value);
	});
}

function addedLiterals(diff) {
	const counts = new Map();
	let file = "";
	for (const line of diff.split("\n")) {
		if (line.startsWith("+++ b/")) { file = line.slice(6); continue; }
		if (!/^(?:app|components)\/.*\.tsx?$/.test(file) || !/^[+-]/.test(line) || /^(?:\+\+\+|---)/.test(line)) continue;
		for (const token of literals(line.slice(1))) {
			const id = file + " : " + token;
			counts.set(id, (counts.get(id) ?? 0) + (line.startsWith("+") ? 1 : -1));
		}
	}
	return [...counts].filter(([, count]) => count > 0).map(([id]) => id);
}

if (process.argv.includes("--self-test")) {
	const fixture = [
		"+++ b/components/example.tsx",
		'-<div className="rounded-[9px] p-[7px]" />',
		'+<div className="rounded-[9px] bg-[var(--bg-canvas)] gap-[17px] h-[33px] text-[10px] bg-[#abc123] max-h-[85vh] rounded-lg p-4" />',
	].join("\n");
	assert.deepEqual(addedLiterals(fixture), [
		"components/example.tsx : gap-[17px]", "components/example.tsx : h-[33px]",
		"components/example.tsx : text-[10px]", "components/example.tsx : bg-[#abc123]",
	]);
	assert.deepEqual(addedLiterals("+++ b/components/example.tsx\n- className=\"p-[7px]\"\n+ className=\"p-[7px] p-4\""), []);
	console.log("UI token diff guard self-test passed");
} else {
	const index = process.argv.indexOf("--base");
	const base = index >= 0 ? process.argv[index + 1] : "HEAD";
	if (!base) throw new Error("Missing --base commit");
	const diff = execFileSync("git", ["diff", "--no-ext-diff", "--unified=0", base, "--", "app", "components"], { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
	const violations = addedLiterals(diff);
	if (violations.length) {
		console.error("New raw UI styling values. Use DESIGN.md tokens / shared variants:\n" + violations.join("\n"));
		process.exitCode = 1;
	} else console.log("No new literal UI spacing, control size, radius, font or color classes detected.");
}
