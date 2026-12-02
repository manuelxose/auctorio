// Onboarding leaves a site ready to rewrite news: the best verified source recommendations in the site's language are
// accepted and read once, the site's automation policy exists, and publishers get a default share of rewrite slots.

import { getPrismaClient } from "../infrastructure/db/prisma";
import { structuredEvent } from "../shared/utils/logger";
import { getOrCreatePolicy } from "./automation";
import { keywordScoringFor } from "./keyword-candidates";
import { putSitePlanningSettings } from "./planning-settings";
import { acceptSiteSourceRecommendation } from "./source-registry-discovery";
import { fetchSourceNow } from "./sources";

const prisma = getPrismaClient();

export const AUTO_ACCEPT_SOURCES = 5;
export const PUBLISHER_REWRITE_SHARE = 20;

export type SiteSourceSetup = { accepted: number; fetched: number; rewriteShare: number | null };

/** Idempotent: already accepted sources and an existing planning row are left as they are. */
export async function setupSiteSources(tenantId: string, siteId: string, options: { limit?: number; rewriteShare?: number } = {}): Promise<SiteSourceSetup> {
  const site = await prisma.site.findFirst({ where: { id: siteId, tenantId }, select: { id: true, type: true, locale: true } });
  if (!site) throw new Error("site_not_found");
  const language = site.locale.slice(0, 2).toLowerCase();
  const open = await prisma.sourceRecommendation.findMany({
    where: { tenantId, OR: [{ siteId }, { siteId: null }], status: "open", verificationStatus: "verified" },
    orderBy: { score: "desc" },
    take: 50,
  });
  // Unknown language passes; a different known language does not (a Spanish site rewrites Spanish news).
  const picked = open.filter((row) => !row.language || row.language.slice(0, 2).toLowerCase() === language).slice(0, options.limit ?? AUTO_ACCEPT_SOURCES);
  let accepted = 0;
  let fetched = 0;
  for (const row of picked) {
    try {
      const source = await acceptSiteSourceRecommendation(tenantId, siteId, row.id, null);
      accepted += 1;
      await fetchSourceNow(tenantId, source.id);
      fetched += 1;
    } catch (error) {
      structuredEvent("site_sources.setup_failed", { tenantId, siteId, recommendationId: row.id, error: error instanceof Error ? error.message : String(error) }, "warn");
    }
  }
  await getOrCreatePolicy(tenantId, siteId);
  let rewriteShare: number | null = null;
  const settings = await prisma.sitePlanningSettings.findUnique({ where: { siteId }, select: { rewriteShare: true } });
  if (options.rewriteShare !== undefined) rewriteShare = options.rewriteShare;
  else if (!settings && (await keywordScoringFor(tenantId, site, null)).profile === "publisher") rewriteShare = PUBLISHER_REWRITE_SHARE;
  if (rewriteShare !== null) await putSitePlanningSettings(tenantId, siteId, { rewriteShare }, null);
  structuredEvent("site_sources.setup", { tenantId, siteId, accepted, fetched, rewriteShare });
  return { accepted, fetched, rewriteShare };
}
