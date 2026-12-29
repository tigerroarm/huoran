import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyModelFailure, MODEL_FAILURE_MESSAGES } from "../src/core/model-failure.ts";

describe("context limit recovery", () => {
	it("recognizes the custom compatibility endpoint's observed handoff overflow in its structured and text forms", () => {
		const payload = {
			code: 400,
			type: "exceed_context_size_error",
			n_prompt_tokens: 16708,
			n_ctx: 16384,
		};
		for (const error of [
			{ status: 400, error: payload },
			{ status: 400, body: JSON.stringify(payload) },
			`400: ${JSON.stringify(payload)}`,
			"400: The prompt exceeds the available context size. Private sample prose.",
		]) {
			assert.equal(classifyModelFailure(error), "too_large");
		}
		const safe = MODEL_FAILURE_MESSAGES.too_large;
		assert.match(safe, /上下文/);
		assert.doesNotMatch(safe, /exceed_context_size_error|16708|16384|Private sample prose/);
	});

	it("keeps status precedence and unrelated provider errors distinct", () => {
		const err = { status: 400, type: "invalid_request_error", message: "Invalid argument" };
		assert.equal(classifyModelFailure(err), "provider_error");
		assert.equal(classifyModelFailure({ type: "exceed_context_size_error" }, 401), "auth");
		assert.equal(classifyModelFailure({ type: "exceed_context_size_error" }, 429), "rate_limit");
		assert.equal(classifyModelFailure({ type: "exceed_context_size_error" }, 500), "provider_error");
		assert.equal(classifyModelFailure({ message: "maximum context length" }), "too_large");
		assert.equal(classifyModelFailure({ message: "Request Entity Too Large" }, 413), "too_large");
	});
});
