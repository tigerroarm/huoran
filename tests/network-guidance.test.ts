import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SessionModel, requestTimeZone } from "../components/session-core.ts";
import { SessionStarter } from "../components/start-session.ts";
import {
	NETWORK_FAILURE_GUIDANCE,
	OFFLINE_FAILURE_GUIDANCE,
	markFetchFailure,
	networkFailureGuidance,
	userFacingErrorMessage,
} from "../components/network-failure.ts";

async function withNavigator(value: Record<string, unknown> | undefined, run: () => Promise<void> | void) {
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
	Object.defineProperty(globalThis, "navigator", { configurable: true, writable: true, value });
	try {
		await run();
	} finally {
		if (descriptor) Object.defineProperty(globalThis, "navigator", descriptor);
		else Reflect.deleteProperty(globalThis, "navigator");
	}
}

function withResolvedTimeZone(timeZone: unknown, run: () => Promise<void> | void) {
	const original = Intl.DateTimeFormat.prototype.resolvedOptions;
	Intl.DateTimeFormat.prototype.resolvedOptions = function resolvedOptions() {
		return { ...original.call(this), timeZone } as Intl.ResolvedDateTimeFormatOptions;
	};
	const restore = () => { Intl.DateTimeFormat.prototype.resolvedOptions = original; };
	try {
		const result = run();
		return result instanceof Promise ? result.finally(restore) : Promise.resolve(result).finally(restore);
	} catch (error) {
		restore();
		throw error;
	}
}

describe("network failure guidance", () => {
	it("uses concise Chinese guidance by network state without claiming non-delivery", async () => {
		await withNavigator({ onLine: false }, () => {
			assert.equal(networkFailureGuidance(markFetchFailure(new TypeError("Failed to fetch"))), OFFLINE_FAILURE_GUIDANCE);
		});
		await withNavigator({ onLine: true }, () => {
			assert.equal(networkFailureGuidance(markFetchFailure(new TypeError("Failed to fetch"))), NETWORK_FAILURE_GUIDANCE);
		});
		for (const message of [NETWORK_FAILURE_GUIDANCE, OFFLINE_FAILURE_GUIDANCE]) {
			assert.match(message, /重连/);
			assert.match(message, /是否已送达/);
			assert.doesNotMatch(message, /未送达|没有送达|肯定|一定/);
		}
	});

	it("keeps aborts and real server errors untouched", () => {
		const abort = new DOMException("synthetic abort", "AbortError");
		assert.equal(markFetchFailure(abort), abort);
		assert.equal(networkFailureGuidance(abort), null);
		assert.equal(userFacingErrorMessage(new Error("余额不足"), "fallback"), "余额不足");
	});

	it("SessionStarter marks only fetch transport rejection for network guidance", async () => {
		const starter = new SessionStarter();
		await assert.rejects(
			starter.start({ title: "hello" }, (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch),
			(error: unknown) => networkFailureGuidance(error) === NETWORK_FAILURE_GUIDANCE,
		);
	});
});

describe("SessionModel network failures", () => {
	it("offline opening send shows offline guidance, does not accept, and preserves draft recovery", async () => {
		let accepted = false;
		const model = new SessionModel({
			chatId: "chat_x",
			initialMessages: [],
			fetch: (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch,
		});
		let result = true;
		await withNavigator({ onLine: false }, async () => {
			result = await model.send({ type: "text", text: "keep my draft" }, () => { accepted = true; });
		});
		assert.equal(result, false);
		assert.equal(model.getState().status, "error");
		assert.equal(model.getState().error?.message, OFFLINE_FAILURE_GUIDANCE);
		assert.equal(model.getState().nativeMessages.length, 0);
		assert.equal(accepted, false);
	});

	it("online fetch rejection uses online network guidance rather than the raw browser error", async () => {
		const model = new SessionModel({
			chatId: "chat_x",
			initialMessages: [],
			fetch: (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch,
		});
		await withNavigator({ onLine: true }, async () => { await model.send({ type: "text", text: "hi" }); });
		assert.equal(model.getState().status, "error");
		assert.equal(model.getState().error?.message, NETWORK_FAILURE_GUIDANCE);
		assert.doesNotMatch(model.getState().error?.message ?? "", /Failed to fetch/);
	});

	for (const { status, body } of [
		{ status: 503, body: JSON.stringify({ error: "余额不足，请充值后再试。", code: "insufficient_balance" }) },
		{ status: 400, body: "模型返回：Failed to fetch（上游真实错误）" },
		{ status: 400, body: "图片格式不支持，请更换后重试。" },
	] as const) {
		it(`keeps server/model error body verbatim for HTTP ${status}: ${body}`, async () => {
			const model = new SessionModel({
				chatId: "chat_x",
				initialMessages: [],
				fetch: (async () => new Response(body, { status })) as typeof fetch,
			});
			await model.send({ type: "text", text: "hi", images: [{ type: "image", data: "x", mimeType: "image/png" }] });
			assert.equal(model.getState().status, "error");
			assert.equal(model.getState().error?.message, body);
		});
	}

	it("keeps the 409 busy message unchanged", async () => {
		const model = new SessionModel({
			chatId: "chat_x",
			initialMessages: [],
			waitMaxMs: 0,
			fetch: (async () => new Response("busy", { status: 409 })) as typeof fetch,
		});
		await model.send({ type: "text", text: "hi" });
		assert.equal(model.getState().error?.message, "A turn is already running — try again in a moment.");
	});

	it("does not relabel an AbortError as a network failure", async () => {
		const model = new SessionModel({
			chatId: "chat_x",
			initialMessages: [],
			fetch: (async () => { throw new DOMException("synthetic abort", "AbortError"); }) as typeof fetch,
		});
		await model.send({ type: "text", text: "hi" });
		assert.equal(model.getState().status, "error");
		assert.equal(model.getState().error?.message, "synthetic abort");
		assert.notEqual(model.getState().error?.message, NETWORK_FAILURE_GUIDANCE);
	});
});

describe("X-Huoran-Time-Zone on the main /api/chat request", () => {
	it("adds the browser time zone only to POST /api/chat and leaves body/other requests unchanged", async () => {
		await withResolvedTimeZone("Asia/Shanghai", async () => {
			const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
			const model = new SessionModel({
				chatId: "chat_x",
				initialMessages: [],
				fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
					const url = String(input);
					requests.push({ url, init });
					if (url === "/api/chat") return Response.json({ ok: true });
					if (url === "/api/chats/chat_x") return Response.json({ messages: [] });
					if (url === "/api/chats/chat_x/stream") return new Response("data: [DONE]\n\n");
					throw new Error(`unexpected fetch: ${url}`);
				}) as typeof fetch,
			});
			await model.send({ type: "text", text: "hi" });
			const chat = requests.find((request) => request.url === "/api/chat")!;
			assert.deepEqual(chat.init?.headers, {
				"Content-Type": "application/json",
				"X-Huoran-Time-Zone": "Asia/Shanghai",
			});
			assert.equal(chat.init?.body, JSON.stringify({ chatId: "chat_x", input: { type: "text", text: "hi" } }));
			for (const request of requests.filter((item) => item.url !== "/api/chat")) {
				assert.equal(request.init?.headers, undefined, "other requests never carry the chat-only header");
			}
		});
	});

	it("omits the header when the time zone is missing, abnormal, or Intl is unavailable", async () => {
		for (const value of [undefined, null, 42, "", "  ", "Bad/Zone", "Asia/Shanghai\r\nX: bad"]) {
			await withResolvedTimeZone(value, () => {
				assert.equal(requestTimeZone(), undefined, `invalid time zone ${String(value)} is omitted`);
			});
		}
		await withResolvedTimeZone("Asia/Shanghai", async () => {
			const original = Intl.DateTimeFormat.prototype.resolvedOptions;
			Intl.DateTimeFormat.prototype.resolvedOptions = () => { throw new Error("Intl unavailable"); };
			try {
				const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
				const model = new SessionModel({
					chatId: "chat_x",
					initialMessages: [],
					fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
						const url = String(input);
						requests.push({ url, init });
						if (url === "/api/chat") return Response.json({ ok: true });
						if (url === "/api/chats/chat_x") return Response.json({ messages: [] });
						return new Response("data: [DONE]\n\n");
					}) as typeof fetch,
				});
				await model.send({ type: "text", text: "hi" });
				const chat = requests.find((request) => request.url === "/api/chat")!;
				assert.deepEqual(chat.init?.headers, { "Content-Type": "application/json" });
			} finally {
				Intl.DateTimeFormat.prototype.resolvedOptions = original;
			}
		});
		const originalIntl = Object.getOwnPropertyDescriptor(globalThis, "Intl");
		Object.defineProperty(globalThis, "Intl", { configurable: true, writable: true, value: undefined });
		try {
			assert.equal(requestTimeZone(), undefined);
		} finally {
			if (originalIntl) Object.defineProperty(globalThis, "Intl", originalIntl);
			else Reflect.deleteProperty(globalThis, "Intl");
		}
	});
});
