import Link from "next/link";
import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { HuoranPageHeader, HuoranPageShell } from "@/components/huoran/page-shell";
import { Button } from "@/components/ui/button";
import { parseReviewQuery } from "@/components/huoran/review-model";
import { ReviewWorkspace } from "@/components/huoran/review-workspace";

export const dynamic = "force-dynamic";

export const metadata = {
	title: "今日复习",
	description: "按到期时间复习知识点，也可以做本课模拟考试。",
};

export default async function ReviewPage({
	searchParams,
}: {
	searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
	// 公开示范模式下先于参数解析与页面渲染重定向到 /demo。
	redirectIfPublicDemo();
	const resolvedSearch = await searchParams;
	const initialQuery = parseReviewQuery(resolvedSearch);

	return (
		<HuoranPageShell active="/review">
			<HuoranPageHeader
				kicker="复习"
				title="今日复习"
				description="按到期安排逐题练习，可以缩短时长、按课程筛选或开始模拟考试。"
				actions={
					<Button asChild variant="outline" className="min-h-11 sm:min-h-9">
						<Link href="/mistakes">查看错题本</Link>
					</Button>
				}
			/>
			<ReviewWorkspace initialQuery={initialQuery} />
		</HuoranPageShell>
	);
}
