import { apiRequestRefusal } from "@/src/server/desktop-access";
import { isVoiceAsset, voicePacks } from "@/src/server/local-voice";

export async function GET(request: Request, { params }: { params: Promise<{ name: string }> }) {
	const refusal = apiRequestRefusal(request);
	const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
	if (refusal) return Response.json({ error: refusal }, { status: 403, headers });
	const { name } = await params;
	if (!isVoiceAsset(name)) return Response.json({ error: "未知语音资源" }, { status: 404, headers });
	const result = await voicePacks.getAsset(name);
	if (!result) return Response.json({ error: "资源缺失或校验失败，请重新下载语音包。" }, { status: 404, headers });
	return new Response(new Uint8Array(result.bytes), { headers: { ...headers, "Content-Type": result.contentType, "Content-Length": String(result.bytes.length) } });
}
