import { CaptionsIcon, FileImageIcon, FileTextIcon, FileVideoIcon, PresentationIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { resolveMaterialKind, type MaterialItem } from "./material-types";

/**
 * 资料类型图标：用 Lucide 图标 + data-material-kind 区分图片/视频/字幕/演示文稿，
 * 旧资料缺少 kind 时由标题后缀推断并回退到通用文档图标。
 */
export function MaterialKindIcon({
	material,
	className,
}: {
	material: Pick<MaterialItem, "title" | "kind">;
	className?: string;
}) {
	const kind = resolveMaterialKind(material);
	const Icon = kind === "image"
		? FileImageIcon
		: kind === "video"
			? FileVideoIcon
			: kind === "srt" || kind === "vtt"
				? CaptionsIcon
				: kind === "pptx"
					? PresentationIcon
					: FileTextIcon;
	return (
		<span data-material-kind={kind} className="inline-flex shrink-0 items-center" aria-hidden="true">
			<Icon className={cn("size-4", className)} />
		</span>
	);
}
