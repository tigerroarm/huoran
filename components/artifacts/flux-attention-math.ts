import { formatNum, roundToStep } from "./explorer-primitives";

/* ── 1. 电磁感应（单匝固定闭合电阻回路，忽略自感）纯物理计算 ──────────────── */

export const FLUX_TIME_MIN = 0;
export const FLUX_TIME_MAX = 6.28;
export const FLUX_TIME_STEP = 0.04;
export const FLUX_TIME_DEFAULT = 1.04;
export const FLUX_OMEGA_OPTIONS = [1, 2] as const;
export type FluxOmega = (typeof FLUX_OMEGA_OPTIONS)[number];

/** 判定精确零值的浮点容差（如 t = 0 处 sin(0) = 0）。 */
const ZERO_EPS = 1e-12;
/** 极值附近提示阈值：仅用于提示“接近极值但非零”，绝不将非零导数误判为 0。 */
const NEAR_EXTREMUM_RATE_EPS = 0.05;
/** 单帧最大步进上限（秒），避免切后台切回时时间跳变，正常播放按 1:1 真实时间推进。 */
const MAX_PLAYBACK_FRAME_SEC = 0.1;

function stripNegativeZero(value: number): number {
	return Math.abs(value) < ZERO_EPS ? 0 : value;
}

/** 规范化外部传入的初始时间 t：固定落回 [0, 6.28] s 且对齐 0.04 s 步长，默认 1.04 s。 */
export function normalizeFluxTime(raw: unknown): number {
	if (typeof raw !== "number" || !Number.isFinite(raw)) return FLUX_TIME_DEFAULT;
	return stripNegativeZero(roundToStep(raw, FLUX_TIME_STEP, FLUX_TIME_MIN, FLUX_TIME_MAX));
}

/** 按真实经过时间推进 t（秒），ω 绝不参与时间流逝倍速，避免 ω 在动画中重复作用。 */
export function advanceFluxTime(prevTime: number, elapsedSec: number): number {
	const safePrev = Number.isFinite(prevTime) ? Math.max(FLUX_TIME_MIN, prevTime) : FLUX_TIME_DEFAULT;
	const safeElapsed = Number.isFinite(elapsedSec)
		? Math.min(MAX_PLAYBACK_FRAME_SEC, Math.max(0, elapsedSec))
		: 0;
	const wrapped = (safePrev + safeElapsed) % FLUX_TIME_MAX;
	return stripNegativeZero(Number(wrapped.toFixed(4)));
}

/**
 * 格式化有符号物理量：
 * - 真正为 0（|v| < 1e-12）时显示无符号 0.000，绝不出现 -0.00 / -0.000；
 * - 极小但非零（在给定精度下会四舍五入为 0）时提高精度或用符号界限标明接近零但不为零。
 */
export function formatSignedPhysicalValue(value: number, unit: string, digits = 3): string {
	if (!Number.isFinite(value)) return "—";
	if (Math.abs(value) < ZERO_EPS) {
		return `${(0).toFixed(digits)} ${unit}`;
	}
	const sign = value > 0 ? "+" : "-";
	const absVal = Math.abs(value);
	const halfStep = 0.5 * 10 ** -digits;
	if (absVal < halfStep) {
		if (absVal >= 0.00005) {
			return `${sign}${absVal.toFixed(4)} ${unit}`;
		}
		return `${sign}<0.0001 ${unit}`;
	}
	return `${sign}${absVal.toFixed(digits)} ${unit}`;
}

export type FluxDirectionRegime =
	| "exact-zero"
	| "near-zero-pos-emf"
	| "near-zero-neg-emf"
	| "pos-emf"
	| "neg-emf";

export interface FluxInductionState {
	time: number;
	omega: FluxOmega;
	/** 有符号外磁通 Φ(t) = cos(ωt)（单位 Wb，相对正法向 +n̂）。 */
	flux: number;
	/** 磁通变化率 dΦ/dt = −ω sin(ωt)（单位 Wb/s）。 */
	dFluxDt: number;
	/** 感应电动势 E(t) = −dΦ/dt = ω sin(ωt)（单位 V，单匝回路忽略自感）。 */
	emf: number;
	regime: FluxDirectionRegime;
	isZero: boolean;
	isNearZero: boolean;
	timeText: string;
	fluxText: string;
	dFluxText: string;
	emfText: string;
	emfDirectionText: string;
	directionSummary: string;
	bannerTone: "accent" | "stuck" | "mastered";
}

/**
 * 计算单匝固定闭合电阻回路（忽略自感）在选定正法向 +n̂ 约定下的瞬时电磁感应状态。
 * 方向严格由 dΦ/dt 与 E = −dΦ/dt 的正负相对正法向判断，不在 Φ < 0 时笼统套用“增反减同 = 与原场同向”。
 */
export function computeFluxInductionState(time: number, omega: FluxOmega): FluxInductionState {
	const safeTime = Number.isFinite(time)
		? stripNegativeZero(Math.min(FLUX_TIME_MAX, Math.max(FLUX_TIME_MIN, time)))
		: FLUX_TIME_DEFAULT;
	const phase = omega * safeTime;
	const flux = stripNegativeZero(Math.cos(phase));
	const dFluxDt = stripNegativeZero(-omega * Math.sin(phase));
	const emf = stripNegativeZero(-dFluxDt);

	const absRate = Math.abs(dFluxDt);
	const isZero = absRate < ZERO_EPS;
	const isNearZero = !isZero && absRate < NEAR_EXTREMUM_RATE_EPS;

	let regime: FluxDirectionRegime;
	let emfDirectionText: string;
	let directionSummary: string;
	let bannerTone: "accent" | "stuck" | "mastered";

	if (isZero) {
		regime = "exact-zero";
		emfDirectionText = "E = 0（无感应电流与感应磁场）";
		directionSummary =
			"当前恰处磁通极值点：dΦ/dt = 0.000 Wb/s，感应电动势 E = 0.000 V，回路中瞬时无感应电流与感应磁场。";
		bannerTone = "accent";
	} else if (emf > 0) {
		// dΦ/dt < 0 => E = −dΦ/dt > 0：电动势沿右手正绕向，感应磁场沿正法向 +n̂。
		regime = isNearZero ? "near-zero-pos-emf" : "pos-emf";
		emfDirectionText = "正绕向 · 感应磁场沿 +n̂";
		bannerTone = "mastered";
		if (isNearZero) {
			directionSummary =
				"接近磁通极值但不为零：dΦ/dt < 0 ⇒ E > 0，感应电动势沿正绕向、感应磁场沿正法向（+n̂），数值较小但不为 0。";
		} else if (flux < -0.02) {
			directionSummary =
				"dΦ/dt < 0 ⇒ E > 0：感应电动势沿正绕向，感应磁场沿正法向（+n̂）。此时 Φ < 0（外磁场沿 −n̂）且 |Φ| 正在增大，感应磁场与外磁场实际反向，不能套用“减小即与原场同向”。";
		} else if (flux > 0.02) {
			directionSummary =
				"dΦ/dt < 0 ⇒ E > 0：感应电动势沿正绕向，感应磁场沿正法向（+n̂）。此时 Φ > 0（外磁场沿 +n̂）且 |Φ| 正在减小，感应磁场与外磁场同沿 +n̂。";
		} else {
			directionSummary =
				"dΦ/dt < 0 ⇒ E > 0：外磁通 Φ 正在穿过 0，|dΦ/dt| 与 |E| 接近峰值，感应电动势沿正绕向、感应磁场沿正法向（+n̂）。";
		}
	} else {
		// dΦ/dt > 0 => E = −dΦ/dt < 0：电动势沿负绕向，感应磁场沿负法向 −n̂。
		regime = isNearZero ? "near-zero-neg-emf" : "neg-emf";
		emfDirectionText = "负绕向 · 感应磁场沿 −n̂";
		bannerTone = "stuck";
		if (isNearZero) {
			directionSummary =
				"接近磁通极值但不为零：dΦ/dt > 0 ⇒ E < 0，感应电动势沿负绕向、感应磁场沿负法向（−n̂），数值很小但不为 0。";
		} else if (flux < -0.02) {
			directionSummary =
				"dΦ/dt > 0 ⇒ E < 0：感应电动势沿负绕向，感应磁场沿负法向（−n̂）。此时 Φ < 0（外磁场沿 −n̂）且 |Φ| 正在减小，感应磁场与外磁场同沿 −n̂，不能套用“增大即与原场反向”。";
		} else if (flux > 0.02) {
			directionSummary =
				"dΦ/dt > 0 ⇒ E < 0：感应电动势沿负绕向，感应磁场沿负法向（−n̂）。此时 Φ > 0（外磁场沿 +n̂）且 |Φ| 正在增大，感应磁场与外磁场反向。";
		} else {
			directionSummary =
				"dΦ/dt > 0 ⇒ E < 0：外磁通 Φ 正在穿过 0，|dΦ/dt| 与 |E| 接近峰值，感应电动势沿负绕向、感应磁场沿负法向（−n̂）。";
		}
	}

	return {
		time: safeTime,
		omega,
		flux,
		dFluxDt,
		emf,
		regime,
		isZero,
		isNearZero,
		timeText: `${formatNum(safeTime, 2)} s`,
		fluxText: formatSignedPhysicalValue(flux, "Wb", 3),
		dFluxText: formatSignedPhysicalValue(dFluxDt, "Wb/s", 3),
		emfText: formatSignedPhysicalValue(emf, "V", 3),
		emfDirectionText,
		directionSummary,
		bannerTone,
	};
}

/* ── 2. Transformer Scaled Dot-Product Attention 教学样例纯数学计算 ─────────── */

export const ATTN_TOKENS = ["学生", "正在", "理解", "导数"] as const;
export const ATTN_RAW_UNIT_SCORES = [0.2, 0.9, 1.4, 2.3] as const;
/** 样例假定内积典型量级按 √d_k 成比例放大（教学构造，非真实模型观测）。 */
export const ATTN_SYNTHETIC_SCALE = 0.45;
export const ATTN_DK_MIN = 1;
export const ATTN_DK_MAX = 512;
export const ATTN_DK_STEP = 1;
export const ATTN_DK_DEFAULT = 64;
export const ATTN_DK_PRESETS = [1, 4, 16, 64, 256, 512] as const;
export const ATTN_MAX_ENTROPY_NAT = Math.log(ATTN_TOKENS.length);

/** 规范化外部传入的初始维度 d_k：仅接受有限数，取整并限幅到 [1, 512]，默认 64。 */
export function normalizeAttentionDk(raw: unknown): number {
	if (typeof raw !== "number" || !Number.isFinite(raw)) return ATTN_DK_DEFAULT;
	return Math.min(ATTN_DK_MAX, Math.max(ATTN_DK_MIN, Math.round(raw)));
}

/** 数值稳定的 log-softmax 与权重计算，确保任意有限 logits 在数学上均保持严格 0 < p_i < 1。 */
export function computeLogSoftmax(logits: readonly number[]): { weights: number[]; logWeights: number[] } {
	const maxLogit = Math.max(...logits);
	const shiftedExps = logits.map((v) => Math.exp(v - maxLogit));
	const sumExp = shiftedExps.reduce((acc, v) => acc + v, 0);
	const logSumExp = maxLogit + Math.log(sumExp);
	const logWeights = logits.map((v) => v - logSumExp);
	const weights = shiftedExps.map((e) => e / sumExp);
	return { weights, logWeights };
}

/**
 * 格式化严格位于 (0, 1) 内的 softmax 权重百分比：
 * 极端接近 0 或 1 但数学上严格非 0 非 1 时，使用界限读数 < 0.1% / > 99.9%，不误标为 0.0% 或 100.0%。
 */
export function formatAttentionPercent(weight: number, logWeight: number, tokenCount: number): string {
	if (!Number.isFinite(weight) || !Number.isFinite(logWeight)) return "—";
	const strictInterior = tokenCount >= 2;
	const pct = weight * 100;
	if (strictInterior && pct < 0.1) return "< 0.1%";
	if (strictInterior && pct > 99.9) return "> 99.9%";
	return `${pct.toFixed(1)}%`;
}

/**
 * 格式化香农熵 H = −Σ p_i ln p_i（单位 nat）：
 * 任意有限 logits 下（>= 2 个词元）熵严格大于 0，极小时给出界限读数 < 0.01 nat。
 */
export function formatAttentionEntropy(entropyNat: number, tokenCount: number): string {
	if (!Number.isFinite(entropyNat)) return "—";
	if (tokenCount >= 2 && entropyNat < 0.01) return "< 0.01 nat";
	return `${entropyNat.toFixed(2)} nat`;
}

export interface AttentionTokenRow {
	token: string;
	unscaledScore: number;
	scaledScore: number;
	activeScore: number;
	weight: number;
	logWeight: number;
	/** 真实比例条宽度百分比（0..100），不设 3% 人工下限。 */
	barWidthPct: number;
	percentLabel: string;
	isPeak: boolean;
}

export interface AttentionWeightsState {
	dk: number;
	sqrtDk: number;
	scaled: boolean;
	rows: readonly AttentionTokenRow[];
	maxWeight: number;
	maxWeightLabel: string;
	entropyNat: number;
	entropyLabel: string;
	concentrationLabel: string;
	concentrationTone: "accent" | "stuck" | "mastered";
	isHighlyConcentrated: boolean;
}

/** 计算当前维度 d_k 与缩放模式下的教学样例注意力分布。 */
export function computeAttentionWeightsState(dkInput: number, scaled: boolean): AttentionWeightsState {
	const dk = normalizeAttentionDk(dkInput);
	const sqrtDk = Math.sqrt(dk);
	const unscaledScores = ATTN_RAW_UNIT_SCORES.map((u) => u * (sqrtDk * ATTN_SYNTHETIC_SCALE));
	const scaledScores = unscaledScores.map((s) => s / sqrtDk);
	const activeScores = scaled ? scaledScores : unscaledScores;

	const { weights, logWeights } = computeLogSoftmax(activeScores);
	const maxWeight = Math.max(...weights);
	const maxIndex = weights.indexOf(maxWeight);

	// 用 logWeight 计算精确熵 H = -Σ p_i ln p_i，不设 1e-8 截断以免丢失极小非零项。
	const entropyNat = Math.max(
		0,
		-weights.reduce((acc, w, idx) => acc + (w > 0 ? w * logWeights[idx]! : 0), 0),
	);

	const tokenCount = ATTN_TOKENS.length;
	const rows: AttentionTokenRow[] = ATTN_TOKENS.map((token, idx) => {
		const weight = weights[idx]!;
		const logWeight = logWeights[idx]!;
		return {
			token,
			unscaledScore: unscaledScores[idx]!,
			scaledScore: scaledScores[idx]!,
			activeScore: activeScores[idx]!,
			weight,
			logWeight,
			barWidthPct: weight * 100,
			percentLabel: formatAttentionPercent(weight, logWeight, tokenCount),
			isPeak: idx === maxIndex,
		};
	});

	const maxWeightLabel = formatAttentionPercent(maxWeight, logWeights[maxIndex]!, tokenCount);
	const entropyLabel = formatAttentionEntropy(entropyNat, tokenCount);

	// 仅描述分布集中程度，绝不凭单一最大权重宣告“梯度消失”或“平滑可训”。
	let concentrationLabel: string;
	let concentrationTone: "accent" | "stuck" | "mastered";
	if (maxWeight >= 0.99) {
		concentrationLabel = "极度集中";
		concentrationTone = "stuck";
	} else if (maxWeight >= 0.85) {
		concentrationLabel = "高度集中";
		concentrationTone = "stuck";
	} else if (maxWeight >= 0.55) {
		concentrationLabel = "中等集中";
		concentrationTone = "accent";
	} else {
		concentrationLabel = "分布较分散";
		concentrationTone = "mastered";
	}

	return {
		dk,
		sqrtDk,
		scaled,
		rows,
		maxWeight,
		maxWeightLabel,
		entropyNat,
		entropyLabel,
		concentrationLabel,
		concentrationTone,
		isHighlyConcentrated: maxWeight >= 0.85,
	};
}
