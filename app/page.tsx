import { HuoranHome } from "@/components/huoran/home";
import { slotsConfigured } from "@/src/core";
import { listHandbooks, readLearnerMemory, readSettingsRecord, stores } from "@/src/server";

// Dynamic: recent sessions, memory and the setup state are per-machine
// disk state; every navigation must re-read them.
export const dynamic = "force-dynamic";

export const metadata = {
	title: "豁然 · 把不会的地方，讲到豁然开朗",
	description: "会画、会记、会出题的中文学习工作台：边讲边画，记得你的卡点，也能把一章内容整理成讲义。",
};

export default function HomePage() {
	const record = readSettingsRecord();
	return (
		<HuoranHome
			initialConfigured={slotsConfigured(record?.models)}
			recent={stores.chatStore.listChats().slice(0, 6)}
			memory={readLearnerMemory()}
			handbookCount={listHandbooks().length}
		/>
	);
}
