import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	isProviderPickerVisible,
	providerDisplayLabel,
	providerDocsUrl,
	providerQuickLabel,
	providerQuickPicks,
} from "../src/core/provider-guidance.ts";
import { providerMenuResults } from "../components/settings/model-menu.tsx";

const row = (id: string, label = id, envVar = `${id.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`) => ({ id, label, envVar });

describe("provider guidance", () => {
	it("puts recognizable domestic services first and keeps unfamiliar world-only APIs out", () => {
		const all = [
			row("baseten", "Baseten"),
			row("openrouter", "OpenRouter"),
			row("zai-coding-cn", "Z.AI Coding CN"),
			row("deepseek", "DeepSeek"),
			row("qwen-token-plan-individual-cn", "Qwen Token Plan Individual CN"),
			row("custom", "Custom endpoint"),
		];
		const visible = providerMenuResults("", all);
		assert.deepEqual(visible.map((entry) => entry.id), [
			"deepseek",
			"qwen-token-plan-individual-cn",
			"zai-coding-cn",
			"openrouter",
			"custom",
		]);
		assert.equal(isProviderPickerVisible("baseten"), false);
		assert.deepEqual(providerQuickPicks(all, 4).map((entry) => entry.id), [
			"deepseek",
			"qwen-token-plan-individual-cn",
			"zai-coding-cn",
			"openrouter",
		]);
	});

	it("uses plain Chinese labels and official HTTPS key pages", () => {
		assert.equal(providerDisplayLabel(row("qwen-token-plan-individual-cn", "Qwen Token Plan Individual CN")), "通义千问 Token Plan（个人·国内）");
		assert.equal(providerDisplayLabel(row("moonshotai-cn", "Moonshot AI CN")), "Kimi（国内）");
		assert.equal(providerDisplayLabel(row("zai-coding-cn", "Z.AI Coding CN")), "智谱 GLM（国内）");
		assert.equal(providerQuickLabel(row("qwen-token-plan-individual-cn", "Qwen Token Plan Individual CN")), "通义千问 Token Plan");
		for (const id of ["deepseek", "qwen-token-plan-individual-cn", "moonshotai-cn", "kimi-coding", "minimax-cn", "zai-coding-cn", "opencode-go", "openrouter"]) {
			assert.match(providerDocsUrl(id) ?? "", /^https:\/\//, id);
		}
	});

	it("keeps the first-run grid to familiar services instead of developer aggregators", () => {
		const all = [
			row("opencode-go", "OpenCode Go"),
			row("openrouter", "OpenRouter"),
			row("openai", "OpenAI"),
			row("xiaomi-token-plan-cn", "Xiaomi Token Plan CN"),
			row("zai-coding-cn", "Z.AI Coding CN"),
			row("minimax-cn", "MiniMax CN"),
			row("kimi-coding", "Kimi For Coding"),
			row("moonshotai-cn", "Moonshot AI CN"),
			row("qwen-token-plan-individual-cn", "Qwen Token Plan Individual CN"),
			row("deepseek", "DeepSeek"),
		];
		assert.deepEqual(providerQuickPicks(all, 8).map((entry) => entry.id), [
			"deepseek",
			"qwen-token-plan-individual-cn",
			"moonshotai-cn",
			"kimi-coding",
			"minimax-cn",
			"zai-coding-cn",
			"xiaomi-token-plan-cn",
			"openai",
		]);
	});
});
