/**
 * The LIVE tool-input card (owner, streaming round 2026-10-01): what a
 * tool call looks like while the agent writes it — Braille spinner +
 * shimmered activity label in the header (the retired bottom line's
 * text, one glimmer recipe), the streaming input watchable on expand.
 * These pins hold the working-state grammar on the card.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LiveToolCard } from "../components/artifacts/live-tool-card.tsx";

function part(tool: string, input: unknown) {
	return { type: `tool-${tool}`, toolCallId: "c1", state: "input-streaming", input };
}

describe("LiveToolCard (the working-state grammar)", () => {
	it("spinner + shimmered activity label + headline arg, input on expand", () => {
		const html = renderToStaticMarkup(<LiveToolCard part={part("read", { path: "notes.md" }) as never} />);
		assert.match(html, /data-testid="live-tool-card"/);
		assert.match(html, /data-testid="braille-spinner"/);
		// the label names the ACTUAL tool (the old bottom line's text)
		assert.match(html, /正在读取文件…/);
		// the headline argument rides the header
		assert.match(html, /notes\.md/);
		// the streaming input is shown in the expandable body
		assert.match(html, /输入（生成中）/);
		assert.match(html, /notes\.md/);
	});

	it("unknown tools stay generic; jobs get their dispatch labels", () => {
		assert.match(renderToStaticMarkup(<LiveToolCard part={part("mystery_tool", {}) as never} />), /正在运行 mystery_tool/);
		assert.match(
			renderToStaticMarkup(<LiveToolCard part={part("research", { query: "x" }) as never} />),
			/正在派发调研…/,
		);
	});

	it("no input yet renders a placeholder, not an empty pre", () => {
		const html = renderToStaticMarkup(<LiveToolCard part={part("grep", undefined) as never} />);
		assert.match(html, /<pre[^>]*>…<\/pre>/);
	});
});

it("streaming study_ui renders safe math and not raw model quiz data", () => {
	const html = renderToStaticMarkup(<LiveToolCard part={part("study_ui", {
		blocks: [
			{type:"formula", formula:"q^T k", note:"先求点积"},
			{type:"quiz", question:"检查题", answer:"SECRET_ANS"},
			{type:"explain", body:"SECRET_UNFINISHED"},
		],
		actions:[{label:"SECRET_ACTION"}],
	}) as never} />);
	assert.match(html, /data-testid="live-whiteboard"/);
	assert.match(html, /data-testid="live-whiteboard-step"/);
	assert.match(html, /<math/);
	assert.doesNotMatch(html, /SECRET_ANS|SECRET_UNFINISHED|SECRET_ACTION|输入（生成中）/);
});
