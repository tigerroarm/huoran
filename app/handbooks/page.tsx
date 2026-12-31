import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { HuoranPageHeader, HuoranPageShell } from "@/components/huoran/page-shell";
import { HandbookStudio } from "@/components/huoran/handbook-studio";
import { listHandbooks } from "@/src/server";

export const dynamic = "force-dynamic";

export const metadata = {
	title: "智能讲义",
	description: "按主题生成中文讲义，支持自测和导出。",
};

export default function HandbooksPage() {
	// 公开示范模式下先于读取私有讲义列表重定向到 /demo。
	redirectIfPublicDemo();
	return (
		<HuoranPageShell active="/handbooks">
			<HuoranPageHeader
				kicker="智能讲义"
				title="生成学习讲义"
				description="先生成目录，再逐章生成讲义。每章包含步骤、易错提醒、检查题和记忆卡，支持打印和导出 Markdown。"
			/>
			<HandbookStudio initial={listHandbooks()} />
		</HuoranPageShell>
	);
}
