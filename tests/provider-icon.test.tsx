import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AUTH_PROVIDER_KEYS } from "../src/core/auth-keys.ts";
import { ProviderIcon } from "../components/settings/provider-icon.tsx";

describe("provider logo assets", () => {
	const sprite = readFileSync(new URL("../public/provider-icons/brands.svg", import.meta.url), "utf8");
	it("every supported brand references a real local symbol, with neutral fallbacks", () => {
		for (const provider of [...AUTH_PROVIDER_KEYS.map(p => p.id), "custom", "unknown", "constructor"]) {
			const html = renderToStaticMarkup(createElement(ProviderIcon, { provider }));
			assert.match(html, /aria-hidden="true"/);
			if (["custom", "radius", "unknown", "constructor"].includes(provider)) {
				assert.doesNotMatch(html, /<use/);
				assert.match(html, /<svg/);
			} else {
				const mark = html.match(/href="\/provider-icons\/brands\.svg#([a-z0-9-]+)"/)?.[1];
				assert.ok(mark, provider);
				assert.ok(sprite.includes(`<symbol id="${mark}"`), provider);
			}
		}
	});
	it("provider aliases share their mark and brand artwork cannot fetch remotely", () => {
		const render = (provider: string) => renderToStaticMarkup(createElement(ProviderIcon, { provider }));
		assert.equal(render("opencode"), render("opencode-go"));
		assert.equal(render("minimax"), render("minimax-cn"));
		assert.doesNotMatch(sprite, /<(script|foreignObject|image|iframe)\b|\bhref="https?:/i);
	});
});
