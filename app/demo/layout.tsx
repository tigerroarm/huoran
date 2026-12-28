import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { isBrowserWorkspace } from "@/src/server";

export default function DemoLayout({ children }: { children: React.ReactNode }) {
	if (!isBrowserWorkspace()) return children;
	return <>
		<Link href="/" prefetch={false} data-web-home className="mb-2 inline-flex min-h-11 items-center gap-2 self-start text-sm font-medium hover:underline">
			<ArrowLeft className="size-4" />回到学习首页
		</Link>
		{children}
	</>;
}
