/**
 * The zero-keys wave's pure seams (owner-locked over Platform's 66dbea9
 * key-presence gate, 2026-09-25): the provider-key truth (hasProviderKey
 * — tool keys don't count, they unlock no models), the pill's SSR shape,
 * and the SetupDialog's self-contained first-key screen (the dialog STAYS
 * MOUNTED after a save; these pins hold the screen's structure).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { hasProviderKey, strongKeyless, ZeroKeysPill } from "../components/setup-cta.tsx";
import type { ModelCatalogResponse } from "../src/core/index.ts";
import { SetupKeysBody } from "../components/setup-dialog.tsx";
import { providerMenuResults } from "../components/settings/model-menu.tsx";
import { CUSTOM_PROVIDER_INFO } from "../components/settings/keys-section.tsx";
import { DICTATION_KEYLESS, DEEPGRAM_KEY_ID } from "../components/dictation.tsx";
import type { AuthKeyStatus } from "../src/core/auth-keys.ts";
import type { ProviderKeyInfo } from "../components/settings/keys-section.tsx";

const status = (id: string, present: boolean, source: AuthKeyStatus["source"] = present ? "file" : "none"): AuthKeyStatus => ({
	id,
	info: null,
	present,
	masked: present ? "…ab12 (64 chars)" : null,
	source,
	shadowedByEnv: false,
});

const PROVIDERS: ProviderKeyInfo[] = [
	{ id: "openrouter", envVar: "OPENROUTER_API_KEY", label: "OpenRouter" },
	{ id: "anthropic", envVar: "ANTHROPIC_API_KEY", label: "Anthropic" },
	{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", label: "DeepSeek" },
];

describe("provider selection order", () => {
	it("domestic and common providers lead while custom stays searchable", () => {
		const providers = [...PROVIDERS, CUSTOM_PROVIDER_INFO];
		assert.deepEqual(providerMenuResults("", providers).map(p => p.id), ["deepseek", "openrouter", "anthropic", "custom"]);
		assert.deepEqual(providerMenuResults("自定义", providers).map(p => p.id), ["custom"]);
		assert.deepEqual(providerMenuResults("OpenRouter", providers).map(p => p.id), ["openrouter"]);
	});
});

describe("hasProviderKey — the zero-keys pill's truth", () => {
	it("a present provider key (env or file) is a key", () => {
		assert.equal(hasProviderKey([status("OPENROUTER_API_KEY", true, "env")], PROVIDERS), true);
		assert.equal(hasProviderKey([status("ANTHROPIC_API_KEY", true, "file")], PROVIDERS), true);
	});

	it("a TOOL key alone does not count — Deepgram unlocks no models", () => {
		// Deepgram is not in the providers roster: it must never suppress the pill.
		assert.equal(hasProviderKey([status("DEEPGRAM_API_KEY", true)], PROVIDERS), false);
	});

	it("absent provider keys = zero keys (the pill shows)", () => {
		assert.equal(hasProviderKey([status("OPENROUTER_API_KEY", false)], PROVIDERS), false);
		assert.equal(hasProviderKey([], PROVIDERS), false);
	});
});

describe("ZeroKeysPill — the composer-hoisted notice", () => {
	it("the pill takes the CTA's chrome with its own testid and copy", () => {
		const html = renderToStaticMarkup(createElement(ZeroKeysPill, { onOpen: () => {} }));
		assert.ok(html.includes('data-testid="setup-cta-keys"'));
		assert.match(html, />添加模型服务密钥<\/button>/);
		assert.doesNotMatch(html, /chats start|—/);
		// the models CTA's testid must not appear on the keys pill
		assert.ok(!html.includes('data-testid="setup-cta"'));
	});
});

describe("SetupKeysBody — stage 1's self-contained first-key screen", () => {
	const base = {
		value: "",
		saving: false,
		error: null,
		menuOpen: false,
		onToggleMenu: () => {},
		onPick: () => {},
		onValue: () => {},
		onSave: () => {},
		menuAnchor: { current: null },
	};

	it("before a pick: the provider trigger, no key input yet", () => {
		const html = renderToStaticMarkup(
			createElement(SetupKeysBody, { ...base, providers: PROVIDERS, provider: null }),
		);
		assert.ok(!html.includes('data-testid="chatgpt-login"'), "subscription login stays out of first-run setup");
		assert.doesNotMatch(html, /chatgpt-privacy-notice|OpenAI privacy|Manage usage/);
		assert.ok(html.includes("第一步 · 连接服务"));
		assert.ok(html.includes("选择你的模型服务"));
		assert.ok(html.includes("联网搜索已内置"));
		// 精简重复的三步说明，避免挤占手机首屏。
		assert.ok(!html.includes("三步开始使用"));
		assert.ok(html.indexOf('data-testid="setup-secondary-entries"') < html.indexOf('data-testid="setup-provider-grid"'), "本机与示范课入口排在服务列表之前");
		assert.ok(html.indexOf('data-testid="setup-provider-deepseek"') < html.indexOf('data-testid="setup-provider-openrouter"'));
		assert.ok(html.indexOf('data-testid="setup-provider-openrouter"') < html.indexOf('data-testid="setup-provider-anthropic"'));
		assert.ok(html.indexOf('data-testid="setup-provider-anthropic"') < html.indexOf('data-testid="setup-provider-custom"'));
		assert.ok(html.indexOf('data-testid="setup-provider-custom"') < html.indexOf('data-testid="setup-key-provider"'));
		assert.doesNotMatch(html, /setup-featured|使用 DeepSeek API 密钥|OpenAI 兼容接口 · 本地或自建服务/);
		assert.doesNotMatch(html, /data-testid="setup-subscription-options"/);
		assert.doesNotMatch(html, /ChatGPT · Copilot · Grok/);
		assert.doesNotMatch(html, /First, add|keys unlock|—/);
		assert.ok(html.includes('data-testid="setup-key-provider"'));
		assert.ok(html.includes("查看全部服务商"));
		assert.ok(html.includes('data-testid="setup-local-models-entry"'));
		assert.ok(html.includes("本机模型"));
		assert.ok(html.includes('data-testid="setup-demo-link"'));
		assert.ok(html.includes('href="/demo"'));
		assert.ok(html.includes("免费示范课"));
		assert.ok(!html.includes('data-testid="setup-key-input"'), "no paste field before a provider is picked");
	});

	it("after a pick: the paste input + Save join", () => {
		const html = renderToStaticMarkup(
			createElement(SetupKeysBody, { ...base, providers: PROVIDERS, provider: PROVIDERS[0]! }),
		);
		assert.ok(html.includes('data-testid="setup-key-input"'));
		assert.match(html, /type="password"/);
		assert.ok(html.includes('data-testid="setup-key-save"'));
		assert.ok(html.includes("保存并自动配置"));
		assert.ok(html.includes("粘贴 API 密钥…"));
		assert.ok(html.includes("OpenRouter API 密钥"));
		assert.ok(html.includes("OpenRouter"), "the chosen provider's label rides the trigger");
		assert.ok(html.includes('href="https://openrouter.ai/keys"'));
	});

	it("with verification available: verify-and-start is primary, save-only stays secondary, and billing is disclosed", () => {
		const html = renderToStaticMarkup(
			createElement(SetupKeysBody, {
				...base,
				providers: PROVIDERS,
				provider: PROVIDERS[0]!,
				onSaveAndVerify: () => {},
			}),
		);
		assert.ok(html.includes('data-testid="setup-key-save-verify"'));
		assert.match(html, /data-variant="default"[^>]*data-testid="setup-key-save-verify"/);
		assert.ok(html.includes("验证并开始"));
		assert.ok(html.includes('data-testid="setup-key-save"'));
		assert.match(html, /data-variant="outline"[^>]*data-testid="setup-key-save"/);
		assert.ok(html.includes("仅保存并自动配置"));
		assert.ok(html.includes('data-testid="setup-key-verify-disclosure"'));
		assert.ok(html.includes("会发送一条极短测试消息，可能消耗少量额度"));
		assert.ok(html.includes("不会发送你的问题或教材"));
		assert.ok(html.includes('data-testid="setup-provider-docs"'));
		assert.match(html, /data-testid="setup-provider-docs"[^>]*class="[^"]*min-h-11/);
	});

	it("a shape-gate 400 keeps its line inline — no Settings round-trip chrome", () => {
		const html = renderToStaticMarkup(
			createElement(SetupKeysBody, {
				...base,
				providers: PROVIDERS,
				provider: PROVIDERS[0]!!,
				error: "Expected 20+ characters",
			}),
		);
		assert.ok(html.includes('data-testid="setup-key-error"'));
		assert.ok(html.includes("Expected 20+ characters"));
		// the old "Open Keys settings" round-trip died with the self-contained screen
		assert.ok(!html.includes("setup-open-keys"));
	});
});

describe("the dictation keyless seam (owner dictation trio)", () => {
	it("the client-authored short line — not the route's dev-speak", () => {
		assert.equal(DICTATION_KEYLESS, "语音输入需要配置 Deepgram 密钥");
	});

	it("the Deepgram row id matches the keys store (KeysSection openRow)", () => {
		assert.equal(DEEPGRAM_KEY_ID, "DEEPGRAM_API_KEY");
	});
});
/** A minimal catalog double — only the two halves the strong-keyless guard
 *  reads: the strong pin and the present-key providers list. */
const catalog = (strongProvider: string | null, ...keyedProviders: string[]): ModelCatalogResponse => ({
	models: [],
	defaults: null,
	rolePins: {
		researcher: null,
		demoBuilder: null,
		visualMaker: null,
		extractor: null,
		auditor: null,
		sideQuestion: null,
	},
	slots: {
		strong: strongProvider
			? { model: { provider: strongProvider, id: `${strongProvider}/model` }, thinkingLevel: "low" }
			: null,
		cheap: null,
		vision: null,
	},
	providers: keyedProviders.map((id) => ({ id, envVar: `${id.toUpperCase()}_API_KEY`, keyPresent: true })),
});

describe("strongKeyless — the pre-send guard's truth (owner interlude, no-orphan-chats)", () => {
	it("strong pinned to a provider whose key is gone: the guard FIRES", () => {
		// keys exist generally (anthropic), but the strong slot pins openrouter
		assert.equal(strongKeyless(catalog("openrouter", "anthropic")), true);
		// no keys at all with a strong pin: also keyless (guard case 1 fires too)
		assert.equal(strongKeyless(catalog("openrouter")), true);
	});

	it("strong provider's key present: the guard does NOT fire — the normal send path stays open", () => {
		assert.equal(strongKeyless(catalog("openrouter", "openrouter", "anthropic")), false);
		// belt check: a provider row never counts when keyPresent is false
		const lying = catalog("openrouter", "openrouter", "anthropic");
		lying.providers[0]!.keyPresent = false;
		assert.equal(strongKeyless(lying), true);
	});

	it("no strong pin (the models guard owns that case) or catalog not loaded: false — the server gate remains the belt", () => {
		assert.equal(strongKeyless(catalog(null, "openrouter")), false);
		assert.equal(strongKeyless(undefined), false);
	});
});
