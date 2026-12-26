import Link from "next/link";
import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { HuoranPageHeader, HuoranPageShell } from "@/components/huoran/page-shell";
import { Button } from "@/components/ui/button";
import { parseReviewQuery } from "@/components/huoran/review-model";
import { ReviewWorkspace } from "@/components/huoran/review-workspace";

export const dynamic = "force-dynamic";

export const metadata = {
	title: "今日复习",
	description: "按真实间隔安排复习与本课模拟考试，已有题目零密钥即可作答。",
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
				kicker="复习与检验"
				title="把会忘和容易错的题，按今天的时间练实"
				description="按真实到期安排逐题推进，可随时缩短时长、按课程筛选或开启本课模拟考试；已有题目无需配置模型密钥即可作答。"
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
