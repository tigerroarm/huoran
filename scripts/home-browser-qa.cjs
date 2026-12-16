// QA_ORIGIN=http://127.0.0.1:3000 CHROME_PATH=/path/to/chrome QA_SCREENSHOTS=artifacts node scripts/home-browser-qa.cjs
// 默认使用系统稳定版 Chrome。不指定截图目录时只跑断言。
const assert = require('node:assert/strict');
const path = require('node:path');
const chrome = require('puppeteer-core');
const origin = process.env.QA_ORIGIN || 'http://127.0.0.1:3000';
const root = process.env.QA_SCREENSHOTS;
if (root) require('node:fs').mkdirSync(root, { recursive: true });
const sidebar = 'aside#sessions-sidebar';
const open = 'button[aria-label="打开侧栏"]';
const close = '[role="dialog"][aria-label="侧栏导航"] #sessions-sidebar button[aria-label="收起侧栏"]';
const trial = '.lh-trial';
const summary = trial + ' summary';
const entry = '.lh-question textarea';
const theme = process.env.QA_THEME; // 实际服务端主题，不能只模拟 prefers-color-scheme。
const shot = (page, name) => root && page.screenshot({ path: path.join(root, name + '.png') });

async function checkHome(page, width, mobile) {
	await page.waitForSelector(summary, { visible: true });
	await page.evaluate(() => document.fonts.ready);
	const sizes = await page.evaluate((sidebar, summary) => {
		const rect = selector => document.querySelector(selector)?.getBoundingClientRect().toJSON();
		return { viewport: innerWidth, height: innerHeight, scroll: document.documentElement.scrollWidth,
			side: rect(sidebar), main: rect('main'), title: rect('.lh-trial > div'), heading: rect('main h1'), trial: rect(summary),
			question: rect('.lh-trial legend'), composer: rect('.lh-question') };
	}, sidebar, summary);
	console.log('layout', width, 'trial top', sizes.trial.top, 'composer height', sizes.composer.height);
	assert.ok(sizes.composer.height > 0 && sizes.composer.height < 200);
	assert.ok(sizes.heading.height > 0 && sizes.heading.height <= 54);
	assert.ok(await page.$eval('.lh-time-axis', el => el.children.length === 11 && el.clientWidth > 0));
	assert.ok(sizes.question.width >= Math.min(500, width - 80) && sizes.question.height <= 100);
	assert.equal(sizes.viewport, width);
	assert.ok(sizes.scroll <= width + 1);
	assert.ok(await page.$eval(summary, el => el.innerText.includes('免密钥试学')));
	for (const box of [sizes.title, sizes.question, sizes.trial, sizes.composer]) {
		assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= sizes.height);
	}
	assert.ok(sizes.trial.width >= 180 && sizes.trial.height >= 44 && sizes.trial.height <= 64);
	if (mobile) {
		// 文档不溢出也可能只剩一条窄栏，直接检查标题和试学入口所在的可用空间。
		assert.ok(sizes.main.width >= width - 80 && sizes.title.width >= width - 80);
		assert.ok(sizes.title.height > 0 && sizes.title.height <= 100);
		assert.ok(!sizes.side?.width || sizes.side.right <= 0 || sizes.side.left >= width);
	} else {
		assert.ok(sizes.side.width >= 200 && sizes.side.right <= sizes.main.left + 1);
		assert.ok(sizes.title.width >= 500);
	}
}

async function checkDrawer(page, width, id) {
	const focused = selector => page.waitForSelector(selector + ':focus', { visible: true });
	for (const selector of [open, close]) {
		const button = await page.waitForSelector(selector, { visible: true });
		const box = await button.boundingBox();
		assert.ok(box.width >= 40 && box.height >= 40, selector);
		assert.ok(await button.evaluate(el => {
			const r = el.getBoundingClientRect();
			return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
		}), selector);
		if (selector === close) {
			await focused(close);
			await shot(page, 'drawer-' + id);
		}
		await button.tap();
	}
	await focused(open);
	await checkHome(page, width, true);
	// 独立启动键盘路径，不借用触摸关闭后的焦点。
	await page.reload({ waitUntil: 'networkidle2' });
	await tabTo(page, open);
	const opener = await focused(open);
	await page.keyboard.press('Enter');
	await focused(close);
	await page.keyboard.press('Tab');
	assert.ok(await page.$eval(sidebar, el => el.contains(document.activeElement) && !document.activeElement.matches('[aria-label="收起侧栏"]')));
	const route = ['button[data-testid="new-session"]', 'button[data-testid="new-session-practice"]',
		'a[href="/handbooks"]', 'a[href="/memory"]', 'a[href="/atlas"]', 'input[data-testid="session-search"]']
		.map(selector => sidebar + ' ' + selector);
	await focused(route[0]);
	for (const target of route.slice(1)) {
		await page.keyboard.press('Tab');
		await focused(target);
	}
	const first = sidebar + ' a[aria-label="回到工作台"]';
	const last = sidebar + ' button[data-testid="settings-entry"]';
	await page.keyboard.down('Shift');
	for (const target of [...route.slice(0, -1).reverse(), close, first, last]) {
		await page.keyboard.press('Tab');
		await focused(target);
	}
	await page.keyboard.up('Shift');
	await page.keyboard.press('Tab');
	await focused(first);
	await page.keyboard.press('Escape');
	await focused(open);
	assert.ok(await opener.evaluate(el => el === document.activeElement));
	await page.waitForSelector(close, { hidden: true });
	await checkHome(page, width, true);
}

async function checkFocus(page, selector) {
	await page.waitForSelector(selector + ':focus', { visible: true });
	assert.ok(await page.$eval(selector, el => {
		const style = getComputedStyle(el);
		const r = el.getBoundingClientRect();
		return el.matches(':focus-visible') && style.outlineStyle === 'solid' && parseFloat(style.outlineWidth) >= 2 &&
			r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
	}), '缺少键盘焦点 ' + selector);
}

async function tabTo(page, selector, reverse = false) {
	if (reverse) await page.keyboard.down('Shift');
	try {
		// 保留实际按键，待事件传播结束后再读 defaultPrevented，区分拦截和焦点走错。
		await page.evaluate(() => window.addEventListener('keydown', event => { window.qaTab = event; }, { capture: true, once: true }));
		await page.keyboard.press('Tab');
	} finally {
		if (reverse) await page.keyboard.up('Shift');
	}
	const step = await page.evaluate(selector => {
		const el = document.activeElement;
		return { tag: el.tagName, label: el.dataset.testid || el.ariaLabel || el.getAttribute('href') || el.innerText?.trim().slice(0, 16),
			prevented: window.qaTab?.defaultPrevented, matches: el.matches(selector) };
	}, selector);
	console.log(reverse ? 'Shift+Tab' : 'Tab', step);
	assert.equal(step.prevented, false, 'Tab 被拦截');
	assert.ok(step.matches, '焦点未到达 ' + selector);
	await checkFocus(page, selector);
}

async function tabFromEntry(page) {
	assert.ok(await page.evaluate(() => document.activeElement === document.body), '首页加载时焦点已被移动');
	if (page.viewport().isMobile) await tabTo(page, open);
	else {
		await tabTo(page, sidebar + ' a[aria-label="回到工作台"]');
		// 侧栏的插件入口和文件夹按钮按配置显示，逐个走到末尾的设置按钮。
		const last = sidebar + ' button[data-testid="settings-entry"]';
		for (let i = 0; i < 32 && !await page.$(last + ':focus'); i++) await tabTo(page, sidebar + ' :focus');
		await checkFocus(page, last);
	}
	await tabTo(page, '.lh-home header a[href="/"]');
	const settings = '.lh-home header button[data-testid="huoran-settings-entry"]';
	await tabTo(page, settings);
	if (!page.viewport().isMobile) {
		const url = page.url();
		const dialog = '[data-testid=settings-dialog]';
		await page.keyboard.press('Enter');
		await page.waitForSelector(dialog, { visible: true });
		await page.waitForFunction(sel => document.querySelector(sel)?.contains(document.activeElement), {}, dialog);
		assert.equal(page.url(), url);
		await page.keyboard.press('Escape');
		await page.waitForSelector(dialog, { hidden: true });
		await checkFocus(page, settings);
		assert.equal(page.url(), url);
	}
	await tabTo(page, summary);
	await tabTo(page, settings, true);
	await tabTo(page, summary);
}

async function checkContrast(page) {
	// 让浏览器把主题的 color-mix 转成 sRGB，按实际实底计算文字对比度。
	const ratios = await page.evaluate(() => {
		const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
		function luminance(color) {
			ctx.clearRect(0, 0, 1, 1);
			ctx.fillStyle = color;
			ctx.fillRect(0, 0, 1, 1);
			const pixels = ctx.getImageData(0, 0, 1, 1).data;
			if (pixels[3] !== 255) throw Error('Expected opaque color: ' + color);
			const [r, g, b] = Array.from(pixels, v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
			return 0.2126 * r + 0.7152 * g + 0.0722 * b;
		}
		function ratio(el, pseudo) {
			let bg = el;
			while (getComputedStyle(bg).backgroundColor === 'rgba(0, 0, 0, 0)') bg = bg.parentElement;
			const a = luminance(getComputedStyle(el, pseudo).color);
			const b = luminance(getComputedStyle(bg).backgroundColor);
			return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
		}
		const results = [];
		for (const el of document.querySelectorAll('.lh-trial *, .lh-question *, .lh-home main > nav a')) {
			if (!el.getClientRects().length || ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
			results.push([el.innerText.slice(0, 12), ratio(el)]);
		}
		results.push(['placeholder', ratio(document.querySelector('.lh-question textarea'), '::placeholder')]);
		return results;
	});
	for (const [label, ratio] of ratios) assert.ok(ratio >= 4.5, label + ' contrast ' + ratio);
	console.log('最低文字对比度', Math.min(...ratios.map(row => row[1])).toFixed(2));
}

async function checkTrial(page, id, touch) {
	const writes = [];
	const record = req => {
		const url = new URL(req.url());
		if (!['GET', 'HEAD'].includes(req.method()) || (url.protocol.startsWith('http') && url.origin !== new URL(origin).origin)) {
			writes.push([req.method(), url.pathname]);
		}
	};
	const storage = () => page.evaluate(() => [Object.entries(localStorage), Object.entries(sessionStorage)]);
	const before = await storage();
	page.on('request', record);
	if (touch) await page.tap(summary);
	else {
		await tabFromEntry(page);
		await shot(page, 'focus-' + id);
		await page.keyboard.press('Enter');
	}
	const status = trial + ' [role="status"]';
	await page.waitForFunction((selector, expected) => { const el = document.querySelector(selector); return !!el && el.closest('details').open === expected && el.checkVisibility({contentVisibilityAuto: true, visibilityProperty: true}) === expected; }, {}, status, true);
	assert.ok(await page.$eval(trial + ' legend', el => el.innerText.includes('车速表')));
	const answers = await page.$$(trial + ' button[aria-pressed]');
	assert.equal(answers.length, 2);
	const positions = () => page.$$eval('.lh-trial legend, .lh-trial button, .lh-trial [role=status]', els =>
		els.map(el => {
			const r = el.getBoundingClientRect();
			if (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth || el.scrollWidth > el.clientWidth + 1) {
				throw Error('试题超出可读区域 ' + el.innerText);
			}
			return r.top;
		}));
	const start = await positions();
	await shot(page, 'question-' + id);
	for (const [index, label, feedback] of [[0, '平均速度', '还差一点'], [1, '瞬时速度', '导数']]) {
		const answer = answers[index];
		assert.ok(await answer.evaluate((el, label) => el.innerText.includes(label), label));
		const box = await answer.boundingBox();
		assert.ok(box.height >= 44 && box.width >= Math.min(page.viewport().width - 80, 300));
		if (touch) await answer.tap();
		else {
			await tabTo(page, trial + ' button:nth-child(' + (index + 1) + ')');
			await page.keyboard.press(index ? 'Enter' : 'Space');
		}
		await page.waitForFunction((selector, text) => document.querySelector(selector)?.innerText.includes(text), {}, status, feedback);
		assert.deepEqual(await page.$$eval('.lh-trial button', els => els.map(el => el.getAttribute('aria-pressed'))),
			index ? ['false', 'true'] : ['true', 'false']);
		assert.deepEqual(await positions(), start);
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
		await shot(page, (index ? 'trial-' : 'wrong-') + id);
	}
	await checkContrast(page);
	if (touch) await page.tap(summary);
	else {
		await tabTo(page, trial + ' button:first-child', true);
		await tabTo(page, trial + ' button:last-child');
		await page.keyboard.press('Escape');
		await checkFocus(page, summary);
	}
	await page.waitForFunction((selector, expected) => { const el = document.querySelector(selector); return !!el && el.closest('details').open === expected && el.checkVisibility({contentVisibilityAuto: true, visibilityProperty: true}) === expected; }, {}, status, false);
	await tabTo(page, '.lh-question [role=group] button:first-child');
	await tabTo(page, summary, true);
	await page.keyboard.press('Space');
	await page.waitForFunction((selector, expected) => { const el = document.querySelector(selector); return !!el && el.closest('details').open === expected && el.checkVisibility({contentVisibilityAuto: true, visibilityProperty: true}) === expected; }, {}, status, true);
	assert.ok(await page.$eval(status, el => el.innerText.includes('导数')));
	await page.keyboard.press('Escape');
	await checkFocus(page, summary);
	await page.waitForFunction((selector, expected) => { const el = document.querySelector(selector); return !!el && el.closest('details').open === expected && el.checkVisibility({contentVisibilityAuto: true, visibilityProperty: true}) === expected; }, {}, status, false);
	assert.ok(await page.$eval(summary, el => el.innerText.includes('免密钥试学')));
	await shot(page, 'escape-' + id);
	assert.deepEqual(await storage(), before);
	page.off('request', record);
	assert.deepEqual(writes, []);
}

async function checkDraft(page, locale) {
	const modes = '.lh-question [role=group] button';
	const example = '.lh-examples';
	await page.click(example + ' summary');
	await page.click(example + ' button');
	const value = () => page.$eval(entry, el => el.value);
	assert.ok((await value()).includes('导数'));
	assert.equal(await page.$('[data-testid=setup-dialog]'), null);
	await page.focus(entry);
	await page.$eval(entry, el => el.setSelectionRange(el.value.length, el.value.length));
	await page.keyboard.down('Shift');
	await page.keyboard.press('Enter');
	await page.keyboard.up('Shift');
	const draft = locale === 'en-US' ? 'Explain instantaneous speed in m/s.' : '用骑车的例子解释。';
	await page.keyboard.sendCharacter(draft);
	const previous = await value();
	assert.ok(previous.endsWith('\n' + draft));
	await page.click(modes + ':last-child');
	assert.equal(await value(), previous);
	await page.focus(entry);
	await page.keyboard.press('Enter');
	await page.waitForSelector('[data-testid="setup-stage-keys"]', { visible: true });
	await page.keyboard.press('Escape');
	await page.waitForSelector('[data-testid="setup-dialog"]', { hidden: true });
	await checkFocus(page, entry);
	assert.equal(await value(), previous);
	assert.equal(await page.$eval(modes + ':last-child', el => el.getAttribute('aria-pressed')), 'true');
}

async function run(browser, page, id, width, height, locale) {
	const mobile = width < 600;
	const errors = [];
	page.on('pageerror', error => errors.push(String(error)));
	await page.setViewport({ width, height, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1 });
	const client = await page.createCDPSession();
	await client.send('Emulation.setUserAgentOverride', { userAgent: await browser.userAgent(), acceptLanguage: locale });
	await client.send('Emulation.setLocaleOverride', { locale });
	await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: mobile ? 'reduce' : 'no-preference' }]);
	const response = await page.goto(origin, { waitUntil: 'networkidle2', timeout: 90000 });
	assert.equal(response.status(), 200);
	assert.equal(await page.evaluate(() => navigator.language), locale);
	const mode = await page.evaluate(() => document.documentElement.classList.contains('dark') ? 'dark' : 'light');
	if (theme) assert.equal(mode, theme);
	console.log(id, locale, mode);
	await checkHome(page, width, mobile);
	await shot(page, 'after-' + id);
	await checkContrast(page);
	if (mobile) assert.ok(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches &&
		[...document.querySelectorAll('.lh-home header a, .lh-trial *, .lh-question *')].every(el => {
			const style = getComputedStyle(el);
			return style.transitionDuration === '0s' && style.animationName === 'none';
		})));
	if (mobile && locale === 'zh-CN') await checkDrawer(page, width, id);
	await checkTrial(page, id, mobile && locale === 'zh-CN');
	await checkDraft(page, locale);
	await page.$eval('.lh-home', el => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
	await page.reload({ waitUntil: 'networkidle2' });
	await checkHome(page, width, mobile);
	assert.equal(await page.$(trial + ' details[open]'), null);
	assert.equal(await page.$(trial + ' button[aria-pressed=true]'), null);
	assert.deepEqual(errors, []);
	console.log(id, 'trial: wrong → correct → collapse → draft → setup → reload reset');
}

(async () => {
	const browser = await chrome.launch({
		...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
		headless: true, args: ['--no-first-run', '--disable-background-networking'],
	});
	try {
		const failures = [];
		for (const locale of ['zh-CN', 'en-US']) {
			for (const [label, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844], ['narrow', 320, 568]]) {
				const id = label + (locale === 'en-US' ? '-en' : '');
				const context = await browser.createBrowserContext();
				const page = await context.newPage();
				try {
					await run(browser, page, id, width, height, locale);
				} catch (error) {
					console.error(id, error);
					failures.push(id);
					if (root) await shot(page, 'failed-' + id).catch(console.error);
				} finally {
					await context.close();
				}
			}
		}
		assert.deepEqual(failures, [], 'Chrome 验收未通过 ' + failures.join(', '));
	} finally {
		await browser.close();
	}
})().catch(error => { console.error(error); process.exitCode = 1; });
