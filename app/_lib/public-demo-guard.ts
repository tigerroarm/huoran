import { redirect } from "next/navigation";
import * as server from "@/src/server";

/** 公开示范部署下所有个人私有页面的统一重定向落点。 */
export const PUBLIC_DEMO_REDIRECT_PATH = "/demo";

/**
 * 与 `@/src/server` 的 `isPublicDemo()` 对齐的窄接口：
 * 主代理在集成时向 `@/src/server` 导出 `isPublicDemo()` 后会自动命中真实实现；
 * 当前独立分支未修改后端文件，仍可保持严格类型检查与可测试性。
 */
export type PublicDemoServerSurface = {
	isPublicDemo?: () => boolean;
};

type PublicDemoChecker = () => boolean;

// 仅用于单测覆盖公开示范状态；正常运行时恒为 null，直接走 `@/src/server`。
let publicDemoCheckerOverride: PublicDemoChecker | null = null;

/**
 * 解析服务端导出面中的公开示范开关。
 * 约束：仅在服务端页面与服务端元数据生成中调用，禁止被 `"use client"` 组件引用。
 */
export function resolvePublicDemo(
	surface: PublicDemoServerSurface = server as PublicDemoServerSurface,
): boolean {
	return typeof surface.isPublicDemo === "function" ? Boolean(surface.isPublicDemo()) : false;
}

/** 判断当前请求是否处于公开示范部署模式。 */
export function isPublicDemoMode(): boolean {
	return publicDemoCheckerOverride ? publicDemoCheckerOverride() : resolvePublicDemo();
}

/**
 * 私有页面 SSR 安全门禁。
 * 必须在任何本地私有数据读取（设置、会话、讲义、学习记忆等）、动态参数读取
 * 或动态 metadata 生成之前调用，避免在公开示范部署下泄露私有数据或标题。
 */
export function redirectIfPublicDemo(): void {
	if (isPublicDemoMode()) {
		redirect(PUBLIC_DEMO_REDIRECT_PATH);
	}
}

/** 仅限单测覆盖公开示范开关，返回恢复函数避免测试间状态串扰。 */
export function setPublicDemoCheckerForTest(checker: PublicDemoChecker | null): () => void {
	const previous = publicDemoCheckerOverride;
	publicDemoCheckerOverride = checker;
	return () => {
		publicDemoCheckerOverride = previous;
	};
}
