/**
 * 自动生成题的本地数值一致性校验（纯函数）。
 *
 * 选项与模型显式给出的 calculation 复用 calculateExpression 的受限词法与语法树，
 * 只接受可由精确有理数表示的四则运算、整数乘方（|指数| <= 32）、分数与科学计数；
 * 使用 fraction.js 做精确判别，不返回或记录计算式/数值，错误消息也不暴露答案。
 * 只在服务端导入 fraction.js，避免进入浏览器包。
 */
import Fraction from "fraction.js";
import { parseCalculationExpression, type Node } from "../core/calculate.ts";

export class NumericConsistencyError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "NumericConsistencyError";
	}
}

const MAX_EXACT = Number.MAX_SAFE_INTEGER;
const MAX_EXACT_BIGINT = BigInt(MAX_EXACT);
// 资源限制：字面量有效数字、分数分子/分母位数、整数乘方指数与幂中间结果。
const MAX_SIGNIFICANT_DIGITS = 64;
const MAX_RATIONAL_BITS = 4096;
const MAX_POWER_EXPONENT = 32n;
const MIN_ABS_LITERAL = 1e-320;
const LITERAL_PATTERN = /^(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;

const SYNTAX_MESSAGE = "模型给出的题目数值选项或计算式无法按受限语法核对，请重新生成。";
const RANGE_MESSAGE = "模型给出的数值结果超出本地可精确核对的范围，请重新生成。";
const DUPLICATE_MESSAGE = "这道题有数值相同的重复选项，请重新生成。";
const ANSWER_MESSAGE = "模型给出的数值计算式与正确选项不唯一对应或答案不一致，请重新生成。";

function bitLength(value: bigint): number {
	return value === 0n ? 0 : value.toString(2).length;
}

function assertRationalRange(value: Fraction): Fraction {
	if (bitLength(value.n) > MAX_RATIONAL_BITS || bitLength(value.d) > MAX_RATIONAL_BITS) {
		throw new NumericConsistencyError(RANGE_MESSAGE);
	}
	return value;
}

/** 与旧约定一致：最终结果绝对值不得超过安全整数，避免超大数量级失去核对意义。 */
function assertFinalRange(value: Fraction): Fraction {
	assertRationalRange(value);
	if (value.n > MAX_EXACT_BIGINT * value.d) {
		throw new NumericConsistencyError(RANGE_MESSAGE);
	}
	return value;
}

/**
 * 从已通过既有分词器的数字字面量构造精确分数。
 * 零尾指数（如 0e-27）直接视为 0，不能因指数含非零数字误判成下溢。
 */
function literalToFraction(raw: string): Fraction {
	const match = LITERAL_PATTERN.exec(raw);
	if (!match) throw new NumericConsistencyError(SYNTAX_MESSAGE);
	const intPart = match[1] ?? "";
	const fracPart = match[2] ?? "";
	const exponentPart = match[3];
	const mantissaDigits = (intPart + fracPart).replace(/^0+/, "");
	if (mantissaDigits.length === 0) return new Fraction(0n, 1n);

	const numeric = Number(raw);
	if (!Number.isFinite(numeric)) throw new NumericConsistencyError(RANGE_MESSAGE);
	if (numeric === 0 || Math.abs(numeric) < MIN_ABS_LITERAL) {
		throw new NumericConsistencyError(RANGE_MESSAGE);
	}
	if (Number.isInteger(numeric) && !Number.isSafeInteger(numeric)) {
		throw new NumericConsistencyError(RANGE_MESSAGE);
	}
	if (mantissaDigits.length > MAX_SIGNIFICANT_DIGITS) {
		throw new NumericConsistencyError(RANGE_MESSAGE);
	}

	const exponent = exponentPart === undefined ? 0 : Number(exponentPart);
	if (!Number.isSafeInteger(exponent)) throw new NumericConsistencyError(RANGE_MESSAGE);
	const scale = exponent - fracPart.length;
	if (!Number.isSafeInteger(scale) || Math.abs(scale) > 1024) {
		throw new NumericConsistencyError(RANGE_MESSAGE);
	}

	let numerator = BigInt(mantissaDigits);
	let denominator = 1n;
	if (scale > 0) numerator *= 10n ** BigInt(scale);
	else if (scale < 0) denominator *= 10n ** BigInt(-scale);

	const value = assertRationalRange(new Fraction(numerator, denominator));
	if (value.d === 1n && value.n > MAX_EXACT_BIGINT) {
		throw new NumericConsistencyError(RANGE_MESSAGE);
	}
	return value;
}

/** 幂指数只能是 |k| <= 32 的整数；先按下界估算位数，拒绝必然超限的中间结果。 */
function evaluatePower(base: Fraction, exponent: Fraction): Fraction {
	if (exponent.d !== 1n) throw new NumericConsistencyError(SYNTAX_MESSAGE);
	const power = exponent.s * exponent.n;
	if (power > MAX_POWER_EXPONENT || power < -MAX_POWER_EXPONENT) {
		throw new NumericConsistencyError(RANGE_MESSAGE);
	}
	// 0 的零次幂依赖课程约定，不能默认为一道有唯一数值答案的题。
	if (power <= 0n && base.n === 0n) {
		throw new NumericConsistencyError(SYNTAX_MESSAGE);
	}
	if (power === 0n) return new Fraction(1n, 1n);

	const magnitude = power < 0n ? -power : power;
	for (const part of [base.n, base.d]) {
		const bits = bitLength(part);
		// value >= 2^(bits-1)，因此 value^magnitude 的位数至少为 magnitude*(bits-1)+1。
		if (bits > 0 && magnitude * BigInt(bits - 1) + 1n > BigInt(MAX_RATIONAL_BITS)) {
			throw new NumericConsistencyError(RANGE_MESSAGE);
		}
	}
	try {
		return assertRationalRange(base.pow(power));
	} catch (error) {
		if (error instanceof NumericConsistencyError) throw error;
		throw new NumericConsistencyError(SYNTAX_MESSAGE);
	}
}

/** 精确有理数求值：只允许数字、+ - * /、括号与受限整数乘方。 */
function evaluateExact(node: Node): Fraction {
	switch (node.kind) {
		case "number":
			return literalToFraction(node.raw);
		case "constant":
		case "call":
			throw new NumericConsistencyError(SYNTAX_MESSAGE);
		case "unary": {
			const value = evaluateExact(node.arg);
			return node.op === "-" ? value.neg() : value;
		}
		case "binary": {
			const left = evaluateExact(node.left);
			const right = evaluateExact(node.right);
			switch (node.op) {
				case "+":
					return assertRationalRange(left.add(right));
				case "-":
					return assertRationalRange(left.sub(right));
				case "*":
					return assertRationalRange(left.mul(right));
				case "/":
					if (right.n === 0n) throw new NumericConsistencyError(SYNTAX_MESSAGE);
					return assertRationalRange(left.div(right));
				case "^":
					return evaluatePower(left, right);
			}
		}
	}
}

function evaluate(expression: string, emptyMessage: string): Fraction {
	if (typeof expression !== "string" || expression.trim().length === 0) {
		throw new NumericConsistencyError(emptyMessage);
	}
	try {
		return assertFinalRange(evaluateExact(parseCalculationExpression(expression)));
	} catch (error) {
		if (error instanceof NumericConsistencyError) throw error;
		throw new NumericConsistencyError(SYNTAX_MESSAGE);
	}
}

function sameNumericValue(a: Fraction, b: Fraction): boolean {
	return a.s === b.s && a.n === b.n && a.d === b.d;
}

/**
 * 校验选项与解法计算式的数值一致性。
 * 显式提供 calculation 时，要求所有选项与 calculation 均可精确求值、选项数值互不重复、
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
