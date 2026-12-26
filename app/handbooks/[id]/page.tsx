import { notFound } from "next/navigation";
import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { HuoranPageShell } from "@/components/huoran/page-shell";
import { HandbookReader } from "@/components/huoran/handbook-reader";
import { readHandbook, readLearnerMemory } from "@/src/server";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
	// 公开示范模式下先于参数解析与讲义读取拦截，避免通过页面标题泄露私有讲义。
	redirectIfPublicDemo();
	const record = readHandbook((await params).id);
	return record
		? { title: record.title }
		: { title: "智能讲义" };
}

export default async function HandbookPage({ params }: { params: Promise<{ id: string }> }) {
	// 公开示范模式下先于参数解析、讲义与学习记忆读取重定向到 /demo。
	redirectIfPublicDemo();
	const record = readHandbook((await params).id);
	if (!record) notFound();
	const memory = readLearnerMemory();
	return (
		<HuoranPageShell active="/handbooks">
			<HandbookReader initial={record} memory={memory} />
		</HuoranPageShell>
	);
}
