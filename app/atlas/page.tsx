import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { CourseAtlas } from "@/components/huoran/course-atlas";
import { HuoranPageShell } from "@/components/huoran/page-shell";
import { Home } from "@/components/home";
import { readSettingsRecord } from "@/src/server";
import { resolveSettings, slotsConfigured } from "@/src/core";

/** 知识地图：无 course 参数时沿用全局图谱；带 course 时进入课程知识脉络视图。 */
export const dynamic = "force-dynamic";

export const metadata = {
	title: "知识地图",
	description: "把学过的东西连成图：概念、前置关系和已经掌握的部分。",
};

export default async function AtlasPage({
	searchParams,
}: {
	searchParams?: Promise<Record<string, string | string[] | undefined>>;
} = {}) {
	// 公开示范模式下先于参数解析、设置读取与视图渲染重定向到 /demo。
	redirectIfPublicDemo();
	const resolved = searchParams ? await searchParams : {};
	const rawCourse = resolved.course;
	const firstCourse = Array.isArray(rawCourse) ? rawCourse[0] : rawCourse;
	const courseId = typeof firstCourse === "string" ? firstCourse.trim() : "";

	if (courseId) {
		return (
			<HuoranPageShell active="/courses">
				<CourseAtlas key={courseId} courseId={courseId} />
			</HuoranPageShell>
		);
	}

	const record = readSettingsRecord();
	const rendering = resolveSettings(record ?? null).graph.rendering;
	return (
		<Home initialConfigured={slotsConfigured(record?.models)} rendering={rendering} />
	);
}
