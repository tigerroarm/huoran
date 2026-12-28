import { redirectIfPublicDemo } from "@/app/_lib/public-demo-guard";
import { HuoranHome } from "@/components/huoran/home";
import { SITE_DESCRIPTION, SITE_TITLE, SITE_URL, slotsConfigured } from "@/src/core";
import { loadHomeDashboard, readSettingsRecord } from "@/src/server";

// Dynamic: recent sessions, memory, handbooks and setup state are per-machine
// disk state; every navigation must re-read them.
export const dynamic = "force-dynamic";

export const metadata = {
	title: { absolute: SITE_TITLE },
	description: SITE_DESCRIPTION,
	alternates: { canonical: "/" },
};

export default function HomePage() {
	// 公开示范模式下先于本地设置与看板读取重定向到 /demo。
	redirectIfPublicDemo();
	const record = readSettingsRecord();
	const { dashboard, profileName } = loadHomeDashboard();
	const structuredData = JSON.stringify({
		"@context": "https://schema.org",
		"@type": "SoftwareApplication",
		name: "豁然 Huoran",
		alternateName: "Huoran",
		description: SITE_DESCRIPTION,
		url: SITE_URL,
		codeRepository: "https://github.com/tigerroarm/huoran",
		license: "https://www.gnu.org/licenses/agpl-3.0.html",
		applicationCategory: "EducationalApplication",
		applicationSubCategory: "Learning harness and AI tutor",
		operatingSystem: "macOS, Windows, Linux, Web",
		isAccessibleForFree: true,
		offers: {
			"@type": "Offer",
			price: "0",
			priceCurrency: "CNY",
		},
	}).replace(/</g, "\\u003c");
	return (
		<>
			<script
				type="application/ld+json"
				dangerouslySetInnerHTML={{ __html: structuredData }}
			/>
			<HuoranHome
				initialConfigured={slotsConfigured(record?.models)}
				dashboard={dashboard}
				profileName={profileName}
			/>
		</>
	);
}
