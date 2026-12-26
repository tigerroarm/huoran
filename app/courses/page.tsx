import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { HuoranPageShell } from "@/components/huoran/page-shell";
import { CourseWorkspace } from "@/components/huoran/course-workspace";

export const dynamic = "force-dynamic";

export const metadata = {
	title: "课程",
	description: "管理课程、知识点和每日练习。",
};

export default async function CoursesPage({
	searchParams,
}: {
	searchParams: Promise<{
		id?: string | string[];
		examDate?: string | string[];
		[key: string]: string | string[] | undefined;
	}>;
}) {
	// 公开示范模式下先于参数解析与页面渲染重定向到 /demo。
	redirectIfPublicDemo();
	const resolved = await searchParams;
	const rawId = resolved.id;
	const initialCourseId = typeof rawId === "string" ? rawId : Array.isArray(rawId) ? rawId[0] : undefined;
	const rawExamDate = resolved.examDate;
	// 建议参数只接受未知/重复键之外的单一 id + examDate；null 表示明确忽略，
	// 阻止工作台再回退读取地址栏而绕过这里的严格校验。
	let initialExamDate: string | null | undefined;
	if (rawExamDate !== undefined) {
		const hasUnknownParam = Object.keys(resolved).some((key) => key !== "id" && key !== "examDate");
		initialExamDate =
		hasUnknownParam || typeof rawId !== "string" || typeof rawExamDate !== "string"
			? null
			: rawExamDate;
	}

	return (
		<HuoranPageShell active="/courses">
			<CourseWorkspace initialCourseId={initialCourseId} initialExamDate={initialExamDate} />
		</HuoranPageShell>
	);
}
