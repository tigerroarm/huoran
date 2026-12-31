import type { Metadata } from "next";
import { DemoWhiteboard } from "@/components/huoran/demo-whiteboard";
import { isBrowserWorkspace, isPublicDemo, isPublicSite } from "@/src/server";

export const metadata: Metadata = {
	title: "白板讲题：由位移求瞬时速度",
	description: "在固定例题上圈选题图和公式、逐步推导、练习和复述。浏览器内演示，不调用模型。",
};

export default function DemoWhiteboardPage() {
	return <DemoWhiteboard publicMode={isPublicDemo()} publicSite={isPublicSite()} webHome={isBrowserWorkspace()} />;
}
