/**
 * 选择题答案的唯一匹配解析（纯逻辑，服务端判分与前端离线核对共用）。
 *
 * 支持选项正文完整匹配、选项标签（含自定义标签）、带词头或标点的标签写法
 * （如“答案：B”“B.”“B、”）、全角兼容字符与 1 起序号。
 * 关键约束：所有识别结果必须唯一指向同一个选项；标签、正文、序号指向不同
 * 选项，或标签/正文重复时一律返回 null，绝不靠松散正则猜一个下标。
 */

export interface QuizAnswerOption {
	label?: string;
	text: string;
}

const REFERENCE_PREFIXES = ["正确答案", "标准答案", "参考答案", "答案", "选项", "选"] as const;

const WRAPPERS: ReadonlyArray<readonly [string, string]> = [
	["(", ")"],
	["[", "]"],
	["【", "】"],
];

const TRAILING_PUNCTUATION = new Set([".", "。", "、", ":", ",", ";", ")", "]", "】"]);

function normalizeText(value: string): string {
	return value.normalize("NFKC").trim().toLowerCase();
}

function isBoundaryChar(char: string | undefined): boolean {
	if (!char) return false;
	return char.trim() === "" || TRAILING_PUNCTUATION.has(char);
}

/** 只剥掉一次明确词头；词头后允许空白和可选冒号，其余内容原样参与严格匹配。 */
function stripReferencePrefix(raw: string): string | null {
	for (const prefix of REFERENCE_PREFIXES) {
		if (!raw.startsWith(prefix)) continue;
		let rest = raw.slice(prefix.length).trimStart();
		if (rest.startsWith(":")) rest = rest.slice(1).trimStart();
		return rest || null;
	}
	return null;
}

function normalizeOptions(
	options: readonly QuizAnswerOption[],
): Array<{ label: string; text: string }> | null {
	if (!Array.isArray(options) || options.length === 0) return null;
	const normalized: Array<{ label: string; text: string }> = [];
	const seenLabels = new Set<string>();
	const seenTexts = new Set<string>();
	for (let index = 0; index < options.length; index += 1) {
		const option = options[index];
		if (!option || typeof option !== "object" || typeof option.text !== "string") return null;
		const text = normalizeText(option.text);
		if (!text) return null;
		const customLabel = typeof option.label === "string" ? normalizeText(option.label) : "";
		// 与渲染端一致：未提供自定义标签时按位置回退到 A/B/C…。
		const label = customLabel || String.fromCharCode(65 + index).toLowerCase();
		if (seenLabels.has(label)) return null;
		seenLabels.add(label);
		if (seenTexts.has(text)) return null;
		seenTexts.add(text);
		normalized.push({ label, text });
	}
	return normalized;
}

function numericIndex(token: string, optionCount: number): number | null {
	if (!/^[1-9][0-9]*$/.test(token)) return null;
	const value = Number(token);
	if (!Number.isSafeInteger(value) || value < 1 || value > optionCount) return null;
	return value - 1;
}

/** Collect all supported interpretations; null means the options themselves
 * are invalid. Empty means there is no match. Used when a legacy choice
 * carries both its own alias and a separately displayed positional label. */
export function collectQuizAnswerCandidates(answer: unknown, options: readonly QuizAnswerOption[]): number[] | null {
	if (typeof answer !== "string") return [];
	const raw = normalizeText(answer);
	if (!raw) return [];
	const normalizedOptions = normalizeOptions(options);
	if (!normalizedOptions) return null;

	const labelIndex = new Map<string, number>();
	const textIndex = new Map<string, number>();
	for (let index = 0; index < normalizedOptions.length; index += 1) {
		const option = normalizedOptions[index]!;
		labelIndex.set(option.label, index);
		if (option.text) textIndex.set(option.text, index);
	}

	const candidates = new Set<number>();
	const addIndex = (index: number | null | undefined): void => {
		if (index !== undefined && index !== null) candidates.add(index);
	};
	const addLabel = (token: string): void => addIndex(labelIndex.get(token));
	const addText = (token: string): void => addIndex(textIndex.get(token));

	const collectToken = (token: string): void => {
		if (!token) return;
		addLabel(token);
		addIndex(numericIndex(token, normalizedOptions.length));

		// 带括号的单个标签或序号，例如（B）或 (2)。
		for (const [open, close] of WRAPPERS) {
			if (token.length <= open.length + close.length || !token.startsWith(open) || !token.endsWith(close)) continue;
			const inner = token.slice(open.length, token.length - close.length).trim();
			if (!inner) continue;
			addLabel(inner);
			addIndex(numericIndex(inner, normalizedOptions.length));
		}

		// 标签后接标点或正文：只有标签本身存在且边界明确时才拆分；
		// 尾随文字必须完整匹配某个选项正文，否则视为无依据的解释文本，直接放弃。
		for (const [label, index] of labelIndex) {
			if (token.length <= label.length || !token.startsWith(label)) continue;
			let rest = token.slice(label.length);
			if (!isBoundaryChar(rest[0])) continue; // Apple 绝不拆成 A + pple。
			rest = rest.trimStart();
			if (rest && TRAILING_PUNCTUATION.has(rest[0]!)) {
				rest = rest.slice(1).trimStart();
			}
			if (!rest) {
				addIndex(index);
				continue;
			}
			const tailIndex = textIndex.get(rest);
			if (tailIndex === undefined) continue;
			addIndex(index);
			addIndex(tailIndex);
		}
	};

	// 原始答案：正文完整匹配 + 标签/序号解释。
	collectToken(raw);
	addText(raw);
	const prefixed = stripReferencePrefix(raw);
	if (prefixed) {
		collectToken(prefixed);
		addText(prefixed);
	}

	return [...candidates];
}

export function resolveQuizAnswerIndex(answer: unknown, options: readonly QuizAnswerOption[]): number | null {
	const candidates = collectQuizAnswerCandidates(answer, options);
	return candidates?.length === 1 ? candidates[0]! : null;
}
