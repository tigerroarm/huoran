/**
 * 首页拖入 / 选择单份学习资料的纯辅助。
 *
 * 关键约束：
 * - 文档与视频复用 `/api/huoran/materials` 的允许类型和上传契约，图片仍走首页直接提问附件；
 * - 体积上限与服务端 `MAX_MATERIAL_FILE_BYTES` 保持一致（测试守卫），仅做本地预检。
 */

import {
	detectMaterialKind,
	IMAGE_MATERIAL_EXTENSIONS,
	SUPPORTED_MATERIAL_EXTENSIONS,
} from "./material-types.ts";

/** 与 `src/server/learning-material-parse.ts` 的上传硬上限一致，避免大文件白传。 */
export const HOME_MATERIAL_MAX_FILE_BYTES = 25 * 1024 * 1024;

const HOME_IMAGE_MIME_TYPES = new Set([
	"image/png",
	"image/jpeg",
	"image/webp",
	"image/gif",
]);

const IMAGE_EXTENSION_SET = new Set<string>(IMAGE_MATERIAL_EXTENSIONS);

/** 首页“导入资料”本地选择器接受的文件类型：文档与视频，图片仍由题目图片入口处理。 */
export const HOME_MATERIAL_ACCEPT_ATTR = SUPPORTED_MATERIAL_EXTENSIONS
	.filter((extension) => !IMAGE_EXTENSION_SET.has(extension))
	.join(",");

export type HomeFileCategory = "image" | "material" | "unsupported";

export interface HomeFileBatch {
	images: File[];
	materials: File[];
	unsupported: File[];
}

/** 按文件名优先、MIME 兜底判断首页文件去向，.gif 保留为题目图片。 */
export function classifyHomeFile(file: Pick<File, "name" | "type">): HomeFileCategory {
	const name = file.name.trim().toLowerCase();
	const kind = detectMaterialKind(name);
	if (kind === "image" || name.endsWith(".gif")) return "image";
	if (kind !== null) return "material";
	if (HOME_IMAGE_MIME_TYPES.has(file.type.trim().toLowerCase())) return "image";
	return "unsupported";
}

export function classifyHomeFiles(files: readonly File[]): HomeFileBatch {
	const batch: HomeFileBatch = { images: [], materials: [], unsupported: [] };
	for (const file of files) {
		const category = classifyHomeFile(file);
		if (category === "image") batch.images.push(file);
		else if (category === "material") batch.materials.push(file);
		else batch.unsupported.push(file);
	}
	return batch;
}

export interface HomeUploadedMaterial {
	id: string;
	title: string;
}

/** 校验上传响应中的资料 id 后再展示阅读链接，避免错误响应生成坏链接。 */
export function readUploadedHomeMaterial(raw: unknown, fallbackTitle: string): HomeUploadedMaterial | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const material = (raw as { material?: unknown }).material;
	if (!material || typeof material !== "object" || Array.isArray(material)) return null;
	const id = (material as { id?: unknown }).id;
	if (typeof id !== "string" || !id.trim()) return null;
	const title = (material as { title?: unknown }).title;
	return {
		id: id.trim(),
		title: typeof title === "string" && title.trim() ? title.trim() : fallbackTitle,
	};
}
