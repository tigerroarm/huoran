import { apiRequestRefusal } from "@/src/server/desktop-access";
import { voicePacks } from "@/src/server/local-voice";
import { isLocalAsrMode, isVoicePack } from "@/src/core/local-voice";
import { readBoundedJson } from "@/src/server/custom-provider-body";

const headers = { "Cache-Control": "private, no-store" };
function failure(message: string, status = 400) { return Response.json({ error: message }, { status, headers }); }

export async function GET(request: Request) {
	const refusal = apiRequestRefusal(request);
	if (refusal) return failure(refusal, 403);
	try { return Response.json(await voicePacks.status(), { headers }); }
	catch { return failure("本机语音设置不可用，请稍后重试。", 500); }
}
export async function POST(request: Request) {
	const refusal = apiRequestRefusal(request);
	if (refusal) return failure(refusal, 403);
	try {
		const input = await readBoundedJson(request, 1024) as Record<string, unknown>;
		if (input?.action === "install" && isVoicePack(input.pack)) return Response.json(await voicePacks.install(input.pack, request.signal), { headers });
		if (input?.action === "remove" && isVoicePack(input.pack)) return Response.json(await voicePacks.remove(input.pack), { headers });
		if (input?.action === "select" && isLocalAsrMode(input.mode)) return Response.json(await voicePacks.select(input.mode), { headers });
		return failure("请选择已支持的语音包。");
	} catch (error) {
		return failure(error instanceof Error && /^[\u3400-\u9fff]/.test(error.message) ? error.message : "语音包处理失败，请重试。", 409);
	}
}
