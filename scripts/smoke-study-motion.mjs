/** Verify study motion on real production routes with a temporary learning
 * ledger. No keys, no provider calls, no fixture HTTP responses. Optional
 * HUORAN_MOTION_BASELINE_ROOT captures the same UI on a previous build.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";

const root = path.resolve(process.env.HUORAN_MOTION_BASELINE_ROOT ?? path.join(import.meta.dirname, ".."));
const baseline = Boolean(process.env.HUORAN_MOTION_BASELINE_ROOT);
const outArg = process.argv.indexOf("--out");
const out = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : fs.mkdtempSync(path.join(os.tmpdir(), "huoran-study-motion-"));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-study-motion-home-"));
fs.mkdirSync(out, { recursive: true });
const data = path.join(home, "data");
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(home, "auth.json"), "{}");
const socket = net.createServer();
socket.listen(0, "127.0.0.1"); await once(socket, "listening");
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = "http://127.0.0.1:" + port;
const endpoint = "/api/huoran/learning";
const courseFilter = '[role="group"][aria-label="筛选知识点状态"]';
const durationFilter = '[role="group"][aria-label="今日可用时长"]';
const marker = "[data-study-selection-marker]";
const track = '[data-testid="review-completion-track"]';
const rows = '[data-testid^="course-topic-row-"]';
const env = { PATH: process.env.PATH, HOME: home, NODE_ENV: "production", LH_DATA_DIR: data, LH_AUTH_FILE: path.join(home, "auth.json"), LH_IGNORE_ENV_KEYS: "1", NEXT_TELEMETRY_DISABLED: "1", LH_PUBLIC_DEMO: "0" };
let server, browser, page, logs = "";
const errors = [], blocked = [], external = [], results = [];
const waits = ms => new Promise(resolve => setTimeout(resolve, ms));
async function learning(command) {
	const response = await fetch(origin + endpoint, command ? {
		method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(command),
	} : undefined);
	assert.ok(response.ok, `learning ${command?.action ?? "read"}: ${response.status}`);
	return response.json();
}
async function settle() {
	await page.evaluate(async () => { await document.fonts.ready; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); });
	await waits(200);
}
async function setTheme(mode) {
	const selector = `[aria-label="切换至${mode === "light" ? "浅" : "深"}色模式"]`;
	await page.waitForSelector(selector, { visible: true });
	if (await page.$eval(selector, el => el.getAttribute("aria-checked")) !== "true") {
		const saved = page.waitForResponse(r => r.url().endsWith("/api/settings/appearance") && r.request().method() === "PUT" && r.ok());
		await page.click(selector);
		await saved;
	}
	await page.waitForFunction(m => document.documentElement.classList.contains(m), {}, mode);
}
async function screenshot(label) {
	await settle();
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
	await page.screenshot({ path: path.join(out, label + ".png") });
}
async function selectedGroup(group) {
	return page.$eval(group, (el, marker) => {
		const active = el.querySelector('[aria-pressed="true"]');
		const surface = el.querySelector(marker);
		// Normalize to the scrolling content's coordinate system. A native
		// click in the 860px window can scroll the off-screen filter into
		// view and its shorter filtered list can then clamp scrollTop.
		// Neither is a displacement of the segment hit areas or text.
		const box = node => {
			const rect = node.getBoundingClientRect();
			let x = rect.x + window.scrollX, y = rect.y + window.scrollY;
			for (let parent = node.parentElement; parent && parent !== document.body && parent !== document.documentElement; parent = parent.parentElement) {
				x += parent.scrollLeft; y += parent.scrollTop;
			}
			return {x, y, w:rect.width, h:rect.height};
		};
		return { active: active?.textContent, buttons: [...el.querySelectorAll("button")].map(box),
			marker: surface ? { ...box(surface), mode: surface.getAttribute("data-study-selection-marker"), pointer: getComputedStyle(surface).pointerEvents, decorative: surface.getAttribute("aria-hidden") } : null };
	}, marker);
}
async function sampleClick(group, index, expectMotion, useKeyboard = false) {
	const target = `${group} button:nth-of-type(${index + 1})`;
	await page.$eval(target, el => el.scrollIntoView({block:"center", inline:"nearest", behavior:"instant"}));
	await settle();
	const before = await selectedGroup(group);
	assert.ok(before.active);
	// Sample the actual moving marker each animation frame rather than
	// presume successful motion from the presence of a library or CSS class.
	// Use the actual focused button for keyboard sampling.
	if (useKeyboard) await page.focus(target);
	await page.evaluate(({ group, marker }) => {
		window.studyMotionFrames = [];
		window.studyMotionDone = false;
		const groupEl = document.querySelector(group);
		groupEl.addEventListener("click", () => {
			const start = performance.now();
			const sample = () => {
				const el = groupEl.querySelector(marker);
				const rect = el?.getBoundingClientRect();
				window.studyMotionFrames.push({ t: performance.now() - start, x: rect?.x, w: rect?.width, active: groupEl.querySelector('[aria-pressed="true"]')?.textContent });
				if (performance.now() - start < 360) requestAnimationFrame(sample);
				else window.studyMotionDone = true;
			};
			requestAnimationFrame(sample);
		}, { capture: true, once: true });
	}, { group, marker });
	if (useKeyboard) await page.keyboard.press("Space");
	else await page.click(target);
	await page.waitForFunction((group, index) => document.querySelector(group)?.querySelectorAll("button")[index]?.getAttribute("aria-pressed") === "true", {}, group, index);
	await page.waitForFunction(() => window.studyMotionDone === true);
	const frames = await page.evaluate(() => window.studyMotionFrames);
	const after = await selectedGroup(group);
	if (!baseline) {
		assert.deepEqual(after.buttons, before.buttons, "segment labels and hit areas stay in place");
		const expected = after.buttons[index];
		assert.ok(Math.abs(after.marker.x - expected.x) < 1 && Math.abs(after.marker.w - expected.w) < 1, JSON.stringify(after));
		assert.equal(after.marker.pointer, "none");
		assert.equal(after.marker.decorative, "true");
		assert.equal(after.marker.mode, expectMotion ? "motion" : "static");
		const old = before.marker.x;
		const end = expected.x;
		const intermediate = frames.filter(f => f.x !== undefined && Math.abs(f.x-old) > 2 && Math.abs(f.x-end) > 2);
		assert.ok(Math.abs(old-end) > 10, "distinct selections");
		if (expectMotion) assert.ok(intermediate.length, "expected genuine shared-layout motion: " + JSON.stringify(frames));
		else assert.equal(intermediate.length, 0, "reduced motion must never slide");
	}
	return { before, after, frames };
}
async function openCourse(courseId) {
	await page.goto(origin + "/courses?id=" + encodeURIComponent(courseId), { waitUntil: "domcontentloaded", timeout: 120_000 });
	await page.waitForSelector(courseFilter, { visible: true });
	await page.waitForFunction((rows) => document.querySelectorAll(rows).length === 3, {}, rows);
	if (!baseline) await page.waitForSelector(`${courseFilter} [data-study-selection-marker]`, { visible: true });
	await settle();
}
async function openReview(courseId) {
	await page.goto(origin + "/review?course=" + encodeURIComponent(courseId) + "&minutes=10", { waitUntil: "domcontentloaded", timeout: 120_000 });
	await page.waitForSelector('[data-testid="practice-option-0"]', { visible: true });
	await page.waitForFunction(() => document.querySelector('[data-testid="minutes-10"]')?.getAttribute("aria-pressed") === "true");
	if (!baseline) await page.waitForSelector(track, { visible: true });
	await settle();
}
try {
	assert.ok(fs.existsSync(path.join(root, ".next", "BUILD_ID")), "Run production build first.");
	server = spawn(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
	server.stdout.on("data", d => logs = (logs+d).slice(-12000));
	server.stderr.on("data", d => logs = (logs+d).slice(-12000));
	const deadline = Date.now() + 180_000;
	while (true) {
		if (server.exitCode !== null || Date.now() > deadline) throw new Error("server unavailable: " + logs);
		try { if ((await fetch(origin + endpoint, { signal: AbortSignal.timeout(3000) })).ok) break; } catch {}
		await waits(500);
	}
	const courseId = (await learning({ action: "import", pack: { version: 1, title: "微积分 · 交互验收", topics: [
		{ title: "变化率与导数", questions: [{ prompt: "瞬时变化率对应哪一种量？", options: ["导数", "面积", "函数值"], answer: 0, explanation: "导数刻画函数在一点的局部变化率。" }] },
		{ title: "可导与连续", questions: [{ prompt: "函数在一点可导，是否必然连续？", options: ["是", "否"], answer: 0, explanation: "可导必然连续，反之不成立。" }] },
		{ title: "积分的几何意义", questions: [{ prompt: "非负函数定积分的几何意义是什么？", options: ["曲线下方面积", "斜率"], answer: 0, explanation: "积分是面积的累加。" }] },
	] } })).courseId;
	assert.ok(courseId);
	const snapshot = await learning();
	const questionId = snapshot.questions.find(q => q.prompt === "瞬时变化率对应哪一种量？")?.id;
	assert.ok(questionId);
	const sessionId = (await learning({ action: "start", questionId })).sessionId;
	assert.equal((await learning({ action: "answer", sessionId, choice: 1 })).attempt.correct, false);
	browser = await puppeteer.launch({ headless: true, userDataDir: path.join(home,"browser"), ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }), args: ["--no-sandbox","--disable-dev-shm-usage","--disable-background-networking"] });
	page = await browser.newPage();
	page.setDefaultTimeout(45000);
	page.on("pageerror", err => errors.push(err.message));
	await page.setRequestInterception(true);
	page.on("request", req => {
		const url = new URL(req.url());
		if (["data:", "blob:"].includes(url.protocol)) return req.continue();
		if (url.origin !== origin) { external.push(url.origin); return req.abort(); }
		if (url.pathname === "/api/events") return req.respond({ status: 204 });
		if (["GET","HEAD"].includes(req.method())) return req.continue();
		if (url.pathname === "/api/settings/appearance" && req.method() === "PUT") return req.continue();
		if (url.pathname === endpoint && req.method() === "POST") {
			const command = JSON.parse(req.postData());
			if (["start","answer"].includes(command.action)) return req.continue();
		}
		blocked.push([req.method(),url.pathname]); return req.abort();
	});
	for (const mode of ["light", "dark"]) {
		for (const [width,height] of [[1280,800],[1440,900],[1920,1080],[860,800]]) {
			await page.setViewport({ width,height,deviceScaleFactor:1 });
			await openCourse(courseId);
			await setTheme(mode);
			await screenshot(`${mode}-${width}-course-all`);
			const transition = await sampleClick(courseFilter, 1, true);
			await page.waitForFunction((rows) => document.querySelectorAll(rows).length === 1, {}, rows);
			await screenshot(`${mode}-${width}-course-attention`);
			await openReview(courseId);
			const durationTransition = await sampleClick(durationFilter, 2, true);
			assert.ok(durationTransition.after.active?.includes("20"));
			await screenshot(`${mode}-${width}-review`);
			results.push({ mode,width,height,transition,durationTransition });
		}
	}
	// Real submitted result, not answer selection or an estimated progress bar.
	await page.setViewport({ width:1440,height:900,deviceScaleFactor:1 });
	await openReview(courseId);
	if (!baseline) assert.equal(await page.$eval(track, el => el.getAttribute("aria-valuenow")), "0");
	await page.click('[data-testid="practice-option-0"]');
	if (!baseline) {
		assert.equal(await page.$eval(track, el => el.getAttribute("aria-valuenow")), "0");
		await page.evaluate(sel => {
			window.studyTrackFrames = [];
			window.studyTrackDone = false;
			const observer = new MutationObserver(() => {
				const node = document.querySelector(sel);
				if (node?.getAttribute("aria-valuenow") !== "1") return;
				observer.disconnect();
				const start = performance.now();
				const sample = () => {
					const el = document.querySelector(sel);
					const fraction = el.firstElementChild.getBoundingClientRect().width / el.getBoundingClientRect().width;
					window.studyTrackFrames.push({t:performance.now()-start, fraction, actual:Number(el.getAttribute("aria-valuenow"))/Number(el.getAttribute("aria-valuemax"))});
					if (performance.now()-start < 300) requestAnimationFrame(sample);
					else window.studyTrackDone = true;
				};
				requestAnimationFrame(sample);
			});
			observer.observe(document.querySelector(sel), {attributes:true, attributeFilter:["aria-valuenow"]});
		}, track);
	}
	const saved = page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === "POST" && JSON.parse(r.request().postData()).action === "answer" && r.ok());
	await page.click('[data-testid="practice-submit-btn"]');
	await saved;
	await page.waitForSelector('[data-testid="practice-feedback"]', {visible:true});
	if (!baseline) {
		await page.waitForFunction(sel => document.querySelector(sel)?.getAttribute("aria-valuenow") === "1" && window.studyTrackDone, {}, track);
		const frames = await page.evaluate(() => window.studyTrackFrames);
		const last = frames.at(-1);
		assert.ok(frames.some(f => f.fraction > .01 && f.fraction < f.actual-.01), "expected genuine fill interpolation after confirmed submission: " + JSON.stringify(frames));
		assert.ok(Math.abs(last.fraction-last.actual) < .01, "fill correctly reaches authoritative progress");
		results.push({confirmedTrack:frames});
	}
	await screenshot("dark-1440-review-confirmed");
	if (!baseline) {
		// Finish the real round with one intentionally wrong answer, then
		// start its redo. The new round must not animate backwards from
		// the previous round's 100% visual progress.
		const priorPrompt = await page.$eval('[data-testid="practice-prompt"]', el=>el.textContent);
		await page.click('[data-testid="practice-continue-btn"]');
		await page.waitForFunction(prompt => {
			const option = document.querySelector('[data-testid="practice-option-1"]');
			return option && !option.disabled && document.querySelector('[data-testid="practice-prompt"]')?.textContent !== prompt;
		}, {}, priorPrompt);
		await page.click('[data-testid="practice-option-1"]');
		const secondSaved = page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === "POST" && JSON.parse(r.request().postData()).action === "answer" && r.ok());
		await page.click('[data-testid="practice-submit-btn"]');
		await secondSaved;
		await page.waitForFunction(sel => {
			const el = document.querySelector(sel);
			return el?.getAttribute("aria-valuenow") === el?.getAttribute("aria-valuemax") && el?.getAttribute("aria-valuenow") === "2";
		}, {}, track);
		await page.click('[data-testid="practice-continue-btn"]');
		await page.waitForSelector('[data-testid="summary-redo-wrong-btn"]', {visible:true});
		await settle();
		await page.evaluate(sel => { window.previousRoundTrack = document.querySelector(sel); }, track);
		await page.click('[data-testid="summary-redo-wrong-btn"]');
		await page.waitForFunction(sel => {
			const el = document.querySelector(sel);
			return el && el !== window.previousRoundTrack && el.getAttribute("aria-valuenow") === "0";
		}, {}, track);
		const newRoundFill = await page.$eval(track, el => el.firstElementChild.getBoundingClientRect().width/el.getBoundingClientRect().width);
		assert.equal(newRoundFill, 0, "new round starts with an empty fill, not an animation backwards from the previous one");
		results.push({newRoundFill});
		await screenshot("dark-1440-review-redo-reset");
		await openCourse(courseId);
		await page.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"reduce"}]);
		await page.waitForSelector(`${courseFilter} [data-study-selection-marker="static"]`);
		results.push({ reducedCourse: await sampleClick(courseFilter, 2, false, true) });
		await screenshot("dark-1440-course-empty-reduced");
		await page.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"no-preference"}]);
		await openReview(courseId);
		await page.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"reduce"}]);
		await page.waitForSelector(`${durationFilter} [data-study-selection-marker="static"]`);
		results.push({ reducedReview: await sampleClick(durationFilter, 2, false, true) });
		assert.equal(await page.$eval(track + " > div", el => getComputedStyle(el).transitionProperty), "none");
	}
	assert.deepEqual(errors, []);
	assert.deepEqual(blocked, []);
	assert.deepEqual(external, []);
	console.log(JSON.stringify({baseline, mode:"production", scenarios:results.length, out}));
} catch (error) {
	await page?.screenshot({path:path.join(out,"failure.png")}).catch(()=>{});
	console.error(logs.slice(-2500));
	throw error;
} finally {
	fs.writeFileSync(path.join(out, "results.json"), JSON.stringify({baseline,mode:"production",results,errors,blocked,external},null,2));
	await browser?.close();
	if (server?.exitCode === null) { const done=once(server,"exit"); server.kill(); await done; }
	fs.rmSync(home, {recursive:true,force:true});
}
