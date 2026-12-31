/** Huoran's desktop design contract on the real app.
 * Production: npm run build && npm run ui:smoke -- --out /tmp/huoran-ui
 * Diagnostic dev mode: --dev (not production acceptance).
 * Uses an isolated home/data/auth, denies nonlocal requests and all API
 * writes except the theme toggle on that disposable data. No model calls.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";

const root = path.resolve(import.meta.dirname, "..");
const dev = process.argv.includes("--dev");
const outArg = process.argv.indexOf("--out");
const out = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : fs.mkdtempSync(path.join(os.tmpdir(), "huoran-ui-evidence-"));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-ui-home-"));
const data = path.join(home, "data");
fs.mkdirSync(data, { recursive: true });
fs.mkdirSync(out, { recursive: true });
const listen = net.createServer();
listen.listen(0, "127.0.0.1");
await once(listen, "listening");
const port = listen.address().port;
await new Promise(resolve => listen.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const env = { ...process.env, HOME: home, NODE_ENV: dev ? "development" : "production", LH_DATA_DIR: data, LH_AUTH_FILE: path.join(home, "auth.json"), LH_IGNORE_ENV_KEYS: "1", NEXT_TELEMETRY_DISABLED: "1" };
let server, browser, page, logs = "";
const results = [], copyResults = [], publicCopyResults = [], pageErrors = [], blocked = [], external = [];
const grid = '[data-testid="setup-provider-grid"]';
const dialog = '[data-testid="setup-dialog"]';
const cta = '[data-testid="setup-cta-keys"]';

async function settle() {
	await page.evaluate(async () => { await document.fonts.ready; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); });
}
async function openSetup() {
	await page.waitForSelector(cta, { visible: true });
	await page.click(cta);
	await page.waitForSelector('[data-testid="setup-provider-deepseek"]', { visible: true });
	await page.waitForFunction(sel => {
		const rows = document.querySelectorAll(sel + " button");
		return rows.length === 8 && [...document.querySelectorAll(sel + " use")].every(use => use.getBBox().width > 0);
	}, {}, grid);
	// Measure only after the modal's opening transition settles. CSS lengths
	// are otherwise sampled mid-scale, with browser-dependent fractional widths.
	await page.evaluate(async sel => {
		const node = document.querySelector(sel);
		await Promise.allSettled(node.getAnimations({ subtree: true })
			.filter(animation => animation.effect?.getTiming().iterations !== Infinity)
			.map(animation => animation.finished));
	}, dialog);
	await settle();
}
async function closeSetup() {
	await page.keyboard.press("Escape");
	await page.waitForSelector(dialog, { hidden: true });
}
async function selectTheme(mode) {
	const label = mode === "light" ? "切换至浅色模式" : "切换至深色模式";
	const selector = `[aria-label="${label}"]`;
	await page.waitForSelector(selector, { visible: true });
	if (await page.$eval(selector, el => el.getAttribute("aria-checked")) !== "true") {
		const saved = page.waitForResponse(r => r.url().endsWith("/api/settings/appearance") && r.request().method() === "PUT" && r.ok());
		await page.click(selector);
		await saved;
	}
	await page.waitForFunction((s, m) => document.querySelector(s)?.getAttribute("aria-checked") === "true" && document.documentElement.classList.contains(m), {}, selector, mode);
	await settle();
}
async function verifyGlyphFonts(cases) {
	const cdp = await page.createCDPSession();
	await cdp.send("DOM.enable");
	await cdp.send("CSS.enable");
	try {
		const { root: document } = await cdp.send("DOM.getDocument");
		for (const [selector, expected, requireCustom, minGlyphs = 1] of cases) {
			const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: document.nodeId, selector });
			const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
			assert.ok(fonts.filter(font => expected.test(font.familyName) && (!requireCustom || font.isCustomFont)).reduce((count, font) => count + font.glyphCount, 0) >= minGlyphs, `${selector}: ${JSON.stringify(fonts)}`);
		}
	} finally { await cdp.detach(); }
}
async function verifyGrid(mode, width, height) {
	await page.waitForSelector(cta, { visible: true });
	await page.waitForSelector('[data-testid="home-rhythm-summary"]', { visible: true });
	await settle();
	if (width === 1440) {
		// Chinese status labels must load a bundled Han face even on a runner
		// without installed CJK fonts. A screenshot once showed tofu here.
		await verifyGlyphFonts([
			['[data-testid="home-model-status"] span:last-child', /Noto Sans (?:SC|CJK SC)/, false],
			['[data-testid="home-rhythm-summary"]', /Noto Sans (?:SC|CJK SC)/, false],
		]);
	}
	await page.screenshot({ path: path.join(out, `${mode}-${width}-home.png`) });
	const homeFits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
	assert.equal(homeFits, true, "home must not horizontally overflow viewport");
	await openSetup();
	const observed = await page.evaluate(({ grid, dialog }) => {
		const box = document.querySelector(dialog).getBoundingClientRect();
		const rows = [...document.querySelectorAll(grid + " button")].map(el => {
			const r = el.getBoundingClientRect();
			const label = el.querySelector("span.min-w-0");
			return { id: el.dataset.testid, className: el.className, x: r.x, y: r.y, w: r.width, h: r.height,
				icon: el.querySelector("svg")?.getBoundingClientRect().width,
				iconCss: parseFloat(getComputedStyle(el.querySelector("svg")).width),
				labelClipped: label.scrollWidth > label.clientWidth + 1,
				mark: el.querySelector("use")?.getAttribute("href") ?? null };
		});
		return { box: { left: box.left, top: box.top, right: box.right, bottom: box.bottom }, rows };
	}, { grid, dialog });
	const { box, rows } = observed;
	assert.ok(box.left >= 0 && box.top >= 0 && box.right <= width + 1 && box.bottom <= height + 1, "modal fits window");
	assert.deepEqual(rows.slice(0, 2).map(row => row.id), ["setup-provider-deepseek", "setup-provider-qwen-token-plan-individual-cn"]);
	assert.ok(Math.abs(rows[0].y - rows[1].y) < 0.5, "first row shares a horizontal keyline");
	assert.equal(new Set(rows.map(row => row.className)).size, 1, "all providers have equal visual weight");
	// Require the actual design dimensions; compare subpixel geometry at rest
	// instead of strict float equality (Chrome scales SVGs at fractional offsets).
	assert.ok(rows.every(row =>
		Math.abs(row.h - 52) < 0.5 &&
		Math.abs(row.w - rows[0].w) < 1 &&
		row.iconCss === 20 &&
		Math.abs(row.icon - 20) < 0.5 &&
		!row.labelClipped), JSON.stringify(rows));
	assert.equal(rows[0].mark, "/provider-icons/brands.svg#deepseek-color");
	await page.screenshot({ path: path.join(out, `${mode}-${width}-setup.png`) });
	if (width === 1440) {
		// A computed font family can lie about fallback. Inspect actual glyph
		// faces selected by Chromium for Latin and Chinese provider labels.
		await verifyGlyphFonts([
			['[data-testid="setup-provider-deepseek"] span.min-w-0', /Geist/, true],
			['[data-testid="setup-provider-qwen-token-plan-individual-cn"] span.min-w-0', /Noto Sans (?:SC|CJK SC)/, false],
		]);
		await page.click('[data-testid="setup-key-provider"]');
		await page.waitForSelector('[data-testid="provider-search"]', { visible: true });
		await page.type('[data-testid="provider-search"]', "deepseek");
		await page.waitForSelector('[data-testid="provider-option-deepseek"]', { visible: true });
		await page.keyboard.press("Escape");
		await page.waitForSelector('[data-testid="setup-key-provider-menu"]', { hidden: true });
	}
	await closeSetup();
	results.push({ mode, width, height, providerRows: rows.length, rowHeight: rows[0].h, rowWidth: rows[0].w });
}

// The copy pass affects real task pages, not only the home composer. Reuse
// this isolated production server; verify the new context/empty-state guidance
// and capture each responsive desktop layout without making any model request.
async function verifyStudyCopy(mode) {
	const routes = [
		{ route: "/handbooks", title: "生成学习讲义", copy: "在上方输入主题，生成第一本讲义。" },
		{ route: "/memory", title: "学习记忆", copy: "可以手动添加卡点，也可以回工作台提问" },
		{ route: "/materials", title: "学习资料", copy: "按目录、页码或行号查看原文" },
	];
	for (const { route, title, copy } of routes) {
		const response = await page.goto(origin + route, { waitUntil: "domcontentloaded", timeout: 120_000 });
		assert.equal(response?.status(), 200, route);
		await page.waitForFunction((heading, content, theme) =>
			document.querySelector("h1")?.textContent?.trim() === heading &&
			document.body.innerText.includes(content) &&
			document.documentElement.classList.contains(theme), {}, title, copy, mode);
		for (const [width, height] of [[1280, 800], [1440, 900], [1920, 1080], [860, 800]]) {
			await page.setViewport({ width, height, deviceScaleFactor: 1 });
			await settleStudyPage();
			const geometry = await page.evaluate(() => {
				const heading = document.querySelector("h1");
				const rect = heading.getBoundingClientRect();
				const hit = document.elementFromPoint(rect.left + 8, rect.top + rect.height / 2);
				return {
					horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
					headingFits: rect.left >= 0 && rect.right <= innerWidth + 1 && rect.top >= 0 && rect.bottom <= innerHeight,
					headingUncovered: Boolean(hit && heading.contains(hit)),
				};
			});
			assert.deepEqual(geometry, { horizontalOverflow: false, headingFits: true, headingUncovered: true }, route + " must fit without covering its heading at " + width);
			await page.screenshot({ path: path.join(out, `${mode}-${width}-copy-${route.slice(1)}.png`) });
			copyResults.push({ mode, width, height, route, copyVisible: true, ...geometry });
		}
	}
	await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
	await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 120_000 });
}

// A resize across 864px starts the sidebar transition after React observes
// the new width. Two animation frames alone are not enough for a screenshot.
async function settleStudyPage() {
	await settle();
	await page.evaluate(async () => {
		const running = document.getAnimations().filter(a => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity);
		await Promise.race([
			Promise.allSettled(running.map(a => a.finished)),
			new Promise(resolve => setTimeout(resolve, 1500)),
		]);
	});
	await settle();
}

// Subsequent modes reuse the exact production build, while all writable data
// remains in the same test home. The original private-workspace gates run first.
async function restartForCopy(extraEnv) {
	if (server?.exitCode === null) {
		const exited = once(server, "exit");
		server.kill("SIGTERM");
		const timeout = setTimeout(() => server.kill("SIGKILL"), 5000);
		await exited;
		clearTimeout(timeout);
	}
	logs = "";
	server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
		cwd: root, env: { ...env, VERCEL: "", VERCEL_ENV: "", LH_WEB_WORKSPACE: "", LH_PUBLIC_DEMO: "", ...extraEnv },
		stdio: ["ignore", "pipe", "pipe"],
	});
	server.stdout.on("data", d => logs += d);
	server.stderr.on("data", d => logs += d);
	const deadline = Date.now() + 120_000;
	for (;;) {
		if (server.exitCode !== null) throw new Error("Server exited: " + logs.slice(-3000));
		try { if ((await fetch(origin + "/")).ok) return; } catch {}
		if (Date.now() > deadline) throw new Error("Server unavailable: " + logs.slice(-3000));
		await new Promise(resolve => setTimeout(resolve, 500));
	}
}

// CSS.getPlatformFontsForNode reports actual glyphs rendered by a leaf.
// KaTeX's .katex-html wrapper has no direct text and can return an empty array.
async function verifyMathGlyphFonts(selector) {
	const count = await page.$eval(selector, block => {
		const leaves = [...block.querySelectorAll(".katex-html span.mathnormal")].filter(span =>
			span.childElementCount === 0 && /[A-Za-z]/.test(span.textContent || "") &&
			span.getBoundingClientRect().width > 0 && span.getBoundingClientRect().height > 0);
		for (const leaf of leaves.slice(0, 12)) leaf.setAttribute("data-math-font-probe", "true");
		return Math.min(leaves.length, 12);
	});
	assert.ok(count > 0, selector + ": visible math glyphs are present");
	const cdp = await page.createCDPSession();
	const families = new Set();
	try {
		await cdp.send("DOM.enable");
		await cdp.send("CSS.enable");
		const { root: document } = await cdp.send("DOM.getDocument");
		const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: document.nodeId, selector: selector + " [data-math-font-probe]" });
		assert.equal(nodeIds.length, count);
		for (const nodeId of nodeIds) {
			const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
			const actual = fonts.filter(font => font.glyphCount > 0);
			if (!actual.length) continue;
			assert.ok(actual.some(font => /KaTeX/i.test(font.familyName) && font.isCustomFont), selector + ": " + JSON.stringify(actual));
			for (const font of actual) families.add(font.familyName);
		}
		assert.ok(families.size > 0, selector + ": actual KaTeX webfont glyphs were inspected");
		return [...families];
	} finally {
		await cdp.detach();
		await page.$eval(selector, block => {
			for (const node of block.querySelectorAll("[data-math-font-probe]")) node.removeAttribute("data-math-font-probe");
		});
	}
}

async function verifyAcademicMath() {
	const blocks = ["scaled-attention", "variance", "attention-head", "multi-head"];
	await page.waitForFunction(() => document.querySelector(".lesson-card")?.closest(".msg")?.classList.contains("pending") === false);
	for (const [width, height] of [[1440, 900], [860, 800], [390, 844]]) {
		await page.setViewport({ width, height, deviceScaleFactor: 1 });
		await settleStudyPage();
		const math = await page.evaluate(ids => {
			const lesson = document.querySelector(".lesson-card");
			const visibleText = lesson.cloneNode(true);
			visibleText.querySelectorAll(".katex-mathml").forEach(node => node.remove());
			const rawTexVisible = /\\(?:frac|sqrt|operatorname|begin)|\{\{math:/.test(visibleText.textContent || "");
			const displays = ids.map(id => {
				const block = lesson.querySelector('[data-math-block="' + id + '"]');
				const rendered = block?.querySelector(".katex-display .katex");
				const display = block?.querySelector(".katex-display");
				const blockRect = block?.getBoundingClientRect();
				const displayRect = display?.getBoundingClientRect();
				const displayOverflows = Boolean(display && display.scrollWidth > display.clientWidth + 1);
				let localScrollWorks = false;
				if (displayOverflows && /^(?:auto|scroll)$/.test(getComputedStyle(display).overflowX)) {
					display.scrollLeft = display.scrollWidth;
					localScrollWorks = display.scrollLeft > 0;
					display.scrollLeft = 0;
				}
				return {
					id,
					mathml: Boolean(block?.querySelector(".katex-mathml math")),
					html: Boolean(rendered?.querySelector(".katex-html")),
					containerFits: Boolean(blockRect && displayRect &&
						blockRect.left >= 0 && blockRect.right <= innerWidth + 1 &&
						displayRect.left >= blockRect.left && displayRect.right <= blockRect.right + 1),
					localScrollWorks,
					fits: Boolean(block && display && rendered &&
						block.scrollWidth <= block.clientWidth + 1 &&
						display.scrollWidth <= display.clientWidth + 1 &&
						rendered.getBoundingClientRect().width <= display.clientWidth + 1),
				};
			});
			return {
				displays,
				rawTexVisible,
				errors: lesson.querySelectorAll(".katex-error").length,
				inlineMath: lesson.querySelectorAll("p .katex-mathml math").length,
				inlineContained: [...lesson.querySelectorAll("p > .katex")].every(node => node.scrollWidth <= node.clientWidth + 2),
				pageFits: document.documentElement.scrollWidth <= innerWidth + 1,
			};
		}, blocks);
		assert.equal(math.displays.length, 4);
		assert.ok(math.displays.every(block => block.mathml && block.html && block.containerFits && (block.fits || (width === 390 && block.localScrollWorks))), JSON.stringify(math));
		assert.equal(math.inlineContained, true, "inline equations must fit without spilling into text");
		assert.equal(math.rawTexVisible, false, "raw TeX must never appear in the teaching page");
		assert.equal(math.errors, 0);
		assert.ok(math.inlineMath > 10);
		assert.equal(math.pageFits, true);
		const mathFonts = [];
		for (const id of blocks) {
			const selector = '[data-math-block="' + id + '"]';
			await page.$eval(selector, node => node.scrollIntoView({ block: "center", behavior: "instant" }));
			await settleStudyPage();
			mathFonts.push({ id, families: await verifyMathGlyphFonts(selector) });
			await page.screenshot({ path: path.join(out, "copy-landing-math-" + id + "-" + width + ".png") });
		}
		publicCopyResults.push({ route: "public-math", width, height, ...math, mathFont: true, mathFonts });
	}
}


async function verifyPublicWhiteboard() {
	const requests = [];
	const monitor = request => {
		if (request.url().includes("/api/")) requests.push(request.method() + " " + new URL(request.url()).pathname);
	};
	page.on("request", monitor);
	try {
		await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 120_000 });
		const entry = await page.waitForSelector('header .hero-cta a[href="/demo/whiteboard"]', { visible: true });
		assert.ok(entry);
		await entry.click();
		await page.waitForFunction(() => location.pathname === "/demo/whiteboard" && document.querySelector('[data-testid="public-whiteboard"]')?.getAttribute("data-ready") === "true");
		const board = '[data-testid="public-whiteboard"]';
		assert.equal(await page.$('[data-testid="public-demo-offline-control"]'),null,"new online-only whiteboard does not offer an offline cache");
		const mark = '[data-testid="board-mark"]';
		const surface = '[data-testid="demo-board-surface"]';
		const math = '[data-testid="board-math"]';
		const btn = id => '[data-testid="' + id + '"]';
		const click = async id => {
			await page.click(btn(id));
			await settleStudyPage();
		};
		const noOverflow = async () => {
			assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
			assert.equal(await page.$eval(board, el => el.scrollWidth <= el.clientWidth + 1), true);
		};
		const verifyMath = async () => {
			assert.equal(await page.$eval(math, el => Boolean(el.querySelector(".katex-mathml math") && el.querySelector(".katex-html") && !el.querySelector(".katex-error"))), true);
			assert.ok((await verifyMathGlyphFonts(math)).some(font => /KaTeX/i.test(font)));
		};
		async function draw(target, small = false, touch = false) {
			await page.click(mark);
			let selector = target === "empty" ? surface : '[data-board-target="' + target + '"]';
			await page.$eval(selector, el => el.scrollIntoView({block:"center",behavior:"instant"}));
			await settleStudyPage();
			const box = await (await page.$(selector)).boundingBox();
			assert.ok(box);
			let x1, y1, x2, y2;
			if (target === "empty") {
				x1 = box.x + 4; y1 = box.y + 4; x2 = x1 + (small ? 2 : 14); y2 = y1 + (small ? 2 : 14);
			} else {
				x1 = box.x + box.width * .2; y1 = box.y + box.height * .15;
				x2 = box.x + box.width * .8; y2 = box.y + box.height * .85;
			}
			if (touch) {
				const client = await page.createCDPSession();
				try {
					await client.send("Input.dispatchTouchEvent", { type:"touchStart", touchPoints:[{x:x1,y:y1}] });
					await client.send("Input.dispatchTouchEvent", { type:"touchMove", touchPoints:[{x:x2,y:y2}] });
					await client.send("Input.dispatchTouchEvent", { type:"touchEnd", touchPoints:[] });
				} finally { await client.detach(); }
			} else {
				await page.mouse.move(x1,y1); await page.mouse.down();
				await page.mouse.move(x2,y2,{steps:5}); await page.mouse.up();
			}
			await settleStudyPage();
		}
		for (const theme of ["light","dark"]) {
			await page.click('[data-public-demo-theme="'+theme+'"]');
			await page.waitForFunction(m=>document.documentElement.classList.contains(m),{},theme);
			await settleStudyPage();
			for (const [width,height] of [[1280,800],[1440,900],[1920,1080],[860,800],[390,844]]) {
				await page.setViewport({width,height,deviceScaleFactor:1});
				await page.evaluate(()=>window.scrollTo(0,0));
				await settleStudyPage();
				await noOverflow(); await verifyMath();
				const visual = await page.evaluate(() => {
					const glyphs = document.querySelector('[data-testid="board-math"] .katex-html')?.getBoundingClientRect();
					const labels = [...document.querySelectorAll("[data-board-axis]")].map(el=>el.getBoundingClientRect());
					const ticks = [...document.querySelectorAll("[data-board-tick]")].map(el=>el.getBoundingClientRect());
					const overlaps = (a,b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
					return {
						visibleMath: Boolean(glyphs && glyphs.height>0 && glyphs.top>=0 && glyphs.bottom<=innerHeight+1),
						axisLabelsSeparate: labels.length===2 && ticks.length===9 && labels.every(a=>ticks.every(b=>!overlaps(a,b))),
						singleHomeEntry: document.querySelectorAll('[data-testid="public-demo-shell"] a[data-web-home][href="/"]').length===1,
					};
				});
				assert.equal(visual.visibleMath,true,"main formula must be visible on the initial viewport at "+width);
				assert.equal(visual.axisLabelsSeparate,true,"axis labels overlap tick glyphs at "+width);
				assert.equal(visual.singleHomeEntry,true,"public whiteboard has one truthful return link");
				await page.screenshot({path:path.join(out,"public-whiteboard-board-"+(theme==="dark"?"dark-":"")+width+".png")});
				publicCopyResults.push({route:"public-whiteboard",theme,width,mathml:true,mathFont:true,pageFits:true,...visual});
			}
		}
		await page.click('[data-public-demo-theme="light"]');
		await page.waitForFunction(()=>document.documentElement.classList.contains("light"));
		await settleStudyPage();
		await page.setViewport({width:1440,height:900,deviceScaleFactor:1});
		await page.click(mark);
		await page.keyboard.press("Escape");
		assert.equal(await page.$eval(mark,el=>el.getAttribute("aria-pressed")),"false");
		await draw("empty", true);
		assert.match(await page.$eval(btn("board-notice"),el=>el.textContent), /拖出一个圆圈/);
		await draw("empty");
		assert.match(await page.$eval(btn("board-notice"),el=>el.textContent), /未圈到题图或公式/);
		await draw("formula");
		assert.equal(await page.$eval(btn("board-feedback"),el=>el.dataset.target),"formula");
		assert.match(await page.$eval(btn("board-feedback"),el=>el.textContent),/位移函数/);
		await page.screenshot({path:path.join(out,"public-whiteboard-circle-formula.png")});
		await click("board-step-1");
		await verifyMath();
		await draw("figure");
		assert.equal(await page.$eval(btn("board-feedback"),el=>el.dataset.target),"figure");
		assert.match(await page.$eval(btn("board-feedback"),el=>el.textContent),/割线斜率/);
		const annotation = await page.evaluate(() => {
			const circle = document.querySelector('[data-testid="board-circle"]');
			const curve = document.querySelector('[data-testid="board-curve"]');
			return circle && curve && {circle: getComputedStyle(circle).stroke, curve: getComputedStyle(curve).stroke, dash: getComputedStyle(circle).strokeDasharray};
		});
		assert.ok(annotation && annotation.circle !== annotation.curve && annotation.dash !== "none", "annotation must be visibly distinct from the graph");
		publicCopyResults.push({route:"public-whiteboard",annotationDistinct:true});
		await page.screenshot({path:path.join(out,"public-whiteboard-circle-figure.png")});
		await click("board-step-2");
		await verifyMath();
		await page.focus(btn("board-ask-formula"));
		await page.keyboard.press("Enter");
		assert.match(await page.$eval(btn("board-feedback"),el=>el.textContent),/先约去/);
		await page.screenshot({path:path.join(out,"public-whiteboard-derivation.png")});
		// Mobile pointer events: draw on the actual figure using touch, no synthetic click substitution.
		await page.setViewport({width:390,height:844,deviceScaleFactor:1,hasTouch:true});
		// Puppeteer reloads when a device-emulation property changes. Re-enter
		// the exact lesson step in the new document before testing touch.
		await page.reload({waitUntil:"domcontentloaded",timeout:120_000});
		await page.waitForFunction(() => document.querySelector('[data-testid="public-whiteboard"]')?.getAttribute("data-ready") === "true");
		assert.equal(await page.$eval(btn("board-step-0"),el=>el.getAttribute("aria-current")),"step");
		assert.equal(await page.$(btn("board-feedback")),null);
		await click("board-step-1");
		await click("board-step-2");
		assert.equal(await page.$eval(btn("board-step-2"),el=>el.getAttribute("aria-current")),"step");
		await draw("figure",false,true);
		assert.equal(await page.$eval(btn("board-feedback"),el=>el.dataset.target),"figure");
		assert.match(await page.$eval(btn("board-feedback"),el=>el.textContent),/切线斜率/);
		await noOverflow();
		await page.$eval(btn("board-feedback"),el=>el.scrollIntoView({block:"center"}));
		await page.screenshot({path:path.join(out,"public-whiteboard-touch-feedback-390.png")});
		publicCopyResults.push({route:"public-whiteboard",selection:"mouse+touch+keyboard",emptyAndTinyRejected:true,correctPageContext:true});
		await page.setViewport({width:1440,height:900,deviceScaleFactor:1,hasTouch:false});
		await page.waitForFunction(() => document.querySelector('[data-testid="public-whiteboard"]')?.getAttribute("data-ready") === "true");
		await click("board-stage-practice");
		assert.equal(await page.$eval(btn("board-submit"),el=>el.disabled),true);
		await click("board-option-2"); await click("board-submit");
		assert.match(await page.$eval(btn("board-quiz-feedback"),el=>el.textContent),/再想一步/);
		assert.equal(await page.$eval(btn("board-option-4"),el=>el.disabled),true);
		await click("board-retry"); await click("board-hint");
		await click("board-hint"); await click("board-option-4"); await click("board-submit");
		assert.match(await page.$eval(btn("board-quiz-feedback"),el=>el.textContent),/参考提示或前次尝试后答对/);
		await page.screenshot({path:path.join(out,"public-whiteboard-practice-assisted.png")});
		await click("board-stage-retell");
		assert.equal(await page.$eval(btn("board-retell-check"),el=>el.disabled),true);
		await page.type(btn("board-retell"),"位移差除以时间差。");
		await click("board-retell-difference"); await click("board-retell-check");
		assert.match(await page.$eval(btn("board-retell-result"),el=>el.textContent),/分母不能直接等于 0/);
		assert.match(await page.$eval(btn("board-retell-result"),el=>el.textContent),/切线的斜率/);
		await page.screenshot({path:path.join(out,"public-whiteboard-retell.png")});
		await click("board-retell-limit"); await click("board-retell-slope"); await click("board-retell-check");
		assert.match(await page.$eval(btn("board-retell-result"),el=>el.textContent),/已勾选全部三个要点/);
		await click("board-restart"); await click("board-stage-practice");
		await click("board-option-4"); await click("board-submit");
		assert.match(await page.$eval(btn("board-quiz-feedback"),el=>el.textContent),/独立答对/);
		await click("board-stage-retell");
		assert.equal(await page.$eval(btn("board-retell"),el=>el.value),"");
		await page.setViewport({width:390,height:844,deviceScaleFactor:1});
		await settleStudyPage(); await noOverflow();
		assert.equal(await page.$eval(board,el=>[...el.querySelectorAll("button")].filter(b=>b.getClientRects().length>0).every(b=>b.getBoundingClientRect().height>=44)),true,"retell actions provide 44px mobile touch targets");
		await page.screenshot({path:path.join(out,"public-whiteboard-retell-390.png")});
		await page.type(btn("board-retell"),"临时复述，不保存。");
		await page.reload({waitUntil:"domcontentloaded",timeout:120_000});
		await page.waitForFunction(() => document.querySelector('[data-testid="public-whiteboard"]')?.getAttribute("data-ready") === "true");
		assert.equal(await page.$eval(btn("board-step-0"),el=>el.getAttribute("aria-current")),"step");
		await click("board-stage-retell");
		assert.equal(await page.$eval(btn("board-retell"),el=>el.value),"");
		await click("board-stage-practice");
		assert.equal(await page.$eval(btn("board-submit"),el=>el.disabled),true);
		assert.equal(await page.$(btn("board-quiz-feedback")),null);
		await click("board-option-2"); await click("board-submit");
		assert.equal(await page.$eval(board,el=>[...el.querySelectorAll("button")].filter(b=>b.getClientRects().length>0).every(b=>b.getBoundingClientRect().height>=44)),true,"practice actions provide 44px mobile touch targets");
		await page.screenshot({path:path.join(out,"public-whiteboard-practice-390.png")});
		publicCopyResults.push({route:"public-whiteboard",mobileTouchTargets:true});
		assert.deepEqual(requests, [], "public whiteboard must not contact a model or any private API");
		publicCopyResults.push({route:"public-whiteboard",practice:"wrong-hint-retry-independent",retell:"targeted-self-check",restart:true,reloadClearsDemo:true,apiRequests:requests.length});
		const other = await page.waitForSelector(board + ' a[href="/demo"]',{visible:true});
		assert.ok(other);
		await other.click();
		await page.waitForFunction(()=>location.pathname==="/demo"&&document.body.innerText.includes("导数"));
		assert.ok(await page.waitForSelector('[data-testid="public-demo-offline-control"]',{visible:true}),"legacy /demo still has its offline control");
		publicCopyResults.push({route:"public-whiteboard",legacyCourseRetained:true});
		const lab = await page.goto(origin+"/demo/lab",{waitUntil:"domcontentloaded",timeout:120_000});
		assert.equal(lab?.status(),200,"legacy public lab");
		await page.waitForFunction(()=>document.body.innerText.includes("欧姆定律"));
		assert.ok(await page.waitForSelector('[data-testid="public-demo-offline-control"]',{visible:true}),"legacy /demo/lab still has its offline control");
		await page.goto(origin+"/demo/whiteboard",{waitUntil:"domcontentloaded",timeout:120_000});
		await page.waitForFunction(()=>document.querySelector('[data-testid="public-whiteboard"]')?.getAttribute("data-ready")==="true");
		const home = await page.waitForSelector(board+' a[data-web-home][href="/"]',{visible:true});
		assert.ok(home);
		assert.equal(await home.evaluate(el=>el.textContent),"返回官网");
		await home.click();
		await page.waitForFunction(()=>location.pathname==="/"&&document.querySelector(".huoran-landing h1")?.textContent?.includes("学懂一个知识点"));
		assert.deepEqual(requests,[],"legacy and public whiteboard entry navigation must stay API-free");
		publicCopyResults.push({route:"public-whiteboard",legacyLabRetained:true,legacyOfflineControlsRetained:true,navigatedTo:"public-landing"});
	} finally { page.off("request", monitor); }
}

async function verifyLandingCopy() {
	await restartForCopy({ VERCEL: "1" });
	await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
	const response = await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 120_000 });
	assert.equal(response?.status(), 200, "public root");
	await page.waitForFunction(() => {
		const h = document.querySelector(".huoran-landing h1");
		return h?.innerText.includes("学懂一个知识点") && h.innerText.includes("再独立做一道题");
	});
	for (const [width, height] of [[1280, 800], [1440, 900], [1920, 1080], [860, 800]]) {
		await page.setViewport({ width, height, deviceScaleFactor: 1 });
		await page.evaluate(() => window.scrollTo(0, 0));
		await settleStudyPage();
		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
		const heroFits = await page.$eval(".huoran-landing h1", h => {
			const r = h.getBoundingClientRect();
			return r.left >= 0 && r.right <= innerWidth + 1;
		});
		assert.equal(heroFits, true, "landing hero must fit at " + width);
		const navbarSingleLine = await page.$eval(".huoran-landing nav", nav => {
			return [...nav.querySelectorAll(".brand .zh, .nav-links a")].filter(el => el.getClientRects().length > 0 && getComputedStyle(el).display !== "none").every(el => {
				const range = document.createRange();
				range.selectNodeContents(el);
				return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size === 1;
			});
		});
		assert.equal(navbarSingleLine, true, "public brand and visible nav labels must not wrap at " + width);
		await page.screenshot({ path: path.join(out, "copy-landing-" + width + ".png") });
		publicCopyResults.push({ route: "public-root", width, height, heroFits: true, navbarSingleLine });
	}
	// Enter the real interactive example before measuring fonts and math boxes.
	await page.click("#replay");
	await page.$eval(".lesson-card", node => node.scrollIntoView({ block: "start", behavior: "instant" }));
	await verifyAcademicMath();
	await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
	await page.$eval("#why", node => node.scrollIntoView({ block: "start" }));
	await settleStudyPage();
	assert.equal(await page.evaluate(() => document.querySelectorAll("#why .rung").length), 4);
	await verifyGlyphFonts([[ "#why .rung .step", /Noto Sans (?:SC|CJK SC)/, false ]]);
	await page.screenshot({ path: path.join(out, "copy-landing-mastery.png") });
	for (const [width, height] of [[1440, 900], [860, 800]]) {
		await page.setViewport({ width, height, deviceScaleFactor: 1 });
		const downloadBlock = await page.waitForSelector("#download", { visible: true });
		assert.ok(downloadBlock);
		await downloadBlock.scrollIntoView();
		await settleStudyPage();
		assert.equal(await page.evaluate(() => document.querySelectorAll("#lessons, .free-grid, .free-card, .final").length), 0);
		// Mixed Latin/Chinese installer metadata used to render visible tofu in this panel.
		assert.equal(await page.$eval('#download .dl-card[data-os="win"] .dl-spec', node => node.textContent), "Windows 10 / 11 x64 · 安装程序");
		assert.equal(await page.$eval('#download .dl-card[data-os="linux"] .dl-spec', node => node.textContent), "x64 · AppImage / Debian 包");
		await verifyGlyphFonts([
			['#download .dl-card[data-os="win"] .dl-spec', /Noto Sans (?:SC|CJK SC)/, false, 4],
			['#download .dl-card[data-os="linux"] .dl-spec', /Noto Sans (?:SC|CJK SC)/, false, 1],
		]);
		publicCopyResults.push({ route: "landing-download-font", width, installerMetadataCjk: true });
		await downloadBlock.screenshot({ path: path.join(out, "copy-landing-start-" + width + ".png") });
	}
	await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
	await page.click("#replay");
	await page.waitForFunction(() => document.querySelector("#opts")?.closest(".msg")?.classList.contains("pending") === false);
	await page.click("#opts .opt[data-hint]");
	await page.waitForFunction(() => document.querySelector("#feedback")?.classList.contains("show"));
	await page.click("#opts .opt[data-correct]");
	await page.waitForFunction(() => document.querySelector("#recNote")?.textContent === "提示后答对，还不算学会" &&
		document.querySelector("#recordMsg")?.classList.contains("show"));
	await page.screenshot({ path: path.join(out, "copy-landing-quiz.png") });
	publicCopyResults.push({ route: "public-root", demo: "wrong-then-correct", distinctHintRecord: true });

	assert.equal(await page.evaluate(() => document.querySelectorAll('.huoran-landing a[href="/demo"]').length), 1);
	const example = await page.waitForSelector('.hero-note a[href="/demo"]', { visible: true });
	assert.ok(example);
	await example.click();
	await page.waitForFunction(() => location.pathname === "/demo" && document.body.innerText.includes("导数"));
	publicCopyResults.push({ route: "landing-example", navigatedTo: "/demo" });
	await verifyPublicWhiteboard();
	await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 120_000 });
	const downloadEntry = await page.waitForSelector('header .hero-cta a[href="/demo/downloads"]', { visible: true });
	assert.ok(downloadEntry);
	const [downloadsResponse] = await Promise.all([
		page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 120_000 }),
		downloadEntry.click(),
	]);
	assert.equal(downloadsResponse?.status(), 200, "public downloads");
	assert.equal(await page.$('[data-testid="public-demo-offline-control"]'),null,"downloads do not offer offline lesson controls");
	const demoCta = await page.waitForFunction(() =>
		document.querySelector('[data-web-home][href="/demo"]') ||
		document.querySelector('[data-testid="downloads-continue-demo"][href="/demo"]') || false);
	const demoAnchor = demoCta.asElement();
	assert.ok(demoAnchor, "public downloads link must point to the actual demo");
	await settleStudyPage();
	await page.screenshot({ path: path.join(out, "copy-public-downloads-1440.png") });
	await demoAnchor.click();
	await demoCta.dispose();
	await page.waitForFunction(() => location.pathname === "/demo" && document.body.innerText.includes("导数"));
	publicCopyResults.push({ route: "public-downloads", navigatedTo: "/demo" });
}

async function verifyBrowserConnectCopy() {
	await restartForCopy({ LH_WEB_WORKSPACE: "1" });
	await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
	const response = await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 120_000 });
	assert.equal(response?.status(), 200, "lightweight workspace root");
	const label = "连接自己的模型";
	const connect = await page.waitForFunction(text =>
		[...document.querySelectorAll("button")].find(button => button.innerText.trim() === text && !button.disabled) || false, {}, label);
	const button = connect.asElement();
	assert.ok(button, "actual model-connect button is available");
	await button.click();
	await connect.dispose();
	await page.waitForSelector("dialog[open][aria-labelledby='connect-title']", { visible: true });
	const connectDialog = "dialog[open][aria-labelledby='connect-title']";
	await page.waitForFunction(selector => {
		const dialog = document.querySelector(selector);
		return dialog?.innerText.includes("稍后连接") && dialog?.innerText.includes("打开免密钥示范课");
	}, {}, connectDialog);
	for (const [width, height] of [[1440, 900], [860, 800]]) {
		await page.setViewport({ width, height, deviceScaleFactor: 1 });
		await settleStudyPage();
		const fits = await page.$eval(connectDialog, d => {
			const r = d.getBoundingClientRect();
			return r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1;
		});
		assert.equal(fits, true, "connect dialog fits at " + width);
		await page.screenshot({ path: path.join(out, "copy-web-connect-" + width + ".png") });
		publicCopyResults.push({ route: "browser-connect", width, height, fits, noKeyEntered: true });
	}
	await page.keyboard.press("Escape");
	await page.waitForSelector(connectDialog, { hidden: true });
	await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
	const ownBoardResponse = await page.goto(origin + "/demo/whiteboard", { waitUntil: "domcontentloaded", timeout: 120_000 });
	assert.equal(ownBoardResponse?.status(),200,"self-hosted whiteboard");
	await page.waitForFunction(()=>document.querySelector('[data-testid="public-whiteboard"]')?.getAttribute("data-ready")==="true");
	const ownBoardEntry = await page.waitForSelector('[data-testid="public-whiteboard"] a[data-web-home][href="/"]',{visible:true});
	assert.ok(ownBoardEntry);
	assert.equal(await ownBoardEntry.evaluate(el=>el.textContent),"回到学习首页");
	await ownBoardEntry.click();
	await page.waitForFunction(()=>location.pathname==="/" && document.querySelector("h1")?.textContent?.includes("今天想学点什么"));
	publicCopyResults.push({route:"selfhost-whiteboard",navigatedTo:"/"});
	await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
	const downloadsResponse = await page.goto(origin + "/demo/downloads", { waitUntil: "domcontentloaded", timeout: 120_000 });
	assert.equal(downloadsResponse?.status(), 200, "self-hosted downloads");
	const webLink = await page.waitForSelector('[data-web-home][href="/"]', { visible: true });
	assert.ok(webLink, "self-hosted downloads must still return to the real workspace");
	await settleStudyPage();
	await page.screenshot({ path: path.join(out, "copy-selfhost-downloads-1440.png") });
	await webLink.click();
	await page.waitForFunction(() => location.pathname === "/" && document.querySelector("h1")?.textContent?.includes("今天想学点什么"));
	publicCopyResults.push({ route: "selfhost-downloads", navigatedTo: "/" });
}

try {
	if (!dev && !fs.existsSync(path.join(root, ".next", "BUILD_ID"))) throw new Error("Run npm run build first.");
	server = spawn(process.execPath, ["node_modules/next/dist/bin/next", dev ? "dev" : "start", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
	server.stdout.on("data", d => logs += d);
	server.stderr.on("data", d => logs += d);
	const deadline = Date.now() + 120_000;
	for (;;) {
		if (server.exitCode !== null) throw new Error("Server exited: " + logs.slice(-3000));
		try { if ((await fetch(origin + "/api/models")).ok) break; } catch {}
		if (Date.now() > deadline) throw new Error("Server unavailable: " + logs.slice(-3000));
		await new Promise(r => setTimeout(r, 500));
	}
	browser = await puppeteer.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }), args: ["--no-sandbox", "--disable-dev-shm-usage"] });
	page = await browser.newPage();
	page.setDefaultTimeout(45_000);
	page.on("pageerror", error => pageErrors.push(error.message));
	await page.setRequestInterception(true);
	page.on("request", request => {
		const url = request.url();
		if (!url.startsWith(origin + "/") && !url.startsWith("data:") && !url.startsWith("blob:")) { external.push(new URL(url).origin); return request.abort(); }
		if (!["GET", "HEAD"].includes(request.method()) && url.includes("/api/") && !url.endsWith("/api/settings/appearance")) { blocked.push(url.split("/api/")[1]); return request.abort(); }
		return request.continue();
	});
	await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
	await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 120_000 });
	for (const mode of ["light", "dark"]) {
		await selectTheme(mode);
		for (const [width, height] of [[1280, 800], [1440, 900], [1920, 1080]]) {
			await page.setViewport({ width, height, deviceScaleFactor: 1 });
			await settle();
			await verifyGrid(mode, width, height);
		}
		await verifyStudyCopy(mode);
	}
	// Desktop resize safety, not a second mobile-first layout project.
	await page.setViewport({ width: 860, height: 800, deviceScaleFactor: 1 });
	await settle();
	await openSetup();
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
	await page.screenshot({ path: path.join(out, "dark-860-setup.png") });
	await closeSetup();
	if (!dev) {
		await verifyLandingCopy();
		await verifyBrowserConnectCopy();
		await restartForCopy({ LH_PUBLIC_DEMO: "1" });
		const pureBoardResponse = await page.goto(origin+"/demo/whiteboard",{waitUntil:"domcontentloaded",timeout:120_000});
		assert.equal(pureBoardResponse?.status(),200,"standalone public whiteboard");
		await page.waitForFunction(()=>document.querySelector('[data-testid="public-whiteboard"]')?.getAttribute("data-ready")==="true");
		assert.equal(await page.evaluate(()=>document.querySelectorAll('[data-testid="public-demo-shell"] a[data-web-home][href="/"]').length),0);
		assert.ok(await page.$('[data-testid="public-whiteboard"] a[href="/demo"]'));
		assert.equal(await page.$('[data-testid="public-demo-offline-control"]'),null);
		publicCopyResults.push({route:"standalone-public-whiteboard",noFalseRoot:true});
	}
	assert.deepEqual(pageErrors, []);
	assert.deepEqual(blocked, [], "no model or credential writes");
	assert.deepEqual(external, [], "no external resource calls");
	console.log(JSON.stringify({ mode: dev ? "development" : "production", results, copyResults, publicCopyResults, narrowDesktop: "pass", out }, null, 2));
} catch (error) {
	if (page) await page.screenshot({ path: path.join(out, "failure.png") }).catch(() => {});
	throw error;
} finally {
	fs.writeFileSync(path.join(out, "results.json"), JSON.stringify({ mode: dev ? "development" : "production", results, copyResults, publicCopyResults, pageErrors, blocked, external }, null, 2));
	await browser?.close();
	if (server?.exitCode === null) {
		const exited = once(server, "exit");
		server.kill("SIGTERM");
		const timeout = setTimeout(() => server.kill("SIGKILL"), 5000);
		await exited;
		clearTimeout(timeout);
	}
	fs.rmSync(home, { recursive: true, force: true });
}
