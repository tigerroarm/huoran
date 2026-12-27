/** Desktop regression: a returning learner's older records stay searchable,
 * while empty search remains compact and printed handbook callouts survive.
 * Run: npm run build && node scripts/smoke-command-palette-print.mjs
 * CHROME_PATH overrides the installed Chrome channel. No models or real data. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";

const root = path.resolve(import.meta.dirname, "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-palette-print-"));
const data = path.join(home, "data");
const results = {};
const errors = [];
let server;
let browser;
let logs = "";
let modelPosts = 0;

function seedData() {
	const chatDir = path.join(data, "chats");
	const handbookDir = path.join(data, "huoran", "handbooks");
	fs.mkdirSync(chatDir, { recursive: true });
	fs.mkdirSync(handbookDir, { recursive: true });
	fs.writeFileSync(path.join(home, "auth.json"), "{}");
	const date = i => new Date(Date.UTC(2026, 11, 24 - i)).toISOString();
	for (let i = 1; i <= 13; i++) {
		const id = `chat_fixture${i}`;
		fs.writeFileSync(path.join(chatDir, id + ".json"), JSON.stringify({
			id, title: i === 13 ? "old-chat-sentinel" : `Synthetic canvas ${i}`,
			createdAt: date(i), updatedAt: date(i), messages: [],
		}));
	}
	for (let i = 1; i <= 9; i++) {
		const id = `hb_fixture000${i}`;
		fs.writeFileSync(path.join(handbookDir, id + ".json"), JSON.stringify({
			version: 1, id, title: i === 9 ? "old-handbook-sentinel" : `Synthetic handbook ${i}`,
			topic: "Synthetic QA", status: "ready", createdAt: date(i), updatedAt: date(i),
			outline: [{ title: "Test chapter", goal: "Test printing" }],
			chapters: [{
				id: "chapter_1", index: 0, title: "Test chapter", goal: "Test printing",
				updatedAt: date(i), generatedBy: "template",
				blocks: [
					{ id: "blk_warn", type: "callout", tone: "warning", title: "PRINT WARNING FIXTURE", body: "Synthetic warning" },
					{ id: "blk_hint", type: "callout", tone: "note", title: "PRINT HINT FIXTURE", body: "Synthetic hint" },
				],
			}],
		}));
	}
	const entries = Array.from({ length: 9 }, (_, j) => {
		const i = j + 1;
		return { id: `mem_fixture${i}`, kind: "weakness", title: i === 9 ? "old-memory-sentinel" : `Synthetic memory ${i}`,
			detail: "Synthetic detail", confidence: 0.9, createdAt: date(i), updatedAt: date(i) };
	});
	fs.writeFileSync(path.join(data, "huoran", "memory.json"), JSON.stringify({ version: 1, profile: {}, updatedAt: date(1), entries }));
}

async function startServer() {
	if (!fs.existsSync(path.join(root, ".next", "BUILD_ID"))) throw new Error("Run npm run build first");
	const listener = net.createServer();
	listener.listen(0, "127.0.0.1");
	await once(listener, "listening");
	const port = listener.address().port;
	await new Promise(resolve => listener.close(resolve));
	const env = {
		...process.env, HOME: home, NODE_ENV: "production",
		LH_DATA_DIR: data, LH_AUTH_FILE: path.join(home, "auth.json"),
		LH_IGNORE_ENV_KEYS: "1", NEXT_TELEMETRY_DISABLED: "1",
	};
	server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
		cwd: root, env, stdio: ["ignore", "pipe", "pipe"],
	});
	server.stdout.on("data", chunk => { logs += chunk; });
	server.stderr.on("data", chunk => { logs += chunk; });
	const origin = `http://127.0.0.1:${port}`;
	const deadline = Date.now() + 90_000;
	while (Date.now() < deadline) {
		if (server.exitCode !== null) throw new Error(`Server exited: ${logs}`);
		try {
			const res = await fetch(origin + "/api/chats", { signal: AbortSignal.timeout(2000) });
			if (res.ok && (await res.json()).chats.length === 13) return origin;
		} catch {}
		await new Promise(resolve => setTimeout(resolve, 200));
	}
	throw new Error("Isolated server did not serve seeded chats");
}
async function stopServer() {
	if (!server || server.exitCode !== null) return;
	server.kill("SIGTERM");
	const timer = setTimeout(() => server.kill("SIGKILL"), 5000);
	try { await once(server, "exit"); } finally { clearTimeout(timer); }
}
try {
	seedData();
	const origin = await startServer();
	browser = await puppeteer.launch({
		headless: true, userDataDir: path.join(home, "browser"),
		...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }),
		args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking"],
	});
	const page = await browser.newPage();
	await page.setViewport({ width: 1440, height: 900 });
	page.setDefaultTimeout(30_000);
	page.on("pageerror", error => errors.push(error.message));
	await page.setRequestInterception(true);
	page.on("request", req => {
		const url = new URL(req.url());
		if (url.origin !== origin) return req.abort().catch(() => {});
		if (url.pathname === "/api/chat" && req.method() === "POST") {
			modelPosts++;
			return req.abort().catch(() => {});
		}
		if (url.pathname === "/api/events") return req.respond({ status: 204 }).catch(() => {});
		return req.continue().catch(() => {});
	});
	const hydrated = page.waitForRequest(req => req.url() === origin + "/api/themes");
	await page.goto(origin + "/handbooks/hb_fixture0001", { waitUntil: "domcontentloaded" });
	await page.waitForFunction(() => document.body.innerText.includes("PRINT WARNING FIXTURE"));
	await page.emulateMediaType("print");
	results.print = await page.evaluate(() => {
		const visible = element => !!element && element.getClientRects().length > 0 && getComputedStyle(element).display !== "none";
		const callouts = [...document.querySelectorAll("aside")].filter(element => !element.querySelector("aside"));
		const warning = callouts.find(element => element.textContent.includes("PRINT WARNING FIXTURE"));
		const hint = callouts.find(element => element.textContent.includes("PRINT HINT FIXTURE"));
		const chrome = [...document.querySelectorAll("[data-print-hidden=true],.lh-sidebar,nav")];
		return { warning: visible(warning), hint: visible(hint), chrome: chrome.length > 0 && chrome.every(element => !visible(element)) };
	});
	await page.emulateMediaType("screen");
	await hydrated;
	const trigger = '[data-testid="command-palette-trigger"]';
	const palette = '[data-testid="command-palette"]';
	const input = '[data-testid="command-palette-input"]';
	await page.focus(trigger);
	await page.keyboard.down("Control");
	await page.keyboard.press("KeyK");
	await page.keyboard.up("Control");
	await page.waitForSelector(input);
	await page.waitForFunction(() => {
		const text = document.querySelector('[data-testid="command-palette"]')?.innerText ?? "";
		return text.includes("13 条学习记录") && text.includes("9 卡点");
	});
	results.empty = await page.evaluate(() => [...document.querySelectorAll("[cmdk-group]")].slice(-3).map(group => group.querySelectorAll("[cmdk-item]").length));
	for (const query of ["old-chat-sentinel", "old-handbook-sentinel", "old-memory-sentinel"]) {
		await page.focus(input);
		await page.keyboard.down("Control");
		await page.keyboard.press("KeyA");
		await page.keyboard.up("Control");
		await page.keyboard.type(query);
		await page.waitForFunction(q => [...document.querySelectorAll("[cmdk-item]")].some(item => item.textContent.includes(q) && item.getClientRects().length > 0), {}, query);
		results[query] = true;
	}
	await page.keyboard.press("Escape");
	await page.waitForFunction(selector => !document.querySelector(selector), {}, palette);
	await page.waitForFunction(selector => document.activeElement?.matches(selector), {}, trigger);
	results.focus = true;
	await page.click(trigger);
	await page.waitForSelector(input);
	await page.keyboard.type("old-handbook-sentinel");
	await page.waitForFunction(() => [...document.querySelectorAll("[cmdk-item]")].some(item => item.textContent.includes("old-handbook-sentinel") && item.getClientRects().length > 0));
	await page.keyboard.press("Enter");
	await page.waitForFunction(() => location.pathname === "/handbooks/hb_fixture0009" && document.body.innerText.includes("old-handbook-sentinel"));
	results.enter = true;
	assert.deepEqual(results.print, { warning: true, hint: true, chrome: true });
	assert.deepEqual(results.empty, [12, 8, 8]);
	assert.equal(modelPosts, 0);
	assert.deepEqual(errors, []);
	console.log(JSON.stringify({ results, modelPosts, errors }));
} catch (error) {
	console.error(JSON.stringify({ results, modelPosts, errors }), logs);
	throw error;
} finally {
	await browser?.close();
	await stopServer();
	fs.rmSync(home, { recursive: true, force: true });
}
