import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ModelCatalogEntry, SlotPins } from "./contracts/models.ts";
import { CUSTOM_PROVIDER } from "./auth-keys.ts";
import { DEFAULT_THINKING_ORDER, MODEL_SLOTS, type ModelsSettings, type ModelSlotName } from "./settings.ts";

type ModelChoice = { provider: string; id: string };

const TARGET_INPUT_PRICE = 0.15;
const TARGET_OUTPUT_PRICE = 0.6;

function defaultThinkingLevel(supported: readonly ThinkingLevel[]): ThinkingLevel {
	for (const level of DEFAULT_THINKING_ORDER) {
		if (supported.includes(level)) return level;
	}
	return supported[0] ?? "off";
}

function defaultPool(models: readonly ModelCatalogEntry[]): readonly ModelCatalogEntry[] {
	const hasOpenCodeGo = models.some((model) => model.provider === "opencode-go");
	return hasOpenCodeGo ? models.filter((model) => model.provider !== "opencode") : models;
}

function preferredPool(
	models: readonly ModelCatalogEntry[],
	preferredProvider: string | undefined,
): readonly ModelCatalogEntry[] {
	if (!preferredProvider) return defaultPool(models);
	const selected = models.filter((model) => model.provider === preferredProvider);
	return selected.length > 0 ? selected : defaultPool(models);
}

function modelScore(
	model: ModelCatalogEntry,
	preferredProvider: string | undefined,
): number {
	const input = model.cost?.input ?? 0;
	const output = model.cost?.output ?? 0;
	const priced = Boolean(model.cost && (input > 0 || output > 0));
	let score = priced
		? Math.abs(input - TARGET_INPUT_PRICE) / TARGET_INPUT_PRICE
			+ Math.abs(output - TARGET_OUTPUT_PRICE) / TARGET_OUTPUT_PRICE
		: 2.5;
	if (model.cost && input === 0 && output === 0) score += 6;
	if (!model.input.includes("image")) score += 0.7;
	if (!model.reasoning) score += 0.35;
	if (model.contextWindow !== null && model.contextWindow >= 500_000) score -= 0.15;
	if (/contributor|preview|experimental|alpha|beta/i.test(`${model.id} ${model.name}`)) score += 1;
	if (/(?:^|[-_.])fast(?:$|[-_.])/i.test(model.id)) score += 0.12;
	if (preferredProvider && model.provider === preferredProvider) score -= 0.5;
	return score;
}

function bestModel(
	models: readonly ModelCatalogEntry[],
	preferredProvider: string | undefined,
): ModelCatalogEntry | undefined {
	return [...models].sort((left, right) =>
		modelScore(left, preferredProvider) - modelScore(right, preferredProvider)
		|| left.id.localeCompare(right.id)
		|| left.provider.localeCompare(right.provider))[0];
}

function choiceKey(choice: ModelChoice | undefined): string | undefined {
	return choice ? `${choice.provider}:${choice.id}` : undefined;
}

function isSameModel(left: ModelChoice | undefined, right: ModelChoice | undefined): boolean {
	return choiceKey(left) !== undefined && choiceKey(left) === choiceKey(right);
}

function savedChoice(
	savedSlots: SlotPins | undefined,
	slot: ModelSlotName,
): ModelChoice | undefined {
	const model = savedSlots?.[slot]?.model;
	return model ? { provider: model.provider, id: model.id } : undefined;
}

function supportsVision(entry: ModelCatalogEntry | undefined, choice: ModelChoice): boolean {
	return choice.provider === CUSTOM_PROVIDER.id || Boolean(entry?.input.includes("image"));
}

export function recommendedSetupModels(
	models: readonly ModelCatalogEntry[],
	savedSlots?: SlotPins,
	preferredProvider?: string,
): ModelsSettings | null {
	if (models.length === 0) return null;
	const effectivePreferred = preferredProvider
		?? (models.some((model) => model.provider === "opencode-go")
			&& models.some((model) => model.provider === "opencode")
			? "opencode-go"
			: undefined);
	const pool = preferredPool(models, effectivePreferred);
	const byKey = new Map(models.map((model) => [`${model.provider}:${model.id}`, model]));

	const picked = {} as Partial<Record<ModelSlotName, ModelChoice>>;
	for (const slot of MODEL_SLOTS) {
		const saved = savedChoice(savedSlots, slot);
		if (saved) picked[slot] = saved;
	}

	if (!picked.strong) {
		const fallback = bestModel(pool, effectivePreferred);
		if (!fallback) return null;
		picked.strong = { provider: fallback.provider, id: fallback.id };
	}

	if (!picked.cheap) picked.cheap = { ...picked.strong };

	if (!picked.vision) {
		const strongEntry = byKey.get(choiceKey(picked.strong)!);
		if (supportsVision(strongEntry, picked.strong)) {
			picked.vision = { ...picked.strong };
		} else {
			const poolVision = pool.filter((model) => model.input.includes("image") || model.provider === CUSTOM_PROVIDER.id);
			const fallbackVision = effectivePreferred
				? defaultPool(models).filter((model) => model.input.includes("image") || model.provider === CUSTOM_PROVIDER.id)
				: [];
			const imageModel = bestModel(poolVision.length > 0 ? poolVision : fallbackVision, effectivePreferred);
			if (imageModel) picked.vision = { provider: imageModel.provider, id: imageModel.id };
		}
	}

	const result: ModelsSettings = {};
	for (const slot of MODEL_SLOTS) {
		const choice = picked[slot];
		if (!choice) continue;
		const existing = savedSlots?.[slot];
		const entry = byKey.get(choiceKey(choice)!);
		const preserveThinking = isSameModel(existing?.model, choice) ? existing?.thinkingLevel : undefined;
		result[slot] = {
			model: choice,
			...(preserveThinking
				? { thinkingLevel: preserveThinking }
				: entry ? { thinkingLevel: defaultThinkingLevel(entry.supportedLevels) } : {}),
			...(existing?.cacheRetention !== undefined ? { cacheRetention: existing.cacheRetention } : {}),
		};
	}
	return result;
}
