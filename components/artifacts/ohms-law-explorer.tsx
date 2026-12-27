"use client";

import { useEffect, useId, useMemo, useState, type ComponentType } from "react";
import { CheckIcon, InfoIcon, RefreshCwIcon, RotateCcwIcon, XIcon } from "lucide-react";
import type { StudyUiBlock } from "@/src/core";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MetricCell, formatNum } from "./explorer-primitives";

/** 欧姆定律实验参数契约：电压 0..12 V（步长 1，默认 6），理想定值电阻离散档位（默认 10 Ω）。 */
export const OHMS_LAW_VOLTAGE_MIN = 0;
export const OHMS_LAW_VOLTAGE_MAX = 12;
export const OHMS_LAW_VOLTAGE_STEP = 1;
export const OHMS_LAW_DEFAULT_VOLTAGE = 6;
export const OHMS_LAW_RESISTORS = [5, 10, 20, 30, 60] as const;
export type OhmsLawResistor = (typeof OHMS_LAW_RESISTORS)[number];
export const OHMS_LAW_DEFAULT_RESISTOR: OhmsLawResistor = 10;

export type OhmsLawPredictionChoice = "third" | "half" | "same" | "double" | "triple" | "zero";
export interface OhmsLawPredictionOption { id: OhmsLawPredictionChoice; label: string }
export interface OhmsLawPredictionChallenge {
	id: string;
	prompt: string;
	baseVoltage: number;
	baseResistor: OhmsLawResistor;
	targetVoltage: number;
	targetResistor: OhmsLawResistor;
	answer: OhmsLawPredictionChoice;
	options: readonly OhmsLawPredictionOption[];
	reason: string;
	ratioText: string;
}
export interface OhmsLawCircuitReading {
	voltage: number;
	resistor: OhmsLawResistor;
	/** 按 I = U / R 计算；U = 0 时安全返回 0，绝不产生 NaN。 */
	current: number;
	/** I-U 特性直线斜率 k = 1 / R（单位 A/V），只取决于定值电阻元件本身。 */
	conductance: number;
}

/** 规范化外部传入的初始电压：仅接受有限数字，取整并限制在 [0, 12] V。 */
export function normalizeOhmsLawVoltage(raw: unknown): number {
	if (typeof raw !== "number" || !Number.isFinite(raw)) return OHMS_LAW_DEFAULT_VOLTAGE;
	return Math.min(OHMS_LAW_VOLTAGE_MAX, Math.max(OHMS_LAW_VOLTAGE_MIN, Math.round(raw)));
}

/** 计算给定电压与定值电阻下的电路读数（理想线性欧姆元件：I = U / R）。 */
export function computeOhmsLawReading(voltage: number, resistor: OhmsLawResistor): OhmsLawCircuitReading {
	const safeVoltage = normalizeOhmsLawVoltage(voltage);
	return { voltage: safeVoltage, resistor, current: safeVoltage === 0 ? 0 : safeVoltage / resistor, conductance: 1 / resistor };
}

const BINARY_CHANGE_OPTIONS: readonly OhmsLawPredictionOption[] = [
	{ id: "half", label: "减半（变为 1/2）" },
	{ id: "same", label: "保持不变" },
	{ id: "double", label: "加倍（变为 2 倍）" },
	{ id: "zero", label: "变为 0 A" },
];
const TRIPLE_CHANGE_OPTIONS: readonly OhmsLawPredictionOption[] = [
	{ id: "third", label: "变为原来的 1/3" },
	{ id: "half", label: "减半（变为 1/2）" },
	{ id: "same", label: "保持不变" },
	{ id: "triple", label: "变为原来的 3 倍" },
];

/** 构造“先猜再试”控制变量题组；第一题保证非零电压，避免 0 V 下无法观察相对变化。 */
export function buildOhmsLawChallenges(initialVoltage: number): readonly OhmsLawPredictionChallenge[] {
	const u0 = initialVoltage > 0 ? initialVoltage : OHMS_LAW_DEFAULT_VOLTAGE;
	return [
		{
			id: "double-resistor",
			prompt: `保持电压 U = ${u0} V 不变，把定值电阻从 10 Ω 换成两倍阻值的 20 Ω，电流 I 会怎么变化？`,
			baseVoltage: u0, baseResistor: 10, targetVoltage: u0, targetResistor: 20,
			answer: "half", options: BINARY_CHANGE_OPTIONS,
			reason: `电压 U 保持 ${u0} V 不变，电阻 R 增大为原来的 2 倍；由 I = U / R 可知电流与电阻成反比，应变为原来的 1/2。`,
			ratioText: "变为原来的 1/2（减半）",
		},
		{
			id: "halve-resistor",
			prompt: "保持电压 U = 6 V 不变，把定值电阻从 20 Ω 换成一半阻值的 10 Ω，电流 I 会怎么变化？",
			baseVoltage: 6, baseResistor: 20, targetVoltage: 6, targetResistor: 10,
			answer: "double", options: BINARY_CHANGE_OPTIONS,
			reason: "电压 U 保持 6 V 不变，电阻 R 减小为原来的 1/2；由 I = U / R 可知电流应增大为原来的 2 倍。",
			ratioText: "变为原来的 2 倍（加倍）",
		},
		{
			id: "double-voltage",
			prompt: "保持定值电阻 R = 10 Ω 不变，把电压 U 从 3 V 升高到两倍的 6 V，电流 I 会怎么变化？",
			baseVoltage: 3, baseResistor: 10, targetVoltage: 6, targetResistor: 10,
			answer: "double", options: BINARY_CHANGE_OPTIONS,
			reason: "定值电阻 R 保持 10 Ω 不变，电压 U 增大为原来的 2 倍；由 I = U / R 可知电流与电压成正比，应变为原来的 2 倍。",
			ratioText: "变为原来的 2 倍（加倍）",
		},
		{
			id: "triple-resistor",
			prompt: "保持电压 U = 12 V 不变，把定值电阻从 10 Ω 换成三倍阻值的 30 Ω，电流 I 会怎么变化？",
			baseVoltage: 12, baseResistor: 10, targetVoltage: 12, targetResistor: 30,
			answer: "third", options: TRIPLE_CHANGE_OPTIONS,
			reason: "电压 U 保持 12 V 不变，电阻 R 增大为原来的 3 倍；由 I = U / R 可知电流应变为原来的 1/3。",
			ratioText: "变为原来的 1/3",
		},
	];
}

// 移动端保持 44px 触控高度，桌面端收敛为 36px。
const TOUCH = "min-h-11 sm:min-h-9";
// 两幅教学 SVG 采用同一画布尺寸，桌面并排时边框与基线严格对齐；顶部预留独立标注带避免坐标文字压线。
const SVG_W = 320;
const SVG_H = 228;
const PLOT_PAD = { top: 34, right: 22, bottom: 38, left: 48 };
const PLOT_W = SVG_W - PLOT_PAD.left - PLOT_PAD.right;
const PLOT_H = SVG_H - PLOT_PAD.top - PLOT_PAD.bottom;
// 固定电流轴上限为最大可能电流 12 V / 5 Ω = 2.4 A，确保更换 R 时斜率变化真实可见。
const I_AXIS_MAX = OHMS_LAW_VOLTAGE_MAX / OHMS_LAW_RESISTORS[0];
const U_TICKS = [0, 3, 6, 9, 12] as const;
const I_TICKS = [0, 0.6, 1.2, 1.8, 2.4] as const;
const MONO_FONT = "var(--font-jetbrains), ui-monospace, monospace";
const mapU = (u: number) => PLOT_PAD.left + (u / OHMS_LAW_VOLTAGE_MAX) * PLOT_W;
const mapI = (i: number) => PLOT_PAD.top + PLOT_H - (i / I_AXIS_MAX) * PLOT_H;

function PlainCaption({ text }: { text: string }) {
	return <p className="text-sm leading-6 text-[var(--text-secondary)]">{text}</p>;
}

/** 规范直流电路示意图（串联电流表 A、并联电压表 V、可调直流电源与可替换定值电阻 R）。 */
function CircuitDiagram({ reading }: { reading: OhmsLawCircuitReading }) {
	const { voltage, resistor, current } = reading;
	const hasCurrent = current > 0;
	const flowStrokeWidth = hasCurrent ? Math.min(3.2, 1.8 + (current / I_AXIS_MAX) * 1.4) : 1.6;
	const wireStroke = hasCurrent ? "var(--accent-primary)" : "var(--border-strong)";

	return (
		<div className="overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
			<div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-3 py-2 text-xs">
				<span className="font-medium text-[var(--text-primary)]">直流电路示意图</span>
				<span className="font-mono text-[var(--text-muted)] lh-tabular">
					{hasCurrent ? "闭合回路 · 顺时针电流" : "U = 0 V · 回路无电流"}
				</span>
			</div>
			<svg
				viewBox={`0 0 ${SVG_W} ${SVG_H}`}
				className="block h-auto w-full select-none"
				role="img"
				aria-label={`直流电路示意图：电源电压 ${voltage} V，定值电阻 ${resistor} Ω，电流表读数 ${formatNum(current)} A，电压表读数 ${voltage} V`}
			>
				{/* 主闭合回路导线：左侧支路右移留出电源读数留白，避免极性符号紧贴电压数字 */}
				<g fill="none" stroke={wireStroke} strokeWidth={flowStrokeWidth} strokeLinecap="round" strokeLinejoin="round">
					<path d="M84 108 V48 H127" />
					<path d="M159 48 H212 V88" />
					<path d="M212 144 V184 H84 V122" />
				</g>
				{/* 并联电压表支路（跨接在定值电阻两端） */}
				<g fill="none" stroke="var(--text-muted)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
					<path d="M212 70 H280 V100" />
					<path d="M212 162 H280 V132" />
				</g>
				<circle cx="212" cy="70" r="3" fill="var(--text-primary)" />
				<circle cx="212" cy="162" r="3" fill="var(--text-primary)" />
				{/* 仅在有电流时标注常规电流方向箭头（+ → A → R → −），0 V 时不误画流动 */}
				{hasCurrent && (
					<g fill="var(--accent-primary)" aria-hidden="true">
						<polygon points="111,48 103,43.5 103,52.5" />
						<polygon points="190,48 182,43.5 182,52.5" />
						<polygon points="144,184 152,179.5 152,188.5" />
					</g>
				)}
				{/* 可调直流电源（长细正极、短粗负极、可调斜箭头） */}
				<g stroke="var(--text-primary)" strokeLinecap="round">
					<line x1="68" y1="108" x2="100" y2="108" strokeWidth="2" />
					<line x1="75" y1="122" x2="93" y2="122" strokeWidth="3.2" />
					<line x1="64" y1="130" x2="100" y2="96" strokeWidth="1.4" stroke="var(--accent-primary)" />
					<polygon points="103,93 94.5,95.5 99.5,101" fill="var(--accent-primary)" stroke="none" />
				</g>
				{/* 极性符号紧跟电极板上下分布，并与左侧电压读数留出清晰水平间距，避免 − 被误读为负号 */}
				<g fontFamily={MONO_FONT} fontSize="11.5" className="lh-tabular">
					<text data-testid="ohms-law-polarity-plus" x="74" y="102" textAnchor="middle" fill="var(--text-secondary)">+</text>
					<text data-testid="ohms-law-polarity-minus" x="74" y="136" textAnchor="middle" fill="var(--text-secondary)">−</text>
					<text x="54" y="111" textAnchor="end" fill="var(--text-muted)">电源 U</text>
					<text data-testid="ohms-law-circuit-voltage" x="54" y="127" textAnchor="end" fontWeight="600" fill="var(--text-primary)">{voltage} V</text>
				</g>
				{/* 串联电流表 A */}
				<circle cx="143" cy="48" r="16" fill="var(--bg-canvas)" stroke="var(--accent-primary)" strokeWidth="1.8" />
				<g fontFamily={MONO_FONT} textAnchor="middle" className="lh-tabular">
					<text x="143" y="52.5" fontSize="13" fontWeight="600" fill="var(--accent-primary)">A</text>
					<text x="143" y="23" fontSize="11.5" fontWeight="600" fill="var(--accent-primary)">I = {formatNum(current)} A</text>
				</g>
				{/* 理想定值电阻 R（矩形标准符号，切换档位表示替换元件） */}
				<rect x="201" y="88" width="22" height="56" rx="2" fill="var(--bg-elevated)" stroke="var(--text-primary)" strokeWidth="2" />
				<g fontFamily={MONO_FONT} textAnchor="end" className="lh-tabular">
					<text x="193" y="111" fontSize="11" fill="var(--text-muted)">定值电阻 R</text>
					<text x="193" y="128" fontSize="13" fontWeight="600" fill="var(--text-primary)">{resistor} Ω</text>
				</g>
				{/* 并联电压表 V */}
				<circle cx="280" cy="116" r="16" fill="var(--bg-canvas)" stroke="var(--text-secondary)" strokeWidth="1.6" />
				<g fontFamily={MONO_FONT} textAnchor="middle" className="lh-tabular">
					<text x="280" y="120.5" fontSize="13" fontWeight="600" fill="var(--text-primary)">V</text>
					<text x="280" y="60" fontSize="11.5" fontWeight="600" fill="var(--text-primary)">U = {voltage} V</text>
				</g>
				<text x="160" y="212" textAnchor="middle" fontSize="11" fill="var(--text-secondary)" fontFamily="var(--font-ui), sans-serif">
					{hasCurrent
						? `I = U / R = ${voltage} V / ${resistor} Ω = ${formatNum(current)} A`
						: `U = 0 V 时 I = 0.00 A；电阻 R 仍由元件决定（${resistor} Ω）`}
				</text>
			</svg>
		</div>
	);
}

/** 真实比例的 I-U 特性曲线图（U 横轴、I 纵轴、过原点直线、R 改变斜率）。 */
function IuCharacteristicChart({
	reading,
	comparison,
}: {
	reading: OhmsLawCircuitReading;
	comparison: OhmsLawCircuitReading | null;
}) {
	const clipId = useId();
	const { voltage, resistor, current, conductance } = reading;
	const px = mapU(voltage);
	const py = mapI(current);
	const lineEndY = mapI(OHMS_LAW_VOLTAGE_MAX / resistor);
	// 坐标读数固定在绘图区上方独立标注带（y = 4..22），与绘图区（y >= 34）彻底分离，任何 (U, R) 下都不压线、不压端点。
	const badgeWidth = 128;
	const badgeX = PLOT_PAD.left + PLOT_W - badgeWidth;
	const badgeY = 4;
	const badgeHeight = 18;

	return (
		<div className="overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-3 py-2 text-xs">
				<span className="font-medium text-[var(--text-primary)]">I–U 特性直线</span>
				<span className="font-mono text-[var(--text-muted)] lh-tabular">
					R = {resistor} Ω · 斜率 1/R = {formatNum(conductance, 3)} A/V
				</span>
			</div>
			<svg
				viewBox={`0 0 ${SVG_W} ${SVG_H}`}
				className="block h-auto w-full select-none"
				role="img"
				aria-label={`I-U 特性曲线图：横轴电压 U（0 到 12 V），纵轴电流 I（0 到 2.4 A），当前定值电阻 ${resistor} Ω 的直线斜率为 ${formatNum(conductance, 3)} A/V，当前工作点 (${voltage} V, ${formatNum(current)} A)`}
			>
				<defs>
					{/* 仅裁切绘图直线区域，工作点圆心留在裁切组外，避免 U = 0 或 U = 12, R = 5 时圆点被截半 */}
					<clipPath id={clipId}>
						<rect x={PLOT_PAD.left - 2} y={PLOT_PAD.top - 2} width={PLOT_W + 4} height={PLOT_H + 4} />
					</clipPath>
				</defs>
				<g stroke="var(--border-hairline)" strokeWidth="1">
					{I_TICKS.map((tick) => (
						<line key={`i-${tick}`} x1={PLOT_PAD.left} y1={mapI(tick)} x2={PLOT_PAD.left + PLOT_W} y2={mapI(tick)} strokeDasharray={tick === 0 ? undefined : "3 4"} />
					))}
					{U_TICKS.map((tick) => (
						<line key={`u-${tick}`} x1={mapU(tick)} y1={PLOT_PAD.top} x2={mapU(tick)} y2={PLOT_PAD.top + PLOT_H} strokeDasharray={tick === 0 ? undefined : "3 4"} />
					))}
				</g>
				<g stroke="var(--border-strong)" strokeWidth="1.2">
					<line x1={PLOT_PAD.left} y1={PLOT_PAD.top + PLOT_H} x2={PLOT_PAD.left + PLOT_W} y2={PLOT_PAD.top + PLOT_H} />
					<line x1={PLOT_PAD.left} y1={PLOT_PAD.top} x2={PLOT_PAD.left} y2={PLOT_PAD.top + PLOT_H} />
				</g>
				<g fill="var(--text-muted)" fontSize="11" fontFamily={MONO_FONT} className="lh-tabular">
					{I_TICKS.map((tick) => (
						<text key={`li-${tick}`} x={PLOT_PAD.left - 10} y={mapI(tick) + 4} textAnchor="end">{tick === 0 ? "0" : tick.toFixed(1)}</text>
					))}
					{U_TICKS.map((tick) => (
						<text key={`lu-${tick}`} x={mapU(tick)} y={PLOT_PAD.top + PLOT_H + 18} textAnchor="middle">{tick}</text>
					))}
					<text x={PLOT_PAD.left - 6} y={17} textAnchor="start" fill="var(--text-secondary)" fontSize="11.5">I (A)</text>
					<text x={PLOT_PAD.left + PLOT_W} y={PLOT_PAD.top + PLOT_H + 33} textAnchor="end" fill="var(--text-secondary)" fontSize="11.5">U (V)</text>
				</g>
				<g clipPath={`url(#${clipId})`}>
					{/* 其余档位定值电阻的淡虚线，直观对比 R 变化如何改变斜率 1/R */}
					{OHMS_LAW_RESISTORS.filter((r) => r !== resistor).map((r) => (
						<line key={`ref-${r}`} x1={mapU(0)} y1={mapI(0)} x2={mapU(OHMS_LAW_VOLTAGE_MAX)} y2={mapI(OHMS_LAW_VOLTAGE_MAX / r)} stroke="var(--border-strong)" strokeOpacity="0.32" strokeWidth="1" strokeDasharray="2 3" />
					))}
					<line data-testid="ohms-law-active-line" x1={mapU(0)} y1={mapI(0)} x2={mapU(OHMS_LAW_VOLTAGE_MAX)} y2={lineEndY} stroke="var(--accent-primary)" strokeWidth="2.4" strokeLinecap="round" />
					{voltage > 0 && (
						<g stroke="var(--accent-primary)" strokeOpacity="0.45" strokeWidth="1" strokeDasharray="3 3">
							<line x1={px} y1={py} x2={px} y2={mapI(0)} />
							<line x1={mapU(0)} y1={py} x2={px} y2={py} />
						</g>
					)}
				</g>
				{/* 对比直线与圆点、当前工作点均放在 clipPath 之外，确保原点与右上极端点圆环完整显示 */}
				{comparison && (
					<g data-testid="ohms-law-comparison-overlay">
						<line x1={mapU(0)} y1={mapI(0)} x2={mapU(OHMS_LAW_VOLTAGE_MAX)} y2={mapI(OHMS_LAW_VOLTAGE_MAX / comparison.resistor)} stroke="var(--semantic-stuck)" strokeWidth="1.6" strokeDasharray="5 3" strokeLinecap="round" />
						<circle cx={mapU(comparison.voltage)} cy={mapI(comparison.current)} r="4.5" fill="var(--semantic-stuck)" stroke="var(--bg-canvas)" strokeWidth="1.8" />
					</g>
				)}
				<circle data-testid="ohms-law-operating-point" cx={px} cy={py} r="5.5" fill="var(--accent-primary)" stroke="var(--bg-canvas)" strokeWidth="2" />
				<g data-testid="ohms-law-point-label">
					<rect x={badgeX} y={badgeY} width={badgeWidth} height={badgeHeight} rx="4" fill="var(--bg-canvas)" stroke="var(--border-hairline)" strokeWidth="1" />
					<circle cx={badgeX + 9} cy={badgeY + badgeHeight / 2} r="3" fill="var(--accent-primary)" />
					<text x={badgeX + 17} y={badgeY + 12.5} textAnchor="start" fontSize="11" fontWeight="600" fontFamily={MONO_FONT} fill="var(--accent-primary)" className="lh-tabular">
						({voltage} V, {formatNum(current)} A)
					</text>
				</g>
			</svg>
		</div>
	);
}

export interface OhmsLawExplorerProps {
	block: StudyUiBlock;
	/** 正式 ExplorerWidget 注入公式说明渲染器；未注入时只渲染纯文本。 */
	captionRenderer?: ComponentType<{ text: string }>;
}

/**
 * 欧姆定律交互电路实验（preset: "ohms-law"）：零网络、纯本地物理计算，不影响学习档案。
 * 包含规范直流电路图、真实比例 I-U 特性直线、自由滑块/元件替换与“先猜再试”预测核对。
 */
export function OhmsLawExplorer({ block, captionRenderer: Caption = PlainCaption }: OhmsLawExplorerProps) {
	const sliderId = useId();
	const initialVoltage = normalizeOhmsLawVoltage(block.initial);
	const challenges = useMemo(() => buildOhmsLawChallenges(initialVoltage), [initialVoltage]);

	const [voltage, setVoltage] = useState<number>(initialVoltage);
	const [resistor, setResistor] = useState<OhmsLawResistor>(OHMS_LAW_DEFAULT_RESISTOR);
	const [challengeIndex, setChallengeIndex] = useState(0);
	const [prediction, setPrediction] = useState<OhmsLawPredictionChoice | null>(null);
	const [appliedVerification, setAppliedVerification] = useState(false);

	// 外部 block.initial 变化时同步重置实验，避免残留旧状态或提前暴露答案。
	useEffect(() => {
		setVoltage(initialVoltage);
		setResistor(OHMS_LAW_DEFAULT_RESISTOR);
		setChallengeIndex(0);
		setPrediction(null);
		setAppliedVerification(false);
	}, [initialVoltage]);

	const reading = computeOhmsLawReading(voltage, resistor);
	const challenge = challenges[challengeIndex % challenges.length]!;
	const baseReading = computeOhmsLawReading(challenge.baseVoltage, challenge.baseResistor);
	const targetReading = computeOhmsLawReading(challenge.targetVoltage, challenge.targetResistor);
	const hasPredicted = prediction !== null;
	const predictionCorrect = hasPredicted && prediction === challenge.answer;
	// 仅在学生已经做出预测后，才允许进入核对视图（点击“代入核对”或手动调到目标值均可触发）。
	const isAtTarget = voltage === challenge.targetVoltage && resistor === challenge.targetResistor;
	const verified = hasPredicted && (appliedVerification || isAtTarget);

	const handleSelectPrediction = (choice: OhmsLawPredictionChoice) => {
		// 已揭示反馈后锁定本题，避免暴露答案后反复改选；需要继续练习请点“再试一题”或“一键重置”。
		if (hasPredicted) return;
		setPrediction(choice);
	};
	const handleApplyToCircuit = () => {
		if (!hasPredicted) return;
		setVoltage(challenge.targetVoltage);
		setResistor(challenge.targetResistor);
		setAppliedVerification(true);
	};
	const handleNextChallenge = () => {
		const nextIndex = (challengeIndex + 1) % challenges.length;
		const next = challenges[nextIndex]!;
		setChallengeIndex(nextIndex);
		setPrediction(null);
		setAppliedVerification(false);
		// 切到新题的实验前基准态，确保目标态读数不会提前暴露。
		setVoltage(next.baseVoltage);
		setResistor(next.baseResistor);
	};
	const handleReset = () => {
		setVoltage(initialVoltage);
		setResistor(OHMS_LAW_DEFAULT_RESISTOR);
		setChallengeIndex(0);
		setPrediction(null);
		setAppliedVerification(false);
	};

	return (
		<div data-testid="explorer-widget" data-preset="ohms-law" className="space-y-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex min-w-0 flex-wrap items-baseline gap-2">
					<span className="text-sm font-medium text-[var(--text-primary)]">欧姆定律实验</span>
					<span className="font-mono text-xs text-[var(--text-muted)] lh-tabular">I = U / R · 定值电阻</span>
				</div>
				<Button type="button" variant="ghost" size="sm" onClick={handleReset} className={cn(TOUCH, "text-[var(--text-secondary)]")} data-testid="ohms-law-reset">
					<RotateCcwIcon className="size-3.5" aria-hidden="true" />
					一键重置
				</Button>
			</div>

			<div className="grid gap-3 md:grid-cols-2">
				<CircuitDiagram reading={reading} />
				<IuCharacteristicChart reading={reading} comparison={verified ? baseReading : null} />
			</div>

			<div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--border-hairline)] sm:grid-cols-4">
				<MetricCell label="电压 U" value={`${reading.voltage} V`} testId="ohms-law-voltage-readout" />
				<MetricCell label="定值电阻 R" value={`${reading.resistor} Ω`} testId="ohms-law-resistor-readout" />
				<MetricCell label="电流 I = U/R" value={`${formatNum(reading.current)} A`} testId="ohms-law-current-readout" tone="accent" />
				<MetricCell label="I–U 斜率 1/R" value={`${formatNum(reading.conductance, 3)} A/V`} testId="ohms-law-slope-readout" />
			</div>

			<div className="space-y-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5">
				<div className="flex flex-wrap items-center gap-3">
					<label htmlFor={sliderId} className="shrink-0 font-mono text-xs font-medium text-[var(--text-primary)] lh-tabular">
						{block.paramLabel ?? "直流电源电压 U"}
					</label>
					<input
						id={sliderId}
						type="range"
						data-testid="explorer-slider"
						min={OHMS_LAW_VOLTAGE_MIN}
						max={OHMS_LAW_VOLTAGE_MAX}
						step={OHMS_LAW_VOLTAGE_STEP}
						value={voltage}
						aria-label={`调节电源电压 U，范围 ${OHMS_LAW_VOLTAGE_MIN} 到 ${OHMS_LAW_VOLTAGE_MAX} 伏`}
						aria-valuetext={`${voltage} 伏`}
						onChange={(e) => setVoltage(normalizeOhmsLawVoltage(Number(e.target.value)))}
						className="lh-slider min-h-11 min-w-36 flex-1 sm:min-h-6"
					/>
					<span data-testid="ohms-law-voltage-value" className="min-w-16 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-center font-mono text-xs font-medium text-[var(--text-primary)] lh-tabular">
						U = {voltage} V
					</span>
				</div>

				{/* 移动端采用 5 等份单行排列避免 320px 出现 4+1 孤行，同时每格保持 >=44px 触控高度与宽度且不重叠 */}
				<div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center" role="group" aria-label="更换定值电阻（替换元件）">
					<span className="text-xs font-medium text-[var(--text-muted)]">更换定值电阻 R</span>
					<div data-testid="ohms-law-resistor-group" className="grid w-full grid-cols-5 gap-1.5 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
						{OHMS_LAW_RESISTORS.map((value) => {
							const active = resistor === value;
							return (
								<Button
									key={value}
									type="button"
									variant="outline"
									size="sm"
									aria-pressed={active}
									aria-label={`替换为 ${value} 欧姆定值电阻`}
									onClick={() => setResistor(value)}
									data-testid={`ohms-law-resistor-${value}`}
									className={cn(TOUCH, "w-full min-w-0 whitespace-nowrap px-1 font-mono text-xs lh-tabular sm:w-auto sm:min-w-14 sm:px-3", active ? "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 text-[var(--accent-primary)]" : "text-[var(--text-secondary)]")}
								>
									{value} Ω
								</Button>
							);
						})}
					</div>
				</div>
			</div>

			{/* 先猜再试预测小实验：纯本地状态，不写学习档案，未选前不暴露目标读数与答案 */}
			<div data-testid="ohms-law-prediction" className="space-y-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<span className="text-xs font-medium text-[var(--text-muted)]">
						先猜再试 · 第 {challengeIndex + 1} / {challenges.length} 题
					</span>
					<Button type="button" variant="ghost" size="sm" onClick={handleNextChallenge} className={cn(TOUCH, "text-xs text-[var(--text-secondary)]")} data-testid="ohms-law-next-challenge">
						<RefreshCwIcon className="size-3.5" aria-hidden="true" />
						再试一题
					</Button>
				</div>

				<p data-testid="ohms-law-prediction-prompt" className="text-sm font-medium leading-6 text-[var(--text-primary)]">{challenge.prompt}</p>

				<div className="flex flex-wrap items-center gap-2" role="group" aria-label="预测电流相对变化">
					{challenge.options.map((option) => {
						const selected = prediction === option.id;
						const isAnswer = option.id === challenge.answer;
						return (
							<Button
								key={option.id}
								type="button"
								variant="outline"
								size="sm"
								disabled={hasPredicted}
								aria-pressed={selected}
								onClick={() => handleSelectPrediction(option.id)}
								data-testid={`ohms-law-predict-${option.id}`}
								className={cn(
									TOUCH,
									"text-xs",
									selected && !hasPredicted && "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 text-[var(--accent-primary)]",
									hasPredicted && isAnswer && "border-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)] text-[var(--text-primary)] disabled:opacity-100",
									hasPredicted && selected && !isAnswer && "border-[var(--semantic-stuck)] bg-[var(--semantic-stuck-bg)] text-[var(--text-primary)] disabled:opacity-100",
								)}
							>
								{option.label}
							</Button>
						);
					})}
				</div>

				<div aria-live="polite" className="space-y-2">
					{hasPredicted && (
						<div
							role="status"
							data-testid="ohms-law-prediction-feedback"
							className={cn(
								"flex items-start gap-2 rounded-md border px-3 py-2 text-sm leading-6",
								predictionCorrect ? "border-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)]" : "border-[var(--semantic-stuck)] bg-[var(--semantic-stuck-bg)]",
							)}
						>
							{predictionCorrect ? (
								<CheckIcon className="mt-0.5 size-4 shrink-0 text-[var(--semantic-mastered)]" aria-hidden="true" />
							) : (
								<XIcon className="mt-0.5 size-4 shrink-0 text-[var(--semantic-stuck)]" aria-hidden="true" />
							)}
							<span className="text-[var(--text-primary)]">
								{predictionCorrect ? "预测正确：" : "预测有误："}
								{challenge.reason}
							</span>
						</div>
					)}

					{hasPredicted && (
						<div className="flex flex-wrap items-center gap-2">
							<Button type="button" size="sm" onClick={handleApplyToCircuit} className={TOUCH} data-testid="ohms-law-apply-verification">
								{isAtTarget && verified ? "已代入目标条件" : "代入电路核对"}
							</Button>
							{!verified && (
								<span className="text-xs text-[var(--text-muted)]">
									也可使用上方滑块或电阻按钮调至 U = {challenge.targetVoltage} V、R = {challenge.targetResistor} Ω 核对
								</span>
							)}
						</div>
					)}

					{verified && (
						<p role="status" data-testid="ohms-law-verification-summary" className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono text-xs leading-5 text-[var(--text-primary)] lh-tabular">
							核对：原状态 I₁ = {baseReading.voltage} V / {baseReading.resistor} Ω = {formatNum(baseReading.current)} A → 目标态 I₂ = {targetReading.voltage} V / {targetReading.resistor} Ω = {formatNum(targetReading.current)} A（{challenge.ratioText}，I–U 图虚线为原状态对比）。
						</p>
					)}
				</div>
			</div>

			<p data-testid="ohms-law-scope-note" className="flex items-start gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-xs leading-5 text-[var(--text-secondary)]">
				<InfoIcon className="mt-0.5 size-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
				<span>
					适用条件：温度基本恒定、未超额定功率的线性欧姆元件（如定值电阻），R 由元件决定且 I–U 为过原点直线；白炽灯丝、二极管等非线性元件不适用。
				</span>
			</p>

			{block.caption && <Caption text={block.caption} />}
		</div>
	);
}
