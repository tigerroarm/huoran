import React, { act } from "react";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { FilePathDropZone } from "../components/file-path-drop-zone.tsx";
import { useDictationTarget } from "../components/dictation.tsx";
import { PathInput } from "../components/path-input.tsx";
import { readPathInput, restorePathSelection } from "../components/path-input-dom.ts";
import { quoteFilePath } from "../src/core/file-paths.ts";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

/** No native DataTransfer/Selection in linkedom. These shims exercise React's
 * real bubbling handlers and the editor's logical caret contract, not OS drag. */
async function fixture({ desktop = true, claimed = true, onContentRoot, localDrop }: {
	desktop?: boolean;
	claimed?: boolean;
	onContentRoot?: (element: HTMLElement | null) => void;
	localDrop?: "field" | "upload";
} = {}) {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
	let active: Element = doc.body;
	Object.defineProperty(doc, "activeElement", { get: () => active });
	const selection = {
		anchorNode: null as Node | null, anchorOffset: 0, focusNode: null as Node | null, focusOffset: 0,
		setBaseAndExtent(anchorNode: Node, anchorOffset: number, focusNode: Node, focusOffset: number) {
			Object.assign(this, { anchorNode, anchorOffset, focusNode, focusOffset });
		},
	};
	Object.assign(doc, { getSelection: () => selection, oninput: null });
	win.HTMLElement.prototype.focus = function () { active = this; };
	const resolved: File[] = [];
	const backingPaths = new Map<File, string | Error>();
	const appends: string[] = [];
	const local = { dragenter: 0, dragover: 0, dragleave: 0, drops: [] as string[] };
	let byteReads = 0;
	let uploads = 0;
	let submits = 0;
	let keys = 0;
	let value = "readthis";
	const bridge = desktop ? { getPathForFile(file: File) {
		resolved.push(file);
		const result = backingPaths.get(file);
		if (result instanceof Error) throw result;
		return result ?? "";
	} } : undefined;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, next] of Object.entries({
		React, window: win, document: doc, Node: win.Node, HTMLElement: win.HTMLElement, Element: win.Element,
		Event: win.Event, CustomEvent: win.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: () => { uploads++; throw new Error("No network expected for file drops"); },
	})) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: next });
	}
	const oldBridge = Object.getOwnPropertyDescriptor(win, "lh");
	Object.defineProperty(win, "lh", { configurable: true, value: bridge });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(doc.getElementById("root")!);
	const isFileDrag = (event: React.DragEvent) => Array.from(event.dataTransfer.types).includes("Files");
	function Harness() {
		useDictationTarget((text) => appends.push(text), claimed);
		return <>
			<aside data-testid="sidebar">Sidebar</aside>
			<FilePathDropZone onContentRoot={onContentRoot}>
				<form onSubmit={(event) => { event.preventDefault(); submits++; }}>
					<PathInput data-testid="editor" value={value} onValueChange={(next) => { value = next; draw(); }} onKeyDown={() => { keys++; }} />
					<button type="button" data-testid="elsewhere">Elsewhere</button>
					<div data-testid="content">Content away from the input</div>
				</form>
				{localDrop && (
					<div
						data-testid="local-dropzone"
						onDragEnter={localDrop === "field" ? (event) => {
							if (!isFileDrag(event)) return;
							local.dragenter++;
							event.preventDefault();
						} : undefined}
						onDragOver={(event) => {
							if (localDrop === "field" && !isFileDrag(event)) return;
							local.dragover++;
							event.preventDefault();
							if (localDrop === "field") event.dataTransfer.dropEffect = "copy";
						}}
						onDragLeave={localDrop === "field" ? (event) => {
							if (!isFileDrag(event)) return;
							local.dragleave++;
							event.preventDefault();
						} : undefined}
						onDrop={(event) => {
							event.preventDefault();
							local.drops.push(...Array.from(event.dataTransfer.files).map((file) => file.name));
						}}
					>
						<div data-testid="local-target">Local drop target</div>
					</div>
				)}
			</FilePathDropZone>
		</>;
	}
	function draw() { root.render(<Harness />); }
	await act(async () => { draw(); });
	cleanup = async () => {
		await act(async () => { root.unmount(); });
		if (oldBridge) Object.defineProperty(win, "lh", oldBridge);
		else delete (win as unknown as Record<string, unknown>).lh;
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else delete (globalThis as Record<string, unknown>)[name];
		}
	};
	const editor = doc.querySelector<HTMLElement>('[data-testid="editor"]')!;
	function file(name: string, path?: string | Error, type = "application/pdf") {
		const result = new File(["synthetic bytes must never be read"], name, { type });
		for (const method of ["text", "arrayBuffer", "stream"] as const) {
			Object.defineProperty(result, method, { value: () => { byteReads++; throw new Error("No file content reads"); } });
		}
		if (path !== undefined) backingPaths.set(result, path);
		return result;
	}
	function transfer(files: File[], directories: number[] = [], types = ["Files"]) {
		return {
			types,
			files: Object.assign([...files], { item: (index: number) => files[index] ?? null }),
			items: files.map((file, index) => ({ kind: "file", type: file.type, getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory: directories.includes(index), isFile: !directories.includes(index) }) })),
			dropEffect: "none",
		};
	}
	async function event(type: string, dataTransfer = transfer([]), target: Element = doc.querySelector('[data-testid="content"]')!) {
		const event = Object.assign(new win.Event(type, { bubbles: true, cancelable: true }), { dataTransfer });
		await act(async () => { target.dispatchEvent(event); });
		return event;
	}
	return {
		doc, editor, appends, resolved, local, file, transfer, event,
		localTarget: doc.querySelector<HTMLElement>('[data-testid="local-target"]'),
		get value() { return value; },
		get status() { return doc.querySelector('[role="status"]')?.textContent ?? ""; },
		focusEditor(offset: number) {
			editor.focus();
			restorePathSelection(editor, { anchor: offset, focus: offset });
			doc.dispatchEvent(new win.Event("selectionchange"));
		},
		assertPathOnly() { assert.equal(byteReads, 0); assert.equal(uploads, 0); assert.equal(submits, 0); assert.equal(keys, 0); },
	};
}

test("desktop drop inserts quoted paths at the focused editor caret instead of the dictation claimant", async () => {
	const f = await fixture();
	f.focusEditor(4);
	const paths = ["/actual/course notes.pdf", "C:\\course\\chapter`one.pdf", "\\\\host\\share\\図.png"];
	const files = paths.map((path, index) => f.file(`display-name-${index}.pdf`, path));
	const dropped = await f.event("drop", f.transfer(files));
	assert.equal(dropped.defaultPrevented, true);
	assert.equal(f.value, `read ${paths.map(quoteFilePath).join(" ")} this`);
	assert.equal(readPathInput(f.editor), f.value);
	assert.equal(f.doc.activeElement, f.editor);
	assert.deepEqual(f.appends, [], "focused editor wins over the registered question field");
	assert.deepEqual(f.resolved, files, "only Electron's full path, never File.name, enters the draft");
	assert.equal(f.status, "", "successful file attachment is silent");
	f.assertPathOnly();
});

test("a successful drop clears an earlier failure without replacing it with a confirmation bubble", async () => {
	const f = await fixture();
	await f.event("drop", f.transfer([f.file("virtual.pdf")]));
	assert.match(f.status, /没有读到可用的本机路径/);
	await f.event("drop", f.transfer([f.file("valid.pdf", "/existing/valid.pdf")]));
	assert.deepEqual(f.appends, ["`/existing/valid.pdf`"]);
	assert.equal(f.doc.querySelector('[role="status"]'), null);
	f.assertPathOnly();
});

test("unfocused drop uses the dictation target registry, not the last focused editor", async () => {
	const f = await fixture();
	f.focusEditor(4);
	f.doc.querySelector<HTMLElement>('[data-testid="elsewhere"]')!.focus();
	const paths = ["~/notes one.pdf", "/tmp/notes`final`"];
	await f.event("drop", f.transfer(paths.map((path) => f.file("not-a-physical-path.pdf", path))));
	assert.deepEqual(f.appends, [paths.map(quoteFilePath).join(" ")]);
	assert.equal(f.value, "readthis", "saved editor caret must not override current default target");
	f.assertPathOnly();
});

test("browser drop prevents navigation, explains desktop-only local paths and never infers File.name", async () => {
	const f = await fixture({ desktop: false });
	const transfer = f.transfer([f.file("/not/a/backing/path.pdf")]);
	const enter = await f.event("dragenter", transfer);
	assert.equal(enter.defaultPrevented, true);
	assert.match(f.doc.querySelector('[data-testid="file-path-drop-indicator"]')!.textContent!, /桌面版/);
	const over = await f.event("dragover", transfer);
	assert.equal(over.defaultPrevented, true);
	assert.equal(transfer.dropEffect, "copy");
	const drop = await f.event("drop", transfer);
	assert.equal(drop.defaultPrevented, true);
	assert.match(f.status, /浏览器里不能直接读取本机文件路径/);
	assert.match(f.status, /完整路径/);
	assert.equal(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'), null);
	assert.equal(f.value, "readthis");
	assert.deepEqual(f.appends, []);
	assert.deepEqual(f.resolved, []);
	f.assertPathOnly();
});

test("mixed files and directories retain one original path each in drop order; invalid paths are skipped", async () => {
	const f = await fixture();
	const files = [
		f.file("virtual.pdf"), f.file("bad.pdf", "relative.pdf"), f.file("broken.pdf", new Error("not backed")),
		f.file("folder", "/directory"), f.file("valid.pdf", "/existing/valid.pdf"),
		f.file("multiline.pdf", "/a\nb.pdf"), f.file("NUL.pdf", "/a\0b.pdf"), f.file("url.pdf", "file:///a.pdf"),
	];
	await f.event("drop", f.transfer(files, [3]));
	assert.deepEqual(f.appends, ["`/directory/` `/existing/valid.pdf`"]);
	assert.equal(f.resolved.includes(files[3]!), true, "a directory resolves through the same OS backing-path bridge");
	assert.match(f.status, /有几项没读到本机路径/);
	f.assertPathOnly();
});

test("an empty folder attaches once with durable directory syntax, without enumerating descendants", async () => {
	const f = await fixture();
	f.focusEditor(4);
	const folder = f.file("empty folder", "/course/empty folder");
	const transfer = f.transfer([folder], [0]);
	transfer.items[0]!.webkitGetAsEntry = () => ({ isDirectory: true, isFile: false, createReader() { throw new Error("Must not traverse entries"); } });
	await f.event("drop", transfer);
	assert.equal(f.value, "read `/course/empty folder/` this");
	assert.deepEqual(f.resolved, [folder]);
	assert.equal(f.editor.querySelectorAll("[data-file-path-source]").length, 1);
	f.assertPathOnly();
});

test("only known directories gain markers: extensionless files and unavailable metadata are never guessed", async () => {
	const f = await fixture();
	const files = [f.file("README", "/course/README"), f.file("folder.pdf", "/course/folder.pdf"), f.file("unknown", "/course/unknown")];
	const transfer = f.transfer(files, [1]);
	transfer.items[2]!.webkitGetAsEntry = () => { throw new Error("No metadata"); };
	await f.event("drop", transfer);
	assert.deepEqual(f.appends, ["`/course/README` `/course/folder.pdf/` `/course/unknown`"]);
	f.assertPathOnly();
});

test("a drop with no backing paths or no destination has a truthful notice and stages nothing", async () => {
	const f = await fixture({ claimed: false });
	const missing = await f.event("drop", f.transfer([f.file("virtual.pdf")]));
	assert.equal(missing.defaultPrevented, true);
	assert.match(f.status, /没有读到可用的本机路径/);
	await f.event("drop", f.transfer([f.file("valid.pdf", "/existing/valid.pdf")]));
	assert.match(f.status, /先打开一次学习记录/);
	assert.deepEqual(f.appends, []);
	assert.equal(f.value, "readthis");
	f.assertPathOnly();
});

test("non-file drags stay native; sidebar file drops prevent navigation without attaching", async () => {
	const f = await fixture();
	const plain = f.transfer([], [], ["text/plain"]);
	for (const type of ["dragenter", "dragover", "drop"]) {
		assert.equal((await f.event(type, plain)).defaultPrevented, false);
	}
	const sidebar = f.doc.querySelector('[data-testid="sidebar"]')!;
	assert.equal((await f.event("drop", f.transfer([f.file("notes.pdf", "/existing/notes.pdf")]), sidebar)).defaultPrevented, true);
	assert.deepEqual(f.resolved, []);
	assert.deepEqual(f.appends, []);
	assert.equal(f.status, "");
	f.assertPathOnly();
});

test("nested enter/leave depth keeps the drop overlay until the zone is left; notice is dismissible", async () => {
	const f = await fixture({ desktop: false });
	const transfer = f.transfer([f.file("notes.pdf")]);
	await f.event("dragenter", transfer);
	await f.event("dragenter", transfer);
	await f.event("dragleave", transfer);
	assert.ok(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'));
	await f.event("dragleave", transfer);
	assert.equal(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'), null);
	await f.event("drop", transfer);
	assert.notEqual(f.status, "");
	await act(async () => { f.doc.querySelector<HTMLElement>('[aria-label="关闭文件提示"]')!.click(); });
	assert.equal(f.status, "");
	f.assertPathOnly();
});

for (const desktop of [false, true]) {
	test(`inner-handled image/document drops stay inside the local zone (${desktop ? "desktop" : "browser"})`, async () => {
		const f = await fixture({ desktop, localDrop: "field" });
		// 先在外层普通区域制造一个失败提示；后续局部拖放接管时应清除旧提示而不是叠出浏览器警告。
		await f.event("drop", f.transfer([f.file("virtual.pdf")]));
		assert.notEqual(f.status, "");
		const resolvedBeforeLocal = [...f.resolved];
		const files = [
			f.file("photo.png", "/Users/me/photo.png", "image/png"),
			f.file("lesson.pdf", "/Users/me/lesson.pdf", "application/pdf"),
		];
		const transfer = f.transfer(files);
		const enter = await f.event("dragenter", transfer, f.localTarget!);
		assert.equal(enter.defaultPrevented, true);
		assert.equal(f.local.dragenter, 1);
		assert.equal(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'), null);
		assert.equal(f.status, "", "子区消费 dragenter 后应清掉外层旧提示");
		const over = await f.event("dragover", transfer, f.localTarget!);
		assert.equal(over.defaultPrevented, true);
		assert.equal(f.local.dragover, 1);
		assert.equal(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'), null);
		const leave = await f.event("dragleave", transfer, f.localTarget!);
		assert.equal(leave.defaultPrevented, true);
		assert.equal(f.local.dragleave, 1);
		assert.equal(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'), null);
		const drop = await f.event("drop", transfer, f.localTarget!);
		assert.equal(drop.defaultPrevented, true);
		assert.deepEqual(f.local.drops, ["photo.png", "lesson.pdf"]);
		assert.equal(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'), null);
		assert.equal(f.status, "");
		assert.equal(f.value, "readthis");
		assert.deepEqual(f.appends, []);
		assert.deepEqual(f.resolved, resolvedBeforeLocal, "局部拖放不应再解析本机路径");
		f.assertPathOnly();

		// 没有新的外层 dragenter 时直接局部 drop，也必须清掉已有外层提示并保持静默。
		await f.event("drop", f.transfer([f.file("virtual.pdf")]));
		assert.notEqual(f.status, "");
		const resolvedBeforeSecond = [...f.resolved];
		const second = await f.event("drop", f.transfer([f.file("second.png", undefined, "image/png")]), f.localTarget!);
		assert.equal(second.defaultPrevented, true);
		assert.deepEqual(f.local.drops, ["photo.png", "lesson.pdf", "second.png"]);
		assert.equal(f.status, "");
		assert.equal(f.value, "readthis");
		assert.deepEqual(f.appends, []);
		assert.deepEqual(f.resolved, resolvedBeforeSecond, "没有 dragenter 的局部 drop 也不应再解析路径");
		f.assertPathOnly();
	});

	test(`outer overlay/depth reset when a local dragover/drop takes over and the next normal path drop works (${desktop ? "desktop" : "browser"})`, async () => {
		const f = await fixture({ desktop, localDrop: "upload" });
		const content = f.doc.querySelector('[data-testid="content"]')!;
		const localFiles = [
			f.file("board.png", "/Users/me/board.png", "image/png"),
			f.file("notes.pdf", "/Users/me/notes.pdf", "application/pdf"),
		];
		const transfer = f.transfer(localFiles);
		const outerEnter = await f.event("dragenter", transfer, content);
		assert.equal(outerEnter.defaultPrevented, true);
		assert.ok(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'), "普通路径区域拖入文件先显示外层遮罩");

		// 资料库式局部区只有 dragover/drop 会 preventDefault；外层 dragenter 仍会先显示遮罩。
		const localEnter = await f.event("dragenter", transfer, f.localTarget!);
		assert.equal(localEnter.defaultPrevented, true);
		assert.ok(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'));

		const localOver = await f.event("dragover", transfer, f.localTarget!);
		assert.equal(localOver.defaultPrevented, true);
		assert.equal(f.local.dragover, 1);
		assert.equal(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'), null, "子区消费 dragover 后应撤下外层遮罩");

		const drop = await f.event("drop", transfer, f.localTarget!);
		assert.equal(drop.defaultPrevented, true);
		assert.deepEqual(f.local.drops, ["board.png", "notes.pdf"]);
		assert.equal(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'), null);
		assert.equal(f.status, "");
		assert.equal(f.value, "readthis");
		assert.deepEqual(f.appends, []);
		assert.deepEqual(f.resolved, []);
		f.assertPathOnly();

		const localLeave = await f.event("dragleave", transfer, f.localTarget!);
		assert.equal(localLeave.defaultPrevented, false);
		assert.equal(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'), null);

		// 移出局部区后，外层 depth 已归零；下一次普通路径拖放仍可显示遮罩并在放下时按原逻辑处理。
		f.focusEditor(4);
		const nextTransfer = f.transfer([f.file("chapter.pdf", "/docs/chapter.pdf", "application/pdf")]);
		const nextEnter = await f.event("dragenter", nextTransfer, content);
		assert.equal(nextEnter.defaultPrevented, true);
		assert.ok(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'));
		const nextOver = await f.event("dragover", nextTransfer, content);
		assert.equal(nextOver.defaultPrevented, true);
		assert.equal(nextTransfer.dropEffect, "copy");
		const nextLeave = await f.event("dragleave", nextTransfer, content);
		assert.equal(nextLeave.defaultPrevented, false);
		assert.equal(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'), null);
		await f.event("dragenter", nextTransfer, content);
		assert.ok(f.doc.querySelector('[data-testid="file-path-drop-indicator"]'));
		const nextDrop = await f.event("drop", nextTransfer, content);
		assert.equal(nextDrop.defaultPrevented, true);
		if (desktop) {
			assert.equal(f.value, `read ${quoteFilePath("/docs/chapter.pdf")} this`);
			assert.deepEqual(f.resolved, [nextTransfer.files[0]]);
			assert.equal(f.status, "");
		} else {
			assert.equal(f.value, "readthis");
			assert.deepEqual(f.resolved, []);
			assert.match(f.status, /浏览器里不能直接读取本机文件路径/);
		}
		f.assertPathOnly();
	});
}

test("the host content root reports the real main column and clears on unmount", async () => {
	const seen: (HTMLElement | null)[] = [];
	const f = await fixture({ onContentRoot: (element) => { seen.push(element); } });
	const main = f.doc.querySelector<HTMLElement>("main")!;
	assert.equal(seen.length, 1);
	assert.equal(seen[0], main);
	assert.equal(main.contains(f.doc.querySelector('[data-testid="sidebar"]')), false);
	await cleanup!();
	cleanup = undefined;
	assert.deepEqual(seen, [main, null]);
});

test("production AppShell places the sidebar outside its content-only drop zone", () => {
	const source = readFileSync(new URL("../components/sidebar.tsx", import.meta.url), "utf8");
	const shell = source.slice(source.indexOf("export function AppShell("));
	assert.match(shell, /<SessionsSidebar\s*\/>\s*<FilePathDropZone\b[^>]*>\{children\}<\/FilePathDropZone>/);
	assert.doesNotMatch(shell, /<FilePathDropZone\b[^>]*>[\s\S]*<SessionsSidebar/);
});
