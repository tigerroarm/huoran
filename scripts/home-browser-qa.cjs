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
const summary = 'main details:has(legend) > summary';
const shot = (page, name) => root && page.screenshot({ path: path.join(root, name + '.png') });

async function checkHome(page, width, mobile) {
	await page.waitForSelector(summary, { visible: true });
	await page.evaluate(() => document.fonts.ready);
	const sizes = await page.evaluate((sidebar, summary) => {
		const rect = selector => document.querySelector(selector)?.getBoundingClientRect().toJSON();
		return { viewport: innerWidth, height: innerHeight, scroll: document.documentElement.scrollWidth,
			side: rect(sidebar), main: rect('main'), title: rect('main h1'), trial: rect(summary) };
	}, sidebar, summary);
	console.log(sizes);
	assert.equal(sizes.viewport, width);
	assert.ok(sizes.scroll <= width + 1);
	assert.ok(await page.$eval(summary, el => el.innerText.includes('免密钥试学')));
	for (const box of [sizes.title, sizes.trial]) {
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

async function checkDrawer(page) {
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
			await shot(page, 'drawer-mobile');
		}
		await button.tap();
	}
	await focused(open);
	await checkHome(page, 390, true);
	// 独立启动键盘路径，不借用触摸关闭后的焦点。
	await page.reload({ waitUntil: 'networkidle2' });
	await page.focus(open);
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
	await checkHome(page, 390, true);
}

async function run(browser, id, width, height, mobile) {
	const context = await browser.createBrowserContext();
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', error => errors.push(String(error)));
	await page.setViewport({ width, height, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1 });
	await page.setExtraHTTPHeaders({ 'Accept-Language': 'zh-CN,zh;q=0.9' });
	if (mobile) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
	const response = await page.goto(origin, { waitUntil: 'networkidle2', timeout: 90000 });
	assert.equal(response.status(), 200);
	await checkHome(page, width, mobile);
	await shot(page, 'after-' + id);
	if (mobile) {
		await checkDrawer(page);
		await page.tap(summary);
	} else {
		await page.focus(summary);
		await page.keyboard.press('Enter');
	}
	const trial = 'main details[open]:has(legend)';
	await page.waitForSelector(trial + ' legend', { visible: true });
	assert.ok(await page.$eval(trial + ' legend', el => el.innerText.includes('车速表')));
	if (mobile) {
		const question = await page.$eval(trial + ' legend', el => el.getBoundingClientRect().toJSON());
		assert.ok(question.width >= width - 80 && question.height <= 100 && question.bottom <= height);
	}
	const answers = await page.$$(trial + ' button[aria-pressed]');
	assert.equal(answers.length, 2);
	for (const [label, feedback] of [['平均速度', '还差一点'], ['瞬时速度', '导数']]) {
		const answer = answers[(await answers[0].evaluate((el, text) => el.innerText.includes(text), label)) ? 0 : 1];
		assert.ok(await answer.evaluate((el, label) => el.innerText.includes(label), label));
		if (mobile) {
			const box = await answer.boundingBox();
			assert.ok(box.width >= width - 80 && box.height >= 44);
			await answer.tap();
		} else await answer.click();
		await page.waitForFunction((selector, text) => document.querySelector(selector)?.innerText.includes(text), {}, trial + ' [role=status]', feedback);
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
	}
	await shot(page, 'trial-' + id);
	await page.reload({ waitUntil: 'networkidle2' });
	await checkHome(page, width, mobile);
	assert.equal(await page.$(trial), null);
	assert.equal(await page.$('main details button[aria-pressed=true]'), null);
	assert.deepEqual(errors, []);
	console.log(id, 'trial: wrong → correct → reload reset');
	await context.close();
}

(async () => {
	const browser = await chrome.launch({
		...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
		headless: true, args: ['--lang=zh-CN', '--no-first-run', '--disable-background-networking'],
	});
	try {
		await run(browser, 'desktop', 1440, 900, false);
		await run(browser, 'mobile', 390, 844, true);
	} finally {
		await browser.close();
	}
})().catch(error => { console.error(error); process.exitCode = 1; });
