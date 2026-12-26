import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { HuoranPageShell } from "@/components/huoran/page-shell";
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

	// 标题（h1）、模式切换与查看错题本交由 ReviewWorkspace 一体化紧凑渲染，消除重复页头与整段说明对首屏的挤压。
	return (
		<HuoranPageShell active="/review">
			<ReviewWorkspace initialQuery={initialQuery} />
		</HuoranPageShell>
	);
}
