import type { MetadataRoute } from "next";
import { SITE_URL } from "@/src/core";

export default function robots(): MetadataRoute.Robots {
	return {
		rules: {
			userAgent: "*",
			allow: "/",
			disallow: ["/api/", "/chat/", "/memory", "/handbooks", "/atlas", "/settings"],
		},
		sitemap: `${SITE_URL}/sitemap.xml`,
		host: SITE_URL,
	};
}
