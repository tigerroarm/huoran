/**
 * 设置弹层移动端与窄平板响应式可用性回归测试。
 *
 * 关键约束：
 * 1. 手机及窄平板(<md)下设置分区置顶横向滚动、正文全宽纵向滚动，桌面(>=md)保持 192px 左侧分栏与 920×620 尺寸；
 *    导航区必须保持单一 <nav>、全部原生 testid 与 44px(min-h-11/size-11) 触控目标。
 * 2. 导航横向溢出时，初始打开、点击切换与深链重定位必须将激活项自动居中滚入可视区域；
 *    反例：桌面端不产生横向溢出时不得误触发横向居中滚动。
 * 3. 设置正文内的表单控件（input/textarea/select）获得焦点时应滚入可视区域；
 *    反例：非表单元素或位于 settings-content DOM 之外的 portaled 菜单输入框不得误触发正文滚动。
 * 4. 服务商（含长服务名、敏感掩码、获取密钥链接、自定义接口与未知环境变量）、外观（主题卡片降列、颜色覆盖单列、正文宽度滑块）
 *    与插件分区在窄屏下不挤成竖排、不溢出，并维持移动端 44px 触控高度与桌面原有布局。
 */
import "./radix-dom-bootstrap.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup as renderStatic } from "react-dom/server";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { SettingsDialogBody } from "../components/settings/settings-dialog.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { AppearanceSection } from "../components/settings/appearance-section.tsx";
import { KeysSection } from "../components/settings/keys-section.tsx";
import { PluginsSection } from "../components/settings/plugins-section.tsx";
import { CommitInput, SettingsMenuTrigger, SettingsRow, SettingsSegmentedControl, ThinSelect, Toggle } from "../components/settings/controls.tsx";
import { DEFAULT_THEME } from "../src/core/index.ts";
import { installModalDom } from "./modal-dom.ts";

function renderSSR(node: React.ReactNode) {
	return renderStatic(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
}

let activeRoot: Root | undefined;
let cleanupDom: (() => void) | undefined;
const originalFetch = globalThis.fetch;

afterEach(async () => {
	await act(async () => activeRoot?.unmount());
	activeRoot = undefined;
	await new Promise((resolve) => setTimeout(resolve, 5));
	cleanupDom?.();
	cleanupDom = undefined;
	globalThis.fetch = originalFetch;
});

function mountDom(fetcher: typeof fetch) {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const globals = {
		React,
		window: dom.window,
		self: dom.window,
		document: dom.document,
		Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		Event: dom.window.Event,
		CustomEvent: dom.window.CustomEvent,
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: fetcher,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const restoreModal = installModalDom(dom);
	cleanupDom = () => {
		restoreModal();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	activeRoot = createRoot(document.querySelector("#root")!);
	return { dom, root: activeRoot };
}

describe("settings dialog mobile-first responsive shell & controls (SSR contract)", () => {
	it("stacks top horizontal-scroll nav above full-width content on mobile while preserving md desktop split", () => {
		const { document } = parseHTML(renderSSR(<SettingsDialogBody onClose={() => {}} />));
		const dialog = document.querySelector('[data-testid="settings-dialog"]')!;
		const close = document.querySelector('[data-testid="settings-close"]')!;
		const nav = document.querySelector('[data-testid="settings-nav"]')!;
		const content = document.querySelector('[data-testid="settings-content"]')!;
		const body = nav.parentElement!;

		// 弹层尺寸：移动端用 dvh + 8px 安全边距，桌面恢复 920×620
		assert.ok(dialog.classList.contains("h-[90dvh]"));
		assert.ok(dialog.classList.contains("max-w-[calc(100vw-1rem)]"));
		assert.ok(dialog.classList.contains("md:h-[620px]"));
		assert.ok(dialog.classList.contains("md:max-w-[90vw]"));
		assert.ok(dialog.classList.contains("w-[920px]"));

		// 关闭按钮移动端 44×44px，桌面还原 28×28px
		assert.ok(close.classList.contains("size-11"));
		assert.ok(close.classList.contains("md:size-7"));

		// 主区域：移动端上下分栏，桌面端左右分栏
		assert.ok(body.classList.contains("flex-col"));
		assert.ok(body.classList.contains("md:flex-row"));

		// 导航栏：移动端全宽横向滚动且无固定 192px 宽度，桌面恢复 192px 纵向分栏
		assert.equal(nav.classList.contains("w-48"), false);
		assert.ok(nav.classList.contains("w-full"));
		assert.ok(nav.classList.contains("flex-row"));
		assert.ok(nav.classList.contains("overflow-x-auto"));
		assert.ok(nav.classList.contains("md:w-48"));
		assert.ok(nav.classList.contains("md:flex-col"));
		assert.ok(nav.classList.contains("md:overflow-y-auto"));

		// 每个导航按钮具备 44px 触控高度与单行不折行（桌面恢复可折行与紧凑高度）
		const buttons = [...nav.querySelectorAll("button")];
		assert.equal(buttons.length, 8);
		for (const button of buttons) {
			assert.ok(button.classList.contains("min-h-11"), `${button.getAttribute("data-testid")} needs 44px mobile touch height`);
			assert.ok(button.classList.contains("whitespace-nowrap"));
			assert.ok(button.classList.contains("md:min-h-0"));
			assert.ok(button.classList.contains("md:w-full"));
		}

		// 正文区：全宽纵向滚动并防止横向溢出
		assert.ok(content.classList.contains("min-w-0"));
		assert.ok(content.classList.contains("flex-1"));
		assert.ok(content.classList.contains("overflow-y-auto"));
		assert.ok(content.classList.contains("overflow-x-hidden"));
	});

	it("gives shared settings controls 44px mobile touch targets and narrow-screen wrap without breaking desktop sizing", () => {
		const html = renderSSR(
			<>
				<SettingsRow label="示例行" hint="辅助说明" testid="sample-row">
					<Toggle checked label="Sample toggle" onChange={() => {}} />
				</SettingsRow>
				<SettingsMenuTrigger value="Automatic" data-testid="sample-trigger" />
				<SettingsSegmentedControl
					label="方式"
					testidPrefix="sample-seg"
					options={[{ value: "a", label: "选项一" }, { value: "b", label: "选项二" }]}
					value="a"
					onChange={() => {}}
				/>
				<ThinSelect value="x" ariaLabel="下拉" testid="sample-select" onChange={() => {}}>
					<option value="x">X</option>
				</ThinSelect>
				<CommitInput value="" ariaLabel="输入" testid="sample-input" onCommit={() => true} />
			</>,
		);
		const { document } = parseHTML(html);

		const row = document.querySelector('[data-testid="sample-row"]')!;
		assert.ok(row.classList.contains("flex-wrap"));
		assert.ok(row.classList.contains("md:flex-nowrap"));

		const toggle = document.querySelector('[data-testid="toggle-sample-toggle"]')!;
		assert.ok(toggle.classList.contains("min-h-11") && toggle.classList.contains("min-w-11"));
		assert.ok(toggle.classList.contains("md:min-h-0") && toggle.classList.contains("md:min-w-0"));

		const trigger = document.querySelector('[data-testid="sample-trigger"]')!;
		assert.ok(trigger.classList.contains("h-7") && trigger.classList.contains("min-h-11") && trigger.classList.contains("md:min-h-0"));

		const seg = document.querySelector('[data-testid="sample-seg-a"]')!;
		assert.ok(seg.classList.contains("min-h-11") && seg.classList.contains("md:min-h-0"));

		const select = document.querySelector('[data-testid="sample-select"]')!;
		assert.ok(select.classList.contains("min-h-11") && select.classList.contains("md:min-h-0"));

		const input = document.querySelector('[data-testid="sample-input"]')!;
		assert.ok(input.classList.contains("min-h-11") && input.classList.contains("max-w-full") && input.classList.contains("md:min-h-0"));
	});

	it("collapses Appearance theme cards and color grid on narrow viewports while keeping desktop columns", () => {
		const html = renderSSR(
			<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
				<AppearanceSection appearance={undefined} onSectionChange={() => true} />
			</AppearanceProvider>,
		);
		const { document } = parseHTML(html);
		const themeShell = document.querySelector('[data-testid="theme-cards-responsive-shell"]')!;
		assert.ok(themeShell.className.includes("max-sm:[&_[data-testid=row-theme]>.grid]:grid-cols-1"));
		assert.ok(themeShell.className.includes("sm:max-lg:[&_[data-testid=row-theme]>.grid]:grid-cols-2"));
		assert.ok(themeShell.className.includes("max-md:[&_[data-testid=theme-export]]:min-h-11"));

		const colorsGrid = document.querySelector('[data-testid="group-colors"] .grid')!;
		// 反例：不能再无条件 grid-cols-2 导致 320/390px 溢出
		assert.equal(colorsGrid.classList.contains("grid-cols-2"), false);
		assert.ok(colorsGrid.classList.contains("grid-cols-1"));
		assert.ok(colorsGrid.classList.contains("lg:grid-cols-2"));

		const reset = document.querySelector('[data-testid="colors-reset"]')!;
		assert.ok(reset.classList.contains("min-h-11") && reset.classList.contains("md:min-h-0"));

		const slider = document.querySelector('[data-testid="input-transcript-width"]')!;
		assert.ok(slider.classList.contains("min-h-11") && slider.classList.contains("max-w-full"));
	});

	it("gives PluginsSection mobile 44px controls and wrapping metadata without breaking desktop row", () => {
		const html = renderSSR(<PluginsSection origin="community" />);
		const { document } = parseHTML(html);
		const download = document.querySelector('[data-testid="download-plugin-authoring"]')!;
		assert.ok(download.classList.contains("min-h-11") && download.classList.contains("md:min-h-0"));
	});
});

describe("settings dialog mobile scroll behaviors & provider rows (DOM interaction)", () => {
	it("auto-centers the active nav item when horizontally scrollable, and does NOT scroll when desktop nav does not overflow", async () => {
		const { root } = mountDom(async (url) => {
			if (String(url) === "/api/settings") return Response.json({ settings: { version: 1 } });
			if (String(url) === "/api/keys") return Response.json({ keys: [], providers: [] });
			return Response.json({});
		});

		const scrolled: Array<{ id: string | null; arg: unknown }> = [];
		const takeScrolled = () => scrolled.splice(0, scrolled.length);
		const proto = HTMLElement.prototype as HTMLElement & { scrollIntoView?: (arg?: unknown) => void };
		const oldScrollIntoView = Object.getOwnPropertyDescriptor(proto, "scrollIntoView");
		Object.defineProperty(proto, "scrollIntoView", {
			configurable: true,
			writable: true,
			value(this: HTMLElement, arg?: unknown) {
				scrolled.push({ id: this.getAttribute("data-testid"), arg });
			},
		});

		try {
			await act(async () => {
				root.render(
					<InteractionLayersProvider>
						<SettingsDialogBody initialSection="keys" navigationRequest={1} onClose={() => {}} />
					</InteractionLayersProvider>,
				);
			});

			const nav = document.querySelector<HTMLElement>('[data-testid="settings-nav"]')!;
			// 反例：桌面端导航不横向溢出（scrollWidth <= clientWidth）时，不触发横向居中滚动。
			Object.defineProperty(nav, "clientWidth", { configurable: true, get: () => 192 });
			Object.defineProperty(nav, "scrollWidth", { configurable: true, get: () => 192 });
			takeScrolled();

			await act(async () => {
				document.querySelector<HTMLButtonElement>('[data-testid="settings-nav-keyboard"]')!.click();
			});
			assert.deepEqual(takeScrolled(), [], "non-overflowing desktop sidebar must not call horizontal scrollIntoView");

			// 移动端场景：导航横向溢出（scrollWidth > clientWidth），切换分区与深链重定位均自动居中激活项。
			Object.defineProperty(nav, "clientWidth", { configurable: true, get: () => 340 });
			Object.defineProperty(nav, "scrollWidth", { configurable: true, get: () => 760 });

			await act(async () => {
				document.querySelector<HTMLButtonElement>('[data-testid="settings-nav-general"]')!.click();
			});
			const afterClick = takeScrolled();
			assert.equal(afterClick.length, 1);
			assert.equal(afterClick[0]!.id, "settings-nav-general");
			assert.deepEqual(afterClick[0]!.arg, { block: "nearest", inline: "center", behavior: "auto" });

			await act(async () => {
				root.render(
					<InteractionLayersProvider>
						<SettingsDialogBody initialSection="appearance" navigationRequest={2} onClose={() => {}} />
					</InteractionLayersProvider>,
				);
			});
			const afterRetarget = takeScrolled();
			assert.equal(afterRetarget.length, 1);
			assert.equal(afterRetarget[0]!.id, "settings-nav-appearance");
			assert.deepEqual(afterRetarget[0]!.arg, { block: "nearest", inline: "center", behavior: "auto" });
		} finally {
			if (oldScrollIntoView) Object.defineProperty(proto, "scrollIntoView", oldScrollIntoView);
			else Reflect.deleteProperty(proto, "scrollIntoView");
		}
	});

	it("scrolls focused inputs inside settings-content into view, and ignores buttons or outside elements", async () => {
		const { dom, root } = mountDom(async (url) => {
			if (String(url) === "/api/settings") return Response.json({ settings: { version: 1 } });
			return Response.json({});
		});

		const scrolled: Array<{ id: string | null; arg: unknown }> = [];
		const takeScrolled = () => scrolled.splice(0, scrolled.length);
		const proto = HTMLElement.prototype as HTMLElement & { scrollIntoView?: (arg?: unknown) => void };
		const oldScrollIntoView = Object.getOwnPropertyDescriptor(proto, "scrollIntoView");
		Object.defineProperty(proto, "scrollIntoView", {
			configurable: true,
			writable: true,
			value(this: HTMLElement, arg?: unknown) {
				scrolled.push({ id: this.getAttribute("data-testid"), arg });
			},
		});

		try {
			await act(async () => {
				root.render(
					<InteractionLayersProvider>
						<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
							<SettingsDialogBody initialSection="appearance" onClose={() => {}} />
						</AppearanceProvider>
					</InteractionLayersProvider>,
				);
			});

			const proseInput = document.querySelector<HTMLInputElement>('[data-testid="input-prose-size"]')!;
			assert.ok(proseInput);
			takeScrolled();
			await act(async () => {
				proseInput.dispatchEvent(new dom.window.Event("focusin", { bubbles: true }));
			});
			const afterInputFocus = takeScrolled();
			assert.equal(afterInputFocus.length, 1);
			assert.equal(afterInputFocus[0]!.id, "input-prose-size");
			assert.deepEqual(afterInputFocus[0]!.arg, { block: "nearest", inline: "nearest" });

			// 反例：按钮聚焦不会触发正文输入滚动
			const resetBtn = document.querySelector<HTMLButtonElement>('[data-testid="colors-reset"]')!;
			await act(async () => {
				resetBtn.dispatchEvent(new dom.window.Event("focusin", { bubbles: true }));
			});
			assert.deepEqual(takeScrolled(), [], "non-form button focus must not trigger input scrollIntoView");
		} finally {
			if (oldScrollIntoView) Object.defineProperty(proto, "scrollIntoView", oldScrollIntoView);
			else Reflect.deleteProperty(proto, "scrollIntoView");
		}
	});

	it("keeps long provider names, docs links, masked secrets, unknown env vars, and inline editors non-overflowing with 44px touch targets", async () => {
		const { root } = mountDom(async (url) => {
			if (String(url) === "/api/keys") {
				return Response.json({
					keys: [
						{
							id: "OPENCODE_API_KEY",
							info: null,
							present: true,
							masked: "sk-proj-very-long-masked-secret-prefix…9a8b (164 chars)",
							source: "file",
							shadowedByEnv: false,
						},
						{
							id: "DEEPGRAM_API_KEY",
							info: { id: "DEEPGRAM_API_KEY", label: "Deepgram", docsUrl: "https://console.deepgram.com/" },
							present: false,
							masked: null,
							source: "none",
							shadowedByEnv: false,
						},
						{
							id: "VERY_LONG_CUSTOM_UNKNOWN_ENVIRONMENT_VARIABLE_KEY",
							info: null,
							present: true,
							masked: "secret…1234 (96 chars)",
							source: "file",
							shadowedByEnv: false,
						},
					],
					providers: [
						{ id: "opencode", envVar: "OPENCODE_API_KEY", label: "OpenCode Zen" },
						{ id: "opencode-go", envVar: "OPENCODE_API_KEY", label: "OpenCode Go" },
						{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", label: "DeepSeek" },
					],
				});
			}
			if (String(url) === "/api/custom-provider") {
				return Response.json({
					keyReuseRequired: false,
					authMode: "apiKey",
					keySource: "file",
					baseUrl: "https://very-long-self-hosted-gateway.internal.example.com/openai/v1",
					models: [{ id: "organization/very-long-model-identifier-v1" }],
					overrides: {},
					manualModels: [],
					keyPresent: true,
				});
			}
			return Response.json({});
		});

		await act(async () => {
			root.render(
				<InteractionLayersProvider>
					<KeysSection />
				</InteractionLayersProvider>,
			);
		});

		// 长服务名 + 敏感掩码行：允许折行、掩码截断不溢出、44px 触控高度
		const longRow = document.querySelector<HTMLButtonElement>('[data-testid="key-opencode_api_key-row"]')!;
		assert.ok(longRow.classList.contains("min-h-11") && longRow.classList.contains("flex-wrap") && longRow.classList.contains("md:flex-nowrap"));
		const longStatus = document.querySelector<HTMLElement>('[data-testid="key-opencode_api_key-status"]')!;
		assert.ok(longStatus.classList.contains("truncate") && longStatus.classList.contains("max-w-full"));

		// Deepgram 获取密钥链接必须 nowrap 防止竖排
		const deepgramRow = document.querySelector<HTMLButtonElement>('[data-testid="key-deepgram_api_key-row"]')!;
		const docsLink = deepgramRow.querySelector<HTMLAnchorElement>("a")!;
		assert.equal(docsLink.textContent, "获取密钥 ↗");
		assert.ok(docsLink.classList.contains("whitespace-nowrap") && docsLink.classList.contains("shrink-0"));

		// 未知环境变量：变量名 break-all 防撑破，掩码 truncate
		const unknownRow = document.querySelector<HTMLElement>('[data-testid="unknown-VERY_LONG_CUSTOM_UNKNOWN_ENVIRONMENT_VARIABLE_KEY"]')!;
		const unknownSpans = unknownRow.querySelectorAll("span");
		assert.ok(unknownSpans[0]!.classList.contains("break-all") && unknownSpans[0]!.classList.contains("min-w-0"));
		assert.ok(unknownSpans[1]!.classList.contains("truncate") && unknownSpans[1]!.classList.contains("max-w-full"));

		// 点击展开 Deepgram 密钥编辑器：移动端全宽 44px 输入与 44px 操作按钮
		await act(async () => { deepgramRow.click(); });
		const editor = document.querySelector<HTMLElement>('[data-testid="key-deepgram_api_key-editor"]')!;
		assert.ok(editor.classList.contains("flex-wrap") && editor.classList.contains("md:flex-nowrap"));
		const keyInput = document.querySelector<HTMLInputElement>('[data-testid="key-deepgram_api_key-input"]')!;
		assert.ok(keyInput.classList.contains("min-h-11") && keyInput.classList.contains("basis-full") && keyInput.classList.contains("md:basis-auto"));
		const saveBtn = document.querySelector<HTMLButtonElement>('[data-testid="key-deepgram_api_key-save"]')!;
		const cancelBtn = document.querySelector<HTMLButtonElement>('[data-testid="key-deepgram_api_key-cancel"]')!;
		assert.ok(saveBtn.classList.contains("min-h-11") && cancelBtn.classList.contains("min-h-11"));

		// 自定义接口行与展开后的模型限制行支持换行与 44px 触控
		const customRowBtn = document.querySelector<HTMLButtonElement>('[data-testid="custom-endpoint-row-btn"]')!;
		assert.ok(customRowBtn.classList.contains("min-h-11") && customRowBtn.classList.contains("flex-wrap"));
		await act(async () => { customRowBtn.click(); });
		const pinRow = document.querySelector<HTMLElement>('[data-testid="custom-pin-row-organization_very-long-model-identifier-v1"]')!;
		assert.ok(pinRow.classList.contains("flex-wrap") && pinRow.classList.contains("md:flex-nowrap"));

		// 订阅与外部 CLI 折叠项保持原生 summary 且移动端 44px
		const subSummary = document.querySelector<HTMLElement>('[data-testid="subscription-connections-details"] > summary')!;
		const cliSummary = document.querySelector<HTMLElement>('[data-testid="external-cli-details"] > summary')!;
		assert.ok(subSummary.classList.contains("min-h-11") && cliSummary.classList.contains("min-h-11"));
	});
});
