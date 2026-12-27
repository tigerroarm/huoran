/**
 * 自动生成题的本地数值一致性校验（纯函数）。
 *
 * 选项与模型显式给出的 calculation 都复用 calculateExpression 的受限语法独立求值；
 * 校验只发生在生成阶段，不返回或记录计算式/数值，错误消息也不暴露答案。
 * 浮点等价采用 ULP 判别，避免固定容差在大数量级或 0 附近误判。
 */
import { calculateExpression } from "../core/calculate.ts";

export class NumericConsistencyError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "NumericConsistencyError";
	}
}

const FLOAT_VIEW = new DataView(new ArrayBuffer(8));
const SIGN_BIT = 1n << 63n;
const ALL_BITS = (1n << 64n) - 1n;
const MAX_EXACT = Number.MAX_SAFE_INTEGER;

const SYNTAX_MESSAGE = "模型给出的题目数值选项或计算式无法按受限语法核对，请重新生成。";
const RANGE_MESSAGE = "模型给出的数值结果超出本地可精确核对的范围，请重新生成。";
const DUPLICATE_MESSAGE = "模型给出的数值选项存在相同或数值近似等价的重复项，请重新生成。";
const ANSWER_MESSAGE = "模型给出的数值计算式与正确选项不唯一对应或答案不一致，请重新生成。";

function isDigit(ch: string | undefined): boolean {
	return ch !== undefined && ch >= "0" && ch <= "9";
}

function isLetter(ch: string | undefined): boolean {
	return ch !== undefined && ((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z"));
}

/** 在求值前拒绝大数不安全整数与下溢成 0 的非零字面量，避免双精度舍入隐藏信息。 */
function assertSafeLiterals(expression: string): void {
	let index = 0;
	while (index < expression.length) {
		const ch = expression[index]!;
		if (isDigit(ch) || (ch === "." && isDigit(expression[index + 1]))) {
			let end = index;
			while (isDigit(expression[end])) end++;
			if (expression[end] === ".") {
				end++;
				while (isDigit(expression[end])) end++;
			}
			if (expression[end] === "e" || expression[end] === "E") {
				let exponentEnd = end + 1;
				if (expression[exponentEnd] === "+" || expression[exponentEnd] === "-") exponentEnd++;
				if (isDigit(expression[exponentEnd])) {
					while (isDigit(expression[exponentEnd])) exponentEnd++;
					end = exponentEnd;
				}
			}
			const raw = expression.slice(index, end);
			const value = Number(raw);
			if (Number.isFinite(value)) {
				if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
					throw new NumericConsistencyError(RANGE_MESSAGE);
				}
				if (value === 0 && /[1-9]/.test(raw)) {
					throw new NumericConsistencyError(RANGE_MESSAGE);
				}
			}
			index = end;
			continue;
		}
		if (isLetter(ch)) {
			index++;
			while (isLetter(expression[index]) || isDigit(expression[index])) index++;
			continue;
		}
		index++;
	}
}

function evaluate(expression: string, emptyMessage: string): number {
	if (typeof expression !== "string" || expression.trim().length === 0) {
		throw new NumericConsistencyError(emptyMessage);
	}
	assertSafeLiterals(expression);
	let value: number;
	try {
		value = calculateExpression(expression);
	} catch {
		throw new NumericConsistencyError(SYNTAX_MESSAGE);
	}
	if (!Number.isFinite(value)) throw new NumericConsistencyError(SYNTAX_MESSAGE);
	if (Math.abs(value) > MAX_EXACT || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
		throw new NumericConsistencyError(RANGE_MESSAGE);
	}
	return value;
}

function orderedBits(value: number): bigint {
	FLOAT_VIEW.setFloat64(0, value);
	const bits = FLOAT_VIEW.getBigUint64(0);
	return (bits & SIGN_BIT) === 0n ? bits | SIGN_BIT : ALL_BITS ^ bits;
}

/**
 * 保守的数值等价判断：
 * - 0 与任何微小非零严格区分；
 * - 两个不同的精确整数不接受 ULP 近似，避免大数相邻整数被误判为重复；
 * - 其余只接受相邻 1 ULP 的计算舍入误差，不采用固定绝对/相对容差。
 */
function sameNumericValue(a: number, b: number): boolean {
	if (a === b) return true;
	if (a === 0 || b === 0) return false;
	if (Number.isInteger(a) && Number.isInteger(b)) return false;
	const distance = orderedBits(a) - orderedBits(b);
	return (distance < 0n ? -distance : distance) <= 1n;
}

/**
 * 校验选项与解法计算式的数值一致性。
 * 显式提供 calculation 时，要求所有选项与 calculation 均可安全求值、选项数值互不重复、
 * calculation 唯一匹配某个选项且该选项正是 answer；不会修改选项或答案。
 */
export function verifyNumericConsistency(
	options: readonly string[],
	answer: number,
	calculation: unknown,
): void {
	if (typeof calculation !== "string" || calculation.trim().length === 0) {
		throw new NumericConsistencyError("模型给出的数值计算式不能为空，请重新生成。");
	}
	if (!Number.isSafeInteger(answer) || answer < 0 || answer >= options.length) {
		throw new NumericConsistencyError(ANSWER_MESSAGE);
	}
	const optionValues = options.map(option => evaluate(option, "模型给出的数值选项不能为空，请重新生成。"));
	const solutionValue = evaluate(calculation, "模型给出的数值计算式不能为空，请重新生成。");

	for (let left = 0; left < optionValues.length; left++) {
		for (let right = left + 1; right < optionValues.length; right++) {
			if (sameNumericValue(optionValues[left]!, optionValues[right]!)) {
				throw new NumericConsistencyError(DUPLICATE_MESSAGE);
			}
		}
	}

	const matches: number[] = [];
	for (let index = 0; index < optionValues.length; index++) {
		if (sameNumericValue(optionValues[index]!, solutionValue)) matches.push(index);
	}
	if (matches.length !== 1 || matches[0] !== answer) {
		throw new NumericConsistencyError(ANSWER_MESSAGE);
	}
}
