/** 课程常用术语。只列含义明确的词组，不把 speed 和 velocity 等相近概念合并。 */
const COURSE_TERMS = [
	["平均速度", "average velocity"], ["瞬时速度", "instantaneous velocity"],
	["平均速率", "average speed"], ["瞬时速率", "instantaneous speed"],
	["平均加速度", "average acceleration"], ["角速度", "angular velocity"],
	["切线斜率", "slope of the tangent"], ["割线斜率", "slope of the secant"],
	["变化率", "rate of change"], ["差商", "difference quotient"],
	["复合函数", "composite function"], ["链式法则", "chain rule"],
	["乘积法则", "product rule"], ["商法则", "quotient rule"],
	["隐函数求导", "implicit differentiation"], ["偏导数", "partial derivative"],
	["方向导数", "directional derivative"], ["二阶导数", "second derivative"],
	["定积分", "definite integral"], ["不定积分", "indefinite integral"],
	["分部积分", "integration by parts"], ["泰勒级数", "Taylor series"],
	["矩阵乘法", "matrix multiplication"], ["线性无关", "linear independence"],
	["特征值", "eigenvalue"], ["特征向量", "eigenvector"],
	["欧姆定律", "Ohm's law"], ["串联电路", "series circuit"],
	["并联电路", "parallel circuit"], ["电势差", "potential difference"],
	["二分查找", "binary search"], ["二叉搜索树", "binary search tree"],
	["时间复杂度", "time complexity"], ["空间复杂度", "space complexity"],
	["循环不变量", "loop invariant"], ["有序数组", "sorted array"],
	["归并排序", "merge sort"], ["快速排序", "quicksort"],
	["广度优先搜索", "breadth-first search"], ["深度优先搜索", "depth-first search"],
	["动态规划", "dynamic programming"], ["梯度下降", "gradient descent"],
	["反向传播", "backpropagation"], ["注意力机制", "attention mechanism"],
] as const;

export function canonicalTerm(value: string): string {
	return value.normalize("NFKC").trim().toLowerCase().replaceAll("’", "'").replace(/\s+/g, " ");
}

export function insertTerm(terms: Map<string, string | null>, from: string, to: string): void {
	const key = canonicalTerm(from);
	const target = canonicalTerm(to);
	// 同一教材对一个缩写给出两种释义时，不替学生猜测。
	terms.set(key, !terms.has(key) || terms.get(key) === target ? target : null);
}

const defaults = new Map<string, string | null>();
for (const [zh, en] of COURSE_TERMS) {
	insertTerm(defaults, zh, en);
	insertTerm(defaults, en, zh);
}

const longerTerms = new Map<string, string[]>();
for (const term of defaults.keys()) {
	const longer = [...defaults.keys()].filter(other => other !== term && other.includes(term));
	if (longer.length) longerTerms.set(term, longer);
}

/** 英文按完整单词匹配，避免在编号或标识符中命中缩写。 */
export function glossaryOffset(text: string, term: string): number {
	const english = /^[a-z]/.test(term);
	let start = text.indexOf(term);
	while (start >= 0) {
		const wholeWord = !english || (!/[a-z0-9_-]/.test(text[start - 1] ?? "") && !/[a-z0-9_-]/.test(text[start + term.length] ?? ""));
		const nested = longerTerms.get(term)?.some(other => {
			const offset = start - other.indexOf(term);
			return offset >= 0 && text.startsWith(other, offset);
		});
		if (wholeWord && !nested) break;
		start = text.indexOf(term, start + 1);
	}
	return start;
}

interface GlossaryMatch {
	key: string;
	target: string;
}

export function queryGlossary(query: string, local?: ReadonlyMap<string, string | null>): GlossaryMatch[] {
	const text = canonicalTerm(query);
	const terms = local?.size ? new Map([...defaults, ...local]) : defaults;
	const matches: Array<GlossaryMatch & { start: number; end: number }> = [];
	for (const [key, target] of terms) {
		if (!target || terms.get(target) !== key) continue;
		const start = glossaryOffset(text, key);
		if (start >= 0) matches.push({ key, start, end: start + key.length, target });
	}
	// 区间重叠时优先完整长词，避免把 binary search tree 展开为二分查找。
	matches.sort((a, b) => a.start - b.start || b.end - a.end);
	const selected: GlossaryMatch[] = [];
	let end = 0;
	for (const match of matches) {
		if (match.start < end) continue;
		selected.push({ key: match.key, target: match.target });
		if (selected.length >= 8) break;
		end = match.end;
	}
	return selected;
}
