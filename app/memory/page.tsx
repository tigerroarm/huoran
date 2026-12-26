import Link from "next/link";
import { AlertTriangleIcon, ArrowLeftIcon, RotateCcwIcon } from "lucide-react";
import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { HuoranPageHeader, HuoranPageShell } from "@/components/huoran/page-shell";
import { MemoryBoard } from "@/components/huoran/memory-board";
import { Button } from "@/components/ui/button";
import type { LearnerMemory } from "@/src/core";
import { LearnerMemoryStorageError, readLearnerMemory } from "@/src/server";

export const dynamic = "force-dynamic";

export const metadata = {
	title: "学习记忆",
	description: "豁然记住的目标、薄弱点和讲法偏好。可以看，也可以删。",
};

// 页头保持简短稳定，避免服务端静态计数在客户端编辑后过时；实时计数统一由 MemoryBoard 展示。
const MEMORY_HEADER = {
	kicker: "学习档案",
	title: "学习记忆",
	description: "查看、修改或删除已记录的学习目标、薄弱点与讲法偏好。",
} as const;

export default function MemoryPage() {
	// 公开示范模式下先于读取个人学习记忆重定向到 /demo。
	redirectIfPublicDemo();

	let memory: LearnerMemory | null = null;
	try {
		memory = readLearnerMemory();
	} catch (error) {
		// 仅拦截已识别的个人记忆存储错误并展示只读恢复提示；非记忆异常照常上抛，不掩盖真实故障。
		if (!(error instanceof LearnerMemoryStorageError)) throw error;
	}

	if (!memory) {
		// 损坏时绝不回退为空白 MemoryBoard 或开放档案编辑/清空，避免误写覆盖保留下来的原文件；
		// 文案保持固定简洁，不输出本机路径、异常栈或损坏文件原始内容。
		return (
			<HuoranPageShell active="/memory">
				<HuoranPageHeader {...MEMORY_HEADER} />
				<section
					role="alert"
					data-testid="memory-storage-error"
					className="mt-8 max-w-2xl rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-6 shadow-[var(--shadow-card)] sm:p-8"
				>
					<div className="flex items-start gap-4">
						<div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)]">
							<AlertTriangleIcon className="size-5 text-[var(--lh-error)]" aria-hidden="true" />
						</div>
						<div className="min-w-0 flex-1">
							<h2 className="font-title text-xl font-semibold text-[var(--text-primary)]">
								暂时无法读取学习记忆
							</h2>
							<p className="mt-2 text-base text-[var(--text-secondary)]">
								本地学习记忆文件可能已损坏或暂时无法访问。为避免覆盖原有记录，原文件已保留，当前不展示空白记忆，也不提供档案编辑或清空。
							</p>
							<p className="mt-3 text-sm text-[var(--text-muted)]">
								请先修复原文件或使用备份恢复，再点击重新加载；也可以先返回首页继续学习。
							</p>
						</div>
					</div>
					<div className="mt-6 flex flex-wrap items-center gap-3 border-t border-[var(--border-hairline)] pt-5">
						{/* 使用原生文档导航触发完整重新加载，确保服务端重新读取已恢复的本地记忆文件。 */}
						<Button asChild variant="default" className="min-h-11 sm:min-h-9">
							<a href="/memory">
								<RotateCcwIcon className="size-4" aria-hidden="true" />
								<span>重新加载</span>
							</a>
						</Button>
						<Button asChild variant="outline" className="min-h-11 sm:min-h-9">
							<Link href="/">
								<ArrowLeftIcon className="size-4" aria-hidden="true" />
								<span>返回首页</span>
							</Link>
						</Button>
					</div>
				</section>
			</HuoranPageShell>
		);
	}

	return (
		<HuoranPageShell active="/memory">
			<HuoranPageHeader {...MEMORY_HEADER} />
			<MemoryBoard initial={memory} />
		</HuoranPageShell>
	);
}
