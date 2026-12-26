/**
 * 课程包的数据契约、严格解析与内置导数课程。
 *
 * 课程包只承载纯数据：解析器逐层检查字段白名单、普通对象/数组形态和大小上限，
 * 不执行任何内容，也不保留输入对象的引用；所有错误都使用中文并带字段路径。
 */

export interface PackQuestion {
	prompt: string;
	options: string[];
	/** 从 0 开始的正确选项下标。 */
	answer: number;
	explanation: string;
	hint?: string;
	/** 与 options 一一对应；错误选项必须给出具体误区，正确选项可为空。 */
	errors?: string[];
	/** 与 options 一一对应；正确选项只能为空串，没把握的错项也可留空，非空为简短中文错因标签。 */
	errorPatterns?: string[];
	citation?: string;
}

export interface CoursePack {
	version: 1;
	title: string;
	goal?: string;
	topics: Array<{
		title: string;
		/** 只能引用同一课程包中位于当前知识点之前的知识点标题。 */
		prerequisites?: string[];
		questions: PackQuestion[];
	}>;
}

const MAX_TITLE = 120;
const MAX_GOAL = 2000;
// 分享允许只含课程大纲。知识点上限与课程创建接口相同，整个请求另有 4 MiB 限制。
export const MAX_COURSE_TOPICS = 200;
const MAX_QUESTIONS_PER_TOPIC = 200;
const MAX_TOTAL_QUESTIONS = 2000;
const MAX_PREREQUISITES = 20;
const MAX_PROMPT = 4000;
const MAX_OPTION = 500;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 8;
const MAX_EXPLANATION = 6000;
const MAX_HINT = 1000;
const MAX_ERROR = 1000;
const MAX_ERROR_PATTERN = 60;
const MAX_CITATION = 500;

function fail(path: string, message: string): never {
	throw new Error(`${path}：${message}`);
}

function hasKey(record: Record<string, unknown>, key: string): boolean {
	return Object.prototype.hasOwnProperty.call(record, key);
}

/** 只接受普通对象的自有可枚举数据属性，拒绝访问器、额外字段、Symbol 与非普通原型。 */
function readRecord(
	value: unknown,
	path: string,
	allowedKeys: readonly string[],
): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		fail(path, "必须是对象");
	}
	const proto: unknown = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) {
		fail(path, "必须是普通对象");
	}
	const keys = Reflect.ownKeys(value);
	const result: Record<string, unknown> = {};
	for (const key of keys) {
		if (typeof key !== "string") fail(path, "不能包含 Symbol 字段");
		if (!allowedKeys.includes(key)) fail(path, `包含不支持的字段 ${key}`);
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (!descriptor || !("value" in descriptor) || descriptor.get || descriptor.set) {
			fail(path, `字段 ${key} 必须是普通数据属性`);
		}
		if (!descriptor.enumerable) fail(path, `字段 ${key} 必须可枚举`);
		result[key] = descriptor.value;
	}
	return result;
}

/** 只接受无空位、无额外属性、无访问器的普通数组。 */
function readArray(value: unknown, path: string): unknown[] {
	if (!Array.isArray(value)) fail(path, "必须是数组");
	const length = value.length;
	if (!Number.isSafeInteger(length)) fail(path, "数组长度无效");
	for (const key of Reflect.ownKeys(value)) {
		if (key === "length") continue;
		if (typeof key !== "string") fail(path, "不能包含 Symbol 属性");
		const index = Number(key);
		if (!Number.isInteger(index) || index < 0 || index >= length || String(index) !== key) {
			fail(path, `不能包含额外属性 ${key}`);
		}
	}
	const result: unknown[] = [];
	for (let index = 0; index < length; index += 1) {
		const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
		if (!descriptor) fail(path, `不能包含空位（索引 ${index}）`);
		if (!("value" in descriptor) || descriptor.get || descriptor.set) {
			fail(`${path}[${index}]`, "必须是普通数据属性");
		}
		if (!descriptor.enumerable) fail(`${path}[${index}]`, "必须可枚举");
		result.push(descriptor.value);
	}
	return result;
}

function readText(value: unknown, path: string, maxLength: number): string {
	if (typeof value !== "string") fail(path, "必须是字符串");
	if (value.includes("\u0000")) fail(path, "不能包含空字符");
	const trimmed = value.trim();
	if (!trimmed) fail(path, "不能为空");
	if (trimmed.length > maxLength) fail(path, `长度不能超过 ${maxLength} 个字符`);
	return trimmed;
}

function readOptionalText(
	record: Record<string, unknown>,
	key: string,
	path: string,
	maxLength: number,
): string | undefined {
	if (!hasKey(record, key)) return undefined;
	return readText(record[key], `${path}.${key}`, maxLength);
}

export function parseQuestion(value: unknown, path: string): PackQuestion {
	const record = readRecord(value, path, [
		"prompt",
		"options",
		"answer",
		"explanation",
		"hint",
		"errors",
		"errorPatterns",
		"citation",
	]);

	const prompt = readText(record.prompt, `${path}.prompt`, MAX_PROMPT);

	const rawOptions = readArray(record.options, `${path}.options`);
	if (rawOptions.length < MIN_OPTIONS || rawOptions.length > MAX_OPTIONS) {
		fail(`${path}.options`, `选项数量必须在 ${MIN_OPTIONS} 到 ${MAX_OPTIONS} 之间`);
	}
	const options = rawOptions.map((option, index) =>
		readText(option, `${path}.options[${index}]`, MAX_OPTION),
	);
	const seenOptions = new Set<string>();
	for (let index = 0; index < options.length; index += 1) {
		const option = options[index];
		if (option === undefined) continue;
		if (seenOptions.has(option)) {
			fail(`${path}.options[${index}]`, `选项重复：${option}`);
		}
		seenOptions.add(option);
	}

	const answer = record.answer;
	if (typeof answer !== "number" || !Number.isSafeInteger(answer)) {
		fail(`${path}.answer`, "必须是从 0 开始的整数选项下标");
	}
	if (answer < 0 || answer >= options.length) {
		fail(`${path}.answer`, `选项下标越界（应为 0 到 ${options.length - 1}）`);
	}

	const explanation = readText(record.explanation, `${path}.explanation`, MAX_EXPLANATION);
	const hint = readOptionalText(record, "hint", path, MAX_HINT);
	const citation = readOptionalText(record, "citation", path, MAX_CITATION);

	let errors: string[] | undefined;
	if (hasKey(record, "errors")) {
		const rawErrors = readArray(record.errors, `${path}.errors`);
		if (rawErrors.length !== options.length) {
			fail(`${path}.errors`, `数量必须与选项数量一致（${options.length} 项）`);
		}
		errors = rawErrors.map((entry, index) => {
			const entryPath = `${path}.errors[${index}]`;
			if (typeof entry !== "string") fail(entryPath, "必须是字符串");
			if (entry.includes("\u0000")) fail(entryPath, "不能包含空字符");
			const trimmed = entry.trim();
			// 正确选项没有误区，允许留空；错误选项必须给出可展示的具体归因。
			if (index !== answer && !trimmed) fail(entryPath, "错误选项必须给出具体误区");
			if (trimmed.length > MAX_ERROR) fail(entryPath, `长度不能超过 ${MAX_ERROR} 个字符`);
			return trimmed;
		});
	}

	let errorPatterns: string[] | undefined;
	if (hasKey(record, "errorPatterns")) {
		const rawPatterns = readArray(record.errorPatterns, `${path}.errorPatterns`);
		if (rawPatterns.length !== options.length) {
			fail(`${path}.errorPatterns`, `数量必须与选项数量一致（${options.length} 项）`);
		}
		errorPatterns = rawPatterns.map((entry, index) => {
			const entryPath = `${path}.errorPatterns[${index}]`;
			if (typeof entry !== "string") fail(entryPath, "必须是字符串");
			if (/\p{C}/u.test(entry)) fail(entryPath, "不能包含控制字符");
			const trimmed = entry.trim();
			// 正确选项没有错因，只接受空字符串；错项没把握时也允许留空。
			if (index === answer) {
				if (trimmed) fail(entryPath, "正确选项的错因标签必须为空字符串");
				return "";
			}
			if (!trimmed) return "";
			if (trimmed.length > MAX_ERROR_PATTERN) fail(entryPath, `长度不能超过 ${MAX_ERROR_PATTERN} 个字符`);
			if (!/\p{Script=Han}/u.test(trimmed)) fail(entryPath, "必须是简短中文错因标签");
			return trimmed;
		});
	}

	const question: PackQuestion = { prompt, options, answer, explanation };
	if (hint !== undefined) question.hint = hint;
	if (errors !== undefined) question.errors = errors;
	if (errorPatterns !== undefined) question.errorPatterns = errorPatterns;
	if (citation !== undefined) question.citation = citation;
	return question;
}

export function parseCoursePack(input: unknown): CoursePack {
	const rootPath = "课程包";
	const record = readRecord(input, rootPath, ["version", "title", "goal", "topics"]);

	if (record.version !== 1) fail(`${rootPath}.version`, "版本必须为 1");
	const title = readText(record.title, `${rootPath}.title`, MAX_TITLE);
	const goal = readOptionalText(record, "goal", rootPath, MAX_GOAL);

	const rawTopics = readArray(record.topics, `${rootPath}.topics`);
	if (rawTopics.length < 1 || rawTopics.length > MAX_COURSE_TOPICS) {
		fail(`${rootPath}.topics`, `知识点数量必须在 1 到 ${MAX_COURSE_TOPICS} 之间`);
	}

	const titles = new Set<string>();
	const parsedTopics: CoursePack["topics"] = [];
	const seenPrompts = new Set<string>();
	let totalQuestions = 0;

	for (let topicIndex = 0; topicIndex < rawTopics.length; topicIndex += 1) {
		const topicPath = `${rootPath}.topics[${topicIndex}]`;
		const topicRecord = readRecord(rawTopics[topicIndex], topicPath, [
			"title",
			"prerequisites",
			"questions",
		]);
		const topicTitle = readText(topicRecord.title, `${topicPath}.title`, MAX_TITLE);
		if (titles.has(topicTitle)) fail(`${topicPath}.title`, `知识点标题重复：${topicTitle}`);
		titles.add(topicTitle);

		let prerequisites: string[] | undefined;
		if (hasKey(topicRecord, "prerequisites")) {
			const rawPrerequisites = readArray(topicRecord.prerequisites, `${topicPath}.prerequisites`);
			if (rawPrerequisites.length > MAX_PREREQUISITES) {
				fail(`${topicPath}.prerequisites`, `前置知识点不能超过 ${MAX_PREREQUISITES} 个`);
			}
			const seenPrerequisites = new Set<string>();
			prerequisites = rawPrerequisites.map((entry, index) => {
				const entryPath = `${topicPath}.prerequisites[${index}]`;
				const prerequisite = readText(entry, entryPath, MAX_TITLE);
				if (seenPrerequisites.has(prerequisite)) {
					fail(entryPath, `前置知识点重复：${prerequisite}`);
				}
				seenPrerequisites.add(prerequisite);
				return prerequisite;
			});
		}

		const rawQuestions = readArray(topicRecord.questions, `${topicPath}.questions`);
		if (rawQuestions.length > MAX_QUESTIONS_PER_TOPIC) {
			fail(
				`${topicPath}.questions`,
				`题目数量不能超过 ${MAX_QUESTIONS_PER_TOPIC} 道`,
			);
		}
		totalQuestions += rawQuestions.length;
		if (totalQuestions > MAX_TOTAL_QUESTIONS) {
			fail(`${rootPath}.topics`, `题目总数不能超过 ${MAX_TOTAL_QUESTIONS} 道`);
		}

		const questions = rawQuestions.map((question, questionIndex) => {
			const questionPath = `${topicPath}.questions[${questionIndex}]`;
			const parsed = parseQuestion(question, questionPath);
			if (seenPrompts.has(parsed.prompt)) {
				fail(`${questionPath}.prompt`, `题目重复：${parsed.prompt}`);
			}
			seenPrompts.add(parsed.prompt);
			return parsed;
		});

		const topic: CoursePack["topics"][number] = { title: topicTitle, questions };
		if (prerequisites !== undefined) topic.prerequisites = prerequisites;
		parsedTopics.push(topic);
	}

	const topicTitles = new Set(parsedTopics.map((topic) => topic.title));
	const prerequisiteMap = new Map<string, string[]>();
	for (let index = 0; index < parsedTopics.length; index += 1) {
		const topic = parsedTopics[index];
		if (!topic) continue;
		const dependencies = topic.prerequisites ?? [];
		for (const prerequisite of dependencies) {
			if (prerequisite === topic.title) {
				fail(`${rootPath}.topics[${index}].prerequisites`, "前置知识点不能引用自身");
			}
			if (!topicTitles.has(prerequisite)) {
				fail(
					`${rootPath}.topics[${index}].prerequisites`,
					`前置知识点不存在：${prerequisite}`,
				);
			}
		}
		prerequisiteMap.set(topic.title, dependencies);
	}

	// 先做环检测，保证循环依赖总能得到明确的“循环”错误，而不是只报顺序错误。
	const visiting = new Map<string, "active" | "done">();
	const visit = (topicTitle: string): void => {
		const state = visiting.get(topicTitle);
		if (state === "active") {
			fail(`${rootPath}.topics`, `前置知识点存在循环依赖（涉及 ${topicTitle}）`);
		}
		if (state === "done") return;
		visiting.set(topicTitle, "active");
		for (const prerequisite of prerequisiteMap.get(topicTitle) ?? []) visit(prerequisite);
		visiting.set(topicTitle, "done");
	};
	for (const topic of parsedTopics) visit(topic.title);

	const titleOrder = new Map<string, number>();
	for (let index = 0; index < parsedTopics.length; index += 1) {
		const topic = parsedTopics[index];
		if (topic) titleOrder.set(topic.title, index);
	}
	for (let index = 0; index < parsedTopics.length; index += 1) {
		const topic = parsedTopics[index];
		if (!topic) continue;
		for (const prerequisite of topic.prerequisites ?? []) {
			const prerequisiteIndex = titleOrder.get(prerequisite);
			if (prerequisiteIndex === undefined || prerequisiteIndex >= index) {
				fail(
					`${rootPath}.topics[${index}].prerequisites`,
					`前置知识点必须位于当前知识点之前：${prerequisite}`,
				);
			}
		}
	}

	const pack: CoursePack = { version: 1, title, topics: parsedTopics };
	if (goal !== undefined) pack.goal = goal;
	return pack;
}

/** 可独立练习的内置高数导数课程，所有题目都使用纯文本与数学表达式，不附造出处。 */
export const calculusCourse: CoursePack = {
	version: 1,
	title: "高数导数入门",
	goal: "理解平均速度与瞬时速度的联系，掌握导数定义、链式法则与隐函数求导。",
	topics: [
		{
			title: "平均速度与瞬时速度",
			questions: [
				{
					prompt: "一质点做直线运动，位移 s(t)=t^2+3t（单位：米），t 的单位为秒。求它在 t=2 到 t=4 之间的平均速度。",
					options: ["9 米/秒", "18 米/秒", "6 米/秒", "19 米/秒"],
					answer: 0,
					hint: "先分别算出 t=4 和 t=2 时的位移，再用 Δs/Δt。",
					explanation: "平均速度等于位移变化量除以时间变化量：s(4)-s(2)=(16+12)-(4+6)=28-10=18（米），Δt=4-2=2（秒），所以平均速度为 18/2=9（米/秒）。",
					errors: [
						"这是正确选项：Δs=18 米，Δt=2 秒，平均速度为 9 米/秒。",
						"只算出位移变化量 Δs=18 米，忘记除以时间变化量 Δt=2 秒。",
						"误把时间间隔当作 3 秒（把两个端点都数进去），用 18÷3 得到 6。",
						"把两个时刻的位移取算术平均 (28+10)÷2=19，而不是先求位移差再除以时间差。",
					],
					errorPatterns: ["", "漏除以时间变化量", "时间间隔算错", "把两端位移取平均"],
				},
				{
					prompt: "物体自由下落时位移满足 s(t)=5t^2（单位：米），t 的单位为秒。求 t=1 到 t=3 之间的平均速度。",
					options: ["10 米/秒", "20 米/秒", "40 米/秒", "25 米/秒"],
					answer: 1,
					hint: "先求 s(3)-s(1)，再除以 Δt=3-1。",
					explanation: "s(3)=5×3^2=45（米），s(1)=5×1^2=5（米），位移变化量为 40 米，时间变化量为 2 秒，所以平均速度为 40/2=20（米/秒）。",
					errors: [
						"直接用了起点 t=1 处的瞬时速度 s'(1)=10 米/秒，平均速度应看整个区间的位移变化。",
						"这是正确选项：Δs=40 米，Δt=2 秒，平均速度为 20 米/秒。",
						"只算出位移变化量 Δs=40 米，忘记除以时间差 Δt=2 秒。",
						"把两端位移取算术平均 (45+5)÷2=25，误当成平均速度。",
					],
					errorPatterns: ["混淆平均速度与瞬时速度", "", "漏除以时间变化量", "把两端位移取平均"],
				},
				{
					prompt: "一质点沿直线运动，位移 s(t)=t^2+1（单位：米），t 的单位为秒。求 t=3 时的瞬时速度。",
					options: ["3 米/秒", "9 米/秒", "6 米/秒", "10 米/秒"],
					answer: 2,
					hint: "瞬时速度是位移对时间的导数，先求 s'(t) 再代入 t=3。",
					explanation: "对位移求导得 s'(t)=2t，因此 t=3 时的瞬时速度为 s'(3)=2×3=6（米/秒）。",
					errors: [
						"把时刻 t=3 直接当作速度，未对位移函数求导。",
						"只取了 t^2=9，忘记瞬时速度是位移对时间的导数 2t，在 t=3 时为 6。",
						"这是正确选项：s'(t)=2t，代入 t=3 得到 6 米/秒。",
						"把 t=3 时的位移 s(3)=3^2+1=10 当作瞬时速度，混淆了位置与速度。",
					],
					errorPatterns: ["未求导", "漏求导", "", "混淆位置与速度"],
				},
			],
		},
		{
			title: "导数的定义",
			prerequisites: ["平均速度与瞬时速度"],
			questions: [
				{
					prompt: "用导数定义求 f(x)=x^2 在 x=2 处的导数 f'(2)。",
					options: ["2", "4", "8", "0"],
					answer: 1,
					hint: "写出 [f(2+h)-f(2)]/h，展开后约去 h 再令 h 趋近 0。",
					explanation: "f'(2)=lim_{h→0} [(2+h)^2-2^2]/h = lim_{h→0} (4+4h+h^2-4)/h = lim_{h→0} (4+h)=4。",
					errors: [
						"把指数 2 或 x=2 的一半误当成结果；按定义展开差商得到 4+h，取极限应为 4。",
						"这是正确选项：差商化简为 4+h，取 h→0 的极限得到 4。",
						"由 f'(x)=2x 计算时误把 x=2 代成 x=4，得到 8。",
						"只看到 h=0 时分子 f(2+h)-f(2) 为 0，就误以为导数为 0，忽略了先除以 h 再取极限的过程。",
					],
					errorPatterns: ["差商计算错误", "", "代入错误", "忽略极限过程"],
				},
				{
					prompt: "用导数定义求 f(x)=1/x 在 x=1 处的导数 f'(1)。",
					options: ["1", "-1", "0", "不存在"],
					answer: 1,
					hint: "先把 1/(1+h)-1 通分成 -h/(1+h)，再除以 h。",
					explanation: "f'(1)=lim_{h→0} [1/(1+h)-1]/h = lim_{h→0} [(-h)/(1+h)]/h = lim_{h→0} -1/(1+h) = -1。",
					errors: [
						"把 f(1)=1 直接当成导数值，混淆了函数值与导数。",
						"这是正确选项：差商约去 h 后为 -1/(1+h)，取极限得到 -1。",
						"误以为约分后仍含 h，从而取极限得 0；实际约分后为 -1/(1+h)，极限是 -1。",
						"认为 x=1 处不可导；但 f(x)=1/x 在 x=1 的邻域内有定义，且差商极限唯一存在，因此可导。",
					],
					errorPatterns: ["混淆函数值与导数", "", "约分错误", "误判可导性"],
				},
				{
					prompt: "函数 f(x)=|x| 在 x=0 处是否可导？",
					options: [
						"可导，且 f'(0)=1",
						"可导，且 f'(0)=0",
						"可导，且 f'(0)=-1",
						"不可导",
					],
					answer: 3,
					hint: "分别计算 h→0+ 与 h→0- 时的差商 [f(0+h)-f(0)]/h。",
					explanation: "h>0 时差商 [|0+h|-0]/h=h/h=1；h<0 时差商 [|0+h|-0]/h=(-h)/h=-1。左右差商极限不相等，所以 f 在 x=0 处不可导。",
					errors: [
						"只考虑了 x>0 一侧的差商极限为 1，忽略了 x<0 一侧的极限是 -1。",
						"把 f(0)=0 处的连续性误当成可导性；函数在 x=0 连续，但左右差商极限不相等。",
						"只考虑了 x<0 一侧的差商极限为 -1，忽略了 x>0 一侧的极限是 1。",
						"这是正确选项：左极限为 -1、右极限为 1，差商极限不存在，因此不可导。",
					],
					errorPatterns: ["只考虑单侧差商", "连续误当可导", "只考虑单侧差商", ""],
				},
			],
		},
		{
			title: "链式法则",
			prerequisites: ["导数的定义"],
			questions: [
				{
					prompt: "求函数 y=(3x+1)^5 的导数 dy/dx。",
					options: [
						"5(3x+1)^4",
						"15(3x+1)^4",
						"15x(3x+1)^4",
						"3(3x+1)^4",
					],
					answer: 1,
					hint: "把内层 3x+1 看成 u，先对 u^5 求导，再乘以内层的导数 3。",
					explanation: "令 u=3x+1，则 y=u^5。由链式法则 dy/dx=(dy/du)(du/dx)=5u^4×3=15(3x+1)^4。",
					errors: [
						"只对外层 u^5 求导得到 5u^4，忘记乘以内层 3x+1 的导数 3。",
						"这是正确选项：外层导数 5u^4 乘以内层导数 3，得到 15(3x+1)^4。",
						"把内层 3x+1 的导数误写为 3x（应为 3），多乘了 x 因子。",
						"只保留了内层导数 3 而丢掉外层导数 5u^4，漏掉了 5 次幂的求导系数。",
					],
					errorPatterns: ["漏乘内层导数", "", "内层导数写错", "漏掉外层系数"],
				},
				{
					prompt: "求函数 y=sin(x^2) 的导数 dy/dx。",
					options: [
						"2x cos(x^2)",
						"cos(x^2)",
						"2x sin(x^2)",
						"cos(2x)",
					],
					answer: 0,
					hint: "外层是 sin，内层是 x^2；外层导数 cos(u) 要乘内层导数 2x。",
					explanation: "令 u=x^2，则 y=sin u。dy/dx=(dy/du)(du/dx)=cos u×2x=2x cos(x^2)。",
					errors: [
						"这是正确选项：外层导数 cos(x^2) 乘以内层导数 2x，得到 2x cos(x^2)。",
						"只对外层 sin 求导得到 cos(x^2)，忘记乘以内层 x^2 的导数 2x。",
						"把外层函数 sin 的导数误记成 sin 本身，正确的外层导数是 cos(x^2)。",
						"把 sin(x^2) 与 sin(2x) 混淆，既错用了倍角形式，也没有乘内层导数 2x。",
					],
					errorPatterns: ["", "漏乘内层导数", "外层导数记错", "混淆函数形式"],
				},
				{
					prompt: "求函数 y=ln(1+x^2) 的导数 dy/dx。",
					options: [
						"1/(1+x^2)",
						"2x/(1+x^2)",
						"2x/(1+x^2)^2",
						"2x/(1+x)^2",
					],
					answer: 1,
					hint: "先对 ln(1+x^2) 取外层导数 1/(1+x^2)，再乘以 (1+x^2)'=2x。",
					explanation: "令 u=1+x^2，则 y=ln u。dy/dx=(1/u)(du/dx)=1/(1+x^2)×2x=2x/(1+x^2)。",
					errors: [
						"只对外层 ln 求导得到 1/(1+x^2)，忘记乘以内层 1+x^2 的导数 2x。",
						"这是正确选项：外层导数 1/(1+x^2) 乘以内层导数 2x，得到 2x/(1+x^2)。",
						"对 ln u 求导时误把分母也平方，得到 1/(1+x^2)^2 后再乘 2x；ln u 的导数是 1/u，分母不平方。",
						"把内层 1+x^2 误写成 (1+x)^2，漏掉了平方只作用在 x 上这一结构。",
					],
					errorPatterns: ["漏乘内层导数", "", "对数求导分母平方", "内层结构写错"],
				},
			],
		},
		{
			title: "隐函数求导",
			prerequisites: ["导数的定义", "链式法则"],
			questions: [
				{
					prompt: "已知 x^2+y^2=25 确定了隐函数 y=y(x)，求在点 (3,4) 处的导数 dy/dx。",
					options: ["3/4", "-3/4", "-4/3", "4/3"],
					answer: 1,
					hint: "把 y 看作 x 的函数，对 y^2 求导时使用链式法则得到 2y·y'。",
					explanation: "两边对 x 求导：2x+2y·y'=0，得 y'=-x/y。代入 (x,y)=(3,4) 得 y'=-3/4。",
					errors: [
						"漏掉隐函数求导产生的负号；由 2x+2y·y'=0 应解得 y'=-x/y。",
						"这是正确选项：y'=-x/y，代入 (3,4) 得到 -3/4。",
						"把 y'=-x/y 中的 x 与 y 写反，误得 -y/x=-4/3。",
						"既漏掉负号又把 x 与 y 写反，得到 y/x=4/3；正确结果是 -3/4。",
					],
					errorPatterns: ["漏掉负号", "", "颠倒 x 与 y", "漏掉负号并颠倒 x 与 y"],
				},
				{
					prompt: "已知 xy=1 确定了隐函数 y=y(x)，求在点 (2, 1/2) 处的导数 dy/dx。",
					options: ["-1/4", "-4", "1/4", "-1"],
					answer: 0,
					hint: "对 xy 使用乘积法则得到 y+x·y'，再解出 y'。",
					explanation: "两边对 x 求导并用乘积法则：(x)'y+xy'=0，即 y+xy'=0，所以 y'=-y/x。代入 (2, 1/2) 得 y'=-(1/2)/2=-1/4。",
					errors: [
						"这是正确选项：由 y'=-y/x 代入 (2, 1/2) 得到 -1/4。",
						"在 y'=-y/x 中把 x 与 y 写反，误算成 -x/y=-4；乘积法则给出的应是 y'=-y/x。",
						"漏掉了隐函数求导时产生的负号，把 y'=-y/x 写成了 y/x=1/4。",
						"把 y'=-y/x 误算成 -xy，代入 (2, 1/2) 得到 -1。",
					],
					errorPatterns: ["", "颠倒 x 与 y", "漏掉负号", "误用乘积关系"],
				},
				{
					prompt: "已知 x^2+xy+y^2=7 确定了隐函数 y=y(x)，求在点 (1,2) 处的导数 dy/dx。",
					options: ["-5/4", "-4/5", "4/5", "-2/5"],
					answer: 1,
					hint: "对 xy 用乘积法则（y+x·y'），对 y^2 用链式法则（2y·y'），再合并含 y' 的项。",
					explanation: "两边对 x 求导：2x+y+xy'+2y·y'=0，所以 y'=-(2x+y)/(x+2y)。代入 (x,y)=(1,2) 得 y'=-(2+2)/(1+4)=-4/5。",
					errors: [
						"在 y'=-(2x+y)/(x+2y) 中把分子与分母的系数写反，误得 -(x+2y)/(2x+y)=-5/4。",
						"这是正确选项：y'=-(2x+y)/(x+2y)，代入 (1,2) 得到 -4/5。",
						"解出 y' 时漏掉负号，把 -4/5 写成 4/5。",
						"对 xy 求导时漏掉了乘积法则中的 y 项，只用 2x+xy'+2y·y'=0 解得 -2x/(x+2y)=-2/5。",
					],
					errorPatterns: ["颠倒分子分母系数", "", "漏掉负号", "漏掉乘积法则 y 项"],
				},
			],
		},
	],
};
