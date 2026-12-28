import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import ts from "typescript";
import { renderToStaticMarkup } from "react-dom/server";
import { ExplorerWidget } from "../components/artifacts/explorer-widget.tsx";
import { SecantTangentExplorer } from "../components/artifacts/secant-tangent-explorer.tsx";
import { DEMO_EXPLORER_BLOCK } from "../components/huoran/demo-lesson-data.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const SECANT_FILE = path.join(ROOT, "components/artifacts/secant-tangent-explorer.tsx");
const WIDGET_FILE = path.join(ROOT, "components/artifacts/explorer-widget.tsx");
const DEMO_FILE = path.join(ROOT, "components/huoran/demo-lesson.tsx");

function isTypeOnlyImport(node: ts.ImportDeclaration): boolean {
	const clause = node.importClause;
	if (!clause) return false; // side-effect import 属于运行时依赖
	if (clause.isTypeOnly) return true;
	if (clause.name) return false;
	const bindings = clause.namedBindings;
	if (!bindings) return false;
	if (ts.isNamespaceImport(bindings)) return false;
	return bindings.elements.length > 0 && bindings.elements.every((element) => element.isTypeOnly);
}

function runtimeModuleSpecifiers(file: string): string[] {
	const source = ts.createSourceFile(
		file,
		fs.readFileSync(file, "utf8"),
		ts.ScriptTarget.Latest,
		true,
		file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
	);
	const specifiers: string[] = [];
	for (const statement of source.statements) {
		if (ts.isImportDeclaration(statement)) {
			if (isTypeOnlyImport(statement)) continue;
			if (ts.isStringLiteral(statement.moduleSpecifier)) specifiers.push(statement.moduleSpecifier.text);
			continue;
		}
		if (ts.isExportDeclaration(statement)) {
			if (statement.isTypeOnly || !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
			const clause = statement.exportClause;
			if (clause && ts.isNamedExports(clause) && clause.elements.length > 0 && clause.elements.every((element) => element.isTypeOnly)) continue;
			specifiers.push(statement.moduleSpecifier.text);
		}
	}
	return specifiers;
}

function resolveLocalModule(fromFile: string, specifier: string): string | null {
	let base: string;
	if (specifier.startsWith("@/")) base = path.join(ROOT, specifier.slice(2));
	else if (specifier.startsWith(".")) base = path.resolve(path.dirname(fromFile), specifier);
	else return null;
	const candidates = [
		base,
		`${base}.ts`,
		`${base}.tsx`,
		`${base}.js`,
		`${base}.jsx`,
		path.join(base, "index.ts"),
		path.join(base, "index.tsx"),
	];
	for (const candidate of candidates) {
		if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
	}
	throw new Error(`Cannot resolve ${specifier} from ${path.relative(ROOT, fromFile)}`);
}

function collectRuntimeGraph(entry: string): { files: string[]; external: string[] } {
	const visited = new Set<string>();
	const external = new Set<string>();
	const visit = (file: string) => {
		if (visited.has(file)) return;
		visited.add(file);
		for (const specifier of runtimeModuleSpecifiers(file)) {
			const local = resolveLocalModule(file, specifier);
			if (local) visit(local);
			else external.add(specifier);
		}
	};
	visit(entry);
	return {
		files: [...visited].map((file) => path.relative(ROOT, file).split(path.sep).join("/")).sort(),
		external: [...external].sort(),
	};
}

describe("secant explorer lightweight boundary", () => {
	it("keeps SecantTangentExplorer free of HostMarkdown, BinarySearch and other heavy rendering modules", () => {
		const graph = collectRuntimeGraph(SECANT_FILE);
		assert.ok(graph.files.includes("components/artifacts/secant-tangent-explorer.tsx"));

		const forbiddenFiles = [
			"components/host-markdown.tsx",
			"components/artifacts/binary-search-explorer.tsx",
			"components/artifacts/explorer-widget.tsx",
			"components/artifacts/study-ui-card.tsx",
			"components/chat.tsx",
			"components/md-blocks.tsx",
		];
		for (const forbidden of forbiddenFiles) {
			assert.equal(graph.files.includes(forbidden), false, `轻量割线组件不得依赖 ${forbidden}`);
		}
		assert.equal(
			graph.files.some((file) => file.startsWith("src/")),
			false,
			"轻量割线组件只允许核心类型 import，不得引入运行时 src 模块",
		);
		assert.equal(
			graph.files.some((file) => /markdown|mermaid|katex|streamdown/i.test(file)),
			false,
			"轻量割线组件不得依赖 Markdown/公式/图表渲染模块",
		);

		const forbiddenExternal = ["streamdown", "katex", "mermaid", "@streamdown/math", "@streamdown/code", "@streamdown/cjk"];
		for (const specifier of graph.external) {
			assert.equal(
				forbiddenExternal.some((name) => specifier === name || specifier.startsWith(`${name}/`)),
				false,
				`轻量割线组件不得引入外部重型渲染依赖 ${specifier}`,
			);
		}
	});

	it("routes the public demo through the lightweight component while preserving the formal dispatcher", () => {
		const demoSource = fs.readFileSync(DEMO_FILE, "utf8");
		assert.match(
			demoSource,
			/import \{ SecantTangentExplorer \} from "@\/components\/artifacts\/secant-tangent-explorer";/,
		);
		assert.doesNotMatch(demoSource, /from "@\/components\/artifacts\/explorer-widget"/);
		assert.match(demoSource, /<SecantTangentExplorer key=\{explorerResetKey\} block=\{explorerBlock\} \/>/);

		const widgetSource = fs.readFileSync(WIDGET_FILE, "utf8");
		assert.match(widgetSource, /import \{ HostMarkdown \} from "@\/components\/host-markdown";/);
		assert.match(widgetSource, /import \{ BinarySearchExplorer \} from "@\/components\/artifacts\/binary-search-explorer";/);
		assert.match(widgetSource, /<SecantTangentExplorer block=\{block\} captionRenderer=\{ExplorerCaption\} \/>/);
	});

	it("renders plain captions by default, supports a caption slot, and keeps HostMarkdown formulas in ExplorerWidget", () => {
		const plainHtml = renderToStaticMarkup(<SecantTangentExplorer block={DEMO_EXPLORER_BLOCK} />);
		assert.match(plainHtml, /data-testid="explorer-widget"/);
		assert.match(plainHtml, /data-preset="secant-tangent"/);
		assert.match(plainHtml, /data-testid="explorer-slider"/);
		assert.match(plainHtml, /data-testid="explorer-dt-value"/);
		assert.match(plainHtml, /Δt = 1\.00/);
		assert.match(plainHtml, /data-testid="explorer-secant-slope"[^>]*>3\.00/);
		assert.match(plainHtml, /data-testid="explorer-error"[^>]*>1\.00/);
		assert.match(plainHtml, /随着时间间隔 Δt 不断缩小/);
		assert.doesNotMatch(plainHtml, /class="katex"/);
		const buttons = plainHtml.match(/<button\b[^>]*>/g) ?? [];
		assert.ok(buttons.length >= 3);
		for (const tag of buttons) {
			assert.match(tag, /min-h-11|size-11/, "移动端按钮保持 44px 触控目标");
		}
		const sliderTag = plainHtml.match(/<input\b[^>]*data-testid="explorer-slider"[^>]*>/)?.[0] ?? "";
		assert.ok(sliderTag, "missing explorer-slider input");
		assert.match(sliderTag, /\bmin-h-11\b/, "移动端时间间隔滑块保持 >=44px 触控高度");
		assert.match(sliderTag, /\bsm:min-h-6\b/, "桌面端时间间隔滑块保持 24px 紧凑高度");

		const slotCaption = String.raw`当 $\Delta t\to 0$ 时，割线趋近切线。`;
		const slotHtml = renderToStaticMarkup(
			<SecantTangentExplorer
				block={{ ...DEMO_EXPLORER_BLOCK, initial: 0.05, caption: slotCaption }}
				captionRenderer={({ text }) => <span data-testid="custom-caption">{text}</span>}
			/>,
		);
		assert.match(slotHtml, /data-testid="custom-caption"/);
		assert.ok(slotHtml.includes(slotCaption));
		assert.doesNotMatch(slotHtml, /class="katex"/);

		const formalHtml = renderToStaticMarkup(
			<ExplorerWidget
				block={{ ...DEMO_EXPLORER_BLOCK, caption: String.raw`当 $\Delta t \to 0$ 时，割线斜率趋近切线斜率 $v(1)$。` }}
			/>,
		);
		assert.match(formalHtml, /data-preset="secant-tangent"/);
		assert.match(formalHtml, /class="katex"/);
	});
});
