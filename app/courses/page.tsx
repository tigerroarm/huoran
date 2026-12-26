import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { HuoranPageShell } from "@/components/huoran/page-shell";
import { CourseWorkspace } from "@/components/huoran/course-workspace";

export const dynamic = "force-dynamic";

export const metadata = {
	title: "课程",
	description: "管理个人课程、知识点前置关系、真实掌握进度与按需出题练习。",
};

export default async function CoursesPage({
	searchParams,
}: {
	searchParams: Promise<{ id?: string | string[] }>;
}) {
	// 公开示范模式下先于参数解析与页面渲染重定向到 /demo。
	redirectIfPublicDemo();
	const resolved = await searchParams;
	const rawId = resolved.id;
	const initialCourseId = typeof rawId === "string" ? rawId : Array.isArray(rawId) ? rawId[0] : undefined;

	return (
		<HuoranPageShell active="/courses">
			<CourseWorkspace initialCourseId={initialCourseId} />
		</HuoranPageShell>
	);
}
