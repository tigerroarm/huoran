import { redirect } from "next/navigation";
import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";

// 强制请求期动态执行，避免构建期预渲染固化私有跳转目标。
export const dynamic = "force-dynamic";

/**
 * The settings surface graduated into a centered dialog over the app
 * (settings-app wave, 2026-09-20 — owner decision: modal-only, no page).
 * /settings stays routed so a bookmark or an old link still opens that
 * dialog, instead of landing on a blank new-session draft.
 */
export default function SettingsPage() {
	// 公开示范模式下直接重定向到 /demo，避免跳转到 /?settings=1。
	redirectIfPublicDemo();
	redirect("/?settings=1");
}
