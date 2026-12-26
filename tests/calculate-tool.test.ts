import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Value } from "typebox/value";
import { calculateExpression, CalculationError } from "../src/core/calculate.ts";
import { calculateTool } from "../src/agent/tools/calculate.ts";

function assertClose(actual: number, expected: number, epsilon = 1e-12): void {
	assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} should be within ${epsilon} of ${expected}`);
}

describe("calculateExpression: 受限确定性数学求值", () => {
	it("支持四则、括号、幂、开方、小数、负号与常用函数", () => {
		assert.equal(calculateExpression("1 + 2 * 3"), 7);
		assert.equal(calculateExpression("(1 + 2) * 3"), 9);
		assert.equal(calculateExpression("1.5 - .25"), 1.25);
		assert.equal(calculateExpression("-2^2"), -4);
		assert.equal(calculateExpression("(-2)^2"), 4);
		assert.equal(calculateExpression("2^3^2"), 512);
		assert.equal(calculateExpression("2^-2"), 0.25);
		assert.equal(calculateExpression("2**3"), 8);
		assert.equal(calculateExpression("1e-3 * 1000"), 1);
		assert.equal(calculateExpression("sqrt(9) + sqrt(2.25)"), 4.5);
		assertClose(calculateExpression("sqrt(2)"), Math.SQRT2);
		assert.equal(calculateExpression("sin(pi/2)"), 1);
		assertClose(calculateExpression("cos(pi/3)"), 0.5);
		assertClose(calculateExpression("tan(pi/4)"), 1);
		assertClose(calculateExpression("asin(1)"), Math.PI / 2);
		assertClose(calculateExpression("acos(0)"), Math.PI / 2);
		assertClose(calculateExpression("atan(1)"), Math.PI / 4);
		assertClose(calculateExpression("atan2(1, 1)"), Math.PI / 4);
		assert.equal(calculateExpression("ln(e)"), 1);
		assertClose(calculateExpression("log(8, 2)"), 3);
		assertClose(calculateExpression("log10(1000)"), 3);
		assertClose(calculateExpression("lg(100)"), 2);
		assertClose(calculateExpression("log2(8)"), 3);
		assert.equal(calculateExpression("abs(-2.5)"), 2.5);
		assert.equal(calculateExpression("exp(0)"), 1);
		assert.equal(calculateExpression("floor(2.9) + ceil(0.1) + round(2.5)"), 6);
		assert.equal(calculateExpression("min(3, 1, 2) + max(3, 1, 2)"), 4);
		assert.equal(calculateExpression("pow(2, 5)"), 32);
		assert.equal(calculateExpression("cbrt(27)"), 3);
		assert.equal(calculateExpression("2×3÷4"), 1.5);
		assert.equal(calculateExpression("π"), Math.PI);
		assert.equal(calculateExpression("  (0.1 + 0.2) * 10  "), (0.1 + 0.2) * 10);
	});

	it("拒绝非有限数、除零、非法符号、代码注入、超长、过深和过复杂输入", () => {
		const rejected: Array<[string, RegExp]> = [
			["1 / 0", /除数/],
			["0 / 0", /除数/],
			["sqrt(-1)", /有限数/],
			["(-1)^0.5", /有限数/],
			["1e309", /有限数/],
			["10^400", /有限数/],
			["2 + x", /标识符/],
			["2 + m", /标识符/],
			["sin(90 deg)", /逗号|右括号/],
			["process.exit()", /符号|标识符/],
			["alert(1)", /函数/],
			["1;2", /符号/],
			["1 = 2", /符号/],
			["\"1+1\"", /符号/],
			["function(1)", /函数/],
			["constructor(1)", /函数/],
			["toString", /标识符/],
			["", /为空/],
			["   ", /为空/],
			["1 +", /不完整/],
			["(1 + 2", /右括号/],
			["sqrt()", /缺少参数/],
			["sqrt(1, 2)", /参数/],
			["min(1)", /参数/],
			["1 2", /多余/],
		];
		for (const [expression, pattern] of rejected) {
			assert.throws(
				() => calculateExpression(expression),
				(error: unknown) => error instanceof CalculationError && pattern.test(error.message),
				expression,
			);
		}

		const tooLong = `${"1+".repeat(300)}1`;
		assert.ok(tooLong.length > 512);
		assert.throws(() => calculateExpression(tooLong), /过长/);

		const tooDeep = `${"(".repeat(40)}1${")".repeat(40)}`;
		assert.throws(() => calculateExpression(tooDeep), /嵌套过深/);
		assert.throws(() => calculateExpression(`${"-".repeat(40)}1`), /嵌套过深/);
		assert.throws(() => calculateExpression(`${"2^".repeat(40)}2`), /嵌套过深/);

		const tooComplex = Array.from({ length: 140 }, () => "1").join("+");
		assert.throws(() => calculateExpression(tooComplex), /过于复杂/);
	});
});

describe("calculate 工具契约", () => {
	it("只接受受限数值表达式字符串并返回有限数值", async () => {
		assert.equal(Value.Check(calculateTool.parameters, { expression: "sqrt(2)" }), true);
		assert.equal(Value.Check(calculateTool.parameters, { expression: "" }), false);
		assert.equal(Value.Check(calculateTool.parameters, { expression: "1".repeat(513) }), false);
		assert.match(calculateTool.description, /弧度/);
		assert.match(calculateTool.description, /单位/);
		assert.match(calculateTool.description, /不要主动展示完整答案/);

		const result = await calculateTool.execute("call-ok", { expression: " sqrt(2) * 3 " } as never);
		assert.equal(result.isError, undefined);
		assert.deepEqual(result.details, { expression: "sqrt(2) * 3" });
		assert.equal(JSON.stringify(result.details).includes(String(Math.sqrt(2) * 3)), false);
		const first = result.content[0];
		assert.ok(first && first.type === "text");
		assert.deepEqual(JSON.parse(first.text), { expression: "sqrt(2) * 3", result: Math.sqrt(2) * 3 });
	});

	it("非法或非有限表达式返回可重试的输入错误，不执行任何代码", async () => {
		for (const expression of ["process.exit(1)", "sqrt(-1)", "1/0", `${"(".repeat(40)}1${")".repeat(40)}`]) {
			const result = await calculateTool.execute("call-bad", { expression } as never);
			assert.equal(result.isError, true, expression);
			const first = result.content[0];
			assert.ok(first && first.type === "text");
			assert.match(first.text, /Invalid tool input for tool "calculate"/);
			const problems = (result.details as { problems: string[] }).problems;
			assert.ok(problems.length > 0);
		}
	});
});
