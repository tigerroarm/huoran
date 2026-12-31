import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
	STUDY_MOTION_DURATION_MS,
	STUDY_MOTION_EASE,
	StudyCompletionTrack,
	StudySelectionMarker,
} from "../components/ui/study-motion.tsx";

(globalThis as Record<string, unknown>).React = React;

test("study selection SSR stays static, pointer-inert and hidden from assistive technology", () => {
	const html = renderToStaticMarkup(<StudySelectionMarker layoutId="one" className="ring-1" />);
	assert.match(html, /data-study-selection-marker="static"/);
	assert.match(html, /aria-hidden="true"/);
	assert.match(html, /pointer-events-none/);
	assert.match(html, /ring-1/);
});

test("study completion track reports only confirmed count without staging fake progress", () => {
	const html = renderToStaticMarkup(<StudyCompletionTrack completed={2} total={5} label="本轮复习完成进度" />);
	assert.match(html, /role="progressbar"/);
	assert.match(html, /aria-valuenow="2"/);
	assert.match(html, /aria-valuemax="5"/);
	assert.match(html, /aria-valuetext="已完成 2 \/ 5"/);
	assert.match(html, /scaleX\(0\.4\)/);
	assert.match(html, /motion-reduce:transition-none/);
	assert.match(html, /motion-safe:transition-transform/);
	assert.match(html, new RegExp(`transition-duration:${STUDY_MOTION_DURATION_MS}ms`));
	assert.deepEqual(STUDY_MOTION_EASE, [0.2, 0.8, 0.2, 1]);
	assert.equal(renderToStaticMarkup(<StudyCompletionTrack completed={0} total={0} label="空队列" />), "");
});

test("completion track clamps unexpected values without rendering a misleading overflow", () => {
	for (const [completed, transform] of [[15, "1"], [-1, "0"], [NaN, "0"]] as const) {
		const html = renderToStaticMarkup(<StudyCompletionTrack completed={completed} total={5} label="完成进度" />);
		assert.ok(html.includes(`scaleX(${transform})`), html);
	}
});
