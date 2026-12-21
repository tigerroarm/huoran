/**
 * Same-tab handover of a new session's full opening text. Never put the
 * message in the navigation URL: long query payloads can be rejected before
 * the chat page loads. Storage is required for automatic delivery, not an
 * optional best-effort side effect of navigating away from the source draft.
 */
export const OPENING_PROMPT_FAILURE = "没能打开这次学习记录。你写的内容还在，再发一次就行。";

export interface OpeningImage {
	type: "image";
	data: string;
	mimeType: string;
}

export interface OpeningPrompt {
	text: string;
	/** Written BEFORE sending. A later mount restores a draft, never reposts. */
	attempted: boolean;
	images?: OpeningImage[];
}

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const keyFor = (id: string) => `lh.openingPrompt.${id}`;
/** Same-tab handover for photos that do not fit in sessionStorage. */
const openingImages = new Map<string, OpeningImage[]>();

function readImages(value: unknown): OpeningImage[] | undefined {
	if (!Array.isArray(value) || value.length === 0 || value.length > 4) return undefined;
	const images: OpeningImage[] = [];
	for (const item of value) {
		if (!item || typeof item !== "object") return undefined;
		const image = item as { type?: unknown; data?: unknown; mimeType?: unknown };
		if (image.type !== "image" || typeof image.data !== "string" || image.data.length === 0) return undefined;
		if (typeof image.mimeType !== "string" || !IMAGE_TYPES.has(image.mimeType)) return undefined;
		images.push({ type: "image", data: image.data, mimeType: image.mimeType });
	}
	return images;
}

function writeOpeningPrompt(id: string, value: string): boolean {
	const storage = globalThis.sessionStorage;
	storage.setItem(keyFor(id), value);
	return storage.getItem(keyFor(id)) === value;
}

export function stashOpeningPrompt(id: string, text: string, attempted = false, images?: readonly OpeningImage[]): boolean {
	try {
		const kept = images ?? readOpeningPromptEntry(id)?.images;
		if (kept?.length) openingImages.set(id, [...kept]);
		else openingImages.delete(id);
		const value = JSON.stringify({ text, attempted, ...(kept?.length ? { images: [...kept] } : {}) } satisfies OpeningPrompt);
		// Catch both the storage getter and its methods (quota/security errors).
		try {
			if (writeOpeningPrompt(id, value)) return true;
		} catch { /* A photo can exceed the sessionStorage quota. */ }
		// The prompt text still has to survive. Images stay in this tab's memory.
		if (!kept?.length) return false;
		const textOnly = JSON.stringify({ text, attempted } satisfies OpeningPrompt);
		return writeOpeningPrompt(id, textOnly);
	} catch {
		return false;
	}
}

export function readOpeningPromptEntry(id: string): OpeningPrompt | undefined {
	try {
		const value = globalThis.sessionStorage.getItem(keyFor(id));
		if (!value) return undefined;
		try {
			const entry: unknown = JSON.parse(value);
			if (entry && typeof entry === "object" && "text" in entry && typeof entry.text === "string" &&
				entry.text.length > 0 && "attempted" in entry && typeof entry.attempted === "boolean") {
				const images = "images" in entry ? readImages(entry.images) : undefined;
				if ("images" in entry && entry.images !== undefined && !images) return { text: entry.text, attempted: entry.attempted };
				const kept = images ?? openingImages.get(id);
				return { text: entry.text, attempted: entry.attempted, ...(kept?.length ? { images: kept } : {}) };
			}
		} catch { /* Old raw-text stashes have no proof that sending never began. */ }
		return { text: value, attempted: true };
	} catch {
		return undefined;
	}
}

export function readOpeningPrompt(id: string): string | undefined {
	return readOpeningPromptEntry(id)?.text;
}

export function clearOpeningPrompt(id: string): boolean {
	openingImages.delete(id);
	try {
		globalThis.sessionStorage.removeItem(keyFor(id));
		return true;
	} catch {
		// Canonical conversation/acknowledgment remains the truth. A later
		// mount with real conversation can try cleanup again; never crash it.
		return false;
	}
}
