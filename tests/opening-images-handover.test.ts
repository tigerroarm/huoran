import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	clearOpeningImages,
	HOME_IMAGE_MAX_COUNT,
	readOpeningImages,
	stashOpeningImages,
	toOpeningImageAttachments,
	type HomeOpeningImage,
} from "../components/huoran/opening-prompt.ts";

const PNG_1X1 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
let data: Map<string, string>;
let storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;

function installStorage(value: unknown) {
	Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value });
}

beforeEach(() => {
	data = new Map();
	storage = {
		getItem: (key) => data.get(key) ?? null,
		setItem: (key, value) => {
			data.set(key, value);
		},
		removeItem: (key) => {
			data.delete(key);
		},
	};
	installStorage(storage);
});

afterEach(() => {
	if (originalStorage) Object.defineProperty(globalThis, "sessionStorage", originalStorage);
	else Reflect.deleteProperty(globalThis, "sessionStorage");
});

const fail = () => {
	throw new Error("synthetic storage failure");
};

describe("Home opening images handover storage", () => {
	it("stashes, reads, and idempotently clears valid images (including image-only chats)", () => {
		const images: HomeOpeningImage[] = [
			{ type: "image", data: PNG_1X1, mimeType: "image/png" },
			{ type: "image", data: PNG_1X1, mimeType: "image/webp" },
		];
		assert.equal(stashOpeningImages("chat_img_1", images), true);
		assert.deepEqual(readOpeningImages("chat_img_1"), images);
		assert.equal(data.has("lh.openingImages.chat_img_1"), true);
		assert.equal(data.has("lh.openingPrompt.chat_img_1"), false);

		clearOpeningImages("chat_img_1");
		assert.deepEqual(readOpeningImages("chat_img_1"), []);
		assert.doesNotThrow(() => clearOpeningImages("chat_img_1"));
	});

	it("returns true for empty image lists without writing storage", () => {
		assert.equal(stashOpeningImages("chat_empty", []), true);
		assert.equal(data.size, 0);
	});

	it("caps stashed and read images at HOME_IMAGE_MAX_COUNT (4)", () => {
		const six: HomeOpeningImage[] = Array.from({ length: 6 }, () => ({
			type: "image",
			data: PNG_1X1,
			mimeType: "image/png",
		}));
		assert.equal(stashOpeningImages("chat_cap", six), true);
		assert.equal(readOpeningImages("chat_cap").length, HOME_IMAGE_MAX_COUNT);

		data.set("lh.openingImages.chat_cap_raw", JSON.stringify(six));
		assert.equal(readOpeningImages("chat_cap_raw").length, HOME_IMAGE_MAX_COUNT);
	});

	it("rejects invalid, empty-data, unsupported-mime, or corrupt payloads", () => {
		const mixed = [
			{ type: "image", data: PNG_1X1, mimeType: "image/png" },
			{ type: "image", data: "", mimeType: "image/png" },
			{ type: "image", data: PNG_1X1, mimeType: "image/svg+xml" },
			{ type: "text", data: PNG_1X1, mimeType: "image/png" },
			null,
			"bad",
			{ type: "image", data: PNG_1X1, mimeType: "image/jpeg" },
		];
		assert.deepEqual(toOpeningImageAttachments(mixed), [
			{ type: "image", data: PNG_1X1, mimeType: "image/png" },
			{ type: "image", data: PNG_1X1, mimeType: "image/jpeg" },
		]);

		assert.equal(
			stashOpeningImages("chat_bad", [{ type: "image", data: "", mimeType: "image/png" }]),
			false,
		);
		assert.equal(data.has("lh.openingImages.chat_bad"), false);

		data.set("lh.openingImages.chat_corrupt", "{not-json");
		assert.deepEqual(readOpeningImages("chat_corrupt"), []);

		data.set("lh.openingImages.chat_obj", JSON.stringify({ type: "image", data: PNG_1X1, mimeType: "image/png" }));
		assert.deepEqual(readOpeningImages("chat_obj"), []);
	});

	it("returns cloned chat attachment objects from toOpeningImageAttachments", () => {
		const source: HomeOpeningImage[] = [{ type: "image", data: PNG_1X1, mimeType: "image/gif" }];
		const out = toOpeningImageAttachments(source);
		assert.deepEqual(out, source);
		assert.notEqual(out[0], source[0]);
	});

	it("fails safely when sessionStorage throws or silently drops writes", () => {
		storage.setItem = () => {};
		assert.equal(stashOpeningImages("chat_drop", [{ type: "image", data: PNG_1X1, mimeType: "image/png" }]), false);

		Object.defineProperty(globalThis, "sessionStorage", { configurable: true, get: fail });
		assert.equal(stashOpeningImages("chat_err", [{ type: "image", data: PNG_1X1, mimeType: "image/png" }]), false);
		assert.deepEqual(readOpeningImages("chat_err"), []);
		assert.doesNotThrow(() => clearOpeningImages("chat_err"));
	});
});

describe("Opening images & confidence label wiring", () => {
	const root = resolve(import.meta.dirname, "..");

	it("components/chat.tsx imports and calls readOpeningImages and clearOpeningImages", () => {
		const chatSource = readFileSync(resolve(root, "components/chat.tsx"), "utf8");
		assert.match(chatSource, /import\s*\{[^}]*readOpeningImages[^}]*\}\s*from\s*"@\/components\/huoran\/opening-prompt"/);
		assert.match(chatSource, /import\s*\{[^}]*clearOpeningImages[^}]*\}\s*from\s*"@\/components\/huoran\/opening-prompt"/);
		assert.match(chatSource, /readOpeningImages\(chatId\)/);
		assert.match(chatSource, /clearOpeningImages\(chatId\)/);
		assert.match(chatSource, /toOpeningImageAttachments\(/);
	});

	it("components/huoran/home.tsx guards stashOpeningImages failure and leaves stuck-point cards to memory/graph", () => {
		const homeSource = readFileSync(resolve(root, "components/huoran/home.tsx"), "utf8");
		assert.match(homeSource, /!stashOpeningImages\(match\[1\],\s*images\)/);
		// 首页已移除独立“待攻克卡点”卡，卡点信息只在学习记忆/知识地图中呈现。
		assert.doesNotMatch(homeSource, /记录置信度|待攻克卡点/);
	});

	it("components/graph-view.tsx shows 记录置信度 label on right-drawer stuck-point cards", () => {
		const graphSource = readFileSync(resolve(root, "components/graph-view.tsx"), "utf8");
		assert.match(graphSource, /记录置信度/);
	});
});
