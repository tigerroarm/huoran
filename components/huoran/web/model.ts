import { providerDocsUrl } from "@/src/core";

export const providers = [
	{ name: "DeepSeek", id: "deepseek", model: "deepseek-flash", url: "https://api.deepseek.com/chat/completions" },
	{ name: "通义千问", id: "qwen", model: "qwen-plus", url: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions" },
	{ name: "Kimi", id: "moonshotai-cn", model: "kimi-k2.6", url: "https://api.moonshot.cn/v1/chat/completions" },
	{ name: "OpenAI", id: "openai", model: "gpt-4.1-mini", url: "https://api.openai.com/v1/chat/completions" },
] as const;
export type Provider = typeof providers[number];
export type Connection = { provider: Provider; key: string; model: string };
export type Message = { role: "user" | "assistant"; content: string };
export function keyPage(provider: Provider) {
	return provider.id === "qwen" ? "https://bailian.console.aliyun.com/?tab=model#/api-key" : providerDocsUrl(provider.id);
}

// 固定服务地址，不跟随重定向。密钥只通过本次请求的认证头交给选中的服务。
export async function complete(connection: Connection, messages: Message[], system: string, signal: AbortSignal, check = false, imageUrl?: string): Promise<string> {
	const { provider, key, model } = connection;
	const timeout = AbortSignal.timeout(check ? 25000 : 120000);
	let response: Response;
	try {
		response = await fetch(provider.url, {
			method: "POST", credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
			headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
			signal: AbortSignal.any([signal, timeout]),
			body: JSON.stringify({ model, messages: [{ role: "system", content: system }, ...messages.map((message, i) =>
				imageUrl && i === messages.length - 1 ? { role: "user", content: [
					{ type: "text", text: message.content }, { type: "image_url", image_url: { url: imageUrl } },
				] } : message)],
				...(provider.id === "deepseek" || provider.id === "moonshotai-cn" ? { thinking: { type: "disabled" } } : {}),
				...(provider.id === "qwen" ? { enable_thinking: false } : {}),
				...(check ? { max_tokens: 16 } : {}),
			}),
		});
	} catch {
		if (timeout.aborted) throw new Error("等待模型响应超时，请重试。");
		throw new Error("浏览器无法连接模型服务，请检查网络或更换服务。");
	}
	if ([401, 403].includes(response.status)) throw new Error("密钥无效或没有使用权限，请确认服务商和密钥匹配。");
	if (response.status === 402) throw new Error("模型账户余额不足，请充值或切换服务。");
	if (response.status === 429) throw new Error("额度已用完或请求太频繁，请稍后重试或切换服务。");
	if (imageUrl && [400, 422].includes(response.status)) throw new Error("模型未能接收图片。请在右上角选择支持图片的模型，或移除图片后发送文字。");
	if ([400, 404, 422].includes(response.status)) throw new Error("服务拒绝了请求，请检查模型名称、权限和内容长度。");
	if (!response.ok) throw new Error("模型服务暂时不可用，请稍后重试。");
	const data = await response.json().catch(() => null);
	const text = data?.choices?.[0]?.message?.content;
	if (typeof text !== "string" || !text.trim()) throw new Error("没有收到完整回复，请重新尝试。");
	return text.trim();
}
