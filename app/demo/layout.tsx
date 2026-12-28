import { LessonHomeLink } from "@/components/huoran/web/lesson-home-link";
import { isBrowserWorkspace } from "@/src/server";

export default function DemoLayout({ children }: { children: React.ReactNode }) {
	if (!isBrowserWorkspace()) return children;
	return <>
		<LessonHomeLink />
		{children}
	</>;
}
