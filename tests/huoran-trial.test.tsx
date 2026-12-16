import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Trial } from "../components/huoran/trial.tsx";

it("试学先隐藏答案，改选时同步更新解析和选中状态", () => {
	const { window, document } = parseHTML("<html><body></body></html>");
	Object.assign(globalThis, { React, window, document, IS_REACT_ACT_ENVIRONMENT: true });
	const root = createRoot(document.body);
	act(() => root.render(<Trial />));
	const [average, instant] = document.querySelectorAll("button");
	const status = document.querySelector('[role="status"]');
	assert.ok(average && instant && status);
	assert.ok(status.textContent?.includes("不写入学习记录"));
	act(() => average.click());
	assert.ok(status.textContent?.includes("除以 10"));
	act(() => instant.click());
	assert.ok(status.textContent?.includes("导数"));
	assert.equal(average.getAttribute("aria-pressed"), "false");
	assert.equal(instant.getAttribute("aria-pressed"), "true");
	act(() => root.unmount());
});
