import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { renderWithInteractionLayers as render } from "./interaction-layer-render.tsx";
import { Home } from "../components/home.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { parseHTML } from "linkedom";

const router = { bfcacheId: "atlas-fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, prefetch() {} };
function renderAtlas(initialConfigured: boolean, rendering: boolean) {
	const markup = render(
		<AppRouterContext.Provider value={router}>
			<PathnameContext.Provider value="/atlas">
				<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
					<Home initialConfigured={initialConfigured} rendering={rendering} />
				</ServerEventsProvider>
			</PathnameContext.Provider>
		</AppRouterContext.Provider>,
	);
	return parseHTML(`<html><body>${markup}</body></html>`).document;
}

describe("private atlas demo entry", () => {
	for (const rendering of [false, true]) {
		it(`unconfigured learner can open a demo without replacing setup (graph=${rendering})`, () => {
			const document = renderAtlas(false, rendering);
			const setup = document.querySelector('[data-testid="setup-cta"]');
			const demo = document.querySelector('[data-testid="atlas-demo-lesson"]');
			assert.ok(setup);
			assert.equal(demo?.getAttribute("href"), "/demo");
			assert.equal(demo?.textContent, "免密钥体验示范课");
			assert.equal(demo?.parentElement, setup.parentElement);
		});
	}
	it("configured learner keeps the existing uncluttered atlas composer", () => {
		const document = renderAtlas(true, false);
		assert.equal(document.querySelector('[data-testid="atlas-demo-lesson"]'), null);
		assert.equal(document.querySelector('[data-testid="setup-cta"]'), null);
	});
});
