import { parseHTML } from "linkedom";

// Radix caches DOM availability when its modules are first imported. Test
// files must install a browser-like global before their static component
// imports, while each fixture still owns and replaces its isolated DOM.
if (typeof globalThis.window === "undefined") {
	const bootstrap = parseHTML("<!doctype html><html><body></body></html>");
	Object.assign(globalThis, {
		window: bootstrap.window,
		document: bootstrap.document,
		Node: bootstrap.window.Node,
		Element: bootstrap.window.Element,
		HTMLElement: bootstrap.window.HTMLElement,
	});
}
