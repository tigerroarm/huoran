import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall, type FauxContentBlock } from "@earendil-works/pi-ai";
import { transformMessages } from "@earendil-works/pi-ai/api/transform-messages";
import type { PiEngine } from "../src/agent/models.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

assert.equal(process.env.NODE_ENV, "test", "Run with NODE_ENV=test; these tests must stay offline.");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-interrupted-continuation-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
process.env.OPENROUTER_API_KEY = "offline-key-presence-only";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const {
	INTERRUPTED_CONTINUATION_MAX_CHARS,
	asAgentMessages,
	newUserMessage,
	toLlmMessages,
} = await import("../src/core/native-messages.ts");
const { newCompactionMarker } = await import("../src/core/compaction.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { chatStore } = await import("../src/store/chats.ts");

after(() => {
	fs.rmSync(scratch, { recursive: true, force: true });
});

const PROVIDER = "openrouter";
const MODEL = "z-ai/glm-5.3-flash";
const VISIBLE = "欧姆定律的内容只需一句话：**同一段导体里";
const SECRETS = ["SECRET_THINKING", "SECRET_TOOL_ARGUMENT", "SECRET_SEND_TO_USER", "SECRET_ERROR_BODY", "SECRET_DIAGNOSTIC"];

function assistantOf(content: string | FauxContentBlock[], stopReason: "stop" | "toolUse" | "error" | "aborted", id: string, extra: Record<string, unknown> = {}): LhMessage {
	return {
		...fauxAssistantMessage(content, {
			stopReason,
			...(stopReason === "error" || stopReason === "aborted" ? { errorMessage: "SECRET_ERROR_BODY" } : {}),
		}),
		id,
		provider: PROVIDER,
		model: MODEL,
		...extra,
	} as unknown as LhMessage;
}

function failedVisible(stopReason: "aborted" | "error", visible = VISIBLE): LhMessage {
	return assistantOf([
		fauxThinking(SECRETS[0]!),
		fauxText(`  ${visible}  `),
		fauxToolCall("quiz", { question: SECRETS[1]! }, { id: "failed-question" }),
		fauxToolCall("send_to_user", { message: SECRETS[2]! }, { id: "failed-output" }),
	], stopReason, "interrupted-assistant", { diagnostics: SECRETS[4] });
}

function userTexts(messages: readonly { role: string; content: unknown }[]): string[] {
	return messages.filter((m) => m.role === "user").map((m) => {
		if (typeof m.content === "string") return m.content;
		return (m.content as Array<{ type: string; text?: string }>).map((block) => block.text ?? "").join("\n");
	});
}

function providerWire(messages: readonly LhMessage[]) {
	const faux = createFauxCore({ provider: PROVIDER, models: [{ id: MODEL }] });
	return transformMessages(toLlmMessages(asAgentMessages(messages)), faux.getModel());
}

describe("interrupted visible prose reaches the next request safely", () => {
	for (const stopReason of ["aborted", "error"] as const) {
		it(`${stopReason}: keeps only visible prose plus a bounded continuation hint and never replays hidden fields`, () => {
			const messages: LhMessage[] = [
				newUserMessage("欧姆定律是什么？"),
				failedVisible(stopReason),
				newUserMessage("从中断处接着讲"),
			];
			const snapshot = structuredClone(messages);
			const converted = toLlmMessages(asAgentMessages(messages));
			const wire = providerWire(messages);

			for (const view of [converted, wire]) {
				assert.equal(view.filter((m) => m.role === "assistant").length, 0, "failed assistant is filtered at the app seam too");
				assert.equal(view.filter((m) => m.role === "toolResult").length, 0, "no orphan result for an unexecuted call");
				const text = userTexts(view as Array<{ role: string; content: unknown }>);
				assert.equal(text.length, 3, "learner input, safe continuation context, learner continuation request");
				assert.match(text[1]!, /previous reply interrupted/i);
				assert.ok(text[1]!.includes(VISIBLE), "the student-visible prose reaches the model");
				assert.match(text[1]!, /Continue from where that visible text stopped/);
				const serialized = JSON.stringify(view);
				for (const secret of SECRETS) assert.ok(!serialized.includes(secret), `must not leak ${secret}`);
				assert.ok(!serialized.includes("failed-question"), "tool call arguments and ids stay out");
			}
			assert.deepEqual(messages, snapshot, "original record, ids and stopReason are untouched");
			assert.equal((messages[1] as { stopReason?: string }).stopReason, stopReason);
		});
	}

	for (const stopReason of ["aborted", "error"] as const) {
		it(`${stopReason}: provides no hint without student-visible text`, () => {
			const failed = assistantOf([
				fauxThinking(SECRETS[0]!),
				fauxText("   \n\t "),
				fauxToolCall("quiz", { question: SECRETS[1]! }, { id: "hidden-call" }),
				fauxToolCall("send_to_user", { message: SECRETS[2]! }, { id: "hidden-output" }),
			], stopReason, "silent-failure");
			const messages = [newUserMessage("欧姆定律是什么？"), failed, newUserMessage("从中断处接着讲")];
			const wire = providerWire(messages);
			const text = userTexts(wire as Array<{ role: string; content: unknown }>);
			assert.deepEqual(text, ["欧姆定律是什么？", "从中断处接着讲"]);
			const serialized = JSON.stringify(wire);
			assert.ok(!serialized.includes("Continue from where that visible text stopped"));
			for (const secret of SECRETS.slice(0, 3)) assert.ok(!serialized.includes(secret));
		});
	}

	it("only the latest assistant decides: older interruptions are not re-injected after a normal reply", () => {
		const messages: LhMessage[] = [
			newUserMessage("第一问"),
			failedVisible("aborted", "OLD_INTERRUPTED_VISIBLE"),
			assistantOf([fauxText("正常回答。")], "stop", "healthy-reply"),
			newUserMessage("下一问"),
		];
		const wire = providerWire(messages);
		const text = userTexts(wire as Array<{ role: string; content: unknown }>);
		assert.deepEqual(text, ["第一问", "下一问"], "only the current learner input remains as user text");
		const serialized = JSON.stringify(wire);
		assert.ok(!serialized.includes("OLD_INTERRUPTED_VISIBLE"));
		assert.ok(!serialized.includes("Continue from where that visible text stopped"));
		assert.ok(serialized.includes("正常回答。"), "healthy history stays intact");
	});

	it("after the next normal reply, a subsequent turn does not re-inject the old interruption", () => {
		const first = [newUserMessage("欧姆定律是什么？"), failedVisible("aborted"), newUserMessage("从中断处接着讲")];
		assert.ok(userTexts(providerWire(first) as Array<{ role: string; content: unknown }>).some((text) => text.includes(VISIBLE)));
		const later: LhMessage[] = [
			...first,
			assistantOf([fauxText("续讲：电流是单位时间内通过导体横截面的电荷量。")], "stop", "continued-reply"),
			newUserMessage("再讲一遍重点"),
		];
		const wire = providerWire(later);
		const serialized = JSON.stringify(wire);
		assert.ok(!serialized.includes(VISIBLE), "the interrupted prose is not replayed once a normal reply exists");
		assert.ok(!serialized.includes("Continue from where that visible text stopped"));
		assert.ok(serialized.includes("续讲：电流是单位时间内通过导体横截面的电荷量。"));
		assert.ok(serialized.includes("再讲一遍重点"));
	});

	it("bounds long visible prose while retaining the interruption tail", () => {
		const head = "HEAD_SHOULD_BE_OMITTED";
		const tail = "TAIL_INTERRUPTION_POINT";
		const longVisible = `${head}${"x".repeat(INTERRUPTED_CONTINUATION_MAX_CHARS + 500)}${tail}`;
		const messages = [newUserMessage("继续"), failedVisible("aborted", longVisible), newUserMessage("从中断处接着讲")];
		const wire = providerWire(messages);
		const context = userTexts(wire as Array<{ role: string; content: unknown }>)
			.find((text) => text.includes("previous reply interrupted"))!;
		assert.ok(context.includes(tail), "continuation knows the last visible position");
		assert.ok(!context.includes(head), "old beginning is trimmed");
		assert.ok(context.length <= INTERRUPTED_CONTINUATION_MAX_CHARS + 320, "iceberg payload stays bounded");
		const serialized = JSON.stringify(wire);
		for (const secret of SECRETS) assert.ok(!serialized.includes(secret));
	});

	it("honors the active compaction cut without duplicating summaries or dropped interruptions", () => {
		const dropped: LhMessage[] = [
			newUserMessage("较早的问题"),
			failedVisible("aborted", VISIBLE),
			newUserMessage("从中断处接着讲"),
		];
		dropped.push({
			...newCompactionMarker("EARLIER SUMMARY", {
				firstKeptMessageId: dropped[2]!.id,
				tokensBefore: 10,
				at: "2026-01-01T00:00:00.000Z",
			}),
		});
		const droppedWire = providerWire(dropped);
		const droppedText = JSON.stringify(droppedWire);
		assert.ok(droppedText.includes("EARLIER SUMMARY"));
		assert.ok(!droppedText.includes(VISIBLE), "pre-cut interruption is not revived");
		assert.ok(!droppedText.includes("Continue from where that visible text stopped"));

		const failed = failedVisible("aborted", VISIBLE);
		const keptUser = newUserMessage("从中断处接着讲");
		const retained: LhMessage[] = [
			newUserMessage("被摘要的旧问题"),
			failed,
			keptUser,
			newCompactionMarker("LATEST SUMMARY", {
				firstKeptMessageId: failed.id,
				tokensBefore: 20,
				at: "2026-01-01T00:00:00.000Z",
			}),
		];
		const retainedWire = providerWire(retained);
		const retainedText = JSON.stringify(retainedWire);
		assert.equal(retainedText.split("LATEST SUMMARY").length - 1, 1, "summary head renders once");
		assert.equal(retainedText.split(VISIBLE).length - 1, 1, "visible prose appears once via the safe context");
		assert.ok(retainedText.includes("Continue from where that visible text stopped"));
		assert.ok(!retainedText.includes("被摘要的旧问题"), "dropped span stays dropped");
	});
});

describe("chat-handler interrupted continuation with faux provider and real conversion", () => {
	it("persists the original aborted attempt unchanged and replays safely only on the immediate next turn", async () => {
		const chat = chatStore.createChat("Interrupted continuation fixture");
		chatStore.saveSettings(chat.id, { model: { provider: PROVIDER, id: MODEL } });
		const before: LhMessage[] = [
			newUserMessage("欧姆定律是什么？"),
			failedVisible("aborted"),
		];
		chatStore.saveMessages(chat.id, before);
		const snapshot = structuredClone(before);

		const faux = createFauxCore({ provider: PROVIDER, models: [{ id: MODEL }] });
		faux.setResponses([
			fauxAssistantMessage([fauxText("续讲：电流是单位时间内通过导体横截面的电荷量。")]),
			fauxAssistantMessage([fauxText("正常后续回答。")]),
		]);
		const seen: unknown[][] = [];
		const engine: PiEngine = {
			model: faux.getModel(),
			streamFn: (model, context, options) => {
				// 模拟真实 provider 的转换边界，验证发送给 faux 的最终消息。
				const messages = transformMessages(context.messages, model);
				seen.push(structuredClone(messages));
				return faux.streamSimple(model, { ...context, messages }, options);
			},
		};
		const factory: Parameters<typeof handleChatRequest>[1] = (opts) => createTeacherAgent(undefined, { ...opts, engine });
		const send = async (text: string) => {
			const response = await handleChatRequest(new Request("http://test/api/chat", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ chatId: chat.id, input: { type: "text", text } }),
			}), factory);
			assert.equal(response.status, 200, await response.clone().text());
			const handle = runningTurn(chat.id);
			if (handle) await new Response(handle.subscribe()).text();
		};

		await send("从中断处接着讲");
		assert.equal(faux.state.callCount, 1);
		const firstWire = JSON.stringify(seen[0]);
		assert.ok(firstWire.includes(VISIBLE), "next request sees the already shown partial prose");
		assert.match(firstWire, /Continue from where that visible text stopped/);
		for (const secret of SECRETS) assert.ok(!firstWire.includes(secret), `wire must not leak ${secret}`);

		const afterFirst = chatStore.getChat(chat.id)!.messages;
		assert.deepEqual(afterFirst.slice(0, before.length), snapshot, "original attempt and stopReason stay byte-identical");
		assert.equal((afterFirst[1] as { stopReason?: string }).stopReason, "aborted");
		assert.equal(afterFirst.length, before.length + 2, "learner input and normal reply appended");

		await send("再讲一遍重点");
		assert.equal(faux.state.callCount, 2);
		const secondWire = JSON.stringify(seen[1]);
		assert.ok(secondWire.includes("续讲：电流是单位时间内通过导体横截面的电荷量。"));
		assert.ok(secondWire.includes("再讲一遍重点"));
		assert.ok(!secondWire.includes("Continue from where that visible text stopped"), "normal turn does not repeat the hint");
		assert.ok(!secondWire.includes(VISIBLE), "normal turn does not repeat the interrupted prose");
		assert.deepEqual(chatStore.getChat(chat.id)!.messages.slice(0, before.length), snapshot);
	});
});
