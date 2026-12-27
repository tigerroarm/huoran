import "./radix-dom-bootstrap.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import test from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Chat } from "../components/chat.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { readPathInput } from "../components/path-input-dom.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const MODEL = {
	id: "deepseek-chat",
	name: "DeepSeek Chat",
	provider: "deepseek",
	reasoning: false,
	input: ["text"],
	supportedLevels: ["medium"],
	cost: null,
	contextWindow: 8192,
	maxTokens: 1024,
};

const READY_CATALOG = {
	models: [MODEL],
	defaults: { model: { provider: "deepseek", id: "deepseek-chat" } },
	rolePins: {},
	slots: {
		strong: { model: { provider: "deepseek", id: "deepseek-chat" }, thinkingLevel: "medium" },
		cheap: null,
		vision: null,
	},
	providers: [{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", keyPresent: true }],
};

// 配置过主力槽，但它的密钥被删了；另一个服务商仍有密钥（zeroKeys 为 false）。
const DELETED_KEY_CATALOG = {
	...READY_CATALOG,
	providers: [
		{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", keyPresent: false },
		{ id: "openrouter", envVar: "OPENROUTER_API_KEY", keyPresent: true },
	],
};

const EMPTY_CATALOG = {
	models: [],
	defaults: null,
	rolePins: {},
	slots: { strong: null, cheap: null, vision: null },
	providers: [],
};

function owedRecord(): LhMessage[] {
	const spec = {
		version: 1,
		title: "读懂速度表",
		layout: "focus",
		blocks: [
			{ type: "explain", title: "核心直觉", body: "能区分某一时刻与一段时间的车速。" },
			{
				type: "quiz",
				question: "第 3 秒这一时刻显示的车速属于哪种速度？",
				options: ["平均速度", "瞬时速度", "总路程"],
				answer: "B",
				explanation: "瞬时速度对应某一时刻。",
			},
		],
	};
	return [
		{
			...fauxAssistantMessage("", { stopReason: "toolUse" }),
			id: "m_study",
			content: [fauxToolCall("study_ui", { title: spec.title, layout: "focus", blocks: spec.blocks } as never, { id: "call_study" })],
		} as unknown as LhMessage,
		{
			id: "r_study",
			role: "toolResult",
			toolCallId: "call_study",
			toolName: "study_ui",
			content: [{ type: "text", text: "ok" }],
			details: spec as never,
			isError: false,
			timestamp: 2,
		} as unknown as LhMessage,
	];
}

async function settle(rounds = 8) {
	for (let i = 0; i < rounds; i++) {
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
	}
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
	const start = Date.now();
	for (;;) {
		if (predicate()) return;
		if (Date.now() - start > timeoutMs) assert.fail("timed out waiting for fixture state");
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
	}
}

test("offline old chat stays readable, never auto-fires, and resumes only on explicit continue after connecting", async () => {
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });

	const state = {
		catalog: EMPTY_CATALOG as unknown,
		messages: owedRecord(),
		posts: [] as unknown[],
	};
	let holdModels = true;
	let releaseModels!: () => void;
	const modelsGate = new Promise<void>((resolve) => { releaseModels = resolve; });

	const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		const method = init?.method ?? "GET";
		if (url === "/api/models") {
			if (holdModels) await modelsGate;
			return Response.json(state.catalog);
		}
		if (url === "/api/settings") {
			const strong = (state.catalog as { slots?: { strong?: unknown } }).slots?.strong;
			return Response.json({ settings: strong ? { models: { strong } } : null });
		}
		if (url === "/api/chats/one") return Response.json({ id: "one", messages: state.messages });
		if (url === "/api/chats/one?view=stats") return Response.json({ turns: [], pricing: undefined });
		if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
		if (url === "/api/chats/one/stream") return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
		if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
		if (url === "/api/keys") return Response.json({ providers: [{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", label: "DeepSeek" }], keys: [] });
		if (url === "/api/chat" && method === "POST") {
			const body = JSON.parse(String(init?.body)) as { input?: { type?: string } };
			state.posts.push(body);
			if (body.input?.type === "continue") {
				state.messages = [
					...state.messages,
					{ ...fauxAssistantMessage("继续讲解速度表。"), id: "m_reply" } as LhMessage,
				];
			}
			return Response.json({ ok: true });
		}
		assert.fail(`Unexpected fixture request: ${method} ${url}`);
	}) as typeof globalThis.fetch;

	const prepareDom = (dom: ReturnType<typeof import("linkedom").parseHTML>) => {
		const prototype = dom.window.HTMLElement.prototype;
		const saved = [
			[dom.window, "location"],
			[dom.window, "localStorage"],
			[prototype, "getAnimations"],
			[prototype, "offsetWidth"],
		].map(([object, key]) => ({
			object: object as object,
			key: key as string,
			descriptor: Object.getOwnPropertyDescriptor(object, key as string),
		}));
		const values = new Map<string, string>();
		Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
		Object.defineProperty(dom.window, "localStorage", {
			configurable: true,
			value: {
				getItem: (key: string) => values.get(key) ?? null,
				setItem: (key: string, value: string) => values.set(key, value),
				removeItem: (key: string) => values.delete(key),
			},
		});
		Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
		Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
		return () => {
			for (const { object, key, descriptor } of saved) {
				if (descriptor) Object.defineProperty(object, key, descriptor);
				else Reflect.deleteProperty(object, key);
			}
		};
	};

	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		// ⓪ 已配置用户打开旧会话：目录未落定前等待密钥真值，确认后用自动续讲发一次。
		state.catalog = READY_CATALOG;
		state.messages = owedRecord();
		state.posts = [];
		fixture = await mountPluginChrome({ activate() {} }, (
			<Chat chatId="one" title="读懂速度表" initialMessages={owedRecord()} initialConfigured />
		), { pathname: "/chat/one", fetch: fetchMock, prepareDom });
		await settle();
		assert.equal(state.posts.length, 0, "目录未加载时先等待密钥真值，不抢发请求");
		holdModels = false;
		await act(async () => { releaseModels(); });
		await waitFor(() => state.posts.length === 1);
		assert.deepEqual(state.posts[0], { chatId: "one", input: { type: "continue" } });
		await settle();
		assert.equal(state.posts.length, 1, "已配置用户自动续讲只发一次");
		// 把共享目录缓存切回未配置，供下一个场景从冷启动状态开始。
		state.catalog = EMPTY_CATALOG;
		await act(async () => { notifySettingsSaved("keys"); });
		await settle();
		state.messages = owedRecord();
		state.posts = [];
		await fixture.close();
		fixture = undefined;

		// ① 未配模型打开旧会话：展示图文讲解/测验，绝不自动 POST 或弹出设置框。
		fixture = await mountPluginChrome({ activate() {} }, (
			<Chat chatId="one" title="读懂速度表" initialMessages={owedRecord()} initialConfigured={false} />
		), { pathname: "/chat/one", fetch: fetchMock, prepareDom });
		await waitFor(() => !!fixture!.document.querySelector('[data-testid="setup-cta-keys"]'));
		await settle();
		assert.equal(state.posts.length, 0, "未配模型打开旧聊天不得自动发起请求");
		assert.equal(fixture.document.querySelector('[data-testid="setup-dialog"]'), null, "未配模型打开旧聊天不得自动弹窗");
		assert.ok(fixture.document.querySelector('[data-testid="study-ui-card"]'), "无需模型的讲解保持可读");
		assert.ok(fixture.document.querySelector('[data-testid="setup-cta-keys"]'), "保留现有连接引导 CTA");

		// ② 显式发送缺模型：保留草稿并打开连接引导（沿用现有 503/预检行为）。
		const editor = fixture.document.querySelector<HTMLElement>('[data-testid="composer"] [data-file-path-input]');
		assert.ok(editor);
		await act(async () => {
			editor.replaceChildren(fixture!.document.createTextNode("我的问题还在"));
			editor.dispatchEvent(new window.Event("input", { bubbles: true }));
		});
		assert.equal(readPathInput(editor).trim(), "我的问题还在");
		assert.equal(fixture.document.querySelector<HTMLButtonElement>('button[aria-label="发送"]')?.disabled, false);
		await act(async () => { fixture!.document.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
		await waitFor(() => !!fixture!.document.querySelector('[data-testid="setup-dialog"]'));
		assert.equal(state.posts.length, 0, "零密钥显式发送走连接预检，不发必然失败的请求");
		assert.equal(readPathInput(editor).trim(), "我的问题还在", "显式发送缺模型仍保留草稿");
		const closeSetup = fixture.document.querySelector<HTMLButtonElement>('[data-testid="setup-close"]');
		assert.ok(closeSetup);
		await fixture.click(closeSetup);
		await waitFor(() => !fixture!.document.querySelector('[data-testid="setup-dialog"]'));

		// ③ 学生主动连好模型：不自动续讲，出现不打扰阅读的短操作；点击后才恢复。
		state.catalog = READY_CATALOG;
		await act(async () => { notifySettingsSaved("keys"); });
		await waitFor(() => !!fixture!.document.querySelector('[data-testid="continue-owed"]'));
		await settle();
		assert.equal(state.posts.length, 0, "连好模型本身不得自动补发续讲");
		const continueButton = fixture.document.querySelector<HTMLButtonElement>('[data-testid="continue-owed"]');
		assert.ok(continueButton);
		assert.match(continueButton.textContent ?? "", /继续上次讲解/);
		await fixture.click(continueButton);
		await waitFor(() => state.posts.length === 1);
		assert.deepEqual(state.posts[0], { chatId: "one", input: { type: "continue" } });
		await settle();
		assert.equal(state.posts.length, 1, "显式继续只发一次");
		assert.equal(readPathInput(editor).trim(), "我的问题还在", "续讲不清空学生的输入草稿");
		// 让模块级目录缓存同步到“密钥已删”的真值，再重开旧会话。
		state.catalog = DELETED_KEY_CATALOG;
		await act(async () => { notifySettingsSaved("keys"); });
		await settle();
		await fixture.close();
		fixture = undefined;

		// ④ 打开旧聊天时主力服务的密钥已被删除（即使别的服务商还有密钥）：
		//    目录真值确认后同样不得自动发请求或弹窗；重连后仍须显式继续。
		state.messages = owedRecord();
		state.posts = [];
		fixture = await mountPluginChrome({ activate() {} }, (
			<Chat chatId="one" title="读懂速度表" initialMessages={owedRecord()} initialConfigured />
		), { pathname: "/chat/one", fetch: fetchMock, prepareDom });
		await waitFor(() => !!fixture!.document.querySelector('[data-testid="study-ui-card"]'));
		await settle();
		assert.equal(state.posts.length, 0, "目录确认密钥缺失时不得自动发起必然失败的请求");
		assert.equal(fixture.document.querySelector('[data-testid="setup-dialog"]'), null);
		state.catalog = READY_CATALOG;
		await act(async () => { notifySettingsSaved("keys"); });
		await waitFor(() => !!fixture!.document.querySelector('[data-testid="continue-owed"]'));
		assert.equal(state.posts.length, 0, "重连模型本身不得自动补发续讲");
		await fixture.click(fixture.document.querySelector<HTMLButtonElement>('[data-testid="continue-owed"]')!);
		await waitFor(() => state.posts.length === 1);
		assert.deepEqual(state.posts[0], { chatId: "one", input: { type: "continue" } });
		await settle();
		await fixture.close();
		fixture = undefined;

		// ⑤ 已配置用户在目录加载/同步后仍保留自动续讲，且只发一次。
		state.messages = owedRecord();
		state.posts = [];
		fixture = await mountPluginChrome({ activate() {} }, (
			<Chat chatId="one" title="读懂速度表" initialMessages={owedRecord()} initialConfigured />
		), { pathname: "/chat/one", fetch: fetchMock, prepareDom });
		await waitFor(() => state.posts.length === 1);
		assert.deepEqual(state.posts[0], { chatId: "one", input: { type: "continue" } });
		await settle();
		assert.equal(state.posts.length, 1, "已配置用户自动续讲不得重复");
		assert.equal(fixture.document.querySelector('[data-testid="setup-dialog"]'), null);
	} finally {
		if (fixture) await fixture.close();
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver);
		else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
});
