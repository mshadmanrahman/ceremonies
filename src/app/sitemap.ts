import type { MetadataRoute } from "next";

// Set `updated` to the day the page's content last changed. Google ignores
// lastmod on sites where it moves without a real change.
const PAGES = [
  { path: "", updated: "2026-12-25" },
  { path: "/retrospective-tool", updated: "2026-12-25" },
  { path: "/planning-poker", updated: "2026-12-25" },
  { path: "/privacy", updated: "2026-11-21" },
  { path: "/terms", updated: "2026-11-21" },
];

export default function sitemap(): MetadataRoute.Sitemap {
  return PAGES.map(({ path, updated }) => ({
    url: `https://ceremonies.dev${path}`,
    lastModified: updated,
  }));
}
