import Link from "next/link";
import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { HuoranPageHeader, HuoranPageShell } from "@/components/huoran/page-shell";
import { Button } from "@/components/ui/button";
import { parseMistakeQuery } from "@/components/huoran/mistake-model";
import { MistakeBook } from "@/components/huoran/mistake-book";

export const dynamic = "force-dynamic";

export const metadata = {
	title: "错题本",
	description: "集中沉淀答错的题目、思路、错因与复习历史，默认防泄题并支持立即重练与变式。",
};

export default async function MistakesPage({
	searchParams,
}: {
	searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
	// 公开示范模式下先于参数解析与页面渲染重定向到 /demo。
	redirectIfPublicDemo();
	const resolvedSearch = await searchParams;
	const initialFilter = parseMistakeQuery(resolvedSearch);

	return (
		<HuoranPageShell active="/mistakes">
			<HuoranPageHeader
				kicker="错题沉淀"
				title="每道错题都留着当时的思路和卡点"
				description="默认收起错因、正确解法与复习历史，避免重练前泄题；已有错题无需密钥即可立即重练，也可以生成同考点变式。"
				actions={
					<Button asChild variant="outline" className="min-h-11 sm:min-h-9">
						<Link href="/review">去今日复习</Link>
					</Button>
				}
			/>
			<MistakeBook initialFilter={initialFilter} />
		</HuoranPageShell>
	);
}
