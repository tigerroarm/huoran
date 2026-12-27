import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseCoursePack, type CoursePack, type PackQuestion } from "../src/core/course-pack.ts";
import { binarySearchCourse, ohmsLawCourse } from "../src/core/lab-courses.ts";

const COURSES = [ohmsLawCourse, binarySearchCourse] as const;

function clone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function questionAt(course: CoursePack, topicIndex: number, questionIndex: number): PackQuestion {
	const topic = course.topics[topicIndex];
	assert.ok(topic, `缺少第 ${topicIndex} 个知识点`);
	const question = topic.questions[questionIndex];
	assert.ok(question, `缺少第 ${questionIndex} 道题`);
	return question;
}

function optionAt(question: PackQuestion, index: number): string {
	const option = question.options[index];
	assert.ok(option !== undefined, `缺少第 ${index} 个选项`);
	return option;
}

function correctOption(question: PackQuestion): string {
	return optionAt(question, question.answer);
}

function numbersIn(text: string): number[] {
	return (text.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
}

function closeEnough(actual: number, expected: number): boolean {
	return Math.abs(actual - expected) <= Math.max(0.006, Math.abs(expected) * 0.01);
}

function assertNumbersClose(actual: number[], expected: number[], label: string): void {
	assert.equal(actual.length, expected.length, `${label}：数值个数不一致（${actual.join(",")} vs ${expected.join(",")}）`);
	expected.forEach((value, index) => {
		const got = actual[index];
		assert.ok(got !== undefined);
		assert.ok(
			closeEnough(got, value),
			`${label}：第 ${index} 个数值 ${got} 与独立计算结果 ${value} 不一致`,
		);
	});
}

function matchingOptionIndices(question: PackQuestion, expected: number[]): number[] {
	const matches: number[] = [];
	question.options.forEach((option, index) => {
		const values = numbersIn(option);
		if (values.length !== expected.length) return;
		const same = expected.every((value, valueIndex) => {
			const got = values[valueIndex];
			return got !== undefined && closeEnough(got, value);
		});
		if (same) matches.push(index);
	});
	return matches;
}

describe("lab-courses 课程包契约与题目唯一性", () => {
	it("两门课程均为合法 CoursePack，且解析后与纯 JSON 数据一致", () => {
		for (const course of COURSES) {
			assert.deepEqual(parseCoursePack(course), course);
			assert.deepEqual(parseCoursePack(clone(course)), course);
		}
	});

	it("标题、知识点与题量精确，所有题干全局唯一且每题选项唯一", () => {
		assert.equal(ohmsLawCourse.title, "欧姆定律");
		assert.equal(binarySearchCourse.title, "二分查找");
		const allQuestions: PackQuestion[] = [];
		for (const course of COURSES) {
			assert.equal(course.version, 1);
			assert.equal(course.topics.length, 4);
			for (const topic of course.topics) {
				assert.equal(topic.questions.length, 3);
				allQuestions.push(...topic.questions);
			}
		}
		assert.equal(allQuestions.length, 24);

		const seenPrompts = new Set<string>();
		for (const question of allQuestions) {
			assert.equal(seenPrompts.has(question.prompt), false, `题干重复：${question.prompt}`);
			seenPrompts.add(question.prompt);
			assert.equal(question.options.length, 4);
			assert.equal(new Set(question.options).size, 4);
			assert.ok(question.answer >= 0 && question.answer < 4);
			assert.ok(question.hint && question.hint.trim().length > 0);
			assert.ok(question.explanation.trim().length > 0);
			assert.equal("citation" in question, false);

			const errors = question.errors;
			assert.ok(errors && errors.length === 4);
			assert.equal(errors[question.answer], "");
			errors.forEach((entry, index) => {
				if (index === question.answer) return;
				assert.ok(entry.startsWith("这个选项"), `错误反馈应以“这个选项”开头：${question.prompt}`);
				assert.ok(entry.length > 0);
			});

			const patterns = question.errorPatterns;
			assert.ok(patterns && patterns.length === 4);
			assert.equal(patterns[question.answer], "");
			patterns.forEach((pattern, index) => {
				if (index === question.answer) return;
				assert.ok(pattern.length > 0, `错项缺少 errorPattern：${question.prompt}`);
				assert.ok(pattern.length <= 60);
				assert.match(pattern, /\p{Script=Han}/u);
				assert.doesNotMatch(pattern, /\p{C}/u);
			});
		}
	});

	it("前置知识点只引用更早的知识点且无循环", () => {
		for (const course of COURSES) {
			const earlier = new Set<string>();
			for (const topic of course.topics) {
				for (const prerequisite of topic.prerequisites ?? []) {
					assert.equal(earlier.has(prerequisite), true, `前置知识点必须位于当前知识点之前：${prerequisite}`);
				}
				earlier.add(topic.title);
			}
		}
	});
});

describe("欧姆定律用独立物理计算校验正确项与错误项", () => {
	it("单位与读数：分度值决定读数，换算与小数点位置可独立复算", () => {
		const q1 = questionAt(ohmsLawCourse, 0, 0);
		const expected1 = 2 + 4 * 0.1;
		assert.deepEqual(matchingOptionIndices(q1, [expected1]), [q1.answer]);
		assertNumbersClose(numbersIn(optionAt(q1, 0)), [2], "T1Q1 漏读小格");
		assertNumbersClose(numbersIn(optionAt(q1, 2)), [2 + 4 * 0.01], "T1Q1 分度值误作 0.01 V");
		assertNumbersClose(numbersIn(optionAt(q1, 3)), [expected1 * 10], "T1Q1 放大 10 倍");

		const q2 = questionAt(ohmsLawCourse, 0, 1);
		const voltageV = (1.5 * 10 ** 3) / 1000;
		const currentA = 200 / 1000;
		assert.deepEqual(matchingOptionIndices(q2, [voltageV, currentA]), [q2.answer]);
		assertNumbersClose(numbersIn(optionAt(q2, 0)), [voltageV, 200 / 100], "T1Q2 电流少除 1000");
		assertNumbersClose(numbersIn(optionAt(q2, 1)), [(1.5 * 10 ** 3) / 100, currentA], "T1Q2 电压多放大 10 倍");
		assertNumbersClose(numbersIn(optionAt(q2, 3)), [voltageV / 10, currentA / 10], "T1Q2 多项多除 10");

		const q3 = questionAt(ohmsLawCourse, 0, 2);
		const perSmallDivision = 0.2 / 10;
		const expected3 = 0.4 + 2 * perSmallDivision;
		assert.deepEqual(matchingOptionIndices(q3, [expected3]), [q3.answer]);
		assertNumbersClose(numbersIn(optionAt(q3, 0)), [0.2 + 2 * perSmallDivision], "T1Q3 起始刻度读错");
		assertNumbersClose(numbersIn(optionAt(q3, 1)), [0.4 + 2 * 0.01], "T1Q3 分度值误作 0.01 A");
		assertNumbersClose(numbersIn(optionAt(q3, 3)), [expected3 * 10], "T1Q3 放大 10 倍");
	});

	it("控制变量：数据比值、换电阻后的控制目标与比例关系可独立复算", () => {
		const q1 = questionAt(ohmsLawCourse, 1, 0);
		const parsed = q1.options.map((option) => {
			const match = option.match(/U = ([\d.]+(?:、[\d.]+)*) V 时，I = ([\d.]+(?:、[\d.]+)*) A/);
			assert.ok(match, `无法解析 U/I 数据：${option}`);
			const u = match[1]!.split("、").map(Number);
			const i = match[2]!.split("、").map(Number);
			const ratios = i.map((current, index) => {
				const voltage = u[index];
				assert.ok(voltage !== undefined && voltage > 0);
				return current / voltage;
			});
			return {
				sameTemperature: option.includes("温度相同") && !option.includes("温度不同"),
				ratios,
			};
		});
		const valid = parsed
			.map((entry, index) => ({ entry, index }))
			.filter(({ entry }) => {
				const firstRatio = entry.ratios[0];
				return entry.sameTemperature
					&& firstRatio !== undefined
					&& entry.ratios.every((ratio) => closeEnough(ratio, firstRatio));
			})
			.map(({ index }) => index);
		assert.deepEqual(valid, [q1.answer]);
		assertNumbersClose(parsed[0]!.ratios, [0.1, 0.1, 0.1], "T2Q1 正确数据比值");
		assert.equal(parsed[1]!.ratios.every((ratio) => closeEnough(ratio, parsed[1]!.ratios[0]!)), false);
		assert.equal(parsed[2]!.sameTemperature, false);
		assert.equal(parsed[3]!.ratios.every((ratio) => closeEnough(ratio, parsed[3]!.ratios[0]!)), false);

		const q2 = questionAt(ohmsLawCourse, 1, 1);
		const targetVoltage = 4;
		const newResistance = 10;
		const oldResistance = 5;
		const observedVoltage = 6;
		const expectedCurrent = targetVoltage / newResistance;
		const oldCurrent = targetVoltage / oldResistance;
		assert.deepEqual(matchingOptionIndices(q2, [targetVoltage, expectedCurrent]), [q2.answer]);
		assertNumbersClose(numbersIn(optionAt(q2, 0)), [observedVoltage / newResistance], "T2Q2 未恢复控制电压");
		assertNumbersClose(numbersIn(optionAt(q2, 2)), [oldCurrent, oldCurrent], "T2Q2 误把电流当控制量");
		assert.ok(oldCurrent * newResistance !== targetVoltage);
		assertNumbersClose(numbersIn(optionAt(q2, 3)), [observedVoltage, observedVoltage / newResistance], "T2Q2 沿用观察电压");

		const q3 = questionAt(ohmsLawCourse, 1, 2);
		const u1 = 1.5;
		const i1 = 0.15;
		const ratio = 4.5 / u1;
		const expectedI2 = i1 * ratio;
		assert.deepEqual(matchingOptionIndices(q3, [expectedI2]), [q3.answer]);
		assertNumbersClose(numbersIn(optionAt(q3, 0)), [i1 / ratio], "T2Q3 误用反比");
		assertNumbersClose(numbersIn(optionAt(q3, 1)), [i1], "T2Q3 误认为电流不变");
		assertNumbersClose(numbersIn(optionAt(q3, 2)), [i1 * 2], "T2Q3 比例倍数判断错误");
	});

	it("公式变形、量程与零电压 0/0 边界均按物理关系独立校验", () => {
		const q1 = questionAt(ohmsLawCourse, 2, 0);
		const resistance = 6 / 0.25;
		assert.deepEqual(matchingOptionIndices(q1, [resistance]), [q1.answer]);
		assertNumbersClose(numbersIn(optionAt(q1, 0)), [6 * 0.25], "T3Q1 错用 U×I");
		assertNumbersClose(numbersIn(optionAt(q1, 1)), [0.25 / 6], "T3Q1 颠倒电压与电流");
		assertNumbersClose(numbersIn(optionAt(q1, 3)), [resistance / 10], "T3Q1 小数点错位");

		const q2 = questionAt(ohmsLawCourse, 2, 1);
		const normalCurrent = 12 / 8;
		const ranges = [0.6, 3] as const;
		const selectedRange = ranges.find((range) => normalCurrent <= range);
		assert.equal(selectedRange, 3);
		const choices = q2.options.map((option) => {
			const match = option.match(/([\d.]+) A，选 0～([\d.]+) A 量程/);
			assert.ok(match, `无法解析电流与量程：${option}`);
			return { current: Number(match[1]), range: Number(match[2]) };
		});
		const validChoices = choices
			.map((choice, index) => ({ choice, index }))
			.filter(({ choice }) => closeEnough(choice.current, normalCurrent) && choice.range === selectedRange)
			.map(({ index }) => index);
		assert.deepEqual(validChoices, [q2.answer]);
		assert.ok(closeEnough(choices[0]!.current, 8 / 12));
		assert.equal(choices[2]!.current > choices[2]!.range, true);
		assert.ok(closeEnough(choices[3]!.current, 12 * 8));

		const q3 = questionAt(ohmsLawCourse, 2, 2);
		const measuredResistance = 5 / 0.25;
		assert.equal(measuredResistance, 20);
		assert.equal(Number.isNaN(0 / 0), true);
		const leadingOhm = (option: string): number => {
			const match = option.match(/^([\d.]+)\s*Ω/);
			assert.ok(match, `无法解析电阻：${option}`);
			return Number(match[1]);
		};
		assert.equal(leadingOhm(correctOption(q3)), measuredResistance);
		assert.equal(leadingOhm(optionAt(q3, 0)), measuredResistance);
		assert.ok(correctOption(q3).includes("0/0"));
		assert.equal(correctOption(q3).includes("0/0 = 0"), false);
		assert.ok(optionAt(q3, 1).includes("0/0 = 0"));
		assertNumbersClose([leadingOhm(optionAt(q3, 2))], [0.25 / 5], "T3Q3 颠倒电压与电流");
		assert.equal(leadingOhm(optionAt(q3, 3)), 0);
		assert.notEqual(leadingOhm(optionAt(q3, 3)), measuredResistance);
	});

	it("I–U 斜率、非欧姆变化与适用范围可用两组读数独立验证", () => {
		const q1 = questionAt(ohmsLawCourse, 3, 0);
		const slope = 0.4 / 8;
		const resistance = 8 / 0.4;
		assert.deepEqual(matchingOptionIndices(q1, [slope, resistance]), [q1.answer]);
		assert.match(correctOption(q1), /A\/V/);
		assertNumbersClose(numbersIn(optionAt(q1, 0)), [1 / slope, resistance], "T4Q1 斜率纵横轴颠倒");
		assertNumbersClose(numbersIn(optionAt(q1, 2)), [slope, slope], "T4Q1 混淆斜率与电阻");
		assertNumbersClose(numbersIn(optionAt(q1, 3)), [1 / slope, slope], "T4Q1 斜率与电阻均颠倒");
		assert.equal(closeEnough(1 / slope, resistance), true);

		const q2 = questionAt(ohmsLawCourse, 3, 1);
		const rLow = 2 / 0.2;
		const rHigh = 4 / 0.3;
		assert.ok(rHigh > rLow);
		assert.deepEqual(matchingOptionIndices(q2, [rLow, rHigh]), [q2.answer]);
		assert.match(optionAt(q2, 3), /减小/);
		assert.equal(closeEnough(rHigh, rLow), false);
		assert.equal(numbersIn(optionAt(q2, 1)).some((value) => closeEnough(value, 0.3 / 4)), true);
		assert.equal(numbersIn(optionAt(q2, 0)).includes(Number(rHigh.toFixed(1))), false);

		const q3 = questionAt(ohmsLawCourse, 3, 2);
		const k = 0.025;
		const rOhmic = 1 / k;
		const rLamp1 = 3 / 0.25;
		const rLamp2 = 6 / 0.3;
		assert.ok(q3.prompt.includes("3.0 V 时 I = 0.25 A") && q3.prompt.includes("6.0 V 时 I = 0.30 A"));
		assert.notEqual(rLamp1, rLow);
		assert.notEqual(rLamp2, rHigh);
		assert.equal(rOhmic, 40);
		assert.equal(closeEnough(rLamp1, rLamp2), false);
		assert.deepEqual(matchingOptionIndices(q3, [rOhmic, rLamp1, rLamp2]), [q3.answer]);
		assert.ok(numbersIn(optionAt(q3, 0)).includes(k));
		assert.ok(numbersIn(optionAt(q3, 1)).some((value) => closeEnough(value, 0.3 / 6)));
		assert.ok(numbersIn(optionAt(q3, 3)).includes(k));
		assert.equal(closeEnough(0.3 / 6, rLamp2), false);
	});
});

type SearchStep = {
	low: number;
	high: number;
	mid: number;
	value: number | undefined;
	matched: boolean;
	nextLow: number;
	nextHigh: number;
};

type SearchResult = {
	index: number;
	mids: number[];
	steps: SearchStep[];
	initial: { low: number; high: number };
};

/** 真实闭区间二分查找，向下取整取中点；用于独立核对课程题目的区间、mid 与返回结果。 */
function referenceSearch(
	arr: readonly number[],
	target: number,
	startLow = 0,
	startHigh = arr.length - 1,
): SearchResult {
	let low = startLow;
	let high = startHigh;
	const initial = { low, high };
	const mids: number[] = [];
	const steps: SearchStep[] = [];
	while (low <= high) {
		const mid = Math.floor((low + high) / 2);
		const value = arr[mid];
		mids.push(mid);
		if (value !== undefined && value === target) {
			steps.push({ low, high, mid, value, matched: true, nextLow: low, nextHigh: high });
			return { index: mid, mids, steps, initial };
		}
		if (value !== undefined && value < target) {
			const nextLow = mid + 1;
			steps.push({ low, high, mid, value, matched: false, nextLow, nextHigh: high });
			low = nextLow;
		} else {
			const nextHigh = mid - 1;
			steps.push({ low, high, mid, value, matched: false, nextLow: low, nextHigh });
			high = nextHigh;
		}
	}
	return { index: -1, mids, steps, initial };
}

function parseLowHigh(option: string): readonly [number, number] {
	const match = option.match(/low = (\d+)，high = (\d+)/);
	assert.ok(match, `无法解析区间：${option}`);
	return [Number(match[1]), Number(match[2])];
}

function worstComparisonsOverTargets(n: number): number {
	const arr = Array.from({ length: n }, (_, index) => index * 2);
	let worst = 0;
	for (let target = -1; target <= 2 * n; target += 1) {
		const result = referenceSearch(arr, target);
		worst = Math.max(worst, result.mids.length);
	}
	return worst;
}

function traceBuggyHighMid(arr: readonly number[], target: number, limit = 20): {
	terminated: boolean;
	states: Array<[number, number, number]>;
} {
	let low = 0;
	let high = arr.length - 1;
	const states: Array<[number, number, number]> = [];
	for (let step = 0; step < limit; step += 1) {
		if (low > high) return { terminated: true, states };
		const mid = Math.floor((low + high) / 2);
		states.push([low, high, mid]);
		const value = arr[mid];
		if (value === target) return { terminated: true, states };
		if (value !== undefined && value < target) low = mid + 1;
		else high = mid;
	}
	return { terminated: false, states };
}

function parseMidTrace(option: string): { mids: number[]; index: number } {
	const seqMatch = option.match(/mid 依次为 ([^，]+)/);
	const retMatch = option.match(/最后返回\s*(-?\d+)/);
	assert.ok(seqMatch && retMatch, `无法解析 mid 序列与返回值：${option}`);
	const mids = seqMatch[1]!.split("→").map((part) => Number(part.trim()));
	return { mids, index: Number(retMatch[1]) };
}

describe("二分查找用真实算法校验正确项与错误项", () => {
	it("初始区间、偶数长度中点与有序前提与真实运行一致", () => {
		const q1 = questionAt(binarySearchCourse, 0, 0);
		const length = 6;
		const expectedInitial = [0, length - 1] as const;
		const initialChoices = q1.options.map(parseLowHigh);
		const matchingInitial = initialChoices
			.map((choice, index) => ({ choice, index }))
			.filter(({ choice }) => choice[0] === expectedInitial[0] && choice[1] === expectedInitial[1])
			.map(({ index }) => index);
		assert.deepEqual(matchingInitial, [q1.answer]);

		const q2 = questionAt(binarySearchCourse, 0, 1);
		const arr = [2, 5, 8, 12, 17, 21, 29, 34];
		const firstStep = referenceSearch(arr, 1).steps[0];
		assert.ok(firstStep);
		const expectedMid = firstStep.mid;
		const expectedValue = arr[expectedMid];
		assert.equal(expectedMid, 3);
		assert.equal(expectedValue, 12);
		const matchingMidOptions = q2.options
			.map((option, index) => {
				const match = option.match(/^mid = (\d+)，arr\[(\d+)\] = (\d+)/);
				if (!match) return { index, matches: false };
				return {
					index,
					matches: Number(match[1]) === expectedMid
						&& Number(match[2]) === expectedMid
						&& Number(match[3]) === expectedValue,
				};
			})
			.filter(({ matches }) => matches)
			.map(({ index }) => index);
		assert.deepEqual(matchingMidOptions, [q2.answer]);
		assert.ok(numbersIn(optionAt(q2, 0)).includes(Math.ceil((0 + 7) / 2)));
		assert.ok(numbersIn(optionAt(q2, 3)).includes(arr[2]!));

		const q3 = questionAt(binarySearchCourse, 0, 2);
		const sorted = [1, 3, 5, 7, 9, 11];
		for (const target of [-1, 0, 1, 3, 6, 11, 12]) {
			assert.equal(referenceSearch(sorted, target).index, sorted.indexOf(target));
		}
		const unsorted = [1, 3, 2];
		assert.equal(unsorted.indexOf(2), 2);
		assert.equal(referenceSearch(unsorted, 2).index, -1);
		assert.equal(q3.answer, 1);
		assert.match(correctOption(q3), /升序/);
	});

	it("区间收缩方向与排除 mid 的结果由真实步骤复算", () => {
		const q1 = questionAt(binarySearchCourse, 1, 0);
		const arr1 = [3, 8, 12, 19, 27, 35, 44, 58, 67];
		const step1 = referenceSearch(arr1, 44).steps[0];
		assert.ok(step1);
		assert.equal(step1.value, 27);
		const expected1 = [step1.nextLow, step1.nextHigh] as const;
		assert.deepEqual(expected1, [5, 8]);
		const matching1 = q1.options
			.map(parseLowHigh)
			.map((choice, index) => ({ choice, index }))
			.filter(({ choice }) => choice[0] === expected1[0] && choice[1] === expected1[1])
			.map(({ index }) => index);
		assert.deepEqual(matching1, [q1.answer]);
		assert.deepEqual(parseLowHigh(optionAt(q1, 0)), [step1.mid, step1.high]);
		assert.deepEqual(parseLowHigh(optionAt(q1, 2)), [step1.low, step1.mid - 1]);
		assert.deepEqual(parseLowHigh(optionAt(q1, 3)), [step1.mid + 1, step1.high - 1]);

		const q2 = questionAt(binarySearchCourse, 1, 1);
		const arr2 = [7, 14, 21, 28, 35, 42, 49, 56];
		const step2 = referenceSearch(arr2, 21).steps[0];
		assert.ok(step2);
		assert.equal(step2.value, 28);
		const expected2 = [step2.nextLow, step2.nextHigh] as const;
		assert.deepEqual(expected2, [0, 2]);
		const matching2 = q2.options
			.map(parseLowHigh)
			.map((choice, index) => ({ choice, index }))
			.filter(({ choice }) => choice[0] === expected2[0] && choice[1] === expected2[1])
			.map(({ index }) => index);
		assert.deepEqual(matching2, [q2.answer]);
		assert.deepEqual(parseLowHigh(optionAt(q2, 0)), [step2.low, step2.mid]);
		assert.deepEqual(parseLowHigh(optionAt(q2, 1)), [step2.mid + 1, step2.high]);
		assert.deepEqual(parseLowHigh(optionAt(q2, 3)), [step2.low + 1, step2.mid - 1]);

		const q3 = questionAt(binarySearchCourse, 1, 2);
		const arr = [1, 3, 5, 7, 9];
		let low = 0;
		let high = arr.length - 1;
		const states: Array<[number, number, number]> = [];
		for (let step = 0; step < 12; step += 1) {
			const mid = Math.floor((low + high) / 2);
			states.push([low, high, mid]);
			if (arr[mid] === 9) break;
			low = mid;
		}
		const first = states[0];
		const later = states[1];
		const stalled = states[2];
		const repeated = states[states.length - 1];
		assert.ok(first && later && stalled && repeated);
		assert.deepEqual(first, [0, 4, 2]);
		assert.deepEqual(later, [2, 4, 3]);
		assert.deepEqual(stalled, [3, 4, 3]);
		assert.deepEqual(repeated, stalled);
		assert.equal(states.filter((state) => state[0] === stalled[0] && state[1] === stalled[1] && state[2] === stalled[2]).length >= 2, true);
		assert.equal(q3.answer, 2);
	});

	it("边界命中、空数组与 high = mid 死循环与真实轨迹一致", () => {
		const q1 = questionAt(binarySearchCourse, 2, 0);
		const arr1 = [5, 11, 19, 24, 33];
		const result1 = referenceSearch(arr1, 19, 2, 2);
		assert.equal(result1.index, 2);
		assert.deepEqual(result1.mids, [2]);
		const parsedReturns = q1.options.map((option) => {
			const match = option.match(/返回(?:下标\s*)?\s*(-?\d+)/);
			assert.ok(match, `无法解析返回值：${option}`);
			return Number(match[1]);
		});
		const matchingReturnIndices = parsedReturns
			.map((value, index) => ({ value, index }))
			.filter(({ value }) => value === result1.index)
			.map(({ index }) => index);
		assert.deepEqual(matchingReturnIndices, [q1.answer]);

		const q2 = questionAt(binarySearchCourse, 2, 1);
		const empty: number[] = [];
		const emptyResult = referenceSearch(empty, 7);
		assert.deepEqual(emptyResult.initial, { low: 0, high: empty.length - 1 });
		assert.equal(emptyResult.mids.length, 0);
		assert.equal(emptyResult.index, -1);
		assert.equal(empty.length === 0 && empty[0] === undefined, true);
		const correctEmptyNumbers = numbersIn(correctOption(q2));
		assert.ok(correctEmptyNumbers.includes(emptyResult.initial.high));
		assert.ok(correctEmptyNumbers.includes(emptyResult.index));
		assert.equal(q2.answer, 2);
		assert.equal(0 <= empty.length - 1, false);
		assert.equal(numbersIn(optionAt(q2, 1)).includes(emptyResult.index), false);

		const q3 = questionAt(binarySearchCourse, 2, 2);
		const arr3 = [1, 4, 7, 10, 13];
		const correctResult3 = referenceSearch(arr3, 9);
		assert.deepEqual(correctResult3.mids, [2, 3]);
		assert.equal(correctResult3.index, -1);
		const buggy = traceBuggyHighMid(arr3, 9);
		assert.equal(buggy.terminated, false);
		const firstState = buggy.states[0];
		const secondState = buggy.states[1];
		const tailState = buggy.states[buggy.states.length - 1];
		assert.deepEqual(firstState, [0, 4, 2]);
		assert.deepEqual(secondState, [3, 4, 3]);
		assert.deepEqual(tailState, [3, 3, 3]);
		assert.equal(arr3[3], 10);
		assert.equal(buggy.states.slice(2).every((state) => state[0] === 3 && state[1] === 3 && state[2] === 3), true);
		assert.equal(q3.answer, 1);
		assert.ok(numbersIn(correctOption(q3)).includes(10));
		assert.equal(buggy.states.some((state) => state[0] === 0 && state[1] === 2), false);
		assert.equal(buggy.states[2]?.[0] === buggy.states[2]?.[1], true);
	});

	it("复杂度、偶数长度不命中轨迹与最坏比较次数由算法模拟验证", () => {
		const q1 = questionAt(binarySearchCourse, 3, 0);
		for (const n of [1, 2, 3, 7, 15, 31, 63]) {
			const worst = worstComparisonsOverTargets(n);
			assert.ok(worst <= Math.ceil(Math.log2(n + 1)));
			assert.ok(worst < n + 1);
		}
		assert.equal(worstComparisonsOverTargets(63), 6);
		const complexity = q1.options.map((option) => ({
			timeLog: option.includes("O(log n)"),
			timeLinear: option.includes("O(n)") && !option.includes("O(n log n)"),
			timeNLog: option.includes("O(n log n)"),
			spaceConst: option.includes("O(1)"),
			spaceLinear: option.includes("O(n)") && !option.includes("O(1)"),
		}));
		const matchingComplexity = complexity
			.map((entry, index) => ({ entry, index }))
			.filter(({ entry }) => entry.timeLog && entry.spaceConst)
			.map(({ index }) => index);
		assert.deepEqual(matchingComplexity, [q1.answer]);

		const q2 = questionAt(binarySearchCourse, 3, 1);
		const arr = [2, 6, 10, 14, 18, 22, 26, 30];
		const result = referenceSearch(arr, 15);
		assert.deepEqual(result.mids, [3, 5, 4]);
		assert.equal(result.index, -1);
		const parsedTraces = q2.options.map(parseMidTrace);
		const matchingTraces = parsedTraces
			.map((trace, index) => ({ trace, index }))
			.filter(({ trace }) =>
				trace.mids.length === result.mids.length
				&& trace.mids.every((mid, midIndex) => mid === result.mids[midIndex])
				&& trace.index === result.index)
			.map(({ index }) => index);
		assert.deepEqual(matchingTraces, [q2.answer]);
		assert.equal(parsedTraces[q2.answer]!.mids.join(","), result.mids.join(","));

		let ceilLow = 0;
		let ceilHigh = arr.length - 1;
		const ceilMids: number[] = [];
		while (ceilLow <= ceilHigh) {
			const mid = Math.ceil((ceilLow + ceilHigh) / 2);
			ceilMids.push(mid);
			const value = arr[mid];
			if (value === 15) break;
			if (value !== undefined && value < 15) ceilLow = mid + 1;
			else ceilHigh = mid - 1;
		}
		assert.deepEqual(ceilMids, [4, 2, 3]);
		assert.deepEqual(parsedTraces[2]!.mids, ceilMids);
		assert.equal(parsedTraces[0]!.index, 4);

		const q3 = questionAt(binarySearchCourse, 3, 2);
		const n = 1000;
		const worst = worstComparisonsOverTargets(n);
		assert.equal(worst, Math.ceil(Math.log2(n + 1)));
		assert.equal(worst, 10);
		const optionCounts = q3.options.map((option) => {
			const numbers = numbersIn(option);
			assert.equal(numbers.length, 1);
			return numbers[0]!;
		});
		const matchingCounts = optionCounts
			.map((count, index) => ({ count, index }))
			.filter(({ count }) => count === worst)
			.map(({ index }) => index);
		assert.deepEqual(matchingCounts, [q3.answer]);
		assert.equal(optionCounts[0], Math.floor(Math.log2(n)));
		assert.equal(optionCounts[2], worst + 1);
		assert.equal(optionCounts[3], n);
	});
});
