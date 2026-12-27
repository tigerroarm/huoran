/** 手动文字连接验证：只在用户点击时触发，只用已保存的 strong 模型。 */
import { learningConnectionPost } from "@/src/server";

export const dynamic = "force-dynamic";
export const maxDuration = 20;
export const POST = learningConnectionPost;
