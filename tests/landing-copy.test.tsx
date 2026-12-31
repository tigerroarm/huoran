import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { HuoranLanding } from "../components/huoran/landing.tsx";

describe("public landing copy", () => {
	const { document } = parseHTML(renderToStaticMarkup(<HuoranLanding />));
	it("keeps the useful differences between mastery levels explicit", () => {
		const levels = [...document.querySelectorAll("#why .rung")];
		assert.equal(levels.length, 4);
		assert.deepEqual(levels.map(level => level.querySelector("h3")?.textContent), [
			"看过答案后答对", "提示后答对", "独立答对", "七天后，变式题独立答对",
		]);
		assert.match(levels[3]?.textContent ?? "", /原来的错题也订正完了/);
		assert.match(document.querySelector("#why .sec-sub")?.textContent ?? "", /不能代替练习结果/);
	});
	it("keeps the four-option understanding check and distinct answer/hints", () => {
		const options = [...document.querySelectorAll("#opts .opt")];
		assert.equal(options.length, 4);
		assert.equal(options.filter(option => option.hasAttribute("data-correct")).length, 1);
		assert.equal(options[2]?.getAttribute("data-correct"), "1");
		assert.equal(options.filter(option => option.hasAttribute("data-hint")).length, 3);
	});
	it("uses accessible, real KaTeX for the academic explanation", () => {
		const lesson = document.querySelector(".lesson-card");
		assert.ok(lesson);
		const blocks = [...lesson.querySelectorAll("[data-math-block]")];
		assert.deepEqual(blocks.map(block => block.getAttribute("data-math-block")), [
			"scaled-attention", "variance", "attention-head", "multi-head",
		]);
		for (const block of blocks) {
			assert.ok(block.querySelector(".katex-display .katex-html"));
			assert.ok(block.querySelector(".katex-mathml math"));
			assert.ok(block.querySelector('annotation[encoding="application/x-tex"]')?.textContent);
		}
		const annotation = (id: string) => lesson.querySelector('[data-math-block="' + id + '"] annotation')?.textContent ?? "";
		assert.ok(annotation("scaled-attention").includes("\\frac{QK^{\\top}}{\\sqrt{d_k}}"));
		assert.ok(annotation("scaled-attention").includes("\\operatorname{softmax}"));
		assert.ok(annotation("variance").includes("\\operatorname{Var}"));
		assert.ok(annotation("variance").includes("\\sigma(q^{\\top}k)"));
		assert.ok(annotation("attention-head").includes("QW_i^Q,KW_i^K,VW_i^V"));
		assert.ok(annotation("multi-head").includes("\\operatorname{Concat}"));
		assert.ok(lesson.querySelectorAll("p .katex-mathml math").length > 10);
		assert.equal(lesson.querySelectorAll(".katex-error").length, 0);
		assert.match(lesson.textContent ?? "", /所有分量彼此独立，且每个分量均值为 0、方差为 1/);
		assert.match(lesson.textContent ?? "", /接近饱和、梯度过小的风险/);
		assert.match(lesson.textContent ?? "", /非模型实测/);
		assert.ok(lesson.querySelector('a[href="https://arxiv.org/abs/1706.03762"]'));
		const visible = lesson.cloneNode(true) as HTMLElement;
		visible.querySelectorAll(".katex-mathml").forEach(node => node.remove());
		assert.doesNotMatch(visible.textContent ?? "", /\\(?:frac|sqrt|operatorname|begin)|\{\{math:/);
	});
	it("keeps just one ordinary course example and actual download/deploy destinations", () => {
		assert.equal(document.querySelectorAll('a[href="/"]').length, 0);
		assert.equal(document.querySelectorAll('a[href="/demo"]').length, 1);
		assert.equal(document.querySelector(".hero-note a")?.getAttribute("href"), "/demo");
		assert.equal(document.querySelector(".hero-note a")?.textContent, "其他课程示例");
		const guide = "https://github.com/tigerroarm/huoran/blob/HEAD/docs/deploy.md";
		assert.ok(document.querySelector('header .hero-cta a[href="/demo/downloads"]'));
		assert.ok(document.querySelector('header .hero-note a[href="' + guide + '"]'));
		assert.equal(document.querySelectorAll('a[href="/demo/whiteboard"]').length, 1);
		assert.ok(document.querySelector('header .hero-cta a.btn-primary[href="/demo/whiteboard"]')?.textContent?.includes("体验白板讲题"));
		assert.ok(document.querySelector('footer a[href="' + guide + '"]'));
		assert.ok(document.querySelector('#download .dl-note a[href="' + guide + '"]'));
		assert.equal(document.querySelectorAll("#lessons, .free-grid, .free-card, .final").length, 0);
		assert.match(document.querySelector(".start-note")?.textContent ?? "", /连接自己的模型服务/);
		assert.doesNotMatch(document.querySelector(".huoran-landing")?.textContent ?? "", /dl\.new|免费体验|三节免密钥示范课/);
	});
	it("keeps platform download links, demos and model verification reminders", () => {
		assert.equal(document.querySelectorAll("#download .dl-card a[href='/demo/downloads']").length, 3);
		assert.match(document.querySelector("#download .dl-note")?.textContent ?? "", /尚未签名和公证/);
		assert.match(document.querySelector(".start-note .start-warning")?.textContent ?? "", /对照教材核实/);
		assert.match(document.querySelector("#download .dl-sub")?.textContent ?? "", /离线作答、判分并重练/);
		assert.match(document.querySelector("#download .dl-sub")?.textContent ?? "", /相关内容会发给该服务/);
	});
});
