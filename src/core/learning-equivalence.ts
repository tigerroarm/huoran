/**
 * 同一知识点内的“同一道练习”内容键。
 *
 * 只规范化排版差异：换行、全/半角中文标点、横向空白与首尾空白；
 * 保留大小写、数学符号/指数、代码缩进、数量和语义差异，尤其不能使用 NFKC，
 * 否则 x² 会被折叠成 x2，不同数学内容会被当作重复题。
 */

const PUNCTUATION_MAP: Readonly<Record<string, string>> = {
	// 全角 ASCII 标点与半角标点等义；不转换全角字母或数字，避免混淆数量与代码。
	"\uFF01": "!", "\uFF02": "\"", "\uFF03": "#", "\uFF04": "$", "\uFF05": "%",
	"\uFF06": "&", "\uFF07": "'", "\uFF08": "(", "\uFF09": ")", "\uFF0A": "*",
	"\uFF0B": "+", "\uFF0C": ",", "\uFF0D": "-", "\uFF0E": ".", "\uFF0F": "/",
	"\uFF1A": ":", "\uFF1B": ";", "\uFF1C": "<", "\uFF1D": "=", "\uFF1E": ">",
	"\uFF1F": "?", "\uFF20": "@", "\uFF3B": "[", "\uFF3C": "\\", "\uFF3D": "]",
	"\uFF3E": "^", "\uFF3F": "_", "\uFF40": "`", "\uFF5B": "{", "\uFF5C": "|",
	"\uFF5D": "}", "\uFF5E": "~",
	// 中文标点的全/半角及常见直弯引号差异。
	"\u3001": ",", "\u3002": ".", "\u3008": "<", "\u3009": ">",
	"\u300A": "<", "\u300B": ">", "\u300C": "\"", "\u300D": "\"",
	"\u300E": "\"", "\u300F": "\"", "\u3010": "[", "\u3011": "]",
	"\u3014": "(", "\u3015": ")", "\u2018": "'", "\u2019": "'",
	"\u201C": "\"", "\u201D": "\"", "\u2013": "-", "\u2014": "-",
	"\u2015": "-", "\u2026": "...", "\u301C": "~",
};

function normalizePunctuation(text: string): string {
	let result = "";
	for (const char of text) result += PUNCTUATION_MAP[char] ?? char;
	return result;
}

/** 单行横向空白规范化：保留行首缩进原样，折叠行内空白并去掉行尾空白。 */
function normalizeHorizontalLine(line: string): string {
	const indentMatch = /^[^\S\n]+/u.exec(line);
	const indent = indentMatch?.[0] ?? "";
	const rest = line.slice(indent.length).replace(/[^\S\n]+/gu, " ").trimEnd();
	return rest.length === 0 ? "" : indent + rest;
}

export function normalizeLearningText(text: string): string {
	const unified = text.replace(/\r\n?|\u2028|\u2029/g, "\n");
	const lines = normalizePunctuation(unified).split("\n").map(normalizeHorizontalLine);
	// 去掉整段首尾空白；首行开头的缩进也按题干首尾空白处理。
	return lines.join("\n").trim();
}

/** 只规范化题干，用于出题时拒绝模型重复已有题干预警。 */
export function normalizeLearningPrompt(prompt: string): string {
	return normalizeLearningText(prompt);
}

/**
 * 题目内容等价键：同知识点内题干与选项集合相同（选项顺序无关）且正确选项内容一致。
 * 解析、提示、错因和来源定位不参与键，保留原题 ID、选项顺序与判分。
 */
export function questionEvidenceKey(
	question: Pick<{ prompt: string; options: readonly string[] }, "prompt" | "options"> & { answer?: number },
): string {
	const prompt = normalizeLearningText(question.prompt);
	const options = question.options.map(normalizeLearningText);
	const sortedOptions = [...options].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	const answer = typeof question.answer === "number"
		&& Number.isInteger(question.answer)
		&& question.answer >= 0
		&& question.answer < options.length
		? options[question.answer]
		: null;
	return JSON.stringify([prompt, sortedOptions, answer]);
}
