import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	HOME_MATERIAL_ACCEPT_ATTR,
	HOME_MATERIAL_MAX_FILE_BYTES,
	classifyHomeFile,
	classifyHomeFiles,
	readUploadedHomeMaterial,
} from "../components/huoran/home-material-import.ts";
import { MAX_MATERIAL_FILE_BYTES } from "../src/server/learning-material-parse.ts";

describe("home material import helpers", () => {
	it("classifies supported documents and videos as materials while keeping images as question attachments", () => {
		for (const name of [
			"讲义.pdf",
			"笔记.txt",
			"总结.md",
			"总结.markdown",
			"网页.html",
			"网页.htm",
			"作业.docx",
			"课件.pptx",
			"字幕.srt",
			"字幕.vtt",
			"课堂.mp4",
			"课堂.mov",
			"课堂.webm",
			"课堂.mkv",
		]) {
			assert.equal(classifyHomeFile({ name, type: "application/octet-stream" }), "material", name);
		}
		for (const name of ["板书.png", "板书.jpg", "板书.jpeg", "板书.webp", "动图.gif"]) {
			assert.equal(classifyHomeFile({ name, type: "" }), "image", name);
		}
		assert.equal(classifyHomeFile({ name: "粘贴截图", type: "image/png" }), "image");
		for (const file of [
			{ name: "程序.exe", type: "application/octet-stream" },
			{ name: "图.svg", type: "image/svg+xml" },
			{ name: "包.zip", type: "application/zip" },
		]) {
			assert.equal(classifyHomeFile(file), "unsupported", file.name);
		}
	});

	it("groups batches without silently reclassifying mixed or invalid files", () => {
		const image = new File(["img"], "题.png", { type: "image/png" });
		const doc = new File(["doc"], "讲义.pdf", { type: "application/pdf" });
		const invalid = new File(["bin"], "bad.exe", { type: "application/octet-stream" });
		const batch = classifyHomeFiles([image, doc, invalid]);
		assert.deepEqual(batch.images, [image]);
		assert.deepEqual(batch.materials, [doc]);
		assert.deepEqual(batch.unsupported, [invalid]);
	});

	it("derives the picker accept list from supported non-image material types", () => {
		const accept = HOME_MATERIAL_ACCEPT_ATTR.split(",");
		for (const ext of [".pdf", ".txt", ".md", ".markdown", ".html", ".docx", ".pptx", ".srt", ".vtt", ".mp4", ".mov", ".webm", ".mkv"]) {
			assert.ok(accept.includes(ext), `accept includes ${ext}`);
		}
		for (const ext of [".png", ".jpg", ".jpeg", ".webp"]) {
			assert.ok(!accept.includes(ext), `accept excludes image ${ext}`);
		}
	});

	it("keeps the local size precheck aligned with the server material limit", () => {
		assert.equal(HOME_MATERIAL_MAX_FILE_BYTES, MAX_MATERIAL_FILE_BYTES);
		assert.equal(HOME_MATERIAL_MAX_FILE_BYTES, 25 * 1024 * 1024);
	});

	it("accepts only upload responses with a usable material id", () => {
		assert.deepEqual(
			readUploadedHomeMaterial({ material: { id: " mat_1 ", title: " 讲义 " } }, "fallback"),
			{ id: "mat_1", title: "讲义" },
		);
		assert.deepEqual(
			readUploadedHomeMaterial({ material: { id: "mat_2", title: " " } }, "讲义.pdf"),
			{ id: "mat_2", title: "讲义.pdf" },
		);
		for (const invalid of [null, {}, { material: null }, { material: {} }, { material: { id: "" } }, { material: { id: 42 } }, []]) {
			assert.equal(readUploadedHomeMaterial(invalid, "fallback"), null);
		}
	});
});
