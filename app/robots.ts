import type { MetadataRoute } from "next";

import { SERVER_URL } from "@/lib/constants";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: ["/", "/search", "/product/"],
      disallow: ["/account/", "/admin/", "/checkout", "/order/", "/api/"],
    },
    sitemap: `${SERVER_URL}/sitemap.xml`,
  };
}
