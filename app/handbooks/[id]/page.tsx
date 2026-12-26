import { notFound } from "next/navigation";
import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { HuoranPageShell } from "@/components/huoran/page-shell";
import { HandbookReader } from "@/components/huoran/handbook-reader";
import { emptyLearnerMemory, type LearnerMemory } from "@/src/core";
import { LearnerMemoryStorageError, readHandbook, readLearnerMemory } from "@/src/server";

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

	let memory: LearnerMemory;
	try {
		memory = readLearnerMemory();
	} catch (error) {
		// 个人记忆文件损坏时讲义页降级为空的只读记忆，保证照常阅读讲义且绝不回写记忆文件；
		// 非记忆存储异常照常上抛，避免吞掉真实错误。
		if (!(error instanceof LearnerMemoryStorageError)) throw error;
		memory = emptyLearnerMemory();
	}

	return (
		<HuoranPageShell active="/handbooks">
			<HandbookReader initial={record} memory={memory} />
		</HuoranPageShell>
	);
}
