import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
	CALCULATE_MAX_EXPRESSION_LENGTH,
	CalculationError,
	calculateExpression,
} from "../../core/calculate.ts";
import { invalidInputResult } from "../tool-execute.ts";

export const CALCULATE_TOOL = "calculate";

const calculateInputSchema = Type.Object({
	expression: Type.String({
		minLength: 1,
		maxLength: CALCULATE_MAX_EXPRESSION_LENGTH,
		description:
			"纯数值数学表达式，例如 (1.5+2.5)*3、sqrt(2)、sin(pi/2)。只支持数字、括号、+ - * / ^、常量 pi/e 与白名单函数；不支持变量、方程或单位。",
	}),
});

export const calculateTool: AgentTool<typeof calculateInputSchema> = {
	name: CALCULATE_TOOL,
	label: CALCULATE_TOOL,
	description:
		"本地确定性数学验算：只解析受限数值表达式（四则、括号、乘方 ^/**、开方 sqrt、小数、负号、常量 pi/e，以及 sin/cos/tan/asin/acos/atan/atan2、sqrt/cbrt、abs、exp、ln/log/log10/log2/lg、floor/ceil/round、min/max/pow），不执行代码，不读写文件、不访问网络。三角函数按弧度计算；不解析或换算单位、量纲、变量和方程，单位与角度换算由你或学生先处理。遇到数值计算、代入核对或中间步骤验算时使用；结果只供你内部核对，学生只要提示时不要主动展示完整答案或完整过程。",
	parameters: calculateInputSchema,
	execute: async (_toolCallId, input) => {
		try {
			const expression = input.expression.trim();
			const result = calculateExpression(input.expression);
			const modelPayload = { expression, result };
			// 数值结果只放在模型读取的 content；details 仅保留表达式，避免现有工具卡片展开时主动暴露完整答案。
			return {
				content: [{ type: "text", text: JSON.stringify(modelPayload) }],
				details: { expression },
			};
		} catch (error) {
			if (error instanceof CalculationError) {
				return invalidInputResult(CALCULATE_TOOL, [error.message]);
			}
			throw error;
		}
	},
};
