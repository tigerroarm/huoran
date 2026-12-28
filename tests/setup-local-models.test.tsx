import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import type { ModelCatalogEntry, ModelCatalogHttpResponse, ModelsSettings } from "../src/core/index.ts";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Node: dom.window.Node,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	Event: dom.window.Event,
	KeyboardEvent: dom.window.KeyboardEvent,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
	requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
	cancelAnimationFrame: (id: number) => clearTimeout(id),
});
after(installModalDom(dom));
dom.window.HTMLElement.prototype.scrollIntoView = () => {};

const { SetupDialog } = await import("../components/setup-dialog.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const {
	hasVisionCapability,
	visionCapabilityHint,
	VisionCapabilityNotice,
} = await import("../components/setup-cta.tsx");
const {
	parseLocalModelsResponse,
	resolveSetupRecommendation,
	buildSavedModelsPayload,
} = await import("../components/setup-helpers.ts");

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;

function entry(
	provider: string,
	id: string,
	input: ModelCatalogEntry["input"] = ["text"],
): ModelCatalogEntry {
	return {
		id,
		name: id,
		provider,
		reasoning: false,
		input,
		supportedLevels: ["off"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 32_768,
		maxTokens: 4096,
	};
}

function catalog(
	models: ModelCatalogEntry[],
	providers: Array<{ id: string; envVar: string; keyPresent: boolean }>,
	slots: ModelCatalogHttpResponse["slots"] = { strong: null, cheap: null, vision: null },
): ModelCatalogHttpResponse {
	return {
		models,
		providers,
		slots,
		defaults: null,
		rolePins: {
			researcher: null,
			demoBuilder: null,
			visualMaker: null,
			extractor: null,
			auditor: null,
			sideQuestion: null,
		},
	};
}

async function waitFor(predicate: () => boolean, label = "state") {
	const deadline = Date.now() + 2000;
	while (!predicate()) {
		if (Date.now() > deadline) {
			throw new Error(`Timed out waiting for ${label}; body=${document.body.textContent}`);
		}
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
	}
}

function element(testid: string): HTMLElement {
	const node = document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
	assert.ok(node, `expected ${testid}`);
	return node;
}

async function click(target: HTMLElement) {
	await act(async () => {
		for (const type of ["pointerdown", "pointerup", "click"]) {
			const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
			Object.assign(event, { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, detail: 1 });
			target.dispatchEvent(event);
		}
	});
}

afterEach(async () => {
	await act(async () => { root?.unmount(); });
	root = undefined;
	host?.remove();
	host = undefined;
	globalThis.fetch = originalFetch;
});

describe("setup-helpers — 纯函数契约（本机响应校验、无虚假视觉、保留高级设置）", () => {
	it("parseLocalModelsResponse 严格校验结构，不造假服务且去重模型列表", () => {
		assert.deepEqual(parseLocalModelsResponse({
			services: [
				{ name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", models: ["qwen2.5:7b", " qwen2.5:7b ", ""] },
				{ name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", models: [] },
			],
		}), [
			{ name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", models: ["qwen2.5:7b"] },
			{ name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", models: [] },
		]);
		assert.deepEqual(parseLocalModelsResponse({ services: [] }), []);
		// 反例：格式异常必须返回 null，而非返回假数据。
		assert.equal(parseLocalModelsResponse(null), null);
		assert.equal(parseLocalModelsResponse({}), null);
		assert.equal(parseLocalModelsResponse({ services: [{ name: "", baseUrl: "http://localhost:11434/v1", models: [] }] }), null);
		assert.equal(parseLocalModelsResponse({ services: [{ name: "Ollama", baseUrl: "http://localhost:11434/v1", models: "not-array" }] }), null);
	});

	it("resolveSetupRecommendation 优先采用用户选定的本机模型，且绝不为纯文字 custom 模型分配虚假视觉", () => {
		const qwenText = entry("custom", "qwen2.5:7b", ["text"]);
		const llamaText = entry("custom", "llama3.2:3b", ["text"]);
		const rec = resolveSetupRecommendation([llamaText, qwenText], undefined, "custom", "qwen2.5:7b");
		assert.deepEqual(rec?.strong?.model, { provider: "custom", id: "qwen2.5:7b" });
		assert.deepEqual(rec?.cheap?.model, { provider: "custom", id: "qwen2.5:7b" });
		assert.equal(rec?.vision, undefined);
		assert.equal(Object.hasOwn(rec!, "vision"), false);

		// 对照：当目录明确声明支持图片输入时，才分配视觉槽。
		const qwenVl = entry("custom", "qwen2.5-vl:7b", ["text", "image"]);
		const recVl = resolveSetupRecommendation([qwenVl], undefined, "custom", "qwen2.5-vl:7b");
		assert.deepEqual(recVl?.vision?.model, { provider: "custom", id: "qwen2.5-vl:7b" });
	});

	it("buildSavedModelsPayload 仅要求 strong，省略未选 vision 并保留 cacheRetention", () => {
		assert.equal(buildSavedModelsPayload({}, {}, undefined), null);
		const payload = buildSavedModelsPayload(
			{ strong: { provider: "deepseek", id: "deepseek-chat" } },
			{ strong: "medium" },
			{
				strong: { model: { provider: "deepseek", id: "deepseek-chat" }, cacheRetention: "long" },
				cheap: null,
				vision: null,
			},
		);
		assert.deepEqual(payload, {
			strong: {
				model: { provider: "deepseek", id: "deepseek-chat" },
				thinkingLevel: "medium",
				cacheRetention: "long",
			},
		});
		assert.equal(Object.hasOwn(payload!, "vision"), false);
	});
});

describe("客户端模型能力提示 — 仅在图片场景按需提示启用视觉模型", () => {
	const textCatalog = catalog(
		[entry("deepseek", "deepseek-chat", ["text"])],
		[{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", keyPresent: true }],
		{ strong: { model: { provider: "deepseek", id: "deepseek-chat" } }, cheap: null, vision: null },
	);
	const visionStrongCatalog = catalog(
		[entry("openai", "gpt-5", ["text", "image"])],
		[{ id: "openai", envVar: "OPENAI_API_KEY", keyPresent: true }],
		{ strong: { model: { provider: "openai", id: "gpt-5" } }, cheap: null, vision: null },
	);
	const explicitVisionCatalog = catalog(
		[entry("deepseek", "deepseek-chat", ["text"]), entry("custom", "local-vlm", ["text"])],
		[{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", keyPresent: true }],
		{
			strong: { model: { provider: "deepseek", id: "deepseek-chat" } },
			cheap: null,
			vision: { model: { provider: "custom", id: "local-vlm" } },
		},
	);

	it("纯文字提问不提示；携带图片且缺少视觉能力时提示；具备视觉能力后消失", () => {
		assert.equal(hasVisionCapability(undefined), true, "加载中不误报");
		assert.equal(hasVisionCapability(textCatalog), false);
		assert.equal(hasVisionCapability(visionStrongCatalog), true);
		assert.equal(hasVisionCapability(explicitVisionCatalog), true);

		assert.equal(visionCapabilityHint(textCatalog, false), null, "纯文字场景不提示视觉");
		assert.match(visionCapabilityHint(textCatalog, true) ?? "", /启用视觉模型/);
		assert.equal(visionCapabilityHint(visionStrongCatalog, true), null);
		assert.equal(visionCapabilityHint(explicitVisionCatalog, true), null);

		assert.equal(renderToStaticMarkup(<VisionCapabilityNotice needsImage={false} catalog={textCatalog} />), "");
		const html = renderToStaticMarkup(
			<VisionCapabilityNotice needsImage catalog={textCatalog} onEnableVision={() => {}} />,
		);
		assert.ok(html.includes('data-testid="vision-capability-notice"'));
		assert.ok(html.includes('data-testid="vision-capability-enable"'));
		assert.ok(html.includes("启用视觉模型"));
		assert.equal(renderToStaticMarkup(<VisionCapabilityNotice needsImage catalog={visionStrongCatalog} />), "");
	});

	it("向导以 reason=vision 打开时展示视觉启用提示，且仍允许清除或保留视觉槽", async () => {
		const writes: ModelsSettings[] = [];
		globalThis.fetch = async (input, init) => {
			const path = new URL(String(input), "http://localhost").pathname;
			if (path === "/api/keys") return Response.json({ providers: [], keys: [] });
			if (path === "/api/models") return Response.json(textCatalog);
			if (path === "/api/settings/models" && init?.method === "PUT") {
				writes.push(JSON.parse(String(init.body)) as ModelsSettings);
				return Response.json({ ok: true });
			}
			throw new Error(`Unexpected request: ${path}`);
		};
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () => {
			root!.render(
				<InteractionLayersProvider>
					<SetupDialog open reason="vision" onClose={() => {}} onDone={() => {}} />
				</InteractionLayersProvider>,
			);
		});
		await waitFor(() => Boolean(document.querySelector('[data-testid="setup-stage-pickers"]')), "pickers");
		assert.ok(element("setup-vision-prompt"));
		assert.match(element("setup-vision-prompt").textContent ?? "", /需要视觉模型/);
		assert.equal(element("setup-save").hasAttribute("disabled"), false);
		await click(element("setup-save"));
		await waitFor(() => writes.length === 1, "save");
		assert.equal(writes[0]?.vision, undefined);
	});
});

describe("本机模型手动检测与 /api/custom-provider 连接", () => {
	it("打开向导及进入本机模型面板绝不自动探测；手动检测并选中模型后经 /api/custom-provider 连接并完成无 vision 自动配置", async () => {
		const calls: Array<{ method: string; path: string; body?: unknown; ifMatch?: string | null }> = [];
		let connectedModel: string | null = null;
		let completed = 0;
		const modelWrites: ModelsSettings[] = [];

		globalThis.fetch = async (input, init) => {
			const method = init?.method ?? "GET";
			const path = new URL(String(input), "http://localhost").pathname;
			const headers = new Headers(init?.headers);
			calls.push({
				method,
				path,
				body: init?.body ? JSON.parse(String(init.body)) : undefined,
				ifMatch: headers.get("if-match"),
			});
			if (path === "/api/keys") return Response.json({ providers: [{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", label: "DeepSeek" }], keys: [] });
			if (path === "/api/models") {
				return Response.json(
					connectedModel
						? catalog(
							[entry("custom", "other-local", ["text"]), entry("custom", connectedModel, ["text"])],
							[{ id: "custom", envVar: "CUSTOM_OPENAI_API_KEY", keyPresent: true }],
						)
						: catalog([], [{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", keyPresent: false }]),
				);
			}
			if (path === "/api/huoran/local-models") {
				return Response.json({
					services: [
						{ name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", models: ["other-local", "qwen2.5:7b"] },
					],
				});
			}
			if (path === "/api/custom-provider" && method === "GET") {
				return Response.json(
					{ baseUrl: "", authMode: "keyless", keySource: "none", keyPresent: false, models: [], overrides: {}, manualModels: [] },
					{ headers: { etag: '"rev-local-1"' } },
				);
			}
			if (path === "/api/custom-provider" && method === "POST") {
				const body = JSON.parse(String(init?.body)) as { manualModels?: string };
				connectedModel = body.manualModels ?? null;
				return Response.json({ ok: true, models: [{ id: connectedModel }] }, { headers: { etag: '"rev-local-2"' } });
			}
			if (path === "/api/settings/models" && method === "PUT") {
				modelWrites.push(JSON.parse(String(init?.body)) as ModelsSettings);
				return Response.json({ ok: true });
			}
			throw new Error(`Unexpected request: ${method} ${path}`);
		};

		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () => {
			root!.render(
				<InteractionLayersProvider>
					<SetupDialog open onClose={() => {}} onDone={() => { completed++; }} />
				</InteractionLayersProvider>,
			);
		});
		await waitFor(() => Boolean(document.querySelector('[data-testid="setup-stage-keys"]')), "keys");
		// 断言 1：打开向导后绝不自动调用 /api/huoran/local-models。
		assert.equal(calls.some((c) => c.path === "/api/huoran/local-models"), false);

		await click(element("setup-local-models-entry"));
		assert.ok(element("setup-local-models-panel"));
		assert.ok(element("setup-local-models-idle"));
		// 断言 2：仅点击进入面板也不得自动探测，必须用户主动点检测按钮。
		assert.equal(calls.some((c) => c.path === "/api/huoran/local-models"), false);
		assert.equal(element("setup-local-models-connect").hasAttribute("disabled"), true);

		await click(element("setup-local-models-detect"));
		await waitFor(() => Boolean(document.querySelector('[data-testid="setup-local-model-0-1"]')), "detected models");
		assert.equal(calls.filter((c) => c.path === "/api/huoran/local-models").length, 1);

		await click(element("setup-local-model-0-1"));
		assert.equal(element("setup-local-model-0-1").getAttribute("aria-checked"), "true");
		assert.equal(element("setup-local-models-connect").hasAttribute("disabled"), false);

		await click(element("setup-local-models-connect"));
		await waitFor(() => modelWrites.length === 1 && completed === 1, "auto-config after local connect");

		const postCall = calls.find((c) => c.path === "/api/custom-provider" && c.method === "POST");
		assert.ok(postCall, "必须通过既有 POST /api/custom-provider 连接");
		assert.equal(postCall.ifMatch, '"rev-local-1"');
		assert.deepEqual(postCall.body, {
			baseUrl: "http://127.0.0.1:11434/v1",
			authMode: "keyless",
			reuseKey: false,
			manualModels: "qwen2.5:7b",
		});
		assert.deepEqual(modelWrites[0]?.strong?.model, { provider: "custom", id: "qwen2.5:7b" });
		assert.equal(modelWrites[0]?.vision, undefined);
		assert.equal(Object.hasOwn(modelWrites[0]!, "vision"), false);
	});

	it("检测为空不造假结果；检测失败与连接失败均可恢复重试或改用自定义接口", async () => {
		let detectAttempt = 0;
		let connectAttempt = 0;
		let etagSeq = 0;
		let connected = false;
		let completed = 0;

		globalThis.fetch = async (input, init) => {
			const method = init?.method ?? "GET";
			const path = new URL(String(input), "http://localhost").pathname;
			if (path === "/api/keys") return Response.json({ providers: [], keys: [] });
			if (path === "/api/models") {
				return Response.json(
					connected
						? catalog([entry("custom", "deepseek-r1:8b", ["text"])], [{ id: "custom", envVar: "CUSTOM_OPENAI_API_KEY", keyPresent: true }])
						: catalog([], []),
				);
			}
			if (path === "/api/huoran/local-models") {
				detectAttempt++;
				if (detectAttempt === 1) return Response.json({ error: "本地扫描服务暂不可用" }, { status: 503 });
				if (detectAttempt === 2) return Response.json({ services: [] });
				return Response.json({
					services: [{ name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", models: ["deepseek-r1:8b"] }],
				});
			}
			if (path === "/api/custom-provider" && method === "GET") {
				etagSeq++;
				return Response.json(
					{ baseUrl: "", authMode: "keyless", keySource: "none", keyPresent: false, models: [], overrides: {}, manualModels: [] },
					{ headers: { etag: `"etag-${etagSeq}"` } },
				);
			}
			if (path === "/api/custom-provider" && method === "POST") {
				connectAttempt++;
				if (connectAttempt === 1) return Response.json({ error: "连接被本地服务拒绝" }, { status: 502 });
				connected = true;
				return Response.json({ ok: true, models: [{ id: "deepseek-r1:8b" }] }, { headers: { etag: '"etag-done"' } });
			}
			if (path === "/api/settings/models" && method === "PUT") {
				return Response.json({ ok: true });
			}
			throw new Error(`Unexpected request: ${method} ${path}`);
		};

		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () => {
			root!.render(
				<InteractionLayersProvider>
					<SetupDialog open onClose={() => {}} onDone={() => { completed++; }} />
				</InteractionLayersProvider>,
			);
		});
		await waitFor(() => Boolean(document.querySelector('[data-testid="setup-stage-keys"]')), "keys");
		await click(element("setup-local-models-entry"));

		// 第 1 次检测失败：展示错误且不显示假模型。
		await click(element("setup-local-models-detect"));
		await waitFor(() => Boolean(document.querySelector('[data-testid="setup-local-models-error"]')), "detect error");
		assert.match(element("setup-local-models-error").textContent ?? "", /本地扫描服务暂不可用/);
		assert.equal(document.querySelector('[data-testid="setup-local-models-list"]'), null);

		// 第 2 次检测返回空：明确空态，无假结果，连接按钮仍禁用。
		await click(element("setup-local-models-detect"));
		await waitFor(() => Boolean(document.querySelector('[data-testid="setup-local-models-empty"]')), "empty");
		assert.equal(document.querySelector('[data-testid="setup-local-models-list"]'), null);
		assert.equal(element("setup-local-models-connect").hasAttribute("disabled"), true);

		// 可一键切到自定义接口再返回。
		await click(element("setup-local-models-fallback-custom"));
		await waitFor(() => Boolean(document.querySelector('[data-testid="custom-baseurl-input"]')), "custom fallback");
		await click(element("custom-cancel"));
		await click(element("setup-local-models-entry"));

		// 第 3 次检测成功，连接首次失败保留选中状态，再次点击连接成功恢复。
		await click(element("setup-local-models-detect"));
		await waitFor(() => Boolean(document.querySelector('[data-testid="setup-local-model-0-0"]')), "found model");
		await click(element("setup-local-model-0-0"));
		await click(element("setup-local-models-connect"));
		await waitFor(() => Boolean(document.querySelector('[data-testid="setup-local-models-error"]')), "connect error");
		assert.match(element("setup-local-models-error").textContent ?? "", /连接被本地服务拒绝/);
		assert.equal(element("setup-local-model-0-0").getAttribute("aria-checked"), "true", "失败后保留已选模型");
		assert.equal(element("setup-local-models-connect").hasAttribute("disabled"), false);

		await click(element("setup-local-models-connect"));
		await waitFor(() => completed === 1, "retry connect succeeded");
		assert.equal(connectAttempt, 2);
		assert.ok(etagSeq >= 2, "重试连接重新获取最新 ETag");
	});
});
