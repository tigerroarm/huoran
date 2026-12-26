/** User-facing provider names, official key pages, and the small default
 *  roster shown in first-run setup. Protocol support stays in
 *  AUTH_PROVIDER_KEYS; this module only curates what a new learner sees. */

export interface ProviderGuidance {
	label?: string;
	docsUrl?: string;
	menuOrder?: number;
}

const PROVIDER_GUIDANCE: Readonly<Record<string, ProviderGuidance>> = {
	deepseek: {
		label: "DeepSeek",
		docsUrl: "https://platform.deepseek.com/api_keys",
		menuOrder: 10,
	},
	"qwen-token-plan-individual-cn": {
		label: "通义千问 Token Plan（个人·国内）",
		docsUrl: "https://bailian.console.aliyun.com/",
		menuOrder: 20,
	},
	"qwen-token-plan-cn": {
		label: "通义千问 Token Plan（团队·国内）",
		docsUrl: "https://bailian.console.aliyun.com/",
		menuOrder: 30,
	},
	"moonshotai-cn": {
		label: "Kimi（国内）",
		docsUrl: "https://platform.kimi.com/console/api-keys",
		menuOrder: 40,
	},
	"kimi-coding": {
		label: "Kimi 编程套餐",
		docsUrl: "https://platform.kimi.com/console/api-keys",
		menuOrder: 50,
	},
	"minimax-cn": {
		label: "MiniMax（国内）",
		docsUrl: "https://platform.minimax.cn/console/keys",
		menuOrder: 60,
	},
	"zai-coding-cn": {
		label: "智谱 GLM（国内）",
		docsUrl: "https://bigmodel.cn/usercenter/proj-mgmt/apikeys",
		menuOrder: 70,
	},
	"xiaomi-token-plan-cn": {
		label: "小米 MiMo（国内）",
		docsUrl: "https://platform.xiaomimimo.com/",
		menuOrder: 80,
	},
	"opencode-go": {
		label: "OpenCode Go",
		docsUrl: "https://opencode.ai/console/go/",
		menuOrder: 90,
	},
	openrouter: {
		label: "OpenRouter",
		docsUrl: "https://openrouter.ai/keys",
		menuOrder: 100,
	},
	openai: {
		label: "OpenAI API",
		docsUrl: "https://platform.openai.com/api-keys",
		menuOrder: 110,
	},
	google: {
		label: "Google Gemini",
		docsUrl: "https://aistudio.google.com/apikey",
		menuOrder: 120,
	},
	anthropic: {
		label: "Claude（Anthropic）",
		docsUrl: "https://console.anthropic.com/settings/keys",
		menuOrder: 130,
	},
	xai: {
		label: "Grok（xAI）",
		docsUrl: "https://console.x.ai/",
		menuOrder: 140,
	},
};

/** Leftover global-team/provider variants are valid persisted choices but
 *  should not crowd a new learner's picker. Unknown/custom providers remain
 *  available for extension and compatibility. */
const HIDDEN_PICKER_IDS = new Set([
	"ant-ling",
	"baseten",
	"cerebras",
	"fireworks",
	"groq",
	"huggingface",
	"meta",
	"mistral",
	"moonshotai",
	"minimax",
	"nvidia",
	"opencode",
	"qwen-token-plan",
	"qwen-token-plan-individual",
	"radius",
	"together",
	"typesafe",
	"vercel-ai-gateway",
	"xiaomi",
	"xiaomi-token-plan-ams",
	"xiaomi-token-plan-sgp",
	"zai",
]);

const QUICK_PROVIDER_IDS = [
	"deepseek",
	"qwen-token-plan-individual-cn",
	"moonshotai-cn",
	"kimi-coding",
	"minimax-cn",
	"zai-coding-cn",
	"xiaomi-token-plan-cn",
	"openai",
] as const;

const QUICK_LABEL_OVERRIDES: Readonly<Record<string, string>> = {
	"qwen-token-plan-individual-cn": "通义千问 Token Plan",
	"qwen-token-plan-cn": "通义千问（团队）",
	"moonshotai-cn": "Kimi（国内）",
	"kimi-coding": "Kimi 编程套餐",
	"minimax-cn": "MiniMax（国内）",
	"zai-coding-cn": "智谱 GLM",
	"xiaomi-token-plan-cn": "小米 MiMo",
};

export function providerDisplayLabel(provider: { id: string; label: string }): string {
	return PROVIDER_GUIDANCE[provider.id]?.label ?? provider.label;
}

export function providerQuickLabel(provider: { id: string; label: string }): string {
	return QUICK_LABEL_OVERRIDES[provider.id] ?? providerDisplayLabel(provider);
}

export function providerDocsUrl(providerId: string): string | undefined {
	return PROVIDER_GUIDANCE[providerId]?.docsUrl;
}

export function providerMenuPriority(providerId: string): number {
	const explicit = PROVIDER_GUIDANCE[providerId]?.menuOrder;
	if (explicit !== undefined) return explicit;
	return providerId === "custom" ? 1000 : 500;
}

export function isProviderPickerVisible(providerId: string): boolean {
	return !HIDDEN_PICKER_IDS.has(providerId);
}

/** First-run direct shortcuts: domestic providers in plain-language order,
 *  followed by a small number of globally common aggregators. Custom stays
 *  available through the full provider picker instead of taking a top slot. */
export function providerQuickPicks<T extends { id: string }>(
	providers: readonly T[],
	limit = 8,
): T[] {
	const byId = new Map(providers.map((provider) => [provider.id, provider]));
	const quick = QUICK_PROVIDER_IDS
		.map((id) => byId.get(id))
		.filter((provider): provider is T => Boolean(provider));
	for (const provider of [...providers].sort((left, right) =>
		providerMenuPriority(left.id) - providerMenuPriority(right.id)
		|| left.id.localeCompare(right.id)
	)) {
		if (!quick.includes(provider) && isProviderPickerVisible(provider.id)) quick.push(provider);
		if (quick.length >= limit) break;
	}
	return quick.slice(0, limit);
}
