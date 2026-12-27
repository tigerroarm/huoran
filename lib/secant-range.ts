/** 固定视窗只展示 t₀ = 1 后的 1.5 秒。按百分之一秒计算，保证滑块和读数可表示同一组刻度。 */
export function secantRange(input: { min?: unknown; max?: unknown; step?: unknown; initial?: unknown }) {
	const ticks = (value: unknown, fallback: number) => typeof value === "number" && Number.isFinite(value)
		? Math.round(Math.max(0, Math.min(1.5, value)) * 100)
		: fallback;
	const lower = ticks(input.min, 5);
	const min = lower >= 5 && lower < 150 ? lower : 5;
	const upper = ticks(input.max, 150);
	const span = (upper > min ? upper : 150) - min;
	const requested = ticks(input.step, 5);
	const step = requested > 0 && requested <= span ? requested : Math.min(5, span);
	const max = min + Math.floor(span / step) * step;
	const snapped = min + Math.round((ticks(input.initial, 60) - min) / step) * step;
	const initial = Math.max(min, Math.min(max, snapped));
	return { min: min / 100, max: max / 100, step: step / 100, initial: initial / 100 };
}
