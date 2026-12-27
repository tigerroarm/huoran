import type { StudyUiBlock } from "@/src/core";

/**
 * `/demo/lab` 物理与编程免密钥短课的纯数据与状态契约。
 *
 * 关键约束：
 * 1. 仅允许 type-only 导入 `@/src/core`，绝不把运行时 core / Provider / 聊天外壳拖入客户端包。
 * 2. 两门短课的换例检验题与重试题均独立于 `OhmsLawExplorer`、`BinarySearchExplorer` 组件内置题，
 *    且每个错选项都提供针对该错因的文字反馈，不提前暴露答案。
 * 3. 状态仅存在于当前页面内存，不写入 localStorage、不请求网络、绝不计入个人掌握度。
 */

export const DEMO_LAB_LESSON_IDS = ["ohms-law", "binary-search"] as const;
export type DemoLabLessonId = (typeof DEMO_LAB_LESSON_IDS)[number];
export const DEFAULT_DEMO_LAB_LESSON: DemoLabLessonId = "ohms-law";

export interface DemoLabQuizOption {
	id: string;
	letter: "A" | "B" | "C" | "D";
	label: string;
	/** 选中该项并提交后给出的针对性反馈，解释正确依据或具体错因。 */
	feedback: string;
}

export interface DemoLabQuizQuestion {
	id: string;
	stem: string;
	/** 题面下方一句简短物理/算法条件提醒。 */
	conditionNote: string;
	options: readonly DemoLabQuizOption[];
	correctOptionId: string;
	/** 答错时补充的简明完整推导，答对时选项 feedback 已包含完整依据。 */
	explanation: string;
}

export interface DemoLabLessonConfig {
	id: DemoLabLessonId;
	subject: string;
	shortTitle: string;
	tabLabel: string;
	title: string;
	lead: string;
	explorerBlock: StudyUiBlock;
	/** 固定 2 题：[0] 为本地变式换例题，[1] 为不同数字的重试题。 */
	questions: readonly [DemoLabQuizQuestion, DemoLabQuizQuestion];
}

export interface DemoLabQuizState {
	variantIndex: 0 | 1;
	selectedOptionId: string | null;
	submitted: boolean;
}

export type DemoLabQuizStateMap = Record<DemoLabLessonId, DemoLabQuizState>;

/** 解析 URL 查询参数 `?lesson=...`；缺省或非法值一律安全回落到欧姆定律。 */
export function parseDemoLabLesson(raw: string | string[] | null | undefined): DemoLabLessonId {
	const value = Array.isArray(raw) ? raw[0] : raw;
	if (typeof value !== "string") return DEFAULT_DEMO_LAB_LESSON;
	const normalized = value.trim().toLowerCase();
	if (normalized === "binary-search") return "binary-search";
	if (normalized === "ohms-law") return "ohms-law";
	return DEFAULT_DEMO_LAB_LESSON;
}

/** 构造规范的 `/demo/lab?lesson=...` 路径，供切换课程与浏览器历史记录使用。 */
export function demoLabHref(lesson: DemoLabLessonId): string {
	return `/demo/lab?lesson=${lesson}`;
}

export function getOtherDemoLabLesson(lesson: DemoLabLessonId): DemoLabLessonId {
	return lesson === "ohms-law" ? "binary-search" : "ohms-law";
}

export function createInitialQuizState(): DemoLabQuizState {
	return {
		variantIndex: 0,
		selectedOptionId: null,
		submitted: false,
	};
}

export function createInitialQuizStateMap(): DemoLabQuizStateMap {
	return {
		"ohms-law": createInitialQuizState(),
		"binary-search": createInitialQuizState(),
	};
}

/** 按课程隔离更新选中项；提交后锁定，需点击重试切换题组后再选。 */
export function selectLabQuizOption(
	map: DemoLabQuizStateMap,
	lesson: DemoLabLessonId,
	optionId: string,
): DemoLabQuizStateMap {
	const current = map[lesson];
	if (current.submitted) return map;
	return {
		...map,
		[lesson]: {
			...current,
			selectedOptionId: optionId,
		},
	};
}

/** 仅在已选选项且未提交时锁定并揭示反馈，绝不跨课程串改状态。 */
export function submitLabQuiz(
	map: DemoLabQuizStateMap,
	lesson: DemoLabLessonId,
): DemoLabQuizStateMap {
	const current = map[lesson];
	if (current.submitted || !current.selectedOptionId) return map;
	return {
		...map,
		[lesson]: {
			...current,
			submitted: true,
		},
	};
}

/** 切换到不同数字的重试题（或从重试题切回第一组数字），清空选项与提交状态。 */
export function retryLabQuizWithNextVariant(
	map: DemoLabQuizStateMap,
	lesson: DemoLabLessonId,
): DemoLabQuizStateMap {
	const current = map[lesson];
	const nextVariant: 0 | 1 = current.variantIndex === 0 ? 1 : 0;
	return {
		...map,
		[lesson]: {
			variantIndex: nextVariant,
			selectedOptionId: null,
			submitted: false,
		},
	};
}

export const DEMO_LAB_LESSONS: Record<DemoLabLessonId, DemoLabLessonConfig> = {
	"ohms-law": {
		id: "ohms-law",
		subject: "物理",
		shortTitle: "欧姆定律",
		tabLabel: "物理 · 欧姆定律",
		title: "电压和电阻变化时，电流怎么跟着变？",
		lead: "在理想直流电源和温度不变的条件下，通过欧姆定值电阻的电流满足 I = U / R。先拖动电压滑块、替换定值电阻观察电路读数和 I–U 直线斜率，再做一道换例检验。",
		explorerBlock: {
			type: "explorer",
			preset: "ohms-law",
			initial: 6,
			caption: "拖动电源电压 U 时，工作点沿同一条过原点直线移动；只有替换定值电阻 R，I–U 直线斜率 1/R 才会改变。",
		},
		questions: [
			{
				id: "ohms-variant-1",
				stem: "在理想直流电源和温度不变的条件下，一只欧姆定值电阻两端加电压 U₁ = 9 V 时，测得电流 I₁ = 0.60 A。若换用另一台理想直流电源，将它两端电压调为 U₂ = 15 V（未超额定功率），此时该电阻阻值 R 与电流 I₂ 分别是多少？",
				conditionNote: "条件：固定理想直流电源、温度不变的欧姆定值电阻，核对物理量与单位（V、A、Ω）。",
				correctOptionId: "a",
				options: [
					{
						id: "a",
						letter: "A",
						label: "R = 15 Ω，I₂ = 1.00 A",
						feedback: "判断正确。先由第一组读数求出定值电阻阻值 R = U₁ / I₁ = 9 V / 0.60 A = 15 Ω；温度不变时阻值由元件本身决定，因此电压调为 15 V 后 R 仍为 15 Ω，电流 I₂ = 15 V / 15 Ω = 1.00 A。",
					},
					{
						id: "b",
						letter: "B",
						label: "R = 25 Ω，I₂ = 0.60 A",
						feedback: "这里误把电流当成固定值、用 U₂ / I₁ = 15 V / 0.60 A 算出 25 Ω。温度不变时保持不变的是定值电阻的阻值 R = 15 Ω，不是电流；电压升高，电流会按比例增大。",
					},
					{
						id: "c",
						letter: "C",
						label: "R = 15 Ω，I₂ = 0.60 A",
						feedback: "阻值 R = 9 V / 0.60 A = 15 Ω 算对了，但漏算了电压变化对电流的影响。电阻不变时 I 与 U 成正比，电压升到 15 V 后电流应变为 15 V / 15 Ω = 1.00 A。",
					},
					{
						id: "d",
						letter: "D",
						label: "R = 5.4 Ω，I₂ = 2.78 A",
						feedback: "这里把公式写反成 R = U₁ × I₁ = 9 × 0.60 = 5.4 Ω。由欧姆定律 I = U / R 变形得到 R = U / I（单位 V/A = Ω），应先算 R = 9 V / 0.60 A = 15 Ω，再算 I₂ = 1.00 A。",
					},
				],
				explanation: "先求元件阻值 R = U₁ / I₁ = 9 V / 0.60 A = 15 Ω；温度不变时同一欧姆定值电阻阻值不变，再代入 U₂ = 15 V 得 I₂ = 15 V / 15 Ω = 1.00 A。",
			},
			{
				id: "ohms-retry-1",
				stem: "换一组数字：在理想直流电源和温度不变的条件下，另一只欧姆定值电阻两端加电压 U₁ = 10 V 时，测得电流 I₁ = 0.40 A。现将理想直流电源电压调低至 U₂ = 6 V，此时该电阻阻值 R 与电流 I₂ 分别是多少？",
				conditionNote: "条件：固定理想直流电源、温度不变的欧姆定值电阻，核对物理量与单位（V、A、Ω）。",
				correctOptionId: "b",
				options: [
					{
						id: "a",
						letter: "A",
						label: "R = 15 Ω，I₂ = 0.40 A",
						feedback: "这里误把电流当成不变、用 U₂ / I₁ = 6 V / 0.40 A 得到 15 Ω。定值电阻阻值由元件本身决定，不会随电压降低而变小；应保持 R = 25 Ω，电流随之减小。",
					},
					{
						id: "b",
						letter: "B",
						label: "R = 25 Ω，I₂ = 0.24 A",
						feedback: "判断正确。先由 U₁ = 10 V、I₁ = 0.40 A 求得 R = 10 V / 0.40 A = 25 Ω；温度不变时 R 保持 25 Ω，电压降为 6 V 后电流 I₂ = 6 V / 25 Ω = 0.24 A。",
					},
					{
						id: "c",
						letter: "C",
						label: "R = 25 Ω，I₂ = 0.40 A",
						feedback: "阻值 R = 25 Ω 计算正确，但电压从 10 V 降到 6 V 后，通过同一电阻的电流不能保持 0.40 A，应按 I₂ = 6 V / 25 Ω 减小到 0.24 A。",
					},
					{
						id: "d",
						letter: "D",
						label: "R = 4.0 Ω，I₂ = 1.50 A",
						feedback: "这里误用 U₁ × I₁ = 10 × 0.40 = 4.0 Ω。由 I = U / R 变形得 R = U / I = 10 V / 0.40 A = 25 Ω，电压降为 6 V 时电流为 I₂ = 6 V / 25 Ω = 0.24 A。",
					},
				],
				explanation: "先求阻值 R = U₁ / I₁ = 10 V / 0.40 A = 25 Ω；温度不变时阻值不变，代入 U₂ = 6 V 得 I₂ = 6 V / 25 Ω = 0.24 A。",
			},
		],
	},
	"binary-search": {
		id: "binary-search",
		subject: "编程",
		shortTitle: "二分查找",
		tabLabel: "编程 · 二分查找",
		title: "有序数组里找目标数，为什么每次都能排掉一半？",
		lead: "在严格递增数组里，维护闭区间 [low, high]（下标从 0 开始）并向下取整计算 mid = Math.floor((low + high) / 2)。先单步执行下方演示观察指针与伪代码高亮，再做一道换例检验。",
		explorerBlock: {
			type: "explorer",
			preset: "binary-search",
			caption: "每次比较 arr[mid] 与目标值后，都能排除 mid 及一侧全部元素，直到命中或 low > high 返回 -1。",
		},
		questions: [
			{
				id: "bs-variant-1",
				stem: "在严格递增数组 arr = [4, 9, 15, 22, 31, 40, 52]（下标从 0 到 6）中查找 target = 15。采用闭区间 [low, high] 与向下取整 mid = Math.floor((low + high) / 2)，从 low = 0、high = 6 开始，完成第 1 次比较后，下一步查找范围 [low, high] 应更新为什么？",
				conditionNote: "约定：严格递增数组、下标从 0 开始、闭区间 [low, high]、向下取整。",
				correctOptionId: "b",
				options: [
					{
						id: "a",
						letter: "A",
						label: "low = 0，high = 3",
						feedback: "这里把 high 设成 mid（3），没有把已经比较过的 arr[3] = 22 排除掉。在闭区间写法中，确认 arr[mid] > target 后必须令 high = mid - 1 = 2，否则边界收缩时容易死循环。",
					},
					{
						id: "b",
						letter: "B",
						label: "low = 0，high = 2",
						feedback: "判断正确。第 1 步 mid = Math.floor((0 + 6) / 2) = 3，arr[3] = 22 > 15；因为数组严格递增，下标 3 到 6 均大于 15，所以下一步闭区间收缩为 high = mid - 1 = 2，即 [0, 2]。",
					},
					{
						id: "c",
						letter: "C",
						label: "low = 4，high = 6",
						feedback: "这里把收缩方向搞反了。arr[3] = 22 比目标 15 大，说明更小的 15 只可能落在 mid 左侧，应该把上界收缩为 high = mid - 1 = 2，而不是去右半区 [4, 6]。",
					},
					{
						id: "d",
						letter: "D",
						label: "low = 1，high = 2",
						feedback: "左边界 low 不该提前加 1。第 1 次比较只排除了下标 3 及右侧元素，下标 0 尚未检查，因此 low 保持 0，下一步区间是 [0, 2]。",
					},
				],
				explanation: "第 1 步 low = 0、high = 6，向下取整得 mid = 3，arr[3] = 22 > 15；排除 mid 及右侧，闭区间更新为 low = 0、high = mid - 1 = 2。",
			},
			{
				id: "bs-retry-1",
				stem: "换一组数字：在严格递增数组 arr = [3, 11, 18, 25, 34, 47]（下标从 0 到 5）中查找 target = 20。采用闭区间 [low, high] 与向下取整 mid = Math.floor((low + high) / 2)，前面两步已将区间收缩到 low = 3、high = 3（arr[3] = 25）。这一步比较结束后，循环如何停止并返回 -1？",
				conditionNote: "约定：严格递增数组、下标从 0 开始、闭区间 [low, high]、向下取整。",
				correctOptionId: "a",
				options: [
					{
						id: "a",
						letter: "A",
						label: "arr[3] = 25 > 20，更新 high = mid - 1 = 2，此时 low = 3 > high = 2，闭区间为空，返回 -1",
						feedback: "判断正确。闭区间 [3, 3] 仍含最后一个元素，取 mid = 3 得 arr[3] = 25 > 20，于是更新 high = mid - 1 = 2；此时 low = 3 > high = 2，区间为空，循环结束并返回 -1。",
					},
					{
						id: "b",
						letter: "B",
						label: "arr[3] = 25 > 20，更新 low = mid + 1 = 4，此时 low = 4 > high = 3，返回 -1",
						feedback: "虽然 low > high 都会终止循环，但这一步改错了边界。arr[3] = 25 比目标 20 大，目标若存在只能在左侧，应左移上界 high = mid - 1 = 2，而不是右移 low。",
					},
					{
						id: "c",
						letter: "C",
						label: "当 low == high 时就已经算未找到，不用比较 arr[3] 就直接返回 -1",
						feedback: "闭区间 [low, high] 在 low == high 时还剩最后一个元素 arr[low] 没检查（如果找的是 25 正是在这一步命中）。循环条件必须写 while low <= high，比较完 arr[3] 后再更新指针结束。",
					},
					{
						id: "d",
						letter: "D",
						label: "arr[3] = 25 > 20，更新 high = mid = 3，区间一直停在 [3, 3] 不会缩小",
						feedback: "把 high 写成 mid（3）是常见的死循环错误。闭区间排除 mid 后必须写 high = mid - 1 = 2，才能让 low = 3 > high = 2 正常退出并返回 -1。",
					},
				],
				explanation: "在 [3, 3] 中先检查 arr[3] = 25；由于 25 > 20，闭区间更新为 high = mid - 1 = 2，此时 low = 3 > high = 2，待查区间为空，循环结束并返回 -1。",
			},
		],
	},
};
