import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ModelCatalogEntry } from "../src/core/contracts/models.ts";
import { recommendedSetupModels } from "../src/core/model-recommendation.ts";
import { slotsConfigured, type UserSettings } from "../src/core/settings.ts";
import { resolveRoleSpec } from "../src/core/settings-resolution.ts";

function entry(
	provider: string,
	id: string,
	overrides: Partial<ModelCatalogEntry> = {},
): ModelCatalogEntry {
	return {
		id,
		name: id,
		provider,
		reasoning: true,
		input: ["text", "image"],
		supportedLevels: ["off", "low", "medium", "high"],
		cost: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 16_384,
		...overrides,
	};
}

const goFlash = entry("opencode-go", "deepseek-v4.1-flash", {
	name: "DeepSeek V4.1 Flash 1214",
	cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
	contextWindow: 1_000_000,
});
const goFast = entry("opencode-go", "deepseek-v4.1-flash-fast", {
	name: "DeepSeek V4.1 Flash 1214 Fast",
	cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
	contextWindow: 1_000_000,
});
const goFree = entry("opencode-go", "beam-contributor", {
	name: "Beam Contributor",
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 1_000_000,
});
const zenFlash = entry("opencode", "deepseek-v4.1-flash", {
	name: "DeepSeek V4.1 Flash 1214",
	cost: { input: 0.12, output: 0.48, cacheRead: 0.0024, cacheWrite: 0 },
	contextWindow: 1_000_000,
});

describe("recommendedSetupModels", () => {
	it("defaults to OpenCode Go and selects DeepSeek V4.1 Flash 1214", () => {
		const result = recommendedSetupModels([goFlash, goFast, goFree, zenFlash]);
		assert.deepEqual(result, {
			strong: {
				model: { provider: "opencode-go", id: "deepseek-v4.1-flash" },
				thinkingLevel: "medium",
			},
			cheap: {
				model: { provider: "opencode-go", id: "deepseek-v4.1-flash" },
				thinkingLevel: "medium",
			},
			vision: {
				model: { provider: "opencode-go", id: "deepseek-v4.1-flash" },
				thinkingLevel: "medium",
			},
		});
	});

	it("honors an explicitly selected OpenCode service instead of mixing Zen and Go", () => {
		const zen = recommendedSetupModels([goFlash, zenFlash], undefined, "opencode");
		assert.equal(zen?.strong?.model?.provider, "opencode");
		assert.equal(zen?.strong?.model?.id, "deepseek-v4.1-flash");

		const go = recommendedSetupModels([goFlash, zenFlash], undefined, "opencode-go");
		assert.equal(go?.strong?.model?.provider, "opencode-go");
	});

	it("uses an image-capable model for vision when the preferred provider only has text models", () => {
		const deepseekText = entry("deepseek", "deepseek-v4.1-flash", {
			input: ["text"],
			cost: { input: 0.15, output: 0.6, cacheRead: 0, cacheWrite: 0 },
		});
		const result = recommendedSetupModels([deepseekText, goFlash], undefined, "deepseek");
		assert.deepEqual(result?.strong?.model, { provider: "deepseek", id: "deepseek-v4.1-flash" });
		assert.deepEqual(result?.cheap?.model, { provider: "deepseek", id: "deepseek-v4.1-flash" });
		assert.deepEqual(result?.vision?.model, { provider: "opencode-go", id: "deepseek-v4.1-flash" });
	});

	it("leaves vision unset when no connected model can read images — text-only recommendation is saveable", () => {
		const textOnly = entry("deepseek", "deepseek-v4.1-flash", { input: ["text"] });
		const result = recommendedSetupModels([textOnly], undefined, "deepseek");
		assert.deepEqual(result?.strong?.model, { provider: "deepseek", id: "deepseek-v4.1-flash" });
		assert.deepEqual(result?.cheap?.model, { provider: "deepseek", id: "deepseek-v4.1-flash" });
		assert.equal(result?.vision, undefined, "never invent vision capability for a text-only model");
		assert.equal(slotsConfigured(result ?? undefined), true, "the recommended text-only setup is complete enough to save/start");
		const record: UserSettings = { version: 1, models: result ?? undefined };
		assert.deepEqual(resolveRoleSpec("extractor", record), {
			provider: "deepseek",
			id: "deepseek-v4.1-flash",
			thinkingLevel: "medium",
		});
		assert.equal(resolveRoleSpec("visualMaker", record), undefined, "no fake vision role from a text model");
	});

	it("keeps custom models vision-compatible while still leaving text-only saved choices explicit", () => {
		const customText = entry("custom", "local-text", { input: ["text"] });
		const result = recommendedSetupModels([customText], undefined, "custom");
		assert.deepEqual(result?.strong?.model, { provider: "custom", id: "local-text" });
		assert.deepEqual(result?.vision?.model, { provider: "custom", id: "local-text" }, "custom models remain Vision-selectable by contract");
		const savedTextOnly = {
			strong: { model: { provider: "deepseek", id: "deepseek-v4.1-flash" }, thinkingLevel: "low" as const },
			cheap: null,
			vision: null,
		};
		const textOnly = entry("deepseek", "deepseek-v4.1-flash", { input: ["text"] });
		const kept = recommendedSetupModels([textOnly], savedTextOnly, "deepseek");
		assert.deepEqual(kept?.strong, savedTextOnly.strong, "explicit saved strong wins");
		assert.equal(kept?.vision, undefined, "no image-capable model is invented for vision");
	});

	it("keeps saved slots, thinking levels, and cache retention when filling the rest", () => {
		const saved = {
			strong: {
				model: { provider: "opencode-go", id: "deepseek-v4.1-flash" },
				thinkingLevel: "high" as const,
				cacheRetention: "long" as const,
			},
			cheap: null,
			vision: null,
		};
		const result = recommendedSetupModels([goFlash, goFast], saved, "opencode-go");
		assert.deepEqual(result?.strong, saved.strong);
		assert.deepEqual(result?.cheap?.model, saved.strong.model);
		assert.deepEqual(result?.vision?.model, saved.strong.model);
	});

	it("never replaces a complete saved configuration", () => {
		const saved = {
			strong: { model: { provider: "custom", id: "my-teacher" }, thinkingLevel: "low" as const },
			cheap: { model: { provider: "custom", id: "my-cheap" }, thinkingLevel: "off" as const },
			vision: { model: { provider: "custom", id: "my-vision" }, cacheRetention: "short" as const },
		};
		const result = recommendedSetupModels([goFlash], saved, "opencode-go");
		assert.deepEqual(result?.strong?.model, saved.strong.model);
		assert.deepEqual(result?.cheap?.model, saved.cheap.model);
		assert.deepEqual(result?.vision?.model, saved.vision.model);
		assert.equal(result?.vision?.cacheRetention, "short");
	});
});
