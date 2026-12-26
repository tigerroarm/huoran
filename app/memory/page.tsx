import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { HuoranPageHeader, HuoranPageShell } from "@/components/huoran/page-shell";
import { MemoryBoard } from "@/components/huoran/memory-board";
import { readLearnerMemory } from "@/src/server";

export const dynamic = "force-dynamic";

export const metadata = {
	title: "学习记忆",
	description: "豁然记住的目标、薄弱点和讲法偏好。可以看，也可以删。",
};

export default function MemoryPage() {
	// 公开示范模式下先于读取个人学习记忆重定向到 /demo。
	redirectIfPublicDemo();
	const memory = readLearnerMemory();
	// 此前记录不参与当前薄弱卡点计数。
	const weak = memory.entries.filter(
		(entry) => !entry.supersededByPractice && (entry.kind === "weakness" || entry.kind === "misconception"),
	).length;
	return (
		<HuoranPageShell active="/memory">
			<HuoranPageHeader
				kicker="学习档案"
				title="它记住了你哪里卡住"
				description={
					weak > 0
						? `现在有 ${weak} 个卡点被记着。下次问相关的问题，它会先补这些地方，而不是从头再讲一遍。`
						: "刚开始用的时候，这里是空的。聊过几次、明确说过“这里没懂”之后，记忆会慢慢长出来。"
				}
			/>
			<MemoryBoard initial={memory} />
		</HuoranPageShell>
	);
}
