import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { HuoranPageHeader, HuoranPageShell } from "@/components/huoran/page-shell";
import { HandbookStudio } from "@/components/huoran/handbook-studio";
import { listHandbooks } from "@/src/server";

export const dynamic = "force-dynamic";

export const metadata = {
	title: "智能讲义",
	description: "写一个主题，生成一本能自己读、能自测、能导出的中文讲义。",
};

export default function HandbooksPage() {
	// 公开示范模式下先于读取私有讲义列表重定向到 /demo。
	redirectIfPublicDemo();
	return (
		<HuoranPageShell active="/handbooks">
			<HuoranPageHeader
				kicker="智能讲义"
				title="把一章内容，整理成能带走的讲义"
				description="先排目录，再一章一章写。每章都有步骤、易错提醒、检查题和记忆卡；写完可以导出 Markdown，打印或放进笔记本都行。"
			/>
			<HandbookStudio initial={listHandbooks()} />
		</HuoranPageShell>
	);
}
