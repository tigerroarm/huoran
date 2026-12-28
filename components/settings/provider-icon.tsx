import { PlugIcon } from "lucide-react";

/** Local brand symbols, not provider-supplied URLs. Unrecognized providers
 * use a neutral connector icon instead of inventing a logo. */
const marks: Readonly<Record<string, string>> = {
	"ant-ling": "ling-color",
	anthropic: "anthropic",
	baseten: "baseten",
	cerebras: "cerebras-color",
	deepseek: "deepseek-color",
	fireworks: "fireworks-color",
	google: "google-color",
	groq: "groq",
	huggingface: "huggingface-color",
	"kimi-coding": "kimi-color",
	meta: "meta-color",
	minimax: "minimax-color",
	"minimax-cn": "minimax-color",
	mistral: "mistral-color",
	moonshotai: "moonshot",
	"moonshotai-cn": "moonshot",
	nvidia: "nvidia-color",
	openai: "openai",
	opencode: "opencode",
	"opencode-go": "opencode",
	openrouter: "openrouter-color",
	qwen: "qwen-color",
	"qwen-token-plan": "qwen-color",
	"qwen-token-plan-cn": "qwen-color",
	"qwen-token-plan-individual": "qwen-color",
	"qwen-token-plan-individual-cn": "qwen-color",
	together: "together-color",
	typesafe: "typesafeai",
	"vercel-ai-gateway": "vercel",
	xai: "xai",
	xiaomi: "xiaomimimo",
	"xiaomi-token-plan-ams": "xiaomimimo",
	"xiaomi-token-plan-cn": "xiaomimimo",
	"xiaomi-token-plan-sgp": "xiaomimimo",
	zai: "zai",
	"zai-coding-cn": "zai",
};

export function ProviderIcon({ provider, className = "size-5 shrink-0" }: { provider: string; className?: string }) {
	const mark = Object.hasOwn(marks, provider) ? marks[provider] : undefined;
	return mark ? (
		<svg aria-hidden="true" focusable="false" className={className} viewBox="0 0 24 24">
			<use href={`/provider-icons/brands.svg#${mark}`} />
		</svg>
	) : <PlugIcon aria-hidden="true" focusable="false" className={className} strokeWidth={1.75} />;
}
