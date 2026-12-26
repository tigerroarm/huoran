import Link from "next/link";
import { HuoranPageHeader, HuoranPageShell } from "@/components/huoran/page-shell";
import { Button } from "@/components/ui/button";
import { parseReviewQuery } from "@/components/huoran/review-model";
import { ReviewWorkspace } from "@/components/huoran/review-workspace";

export const dynamic = "force-dynamic";

export const metadata = {
	title: "今日复习",
	description: "按真实间隔安排复习与本课模拟考试，已有题目零密钥即可作答。",
};

// 另一同事正在并行扩展 HuoranPageShell 的 active 联合类型，本分支不改动外壳文件，
// 使用向后兼容断言确保合并前与合并后均可无错通过 tsc --noEmit。
const REVIEW_SHELL_ACTIVE = "/review" as unknown as Parameters<typeof HuoranPageShell>[0]["active"];

export default async function ReviewPage({
	searchParams,
}: {
	searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
	const resolvedSearch = await searchParams;
	const initialQuery = parseReviewQuery(resolvedSearch);

	return (
		<HuoranPageShell active={REVIEW_SHELL_ACTIVE}>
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
