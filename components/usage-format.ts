/**
 * Money/token presentation helpers (wave-4 observability UI) — shared by the
 * activity dock and the stats bar. Pure; exported for tests.
 */

/** USD for cent-scale money: >= $1 keeps two decimals, smaller keeps four. */
export function formatUsd(c: number): string {
	return c >= 1 ? `$${c.toFixed(2)}` : `$${c.toFixed(4)}`;
}

export function planCostLabel(dollars: number | null, subscription: boolean | string | readonly string[] | undefined, format = formatUsd): string {
	const labels = subscription === true ? ["ChatGPT"] : typeof subscription === "string" ? [subscription] : Array.isArray(subscription) ? [...new Set(subscription)] : [];
	return [...(dollars === null ? [] : [format(dollars)]), ...labels].join(" + ") || "—";
}

/** 38000 → "38k", 1234567 → "1.2M" — trimmed, never "38.0k". */
export function formatTokens(n: number): string {
	if (n >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
	if (n >= 1e3) return `${+(n / 1e3).toFixed(1)}k`;
	return String(n);
}

/** Split a provider-qualified stamp "provider:id" (the usage contracts'
 *  qualification, model-slots wave 2026-09-20) into its two coordinates.
 *  No colon = no provider qualification (a bare catalog id). */
export function splitQualified(id: string): { provider: string | null; id: string } {
	const colon = id.indexOf(":");
	if (colon === -1) return { provider: null, id };
	return { provider: id.slice(0, colon), id: id.slice(colon + 1) };
}

/** Model-only labels omit the vendor path, never versions, dates or variants.
 * Only usage callers pass `qualified`: a bare catalog id's colon belongs to
 * the model (e.g. :free), not a provider. Usage retains its provider suffix. */
export function prettyModel(id: string, qualified = false): string {
	const { provider, id: bare } = qualified ? splitQualified(id) : { provider: null, id };
	const short = bare.includes("/") ? bare.slice(bare.lastIndexOf("/") + 1) : bare;
	return provider ? `${short} · ${provider}` : short;
}

/** Catalog display names sometimes end with a four-digit build tag, such as
 *  "DeepSeek V4.1 Flash 1017". Students pick by the model name; the tag stays
 *  searchable on the raw catalog name. */
export function studentModelName(name: string): string {
	const trimmed = name.trim();
	const stripped = trimmed.replace(/ \d{4}$/, "");
	return stripped || trimmed;
}

/** Closed model controls show the catalog name when it is known, and the
 *  id only while the catalog has not loaded or the entry is gone. */
export function studentModelLabel(id: string, catalogName?: string | null): string {
	const name = catalogName?.trim();
	return name ? studentModelName(name) : prettyModel(id);
}

/** A stored `provider:id` stamp, rewritten for a student to read. */
export function studentModelStamp(stamp: string): string {
	const { provider, id } = splitQualified(stamp);
	const model = prettyModel(id);
	return provider ? `${providerDisplayName(provider)} · ${model}` : model;
}

/** Student-facing provider names. Catalog ids stay on the wire. */
export function providerDisplayName(id: string): string {
	if (id === "opencode") return "OpenCode Zen";
	if (id === "opencode-go") return "OpenCode Go";
	return id;
}

/** A Go key opens both OpenCode catalogs. Picking the Zen twin fails with a
 *  billing error the student cannot act on unless the sentence says so. */
export function studentProviderError(message: string): string {
	if (message.includes("Switch to an OpenCode Go model") || message.includes("billed from your balance, not your Go subscription")) {
		return "这个密钥是 OpenCode Go 的。刚才用到了 OpenCode Zen 的模型，所以没有走 Go 套餐。请改选名称里带 OpenCode Go 的模型。";
	}
	return message;
}