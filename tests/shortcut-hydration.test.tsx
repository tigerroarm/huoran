/**
 * Shortcut labels must stay deterministic across server and browser
 * platforms. The production site renders on Linux (Ctrl+K) while Mac
 * browsers hydrate to ⌘K; formatting with the runtime platform during
 * render caused a text mismatch and React error #418.
 */

import "./radix-dom-bootstrap.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createElement } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { parseHTML } from "linkedom";
import { useFormatBinding, useIsMacPlatform } from "../components/shortcut-label.ts";
import { hintText } from "../components/ui/hint.tsx";
import { formatBinding, IS_MAC } from "../src/core/keyboard.ts";

function ShortcutProbe() {
	const format = useFormatBinding();
	const mac = useIsMacPlatform();
	return createElement("kbd", { "data-mac": String(mac) }, format("mod+k"));
}

describe("formatBinding — explicit platform formatting", () => {
	it("keeps Mac glyphs and Ctrl labels deterministic", () => {
		assert.equal(formatBinding("mod+k", true), "⌘K");
		assert.equal(formatBinding("mod+k", false), "Ctrl+K");
		assert.equal(formatBinding("mod+shift+f", true), "⌘⇧F");
		assert.equal(formatBinding("mod+shift+f", false), "Ctrl+Shift+F");
		assert.equal(formatBinding("alt+arrowup", true), "⌥↑");
		assert.equal(formatBinding("alt+arrowup", false), "Alt+↑");
	});

	it("defaults to the runtime platform when no flag is passed", () => {
		assert.equal(formatBinding("mod+b"), IS_MAC ? "⌘B" : "Ctrl+B");
		assert.equal(hintText("Dictate", "toggle-dictation", undefined, true), "Dictate (⌘D)");
		assert.equal(hintText("Dictate", "toggle-dictation", undefined, false), "Dictate (Ctrl+D)");
	});
});

describe("shortcut hydration — stable server snapshot", () => {
	let root: Root | undefined;
	let cleanup: (() => void) | undefined;
	afterEach(() => {
		root?.unmount();
		root = undefined;
		cleanup?.();
		cleanup = undefined;
	});

	it("server HTML always uses the cross-platform Ctrl label", () => {
		const html = renderToString(createElement(ShortcutProbe));
		assert.match(html, /^<kbd data-mac="false">Ctrl\+K<\/kbd>$/);
	});

	it("hydrating Linux SSR HTML on this platform never reports a mismatch, then applies local glyphs", async () => {
		const dom = parseHTML('<!doctype html><html><body><div id="root"><kbd data-mac="false">Ctrl+K</kbd></div></body></html>');
		const saved = new Map(
			["window", "document", "Node", "Element", "HTMLElement", "IS_REACT_ACT_ENVIRONMENT"].map((key) => [
				key,
				Object.getOwnPropertyDescriptor(globalThis, key),
			]),
		);
		Object.assign(globalThis, {
			window: dom.window,
			document: dom.document,
			Node: dom.window.Node,
			Element: dom.window.Element,
			HTMLElement: dom.window.HTMLElement,
			IS_REACT_ACT_ENVIRONMENT: true,
		});
		cleanup = () => {
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		};
		const recoverable: unknown[] = [];
		const container = dom.document.getElementById("root")!;
		await act(async () => {
			root = hydrateRoot(container, createElement(ShortcutProbe), {
				onRecoverableError: (error) => recoverable.push(error),
			});
		});
		assert.deepEqual(recoverable, []);
		assert.equal(container.querySelector("kbd")?.textContent, IS_MAC ? "⌘K" : "Ctrl+K");
		assert.equal(container.querySelector("kbd")?.getAttribute("data-mac"), String(IS_MAC));
	});
});
