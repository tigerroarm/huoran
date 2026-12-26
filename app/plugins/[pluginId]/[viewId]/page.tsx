import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { PluginViewScreen } from "@/components/plugin-view";

// 强制请求期动态执行，确保公开示范模式门禁按每次请求生效。
export const dynamic = "force-dynamic";

export default async function PluginPage({ params }: { params: Promise<{ pluginId: string; viewId: string }> }) {
	// 公开示范模式下先于参数解析与插件视图渲染重定向到 /demo。
	redirectIfPublicDemo();
	const { pluginId, viewId } = await params;
	return <PluginViewScreen pluginId={pluginId} viewId={viewId} />;
}
