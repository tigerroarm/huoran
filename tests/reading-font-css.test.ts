import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { compile } from "tailwindcss";

const require = createRequire(import.meta.url);
const stylesheet = fileURLToPath(new URL("../app/globals.css", import.meta.url));
let css: string;

before(async () => {
	// Compile the real stylesheet, including Tailwind's defaults/preflight.
	// JSX/SSR class assertions alone missed the @theme inline font bypass.
	const compiler = await compile(await fs.readFile(stylesheet, "utf8"), {
		base: path.dirname(stylesheet),
		loadStylesheet: async (id, base) => {
			const resolved = require.resolve(id === "tailwindcss" ? "tailwindcss/index.css" : id, { paths: [base] });
			return { path: resolved, base: path.dirname(resolved), content: await fs.readFile(resolved, "utf8") };
		},
	});
	css = compiler.build(["font-prose", "font-sans", "font-title", "font-ui", "font-mono"]);
});

function rules(selector: string): string[] {
	const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return [...css.matchAll(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]+)\\}`, "g"))].map(match => match[1]!);
}

it("reading utilities consume the live appearance variable, not a baked Geist stack", () => {
	for (const selector of [".font-prose", ".font-sans"]) {
		assert.equal(rules(selector).length, 1, selector);
		assert.match(rules(selector)[0]!, /font-family:\s*var\(--font-prose\);/);
	}
	assert.match(css, /--font-prose:\s*"Geist", var\(--font-noto-sans-sc\), "PingFang SC", "Noto Sans SC", "Noto Sans CJK SC", "Hiragino Sans GB", "Microsoft YaHei", ui-sans-serif, system-ui, sans-serif;/,
		"reset/unset retains the bundled default and its Chinese fallback stack");
});

it("reading utilities never bake the loading face; chrome keeps its own CJK stack", () => {
	for (const selector of [".font-prose", ".font-sans"]) {
		assert.doesNotMatch(rules(selector).join("\n"), /(?:"Geist"|var\(--font-sans3\))/);
	}
	assert.match(rules(".font-ui")[0]!, /"Geist".*"PingFang SC"/);
});

it("mono chrome/code and the independent serif title remain separate font contracts", () => {
	assert.match(rules(".font-ui")[0]!, /font-family:\s*"Geist", var\(--font-noto-sans-sc\), "PingFang SC"/);
	assert.match(rules(".font-mono")[0]!, /font-family:\s*var\(--font-jetbrains\), var\(--font-noto-sans-sc\), "PingFang SC", "Noto Sans SC", "Noto Sans CJK SC", ui-monospace, SFMono-Regular, monospace;/);
	assert.match(rules("body")[0]!, /font-family:\s*var\(--font-ui\);/);
	assert.match(rules(".font-title").join("\n"), /font-family:\s*var\(--font-title\);/);
	assert.match(css, /--font-title:\s*var\(--font-prose\);/);
	assert.match(css, /--font-editorial:\s*"lh-cmu", var\(--font-noto-serif-sc\), "Noto Serif SC", "Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", "STSong", Georgia, serif;/);
});

it("reading-family repair keeps reading/input size and leading; titles use a calm 600 weight", () => {
	assert.match(rules(".lh-prose")[0]!, /font-family:\s*var\(--font-prose\);/);
	assert.match(rules(".lh-prose")[0]!, /font-size:\s*var\(--lh-prose-size\);/);
	assert.match(rules(".lh-prose")[0]!, /line-height:\s*var\(--lh-prose-leading\);/);
	assert.match(rules(".lh-input")[0]!, /font-family:\s*var\(--font-prose\);/);
	assert.match(rules(".lh-input")[0]!, /font-size:\s*var\(--lh-prose-size\);/);
	assert.match(rules(".lh-input")[0]!, /line-height:\s*1\.25;/);
	assert.match(rules(".font-title").join("\n"), /font-weight:\s*600;/);
	for (const selector of [".font-prose", ".font-sans"]) {
		assert.doesNotMatch(rules(selector).join("\n"), /font-size:|line-height:/);
	}
});
