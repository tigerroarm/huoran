/**
 * 本地确定性数学验算（纯函数）。
 *
 * 仓库没有可复用的安全数学表达式解析依赖；这里只实现固定语法的运算树，
 * 不提供变量、赋值、用户函数、单位或符号推导。所有操作只映射到白名单
 * Math 内置函数，不使用 eval/Function，也不接触文件、网络或全局状态。
 * 三角函数统一按弧度计算；单位与角度换算由调用方/学生处理。
 */

export const CALCULATE_MAX_EXPRESSION_LENGTH = 512;
export const CALCULATE_MAX_DEPTH = 32;
export const CALCULATE_MAX_NODES = 256;

export class CalculationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CalculationError";
	}
}

type UnaryOp = "+" | "-";
type BinaryOp = "+" | "-" | "*" | "/" | "^";
type FunctionName =
	| "sin" | "cos" | "tan" | "asin" | "acos" | "atan" | "atan2"
	| "sqrt" | "cbrt" | "abs" | "exp" | "ln" | "log" | "log10" | "log2" | "lg"
	| "floor" | "ceil" | "round" | "min" | "max" | "pow";
type ConstantName = "pi" | "e";

export type Node =
	| { kind: "number"; value: number; raw: string }
	| { kind: "constant"; name: ConstantName }
	| { kind: "unary"; op: UnaryOp; arg: Node }
	| { kind: "binary"; op: BinaryOp; left: Node; right: Node }
	| { kind: "call"; name: FunctionName; args: Node[] };

type Token =
	| { kind: "number"; value: number; raw: string; pos: number }
	| { kind: "identifier"; name: string; pos: number }
	| { kind: "operator"; op: BinaryOp | UnaryOp; pos: number }
	| { kind: "lparen"; pos: number }
	| { kind: "rparen"; pos: number }
	| { kind: "comma"; pos: number }
	| { kind: "eof"; pos: number };

interface FunctionDef {
	minArgs: number;
	maxArgs: number;
	eval(args: number[]): number;
}

const unary = (fn: (value: number) => number): FunctionDef => ({
	minArgs: 1,
	maxArgs: 1,
	eval: (args) => fn(args[0]!),
});

/** 白名单函数表：只引用确定性的 Math 内置函数，禁止 Math.random 等非确定性入口。 */
const FUNCTIONS: Record<FunctionName, FunctionDef> = {
	sin: unary(Math.sin),
	cos: unary(Math.cos),
	tan: unary(Math.tan),
	asin: unary(Math.asin),
	acos: unary(Math.acos),
	atan: unary(Math.atan),
	atan2: { minArgs: 2, maxArgs: 2, eval: (args) => Math.atan2(args[0]!, args[1]!) },
	sqrt: unary(Math.sqrt),
	cbrt: unary(Math.cbrt),
	abs: unary(Math.abs),
	exp: unary(Math.exp),
	ln: unary(Math.log),
	log: {
		minArgs: 1,
		maxArgs: 2,
		eval: (args) => args.length === 2 ? Math.log(args[0]!) / Math.log(args[1]!) : Math.log(args[0]!),
	},
	log10: unary(Math.log10),
	lg: unary(Math.log10),
	log2: unary(Math.log2),
	floor: unary(Math.floor),
	ceil: unary(Math.ceil),
	round: unary(Math.round),
	min: { minArgs: 2, maxArgs: 4, eval: (args) => Math.min(...args) },
	max: { minArgs: 2, maxArgs: 4, eval: (args) => Math.max(...args) },
	pow: { minArgs: 2, maxArgs: 2, eval: (args) => Math.pow(args[0]!, args[1]!) },
};

const CONSTANTS: Record<ConstantName, number> = {
	pi: Math.PI,
	e: Math.E,
};

function finite(value: number, label = "结果"): number {
	if (!Number.isFinite(value)) {
		throw new CalculationError(`${label}不是有限数（NaN 或无穷大）。`);
	}
	return value === 0 ? 0 : value;
}

function tokenize(source: string): Token[] {
	const tokens: Token[] = [];
	let index = 0;
	const isDigit = (ch: string | undefined) => ch !== undefined && ch >= "0" && ch <= "9";
	const isLetter = (ch: string | undefined) => ch !== undefined && /[A-Za-z]/.test(ch);

	while (index < source.length) {
		const ch = source[index]!;
		if (/\s/.test(ch)) {
			index++;
			continue;
		}
		const pos = index;

		if (isDigit(ch) || (ch === "." && isDigit(source[index + 1]))) {
			let end = index;
			while (isDigit(source[end])) end++;
			if (source[end] === ".") {
				end++;
				while (isDigit(source[end])) end++;
			}
			if (source[end] === "e" || source[end] === "E") {
				let exponentEnd = end + 1;
				if (source[exponentEnd] === "+" || source[exponentEnd] === "-") exponentEnd++;
				if (isDigit(source[exponentEnd])) {
					while (isDigit(source[exponentEnd])) exponentEnd++;
					end = exponentEnd;
				}
			}
			const raw = source.slice(index, end);
			const value = Number(raw);
			if (!Number.isFinite(value)) {
				throw new CalculationError(`数值 "${raw}" 不是有限数。`);
			}
			tokens.push({ kind: "number", value, raw, pos });
			index = end;
			continue;
		}

		if (isLetter(ch)) {
			let end = index + 1;
			while (isLetter(source[end]) || isDigit(source[end])) end++;
			tokens.push({ kind: "identifier", name: source.slice(index, end).toLowerCase(), pos });
			index = end;
			continue;
		}

		if (ch === "π") {
			tokens.push({ kind: "identifier", name: "pi", pos });
			index++;
			continue;
		}

		if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "^") {
			// 接受常见 ** 乘方写法，但仍然只落到同一个受限运算节点。
			if (ch === "*" && source[index + 1] === "*") {
				tokens.push({ kind: "operator", op: "^", pos });
				index += 2;
			} else {
				tokens.push({ kind: "operator", op: ch, pos });
				index++;
			}
			continue;
		}
		if (ch === "×") {
			tokens.push({ kind: "operator", op: "*", pos });
			index++;
			continue;
		}
		if (ch === "÷") {
			tokens.push({ kind: "operator", op: "/", pos });
			index++;
			continue;
		}
		if (ch === "−") {
			tokens.push({ kind: "operator", op: "-", pos });
			index++;
			continue;
		}
		if (ch === "(") {
			tokens.push({ kind: "lparen", pos });
			index++;
			continue;
		}
		if (ch === ")") {
			tokens.push({ kind: "rparen", pos });
			index++;
			continue;
		}
		if (ch === ",") {
			tokens.push({ kind: "comma", pos });
			index++;
			continue;
		}

		throw new CalculationError(`包含不支持的符号 "${ch}"（位置 ${pos + 1}）。`);
	}

	tokens.push({ kind: "eof", pos: source.length });
	return tokens;
}

class Parser {
	private index = 0;
	private nodes = 0;

	constructor(private readonly tokens: Token[]) {}

	parse(): Node {
		const node = this.parseAdditive(0);
		const token = this.peek();
		if (token.kind !== "eof") {
			throw new CalculationError(`表达式在位置 ${token.pos + 1} 附近有多余或无法解析的内容。`);
		}
		return node;
	}

	private peek(): Token {
		return this.tokens[this.index]!;
	}

	private advance(): Token {
		return this.tokens[this.index++]!;
	}

	private checkDepth(depth: number): void {
		if (depth > CALCULATE_MAX_DEPTH) {
			throw new CalculationError(`表达式嵌套过深（最多 ${CALCULATE_MAX_DEPTH} 层）。`);
		}
	}

	private node(node: Node): Node {
		this.nodes++;
		if (this.nodes > CALCULATE_MAX_NODES) {
			throw new CalculationError(`表达式过于复杂（最多 ${CALCULATE_MAX_NODES} 个运算节点）。`);
		}
		return node;
	}

	private parseAdditive(depth: number): Node {
		let left = this.parseMultiplicative(depth);
		for (;;) {
			const token = this.peek();
			if (token.kind !== "operator" || (token.op !== "+" && token.op !== "-")) return left;
			this.advance();
			const right = this.parseMultiplicative(depth);
			left = this.node({ kind: "binary", op: token.op, left, right });
		}
	}

	private parseMultiplicative(depth: number): Node {
		let left = this.parseUnary(depth);
		for (;;) {
			const token = this.peek();
			if (token.kind !== "operator" || (token.op !== "*" && token.op !== "/")) return left;
			this.advance();
			const right = this.parseUnary(depth);
			left = this.node({ kind: "binary", op: token.op, left, right });
		}
	}

	private parseUnary(depth: number): Node {
		const token = this.peek();
		if (token.kind === "operator" && (token.op === "+" || token.op === "-")) {
			this.advance();
			const childDepth = depth + 1;
			this.checkDepth(childDepth);
			return this.node({ kind: "unary", op: token.op, arg: this.parseUnary(childDepth) });
		}
		return this.parsePower(depth);
	}

	private parsePower(depth: number): Node {
		const base = this.parsePrimary(depth);
		const token = this.peek();
		if (token.kind !== "operator" || token.op !== "^") return base;
		this.advance();
		const childDepth = depth + 1;
		this.checkDepth(childDepth);
		// 幂右结合且允许负指数；一元负号优先级更低，所以 -2^2 = -(2^2)。
		const exponent = this.parseUnary(childDepth);
		return this.node({ kind: "binary", op: "^", left: base, right: exponent });
	}

	private parsePrimary(depth: number): Node {
		const token = this.peek();
		if (token.kind === "number") {
			this.advance();
			return this.node({ kind: "number", value: finite(token.value, "数值"), raw: token.raw });
		}
		if (token.kind === "identifier") {
			this.advance();
			const next = this.peek();
			if (next.kind === "lparen") {
				if (!Object.hasOwn(FUNCTIONS, token.name)) {
					throw new CalculationError(`不支持的函数 "${token.name}"。`);
				}
				this.advance();
				const args: Node[] = [];
				if (this.peek().kind === "rparen") {
					throw new CalculationError(`函数 "${token.name}" 缺少参数。`);
				}
				for (;;) {
					const childDepth = depth + 1;
					this.checkDepth(childDepth);
					args.push(this.parseAdditive(childDepth));
					const separator = this.peek();
					if (separator.kind === "comma") {
						this.advance();
						if (this.peek().kind === "rparen") {
							throw new CalculationError(`函数 "${token.name}" 的参数不能为空。`);
						}
						continue;
					}
					if (separator.kind === "rparen") {
						this.advance();
						break;
					}
					throw new CalculationError(`函数 "${token.name}" 的参数之间缺少逗号或右括号。`);
				}
				const fn = FUNCTIONS[token.name as FunctionName];
				if (args.length < fn.minArgs || args.length > fn.maxArgs) {
					const expected = fn.minArgs === fn.maxArgs
						? `${fn.minArgs}`
						: `${fn.minArgs}–${fn.maxArgs}`;
					throw new CalculationError(`函数 "${token.name}" 需要 ${expected} 个参数，实际收到 ${args.length} 个。`);
				}
				return this.node({ kind: "call", name: token.name as FunctionName, args });
			}
			if (Object.hasOwn(CONSTANTS, token.name)) {
				return this.node({ kind: "constant", name: token.name as ConstantName });
			}
			if (Object.hasOwn(FUNCTIONS, token.name)) {
				throw new CalculationError(`函数 "${token.name}" 后面需要括号。`);
			}
			throw new CalculationError(`不支持的标识符 "${token.name}"；只支持常量 pi/e 和白名单函数，不支持变量或单位。`);
		}
		if (token.kind === "lparen") {
			this.advance();
			const childDepth = depth + 1;
			this.checkDepth(childDepth);
			const inner = this.parseAdditive(childDepth);
			const close = this.peek();
			if (close.kind !== "rparen") {
				throw new CalculationError(`缺少右括号（位置 ${close.pos + 1}）。`);
			}
			this.advance();
			return inner;
		}
		if (token.kind === "eof") {
			throw new CalculationError("表达式不完整。");
		}
		throw new CalculationError(`表达式在位置 ${token.pos + 1} 附近语法错误。`);
	}
}

function evaluate(node: Node): number {
	switch (node.kind) {
		case "number":
			return finite(node.value, "数值");
		case "constant":
			return CONSTANTS[node.name];
		case "unary": {
			const value = evaluate(node.arg);
			return finite(node.op === "-" ? -value : value);
		}
		case "binary": {
			const left = evaluate(node.left);
			const right = evaluate(node.right);
			switch (node.op) {
				case "+": return finite(left + right);
				case "-": return finite(left - right);
				case "*": return finite(left * right);
				case "/":
					if (right === 0) throw new CalculationError("除数不能为 0。");
					return finite(left / right);
				case "^": return finite(Math.pow(left, right));
			}
		}
		case "call": {
			const fn = FUNCTIONS[node.name];
			const args = node.args.map(evaluate);
			return finite(fn.eval(args));
		}
	}
}

/**
 * 复用计算器同一套词法、语法树与长度/深度/复杂度限制解析表达式。
 * 数值节点保留原始字面量 raw，供服务端精确有理数校验使用。
 */
export function parseCalculationExpression(expression: string): Node {
	if (typeof expression !== "string") {
		throw new CalculationError("表达式必须是字符串。");
	}
	if (expression.length > CALCULATE_MAX_EXPRESSION_LENGTH) {
		throw new CalculationError(`表达式过长（最多 ${CALCULATE_MAX_EXPRESSION_LENGTH} 个字符）。`);
	}
	const source = expression.trim();
	if (source.length === 0) {
		throw new CalculationError("表达式不能为空。");
	}
	const tokens = tokenize(source);
	return new Parser(tokens).parse();
}

/**
 * 计算受限数值表达式并返回有限双精度结果。
 * 任何非法符号、未知标识符、非有限中间/最终值、超长、过深或过复杂输入都抛 CalculationError。
 */
export function calculateExpression(expression: string): number {
	return evaluate(parseCalculationExpression(expression));
}
