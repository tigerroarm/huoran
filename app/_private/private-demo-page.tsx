import type { DemoStep } from "@/components/huoran/demo-lesson-state";
import { PrivateDemoPageLoader } from "./private-demo-page-loader";

/**
 * 私人 `/demo` 专属聚合包装（仅服务端模块）：
 * 页面公开分支返回后才动态加载本文件，公开示范课不会触发私人 chrome 及其侧栏依赖。
 */
export function PrivateDemoPage({ initialStep }: { initialStep?: DemoStep }) {
	return <PrivateDemoPageLoader initialStep={initialStep} />;
}
