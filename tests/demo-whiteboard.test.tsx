import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { DemoWhiteboard } from "../components/huoran/demo-whiteboard.tsx";
import {
	BOARD_STEPS, RETELL_POINTS, EMPTY_BOARD_QUIZ, findBoardTarget, chooseBoardAnswer,
	submitBoardAnswer, requestBoardHint, retryBoardAnswer, boardAnswerFeedback,
} from "../components/huoran/demo-whiteboard-data.ts";
import { boardRegion } from "../src/core/whiteboard-lesson.ts";

describe("public whiteboard fixed lesson", () => {
	it("maps both directions of real region intersection, rejects empty and tiny overlap", () => {
		const rectangles = [
			{ id:"figure" as const,region:{left:10,top:60,right:200,bottom:200}},
			{ id:"formula" as const,region:{left:10,top:240,right:200,bottom:290}},
		];
		assert.equal(findBoardTarget(boardRegion({x:160,y:280},{x:20,y:250}), rectangles), "formula");
		assert.equal(findBoardTarget(boardRegion({x:20,y:90},{x:160,y:180}), rectangles), "figure");
		assert.equal(findBoardTarget(boardRegion({x:20,y:215},{x:160,y:230}), rectangles), null);
		assert.equal(findBoardTarget(boardRegion({x:8,y:59},{x:11,y:61}), rectangles), null);
		assert.equal(findBoardTarget(boardRegion({x:5,y:50},{x:210,y:300}), rectangles), "figure");
	});
	it("locks submitted answers and distinguishes hint/retry from an independent answer", () => {
		assert.strictEqual(submitBoardAnswer(EMPTY_BOARD_QUIZ), EMPTY_BOARD_QUIZ);
		const wrong = submitBoardAnswer(chooseBoardAnswer(EMPTY_BOARD_QUIZ,"2"));
		assert.match(boardAnswerFeedback(wrong) ?? "", /t = 1 s/);
		assert.strictEqual(chooseBoardAnswer(wrong,"4"), wrong);
		const corrected = submitBoardAnswer(chooseBoardAnswer(retryBoardAnswer(wrong),"4"));
		assert.match(boardAnswerFeedback(corrected) ?? "", /参考提示或前次尝试后答对/);
		const hinted = submitBoardAnswer(chooseBoardAnswer(requestBoardHint(EMPTY_BOARD_QUIZ),"4"));
		assert.match(boardAnswerFeedback(hinted) ?? "", /参考提示或前次尝试后答对/);
		const independent = submitBoardAnswer(chooseBoardAnswer(EMPTY_BOARD_QUIZ,"4"));
		assert.match(boardAnswerFeedback(independent) ?? "", /独立答对/);
		assert.doesNotMatch(boardAnswerFeedback(independent) ?? "", /掌握/);
	});
	it("uses authored derivative steps and explicit retell self-check criteria", () => {
		assert.equal(BOARD_STEPS.length,3);
		assert.match(BOARD_STEPS[1].formula, /\\frac/);
		assert.match(BOARD_STEPS[2].formula, /\\lim/);
		assert.equal(RETELL_POINTS.length,3);
		assert.match(RETELL_POINTS[1].feedback,/不能直接等于 0/);
	});
	it("only exposes the correct return destination for the host mode", () => {
		const pure = parseHTML(renderToStaticMarkup(<DemoWhiteboard />)).document;
		assert.equal(pure.querySelector('a[href="/"]'),null);
		const official = parseHTML(renderToStaticMarkup(<DemoWhiteboard publicSite webHome />)).document;
		assert.equal(official.querySelector('a[data-web-home][href="/"]')?.textContent,"返回官网");
		const own = parseHTML(renderToStaticMarkup(<DemoWhiteboard webHome />)).document;
		assert.equal(own.querySelector('a[data-web-home][href="/"]')?.textContent,"回到学习首页");
	});

	it("renders actual accessible KaTeX and an original SVG, without customer-data inputs or external links", () => {
		const doc = parseHTML(renderToStaticMarkup(<DemoWhiteboard />)).document;
		assert.ok(doc.querySelector('[data-testid="board-math"] .katex-mathml math'));
		assert.ok(doc.querySelector('[data-testid="board-math"] .katex-html'));
		assert.ok(doc.querySelector('[data-board-target="figure"] svg[role="img"]'));
		assert.equal(doc.querySelectorAll('input[type="file"], input[type="password"], form, iframe').length,0);
		assert.equal(doc.querySelectorAll('a[href^="http"]').length,0);
		assert.ok(doc.querySelector('a[href="/demo"]'));
		assert.match(doc.querySelector('[data-testid="public-whiteboard"]')?.textContent ?? "", /自己的题图、语音问答请使用完整学习工作区/);
	});
});
