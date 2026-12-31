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
	it("preserves the interactive question and its original answer/hints", () => {
		const options = [...document.querySelectorAll("#opts .opt")];
		assert.equal(options.length, 4);
		assert.equal(options.filter(option => option.hasAttribute("data-correct")).length, 1);
		assert.equal(options[2]?.getAttribute("data-correct"), "1");
		assert.equal(options.filter(option => option.hasAttribute("data-hint")).length, 3);
	});
	it("sends public visitors to the demo or the self-hosting guide instead of looping to the landing page", () => {
		assert.equal(document.querySelectorAll('a[href="/"]').length, 0);
		assert.equal(document.querySelector(".hero-note a")?.getAttribute("href"), "/demo");
		const guide = "https://github.com/tigerroarm/huoran/blob/HEAD/docs/deploy.md";
		assert.equal(document.querySelector("#free .free-card:not(.hot) a.btn")?.getAttribute("href"), guide);
		assert.ok(document.querySelector(`footer a[href="${guide}"]`));
		assert.ok(document.querySelector(`#download .dl-note a[href="${guide}"]`));
	});
	it("keeps platform download links, demos and model verification reminders", () => {
		assert.equal(document.querySelectorAll("#download .dl-card a[href='/demo/downloads']").length, 3);
		assert.equal(document.querySelectorAll("#lessons a.lesson[href='/demo']").length, 3);
		assert.match(document.querySelector("#download .dl-note")?.textContent ?? "", /尚未签名和公证/);
		assert.match(document.querySelector("#free .free-note")?.textContent ?? "", /对照教材核实/);
		assert.match(document.querySelector("#download .dl-sub")?.textContent ?? "", /离线作答、判分并重练/);
		assert.match(document.querySelector("#download .dl-sub")?.textContent ?? "", /相关内容会发给该服务/);
	});
});
