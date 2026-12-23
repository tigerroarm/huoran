import { notFound } from "next/navigation";
import { HuoranPageShell } from "@/components/huoran/page-shell";
import { HandbookReader } from "@/components/huoran/handbook-reader";
import { readHandbook, readLearnerMemory } from "@/src/server";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
	const record = readHandbook((await params).id);
	return record
		? { title: `${record.title} · 豁然` }
		: { title: "智能讲义 · 豁然" };
}

export default async function HandbookPage({ params }: { params: Promise<{ id: string }> }) {
	const record = readHandbook((await params).id);
	if (!record) notFound();
	const memory = readLearnerMemory();
	return (
		<HuoranPageShell active="/handbooks">
			<HandbookReader initial={record} memory={memory} />
		</HuoranPageShell>
	);
}
