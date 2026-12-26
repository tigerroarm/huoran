import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { calculusCourse, parseCoursePack, type CoursePack, type PackQuestion } from "../src/core/course-pack.ts";

function question(overrides: Partial<PackQuestion> = {}): PackQuestion {
	return {
		prompt: "求 f(x)=x^2 在 x=1 处的导数。",
		options: ["1", "2"],
		answer: 1,
		explanation: "f'(x)=2x，所以 f'(1)=2。",
		hint: "使用幂函数求导公式。",
		...overrides,
	};
}

function pack(overrides: Partial<CoursePack> = {}): CoursePack {
	return {
		version: 1,
		title: "测试课程",
		goal: "验证解析器。",
		topics: [
			{
				title: "基础",
				questions: [question()],
			},
		],
		...overrides,
	};
}

function clone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function expectChineseError(input: unknown, pattern: RegExp): void {
	assert.throws(
		() => parseCoursePack(input),
		(error: unknown) => {
			assert.ok(error instanceof Error);
			assert.match(error.message, /[\u4e00-\u9fff]/);
			assert.match(error.message, pattern);
			return true;
		},
	);
}

describe("parseCoursePack 接受合法数据", () => {
	it("接受最小课程包并省略未提供的可选字段", () => {
		const parsed = parseCoursePack({
			version: 1,
			title: " 最小课程 ",
			topics: [
				{
					title: " 基础 ",
					questions: [
						{
							prompt: " 1+1=? ",
							options: ["1", "2"],
							answer: 1,
							explanation: " 1+1=2。 ",
						},
					],
				},
			],
		});
		assert.deepEqual(parsed, {
			version: 1,
			title: "最小课程",
			topics: [
				{
					title: "基础",
					questions: [
						{
							prompt: "1+1=?",
							options: ["1", "2"],
							answer: 1,
							explanation: "1+1=2。",
						},
					],
				},
			],
		});
		assert.equal("goal" in parsed, false);
		assert.equal("prerequisites" in parsed.topics[0]!, false);
		assert.equal("hint" in parsed.topics[0]!.questions[0]!, false);
		assert.equal("errors" in parsed.topics[0]!.questions[0]!, false);
		assert.equal("errorPatterns" in parsed.topics[0]!.questions[0]!, false);
		assert.equal("citation" in parsed.topics[0]!.questions[0]!, false);
	});

	it("接受完整字段、前置知识点与正确选项留空的错误归因", () => {
		const parsed = parseCoursePack({
			version: 1,
			title: "完整课程",
			goal: "目标",
			topics: [
				{
					title: "第一节",
					questions: [question({ citation: "自编题" })],
				},
				{
					title: "第二节",
					prerequisites: ["第一节"],
					questions: [
						question({
							prompt: "求 f(x)=x^3 在 x=1 处的导数。",
							options: ["1", "3"],
							answer: 1,
							errors: ["漏掉了指数 3。", ""],
						}),
					],
				},
			],
		});
		assert.equal(parsed.goal, "目标");
		assert.deepEqual(parsed.topics[1]!.prerequisites, ["第一节"]);
		assert.equal(parsed.topics[0]!.questions[0]!.citation, "自编题");
		assert.deepEqual(parsed.topics[1]!.questions[0]!.errors, ["漏掉了指数 3。", ""]);
	});

	it("接受与选项对齐的可选错因标签并归一化空白", () => {
		const parsed = parseCoursePack(pack({
			topics: [{
				title: "基础",
				questions: [question({
					options: ["甲", "乙", "丙"],
					answer: 1,
					errorPatterns: [" 漏乘内层导数 ", " ", "  "],
				})],
			}],
		}));
		assert.deepEqual(parsed.topics[0]!.questions[0]!.errorPatterns, ["漏乘内层导数", "", ""]);
	});

	it("返回全新数据，不保留输入引用", () => {
		const input = pack();
		const parsed = parseCoursePack(input);
		assert.notEqual(parsed, input);
		assert.notEqual(parsed.topics, input.topics);
		assert.notEqual(parsed.topics[0]!.questions, input.topics[0]!.questions);
		assert.notEqual(parsed.topics[0]!.questions[0]!.options, input.topics[0]!.questions[0]!.options);
		parsed.title = "被修改";
		parsed.topics[0]!.questions[0]!.options[0] = "被修改";
		assert.equal(input.title, "测试课程");
		assert.equal(input.topics[0]!.questions[0]!.options[0], "1");
	});

	it("内置导数课程可通过严格解析且保持 JSON 纯数据形态", () => {
		const parsed = parseCoursePack(calculusCourse);
		assert.deepEqual(parsed, calculusCourse);
		assert.deepEqual(parseCoursePack(clone(calculusCourse)), calculusCourse);
	});
});

describe("内置 calculusCourse 的内容约定", () => {
	it("覆盖四个核心知识点，每个至少三道独立变式且题目全局不重复", () => {
		const titles = calculusCourse.topics.map((topic) => topic.title);
		assert.deepEqual(titles, ["平均速度与瞬时速度", "导数的定义", "链式法则", "隐函数求导"]);
		const seen = new Set<string>();
		for (const topic of calculusCourse.topics) {
			assert.ok(topic.questions.length >= 3, `${topic.title} 至少需要 3 道题`);
			for (const item of topic.questions) {
				assert.equal(seen.has(item.prompt), false, `题目重复：${item.prompt}`);
				seen.add(item.prompt);
			}
		}
	});

	it("每道题都配提示、步骤、逐项错误归因且不伪造出处", () => {
		for (const topic of calculusCourse.topics) {
			for (const item of topic.questions) {
				assert.ok(item.hint && item.hint.trim().length > 0);
				assert.ok(item.explanation.trim().length > 0);
				assert.ok(item.errors && item.errors.length === item.options.length);
				assert.ok(item.errors.every((entry) => entry.trim().length > 0));
				assert.ok(item.errorPatterns && item.errorPatterns.length === item.options.length);
				assert.equal(item.errorPatterns[item.answer], "");
				assert.ok(item.errorPatterns.every((entry) => entry.length <= 60 && !/\p{C}/u.test(entry)));
				assert.equal(item.answer >= 0 && item.answer < item.options.length, true);
				assert.equal("citation" in item, false);
				assert.equal(new Set(item.options).size, item.options.length);
			}
		}
	});

	it("内置错因标签跨题一致，并纠正链式法则干扰项文案", () => {
		const chain = calculusCourse.topics.find((topic) => topic.title === "链式法则")!.questions;
		assert.deepEqual(chain.map((item) => item.answer), [1, 0, 1]);
		assert.deepEqual(chain[0]!.options, ["5(3x+1)^4", "15(3x+1)^4", "15x(3x+1)^4", "3(3x+1)^4"]);
		assert.deepEqual(chain[1]!.options, ["2x cos(x^2)", "cos(x^2)", "2x sin(x^2)", "cos(2x)"]);
		assert.deepEqual(chain[2]!.options, ["1/(1+x^2)", "2x/(1+x^2)", "2x/(1+x^2)^2", "2x/(1+x)^2"]);
		assert.equal(chain[0]!.errorPatterns?.[0], "漏乘内层导数");
		assert.equal(chain[1]!.errorPatterns?.[1], "漏乘内层导数");
		assert.equal(chain[2]!.errorPatterns?.[0], "漏乘内层导数");
		assert.match(chain[0]!.errors![2]!, /把内层 3x\+1 的导数误写为 3x/);
		assert.doesNotMatch(chain[0]!.errors![2]!, /内层函数本身/);

		const implicit = calculusCourse.topics.find((topic) => topic.title === "隐函数求导")!.questions;
		assert.equal(implicit[0]!.errorPatterns?.[0], "漏掉负号");
		assert.equal(implicit[1]!.errorPatterns?.[2], "漏掉负号");
		assert.equal(implicit[2]!.errorPatterns?.[2], "漏掉负号");
		assert.equal(implicit[0]!.errorPatterns?.[2], "颠倒 x 与 y");
		assert.equal(implicit[1]!.errorPatterns?.[1], "颠倒 x 与 y");
	});

	it("关键题目的正确选项与独立计算一致", () => {
		const expected = new Map<string, string>([
			["一质点做直线运动，位移 s(t)=t^2+3t（单位：米），t 的单位为秒。求它在 t=2 到 t=4 之间的平均速度。", "9 米/秒"],
			["物体自由下落时位移满足 s(t)=5t^2（单位：米），t 的单位为秒。求 t=1 到 t=3 之间的平均速度。", "20 米/秒"],
			["一质点沿直线运动，位移 s(t)=t^2+1（单位：米），t 的单位为秒。求 t=3 时的瞬时速度。", "6 米/秒"],
			["用导数定义求 f(x)=x^2 在 x=2 处的导数 f'(2)。", "4"],
			["用导数定义求 f(x)=1/x 在 x=1 处的导数 f'(1)。", "-1"],
			["函数 f(x)=|x| 在 x=0 处是否可导？", "不可导"],
			["求函数 y=(3x+1)^5 的导数 dy/dx。", "15(3x+1)^4"],
			["求函数 y=sin(x^2) 的导数 dy/dx。", "2x cos(x^2)"],
			["求函数 y=ln(1+x^2) 的导数 dy/dx。", "2x/(1+x^2)"],
			["已知 x^2+y^2=25 确定了隐函数 y=y(x)，求在点 (3,4) 处的导数 dy/dx。", "-3/4"],
			["已知 xy=1 确定了隐函数 y=y(x)，求在点 (2, 1/2) 处的导数 dy/dx。", "-1/4"],
			["已知 x^2+xy+y^2=7 确定了隐函数 y=y(x)，求在点 (1,2) 处的导数 dy/dx。", "-4/5"],
		]);
		const questions = calculusCourse.topics.flatMap((topic) => topic.questions);
		assert.equal(questions.length, expected.size);
		for (const item of questions) {
			const answerText = expected.get(item.prompt);
			assert.ok(answerText, `缺少期望答案：${item.prompt}`);
			assert.equal(item.options[item.answer], answerText);
		}
	});
});

describe("parseCoursePack 拒绝结构、大小与索引问题", () => {
	it("拒绝根结构、版本与字段白名单问题", () => {
		for (const invalid of [null, undefined, 1, "pack", [], new Date(), new Map()]) {
			expectChineseError(invalid, /必须/);
		}
		expectChineseError({ ...pack(), version: 2 }, /版本/);
		expectChineseError({ ...pack(), version: "1" }, /版本/);
		expectChineseError({ ...pack(), extra: true }, /不支持的字段/);
		expectChineseError({ ...pack(), title: "  " }, /不能为空/);
		expectChineseError({ ...pack(), goal: 1 }, /必须是字符串/);
		expectChineseError({ ...pack(), title: "题".repeat(121) }, /长度/);
		expectChineseError({ ...pack(), title: "a\u0000b" }, /空字符/);
	});

	it("拒绝缺失字段、错误类型与非普通对象", () => {
		const missing = { version: 1, title: "x", topics: [{ title: "a", questions: [{ prompt: "p", options: ["a", "b"], explanation: "e" }] }] };
		expectChineseError(missing, /answer/);
		expectChineseError(pack({ topics: [{ title: "基础", questions: [question({ prompt: 1 as never })] }] }), /字符串/);
		expectChineseError(pack({ topics: [{ title: "基础", questions: [question({ explanation: "" })] }] }), /不能为空/);
		expectChineseError(pack({ topics: [{ title: "基础", prerequisites: "基础" as never, questions: [question()] }] }), /数组/);
		expectChineseError(new (class Pack { version = 1; title = "x"; topics = []; })(), /普通对象/);
	});

	it("拒绝非法答案下标与选项数量", () => {
		for (const answer of [-1, 2, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "1"]) {
			expectChineseError(pack({ topics: [{ title: "基础", questions: [question({ answer: answer as never })] }] }), /answer/);
		}
		for (const options of [[], ["唯一"], ["1", "2", "3", "4", "5", "6", "7", "8", "9"]]) {
			expectChineseError(pack({ topics: [{ title: "基础", questions: [question({ options, answer: 0 })] }] }), /选项数量/);
		}
	});

	it("拒绝重复知识点、重复选项、重复题目与重复前置", () => {
		expectChineseError(
			pack({
				topics: [
					{ title: "基础", questions: [question()] },
					{ title: "基础", questions: [question({ prompt: "另一题" })] },
				],
			}),
			/知识点标题重复/,
		);
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ options: ["2", " 2 "], answer: 0 })] }] }),
			/选项重复/,
		);
		expectChineseError(
			pack({
				topics: [
					{ title: "基础", questions: [question()] },
					{ title: "进阶", prerequisites: ["基础"], questions: [question()] },
				],
			}),
			/题目重复/,
		);
		expectChineseError(
			pack({
				topics: [
					{ title: "基础", questions: [question()] },
					{ title: "进阶", prerequisites: ["基础", " 基础 "], questions: [question({ prompt: "另一题" })] },
				],
			}),
			/前置知识点重复/,
		);
	});

	it("拒绝未知、自引用、顺序错误和循环前置关系", () => {
		expectChineseError(
			pack({
				topics: [
					{ title: "基础", prerequisites: ["不存在"], questions: [question()] },
				],
			}),
			/不存在/,
		);
		expectChineseError(
			pack({
				topics: [
					{ title: "基础", prerequisites: ["基础"], questions: [question()] },
				],
			}),
			/引用自身/,
		);
		expectChineseError(
			pack({
				topics: [
					{ title: "基础", prerequisites: ["进阶"], questions: [question()] },
					{ title: "进阶", questions: [question({ prompt: "另一题" })] },
				],
			}),
			/之前/,
		);
		expectChineseError(
			pack({
				topics: [
					{ title: "甲", prerequisites: ["乙"], questions: [question()] },
					{ title: "乙", prerequisites: ["甲"], questions: [question({ prompt: "另一题" })] },
				],
			}),
			/循环依赖/,
		);
	});

	it("拒绝错误归因数量、类型与空归因", () => {
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ errors: ["只有一项"] })] }] }),
			/数量必须与选项数量一致/,
		);
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ errors: [1 as never, "错误"] })] }] }),
			/必须是字符串/,
		);
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ errors: ["", "错误"] })] }] }),
			/错误选项必须给出具体误区/,
		);
	});

	it("拒绝错因标签数量、类型、正确项非空、超长、控制符与非中文", () => {
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ errorPatterns: ["只有一项"] })] }] }),
			/数量必须与选项数量一致/,
		);
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ errorPatterns: [1 as never, ""] })] }] }),
			/必须是字符串/,
		);
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ errorPatterns: ["", "正确项不能有"] })] }] }),
			/正确选项/,
		);
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ errorPatterns: ["错".repeat(61), ""] })] }] }),
			/长度/,
		);
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ errorPatterns: ["漏乘\n内层", ""] })] }] }),
			/控制字符/,
		);
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ errorPatterns: ["\u200b错误", ""] })] }] }),
			/控制字符/,
		);
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ errorPatterns: ["missing inner", ""] })] }] }),
			/中文/,
		);
	});

	it("允许分享只有大纲的课程，拒绝没有知识点、缺失题组、超量与超长文本", () => {
		expectChineseError(pack({ topics: [] }), /知识点数量/);
		const outline = pack({ topics: [{ title: "基础", questions: [] }] });
		assert.deepEqual(parseCoursePack(outline), outline);
		expectChineseError({ version: 1, title: "课程", topics: [{ title: "基础" }] }, /questions/);
		const manyTopics = Array.from({ length: 201 }, (_, index) => ({
			title: `知识点${index}`,
			questions: [question({ prompt: `题目${index}` })],
		}));
		expectChineseError(pack({ topics: manyTopics }), /知识点数量/);
		assert.equal(parseCoursePack(pack({ topics: manyTopics.slice(0, 200) })).topics.length, 200);
		const manyQuestions = Array.from({ length: 201 }, (_, index) =>
			question({ prompt: `题目${index}` }),
		);
		expectChineseError(pack({ topics: [{ title: "基础", questions: manyQuestions }] }), /题目数量/);
		const tooManyPrerequisites = Array.from({ length: 21 }, (_, index) => `知识点${index}`);
		expectChineseError(
			pack({
				topics: [
					{ title: "基础", questions: [question()] },
					{
						title: "进阶",
						prerequisites: tooManyPrerequisites,
						questions: [question({ prompt: "另一题" })],
					},
				],
			}),
			/前置知识点不能超过/,
		);
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ prompt: "题".repeat(4001) })] }] }),
			/长度/,
		);
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ options: ["1", "选".repeat(501)], answer: 0 })] }] }),
			/长度/,
		);
	});
});

describe("parseCoursePack 只接受纯数据", () => {
	it("拒绝访问器且不会触发 getter 代码", () => {
		let invoked = false;
		const hostile = pack();
		Object.defineProperty(hostile, "title", {
			enumerable: true,
			get() {
				invoked = true;
				return "恶意";
			},
		});
		expectChineseError(hostile, /普通数据属性/);
		assert.equal(invoked, false);
	});

	it("拒绝稀疏数组、额外数组属性与原型污染字段", () => {
		const sparse = new Array(2);
		sparse[0] = "1";
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ options: sparse as never })] }] }),
			/空位/,
		);
		const extra = ["1", "2"] as string[] & { extra?: string };
		extra.extra = "x";
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ options: extra })] }] }),
			/额外属性/,
		);
		const polluted = JSON.parse(
			'{"version":1,"title":"x","topics":[],"__proto__":{"polluted":true}}',
		) as unknown;
		expectChineseError(polluted, /不支持的字段/);
		assert.equal(({} as Record<string, unknown>).polluted, undefined);
	});

	it("拒绝函数、Symbol 字段、BigInt、NaN 与非有限数", () => {
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ hint: (() => "x") as never })] }] }),
			/字符串/,
		);
		const withSymbol = pack() as CoursePack & Record<symbol, unknown>;
		withSymbol[Symbol("x")] = 1;
		expectChineseError(withSymbol, /Symbol/);
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ answer: 1n as never })] }] }),
			/answer/,
		);
		expectChineseError(
			pack({ topics: [{ title: "基础", questions: [question({ answer: Number.NaN })] }] }),
			/answer/,
		);
	});
});
