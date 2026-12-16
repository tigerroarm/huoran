import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { renderToStaticMarkup } from "react-dom/server";
import { HuoranHome } from "../components/huoran/home.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { emptyLearnerMemory } from "../src/core/learner-memory.ts";

function render(initialConfigured: boolean, handbookCount = 0) {
	const router = { bfcacheId: "home", back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
	const html = renderToStaticMarkup(
		<AppRouterContext.Provider value={router}>
			<InteractionLayersProvider>
				<HuoranHome initialConfigured={initialConfigured} recent={[]} memory={emptyLearnerMemory()} handbookCount={handbookCount} />
			</InteractionLayersProvider>
		</AppRouterContext.Provider>,
	);
	return parseHTML(html).document;
}

it("未连接时题干先于试学入口，自选题和示例各自保留", () => {
	const home = render(false);
	assert.equal(home.querySelectorAll("h1").length, 1);
	assert.equal(home.querySelector("h1")?.textContent, "骑车看速度");
	assert.ok(home.querySelector("fieldset > legend + details:not([open]) > summary")?.textContent?.includes("免密钥试学"));
	assert.ok(home.querySelector('textarea[aria-label="学习问题"]'));
	assert.ok(home.querySelector('[data-testid="setup-cta"]'));
	assert.equal(home.querySelectorAll("details:not([open]) > button").length, 3);
	assert.ok(home.querySelector('button[data-testid="huoran-settings-entry"]'));
});

it("已连接时直接提问，保留已有学习档案", () => {
	const home = render(true, 1);
	assert.equal(home.querySelector("h1")?.textContent, "今天想弄懂什么？");
	assert.equal(home.querySelector("fieldset, [data-testid=setup-cta]"), null);
	assert.ok(home.querySelector("aside")?.textContent?.includes("学习档案"));
	assert.ok(home.querySelector("button:disabled")?.textContent?.includes("开始"));
});
