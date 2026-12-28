import { redirect } from "next/navigation";
import { isPublicDemo } from "@/src/server";
export { isBrowserWorkspace as browserHomeEnabled } from "@/src/server";

/** 公开示范部署下所有个人私有页面的统一重定向落点。 */
export const PUBLIC_DEMO_REDIRECT_PATH = "/demo";

/**
 * 私有页面 SSR 安全门禁。
 * 必须在任何本地私有数据读取（设置、会话、讲义、学习记忆、资料、课程等）、
 * 动态参数读取或动态 metadata 生成之前调用，避免在公开示范部署下泄露私有数据或标题。
 * 约束：仅在服务端页面与服务端元数据生成中调用，禁止被 `"use client"` 组件引用。
 */
export function redirectIfPublicDemo(): void {
	if (isPublicDemo()) {
		redirect(PUBLIC_DEMO_REDIRECT_PATH);
	}
}
