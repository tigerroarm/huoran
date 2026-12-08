"use client";

import type { FrontendPlugin } from "@/components/plugin-manager";
import { PluginMountPoint } from "@/components/plugins";
import { PluginSettingsRows } from "@/components/plugin-ui-host";
import { SettingsSection } from "./controls";
import { localizedPluginError } from "./community-plugin-browser";

/** Plugin persistence belongs to the registration; the host only presents it. */
export function PluginSettingsPage({ plugin }: { plugin: FrontendPlugin }) {
	const { info, settings } = plugin;
	const name = info.manifest?.name ?? info.id;
	return <SettingsSection title={name} testid={`section-plugin-${info.id}`}>
		{plugin.error && <p role="alert" className="break-words text-xs text-destructive">{localizedPluginError(plugin.error)}</p>}
		{plugin.phase === "loading" ? <p role="status" className="text-xs text-muted-foreground">正在加载插件设置…</p>
			: plugin.phase === "error" ? !plugin.error && <p role="alert" className="text-xs text-destructive">插件设置加载失败。</p>
				: !settings ? <p className="text-xs text-muted-foreground">没有可调整的设置。</p>
					: typeof settings === "function" ? <PluginMountPoint pluginId={info.id} mount={settings} label={`${name} 设置`} />
						: <PluginSettingsRows schema={settings} />}
	</SettingsSection>;
}
