import { policyEffectiveDate } from "@/lib/intern/policy-manifest.mjs";
import { policyVisibility, publicPolicyPaths } from "@/lib/intern/policy-routes.mjs";
import { blogs } from "@/data/blogs";
import { servicePages } from "@/data/service-pages";
import { absoluteUrl } from "@/lib/site";
import { readSiteFeatures } from "@olentra/site-features/server/store";
import { siteRouteStatus } from "@olentra/site-features/rules";
import { getRoleCatalog } from "@/lib/intern/role-catalog.server.mjs";
export const dynamic = "force-dynamic";

export default async function sitemap() {
  const [{ environments }, catalog] = await Promise.all([readSiteFeatures(), getRoleCatalog()]);
  const staticRoutes = [
    "",
    "/about",
    "/services",
    "/products",
    "/products/olentra-ai-studio",
    "/products/olenbot",
    "/products/dailysupply",
    "/blogs",
    "/careers/intern",
    "/privacy-policy",
    "/terms-of-service",
    "/cookie-policy",
    "/security",
    "/accessibility",
  ];

  const effectiveDate = policyEffectiveDate();
  const entries = [
    // Only canonical, approved documents. Historical and draft URLs stay out.
    ...(policyVisibility() === "published" ? publicPolicyPaths().map((path) => ({
      url: absoluteUrl(path),
      lastModified: new Date(effectiveDate),
    })) : []),
    ...staticRoutes.map((path) => ({
      url: absoluteUrl(path || "/"),
      lastModified: new Date(),
    })),
    ...servicePages.map((page) => ({
      url: absoluteUrl(`/services/${page.slug}`),
      lastModified: new Date(),
    })),
    // Each published internship role has its own page.
    ...(catalog?.roles || []).map((role) => ({
      url: absoluteUrl(`/careers/intern/${role.id}`),
      lastModified: new Date(role.publishedAt || Date.now()),
    })),
    ...blogs.map((blog) => ({
      url: absoluteUrl(`/blogs/${blog.slug}`),
      lastModified: new Date(blog.updatedTime || blog.publishedTime),
    })),
  ];

  return entries.filter(entry => siteRouteStatus(new URL(entry.url).pathname, environments.Production) === 200);
}
