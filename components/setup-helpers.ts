import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
	DEFAULT_THINKING_ORDER,
	MODEL_SLOTS,
	recommendedSetupModels,
	type ModelCatalogEntry,
	type ModelsSettings,
	type ModelSlotName,
	type SlotPins,
} from "@/src/core";

export interface LocalModelService {
	name: string;
	baseUrl: string;
	models: string[];
}

export type SetupModelSelection = Pick<ModelCatalogEntry, "provider" | "id">;

function defaultThinkingForEntry(supported: readonly ThinkingLevel[]): ThinkingLevel {
	for (const level of DEFAULT_THINKING_ORDER) {
		if (supported.includes(level)) return level;
	}
	return supported[0] ?? "off";
}

/** 校验 GET /api/huoran/local-models 的返回结构；格式异常时返回 null，绝不构造假服务或假模型。 */
export function parseLocalModelsResponse(raw: unknown): LocalModelService[] | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const servicesRaw = (raw as { services?: unknown }).services;
	if (!Array.isArray(servicesRaw)) return null;
	const services: LocalModelService[] = [];
	for (const item of servicesRaw) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return null;
		const record = item as Record<string, unknown>;
		if (typeof record.name !== "string" || !record.name.trim()) return null;
		if (typeof record.baseUrl !== "string" || !record.baseUrl.trim()) return null;
		if (!Array.isArray(record.models)) return null;
		const models = [...new Set(
			record.models
				.filter((m): m is string => typeof m === "string")
				.map((m) => m.trim())
				.filter(Boolean),
		)];
		services.push({
			name: record.name.trim(),
			baseUrl: record.baseUrl.trim(),
			models,
		});
	}
	return services;
}

/** 计算首次连接后的推荐槽位配置：
 *  1. 若用户在本机模型面板显式选定了某个模型，且主力槽尚未保存，优先将该模型作为主力/轻量推荐；
 *  2. 仅当目录明确声明支持图片输入（input 包含 "image"）时才自动填充视觉槽，绝不为纯文字服务分配虚假视觉；
 *  3. 已保存的槽位（含思考强度与高级缓存保留策略 cacheRetention）原样保留。 */
export function resolveSetupRecommendation(
	models: readonly ModelCatalogEntry[],
	savedSlots?: SlotPins,
	preferredProvider?: string,
	preferredModelId?: string,
): ModelsSettings | null {
	const base = recommendedSetupModels(models, savedSlots, preferredProvider);
	if (!base) return null;

	const result: ModelsSettings = {};
	for (const slot of MODEL_SLOTS) {
		if (base[slot]) result[slot] = { ...base[slot] };
	}

	// 若用户显式选定了本机模型且 strong 尚未保存，优先使用所选模型作为主力模型，并同步未保存的 cheap 槽位。
	if (preferredProvider && preferredModelId && !savedSlots?.strong?.model) {
		const chosen = models.find((m) => m.provider === preferredProvider && m.id === preferredModelId);
		if (chosen) {
			const level = defaultThinkingForEntry(chosen.supportedLevels);
			result.strong = {
				model: { provider: chosen.provider, id: chosen.id },
				thinkingLevel: level,
				...(savedSlots?.strong?.cacheRetention !== undefined ? { cacheRetention: savedSlots.strong.cacheRetention } : {}),
			};
			if (!savedSlots?.cheap?.model) {
				result.cheap = {
					model: { provider: chosen.provider, id: chosen.id },
					thinkingLevel: level,
					...(savedSlots?.cheap?.cacheRetention !== undefined ? { cacheRetention: savedSlots.cheap.cacheRetention } : {}),
				};
			}
			if (!savedSlots?.vision?.model && chosen.input.includes("image")) {
				result.vision = {
					model: { provider: chosen.provider, id: chosen.id },
					thinkingLevel: level,
					...(savedSlots?.vision?.cacheRetention !== undefined ? { cacheRetention: savedSlots.vision.cacheRetention } : {}),
				};
			}
		}
	}

	// 未由用户显式保存的视觉槽，必须确认目录声明支持 image，防止纯文字自定义/本地模型被误配虚假视觉。
	if (result.vision?.model && !savedSlots?.vision?.model) {
		const visionEntry = models.find(
			(m) => m.provider === result.vision!.model!.provider && m.id === result.vision!.model!.id,
		);
		if (!visionEntry?.input.includes("image")) {
			delete result.vision;
		}
	}

	return result.strong?.model ? result : null;
}

/** 构造 PUT /api/settings/models 提交载荷：
 *  - 仅 strong.model 为必需项；
 *  - 未选视觉槽时不发送 vision 字段，确保纯文字服务不写入虚假视觉；
 *  - 保留每个已保存槽位的高级设置（如 cacheRetention）。 */
export function buildSavedModelsPayload(
	picked: Partial<Record<ModelSlotName, SetupModelSelection>>,
	levels: Partial<Record<ModelSlotName, ThinkingLevel>>,
	existingSlots: SlotPins | undefined,
): ModelsSettings | null {
	if (!picked.strong) return null;
	const models: ModelsSettings = {};
	for (const slot of MODEL_SLOTS) {
		const selection = picked[slot];
		if (!selection) continue;
		const level = levels[slot];
		models[slot] = {
			...(existingSlots?.[slot]?.cacheRetention !== undefined
				? { cacheRetention: existingSlots[slot]!.cacheRetention }
				: {}),
			model: { provider: selection.provider, id: selection.id },
			...(level ? { thinkingLevel: level } : {}),
		};
	}
	return models;
}
