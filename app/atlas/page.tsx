import { Home } from "@/components/home";
import { readSettingsRecord } from "@/src/server";
import { resolveSettings, slotsConfigured } from "@/src/core";

/** 知识地图：LearnHarness 原生的图谱视图，保留给需要看全局关系的时候。 */
export const dynamic = "force-dynamic";

export const metadata = {
	title: "知识地图 · 豁然",
	description: "把学过的东西连成图：概念、前置关系和已经掌握的部分。",
};

export default function AtlasPage() {
	const record = readSettingsRecord();
	const rendering = resolveSettings(record ?? null).graph.rendering;
	return (
		<Home initialConfigured={slotsConfigured(record?.models)} rendering={rendering} />
	);
}
