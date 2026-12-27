import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import type { MaterialItem } from "../components/huoran/material-types.ts";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
const inputTypeDesc = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "type");
if (inputTypeDesc?.get) {
	Object.defineProperty(dom.window.HTMLInputElement.prototype, "type", {
		...inputTypeDesc,
		get() {
			return inputTypeDesc.get!.call(this) ?? "text";
		},
	});
}
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
Object.assign(dom.window, {
	getSelection: () => ({ anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 }),
});

Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});

if (!("CompositionEvent" in dom.window)) {
	(dom.window as unknown as Record<string, unknown>).CompositionEvent = class CompositionEvent extends Event {};
}

const restoreDom = installModalDom(dom);
after(restoreDom);

const { createRoot } = await import("react-dom/client");
type Root = ReturnType<typeof createRoot>;
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { MaterialCourseDialog } = await import("../components/huoran/material-course-dialog.tsx");

const MATERIAL: MaterialItem = {
	id: "mat-ime",
	title: "导数讲义",
	size: 2048,
	sections: [
		{ title: "割线与切线", line: 2 },
		{ title: "导数与单调性", line: 4 },
	],
};

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
	await act(async () => {
		root?.unmount();
	});
	root = undefined;
	await new Promise((resolve) => setTimeout(resolve, 10));
	host?.remove();
	host = undefined;
});

async function renderDialog() {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(
			<InteractionLayersProvider>
				<MaterialCourseDialog
					open
					material={MATERIAL}
					onClose={() => {}}
					onCreated={() => {}}
				/>
			</InteractionLayersProvider>,
		);
	});
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 15));
	});
}

async function setInputValue(input: HTMLInputElement, value: string) {
	await act(async () => {
		input.focus();
		const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
		const tracker = Reflect.get(input, "_valueTracker") as { setValue?: (value: string) => void } | undefined;
		const previous = input.value;
		if (setter) setter.call(input, value);
		else input.value = value;
		tracker?.setValue?.(previous);
		input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
}

async function composition(target: Element, type: string) {
	await act(async () => {
		target.dispatchEvent(new dom.window.Event(type, { bubbles: true }));
	});
}

async function enterKey(target: Element, extra: Record<string, unknown> = {}) {
	const event = Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), {
		key: "Enter",
		...extra,
	});
	await act(async () => {
		target.dispatchEvent(event);
	});
	return event;
}

function topicInputs() {
	return [...document.querySelectorAll<HTMLInputElement>('[data-testid^="course-topic-input-"]')];
}

describe("课程弹窗补充章节的输入法 Enter 守卫", () => {
	it("IME 组词与确认候选时 Enter 不追加章节且不阻止默认，退出组词后恢复追加并保留修饰键行为", async () => {
		await renderDialog();
		const input = document.querySelector<HTMLInputElement>('[data-testid="course-new-topic-input"]');
		assert.ok(input);
		const initialCount = topicInputs().length;
		assert.equal(initialCount, 2);
		await setInputValue(input, "想学daoshu");

		await composition(input, "compositionstart");
		const imeConfirm = await enterKey(input, { isComposing: true, keyCode: 229 });
		assert.equal(imeConfirm.defaultPrevented, false, "确认候选时不得 preventDefault");
		const activeComposition = await enterKey(input, { keyCode: 13 });
		assert.equal(activeComposition.defaultPrevented, false);
		assert.equal(topicInputs().length, initialCount, "组词期间不得追加章节");
		assert.equal(input.value, "想学daoshu");

		await composition(input, "compositionend");
		const nativeFlagOnly = await enterKey(input, { isComposing: true, keyCode: 13 });
		assert.equal(nativeFlagOnly.defaultPrevented, false);
		const legacyKeyCodeOnly = await enterKey(input, { keyCode: 229 });
		assert.equal(legacyKeyCodeOnly.defaultPrevented, false);
		assert.equal(topicInputs().length, initialCount, "仅通过 isComposing/keyCode 229 标记时也不得追加章节");

		const enter = await enterKey(input, { keyCode: 13 });
		assert.equal(enter.defaultPrevented, true);
		assert.deepEqual(topicInputs().map((item) => item.value).slice(-1), ["想学daoshu"]);
		assert.equal(input.value, "");

		for (const [index, extra] of [{ shiftKey: true }, { ctrlKey: true }, { metaKey: true }].entries()) {
			const title = `补充章节${index + 1}`;
			await setInputValue(input, title);
			const event = await enterKey(input, { keyCode: 13, ...extra });
			assert.equal(event.defaultPrevented, true);
			assert.deepEqual(topicInputs().map((item) => item.value).slice(-1), [title]);
		}
		assert.equal(topicInputs().length, initialCount + 4);
	});
});
