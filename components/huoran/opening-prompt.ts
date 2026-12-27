/**
 * Optional photo-question handover helper for the Home workbench composer.
 * Stashes up to 4 small base64 images under a separate sessionStorage key so
 * existing text-only `components/opening-prompt.ts` contracts remain untouched.
 */
export interface HomeOpeningImage {
	type: "image";
	data: string;
	mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
}

export const HOME_IMAGE_MAX_COUNT = 4;
const ALLOWED_IMAGE_TYPES = new Set<HomeOpeningImage["mimeType"]>([
	"image/png",
	"image/jpeg",
	"image/webp",
	"image/gif",
]);
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

const keyFor = (id: string) => `lh.openingImages.${id}`;

export function readHomeImageFile(file: File): Promise<HomeOpeningImage | null> {
	if (!ALLOWED_IMAGE_TYPES.has(file.type as HomeOpeningImage["mimeType"])) return Promise.resolve(null);
	if (file.size > MAX_IMAGE_BYTES) return Promise.resolve(null);
	return new Promise((resolve) => {
		const reader = new FileReader();
		reader.onerror = () => resolve(null);
		reader.onload = () => {
			if (typeof reader.result !== "string") return resolve(null);
			const comma = reader.result.indexOf(",");
			if (comma < 0) return resolve(null);
			resolve({
				type: "image",
				data: reader.result.slice(comma + 1),
				mimeType: file.type as HomeOpeningImage["mimeType"],
			});
		};
		reader.readAsDataURL(file);
	});
}

export function toOpeningImageAttachments(images: readonly unknown[]): HomeOpeningImage[] {
	return images
		.filter(
			(item): item is HomeOpeningImage =>
				!!item &&
				typeof item === "object" &&
				(item as HomeOpeningImage).type === "image" &&
				typeof (item as HomeOpeningImage).data === "string" &&
				(item as HomeOpeningImage).data.length > 0 &&
				ALLOWED_IMAGE_TYPES.has((item as HomeOpeningImage).mimeType),
		)
		.slice(0, HOME_IMAGE_MAX_COUNT)
		.map((item) => ({ type: "image" as const, data: item.data, mimeType: item.mimeType }));
}

export function stashOpeningImages(id: string, images: readonly HomeOpeningImage[]): boolean {
	if (images.length === 0) return true;
	const valid = toOpeningImageAttachments(images);
	if (valid.length === 0) return false;
	try {
		const value = JSON.stringify(valid);
		globalThis.sessionStorage.setItem(keyFor(id), value);
		return globalThis.sessionStorage.getItem(keyFor(id)) === value;
	} catch {
		return false;
	}
}

export function readOpeningImages(id: string): HomeOpeningImage[] {
	try {
		const raw = globalThis.sessionStorage.getItem(keyFor(id));
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return toOpeningImageAttachments(parsed);
	} catch {
		return [];
	}
}

export function clearOpeningImages(id: string): void {
	try {
		globalThis.sessionStorage.removeItem(keyFor(id));
	} catch {
		/* ignore storage errors */
	}
}
