import { HuoranPageShell } from "@/components/huoran/page-shell";
import { CourseWorkspace } from "@/components/huoran/course-workspace";

export const dynamic = "force-dynamic";

export const metadata = {
	title: "课程",
	description: "管理个人课程、知识点前置关系、真实掌握进度与按需出题练习。",
};

// 同事将在导航分支扩展 HuoranPageShell 的 active 联合类型以支持 "/courses"。
// 此处用窄断言保持合并前后的类型检查均可通过，运行期传入真实路由字面量 "/courses"。
const COURSES_SHELL_ACTIVE = "/courses" as unknown as Parameters<typeof HuoranPageShell>[0]["active"];

export default async function CoursesPage({
	searchParams,
}: {
	searchParams: Promise<{ id?: string | string[] }>;
}) {
	const resolved = await searchParams;
	const rawId = resolved.id;
	const initialCourseId = typeof rawId === "string" ? rawId : Array.isArray(rawId) ? rawId[0] : undefined;

	return (
		<HuoranPageShell active={COURSES_SHELL_ACTIVE}>
			<CourseWorkspace initialCourseId={initialCourseId} />
		</HuoranPageShell>
	);
}
