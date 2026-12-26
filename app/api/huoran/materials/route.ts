/**
 * /api/huoran/materials — 本地学习资料的导入、阅读、校对、原件下载与删除。
 * multipart 只收一个 `file` 字段，请求体先按真实字节数做硬上限；
 * 校对 PATCH 使用严格 JSON {id, revision, text}，仅图片/视频可写；
 * 导入全程零模型、零外发；原件只以安全 attachment 返回。
 */

import { FormBodyLimitError, readBoundedFormData } from "@/lib/bounded-form-data.ts";
import {
	CustomBodyLimitError,
	LearningMaterialError,
	MAX_MATERIAL_BODY_BYTES,
	MAX_MATERIAL_FILE_BYTES,
	MAX_MATERIAL_PATCH_BODY_BYTES,
	deleteLearningMaterial,
	importLearningMaterial,
	isPublicDemo,
	isValidLearningMaterialId,
	listLearningMaterials,
	materialRevision,
	proofreadLearningMaterial,
	readBoundedJson,
	readLearningMaterial,
	readLearningMaterialOriginal,
} from "@/src/server";

export const dynamic = "force-dynamic";

function errorJson(error: string, status = 400): Response {
	return Response.json({ error }, { status });
}

function downloadHeader(fileName: string): string {
	const cleaned = fileName
		.replace(/[\u0000-\u001f\u007f]/g, "")
		.replace(/[\\/:*?"<>|]/g, "_")
		.trim()
		.slice(0, 200) || "material";
	const extension = /\.[A-Za-z0-9]{1,10}$/.exec(cleaned)?.[0] ?? "";
	const stem = extension ? cleaned.slice(0, -extension.length) : cleaned;
	const asciiStem = stem.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_").trim().slice(0, 100) || "material";
	const ascii = `${asciiStem}${extension.replace(/[^A-Za-z0-9.]/g, "")}`;
	const encoded = encodeURIComponent(cleaned).replace(/['()*]/g, (char) =>
		`%${char.charCodeAt(0).toString(16).toUpperCase()}`,
	);
	return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function unavailableId(id: string, missingMessage = "没有找到这份资料。"): Response | null {
	if (!id) return errorJson("资料 id 无效。");
	if (/[\\/\u0000-\u001f\u007f]/.test(id) || id === "." || id === ".." || id.includes("..")) {
		return errorJson("资料 id 无效。");
	}
	if (!isValidLearningMaterialId(id)) return errorJson(missingMessage, 404);
	return null;
}

export async function GET(request: Request) {
	const params = new URL(request.url).searchParams;
	if (!params.has("id")) {
		return Response.json({ materials: listLearningMaterials() });
	}
	const id = params.get("id") ?? "";
	const invalid = unavailableId(id);
	if (invalid) return invalid;
	const original = params.get("original");
	if (original === "1" || original === "true") {
		const file = readLearningMaterialOriginal(id);
		if (!file) return errorJson("没有找到这份资料。", 404);
		return new Response(new Uint8Array(file.bytes), {
			status: 200,
			headers: {
				"content-type": "application/octet-stream",
				"content-disposition": downloadHeader(file.fileName),
				"x-content-type-options": "nosniff",
				"cache-control": "no-store",
			},
		});
	}
	const record = readLearningMaterial(id);
	if (!record) return errorJson("没有找到这份资料。", 404);
	return Response.json({ ...record, sourceRevision: materialRevision(record.material, record.text) });
}

const IMPORT_ABORTED_MESSAGE = "导入已中止，未保存任何资料。";

export async function POST(request: Request) {
	const signal = request.signal;
	if (signal.aborted) return errorJson(IMPORT_ABORTED_MESSAGE, 499);
	let form: FormData;
	try {
		form = await readBoundedFormData(request, MAX_MATERIAL_BODY_BYTES, signal);
	} catch (error) {
		if (signal.aborted) return errorJson(IMPORT_ABORTED_MESSAGE, 499);
		if (error instanceof FormBodyLimitError) return errorJson("上传内容过大，最大 25 MiB。", 413);
		return errorJson("无法读取上传内容，请重新选择文件。");
	}
	if (signal.aborted) return errorJson(IMPORT_ABORTED_MESSAGE, 499);
	const files = form.getAll("file");
	if (files.length !== 1 || !(files[0] instanceof File)) {
		return errorJson("请通过 file 字段上传一个文件。");
	}
	const file = files[0]!;
	if (file.size > MAX_MATERIAL_FILE_BYTES) return errorJson("文件过大，最大 25 MiB。", 413);
	try {
		const material = await importLearningMaterial(file, { signal });
		if (signal.aborted) {
			// 响应结束前已取消：不能留下调用方收不到回执的资料。
			try { deleteLearningMaterial(material.id); } catch { /* 清理失败不覆盖取消结果 */ }
			return errorJson(IMPORT_ABORTED_MESSAGE, 499);
		}
		return Response.json({ material });
	} catch (error) {
		if (signal.aborted) return errorJson(IMPORT_ABORTED_MESSAGE, 499);
		if (error instanceof LearningMaterialError) return errorJson(error.message, error.status);
		return errorJson("导入资料失败。", 500);
	}
}

export async function PATCH(request: Request) {
	if (isPublicDemo()) return errorJson("公开示范课模式不支持修改资料。", 403);
	let body: unknown;
	try {
		body = await readBoundedJson(request, MAX_MATERIAL_PATCH_BODY_BYTES);
	} catch (error) {
		if (error instanceof CustomBodyLimitError) return errorJson("请求内容过大。", 413);
		return errorJson("请求体不是有效的 JSON。", 400);
	}
	try {
		return Response.json(proofreadLearningMaterial(body));
	} catch (error) {
		if (error instanceof LearningMaterialError) return errorJson(error.message, error.status);
		return errorJson("保存校对结果失败。", 500);
	}
}

export async function DELETE(request: Request) {
	const id = new URL(request.url).searchParams.get("id") ?? "";
	if (!id) return errorJson("缺少资料 id。");
	const invalid = unavailableId(id);
	if (invalid) return invalid;
	try {
		if (!deleteLearningMaterial(id)) return errorJson("没有找到这份资料。", 404);
		return Response.json({ deleted: true });
	} catch (error) {
		if (error instanceof LearningMaterialError) return errorJson(error.message, error.status);
		return errorJson("删除资料失败。", 500);
	}
}
