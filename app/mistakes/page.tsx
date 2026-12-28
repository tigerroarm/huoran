import Link from "next/link";
import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { HuoranPageHeader, HuoranPageShell } from "@/components/huoran/page-shell";
import { Button } from "@/components/ui/button";
import { parseMistakeQuery } from "@/components/huoran/mistake-model";
import { MistakeBook } from "@/components/huoran/mistake-book";

export const dynamic = "force-dynamic";

export const metadata = {
	title: "错题本",
	description: "记下做错的题、思路和错因，方便重练。",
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
				compact
				kicker="错题记录"
				title="错题本"
				description="这里收着做错的题、当时的思路和错因，可以重练或做同考点变式。"
				actions={
					<Button asChild variant="outline" className="min-h-11 sm:min-h-9">
						<Link href="/review">去复习</Link>
					</Button>
				}
			/>
			<MistakeBook initialFilter={initialFilter} />
		</HuoranPageShell>
	);
}
