/**
 * Finds and subscribes news sources for a site from a web search (e.g. Spanish movie and series premieres for GuíaTV),
 * then runs the onboarding source setup (accept, first read, automation policy, rewrite share). Idempotent.
 *
 * Usage: npm run seed:sources -- --site <siteId> --query "estrenos cine series" [--rewrite-share 20] [--limit 8]
 *
 * Each result page becomes a feed source when it exposes a verified feed, otherwise a listing source read by Crawl4AI.
 * Paid web search and extraction go through the SEO manager (budgets, cache, ledger). No URL is hard-coded.
 */
import { getPrismaClient } from "../src/infrastructure/db/prisma";
import { discoverFeedsForUrl } from "../src/studio/feed-discovery";
import { normalizeCanonicalUrl } from "../src/studio/adapters/normalize";
import { setupSiteSources } from "../src/studio/site-source-setup";
import { createSource, fetchSourceNow } from "../src/studio/sources";
import { getWebIntelligenceProvider, hostnameOf } from "../src/studio/web-intelligence";

const prisma = getPrismaClient();

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main() {
  const siteId = arg("site");
  const query = arg("query");
  if (!siteId || !query) throw new Error("usage: --site <siteId> --query \"...\" [--rewrite-share N] [--limit N]");
  const site = await prisma.site.findUnique({ where: { id: siteId }, select: { id: true, tenantId: true, locale: true, baseUrl: true } });
  if (!site) throw new Error("site_not_found");
  const [language, country] = site.locale.split("-");
  const provider = getWebIntelligenceProvider({ tenantId: site.tenantId, siteId, priority: "background" });
  if (!provider) throw new Error("web_search_provider_not_configured (set CRAWL4AI_API_KEY)");
  const ownHost = hostnameOf(site.baseUrl ?? "");
  const results = await provider.search(query, { limit: Math.min(20, Number(arg("limit") ?? 8)), language, country: country ?? null });
  const seen = new Set<string>();
  let created = 0;
  for (const result of results) {
    const host = hostnameOf(result.url);
    // Social networks block crawlers in robots.txt: never a news source.
    if (!host || host === ownHost || seen.has(host) || /(^|\.)(facebook|instagram|x|twitter|tiktok|youtube|linkedin|pinterest)\.com$/.test(host)) continue;
    seen.add(host);
    const existing = await prisma.contentSource.findFirst({ where: { tenantId: site.tenantId, domain: host, archivedAt: null }, select: { id: true } });
    if (existing) continue;
    const feeds = await discoverFeedsForUrl({ url: result.url }).catch(() => null);
    const feed = feeds?.candidates.find((candidate) => candidate.verified && (candidate.type === "rss" || candidate.type === "atom"));
    const url = normalizeCanonicalUrl(feed?.url ?? result.url) ?? result.url;
    const source = await createSource(site.tenantId, {
      siteId,
      name: `${host} · ${feed ? "feed" : "listado"}`,
      type: feed ? (feed.type === "atom" ? "atom" : "rss") : "htmllist",
      url,
      domain: host,
      language,
      country: country ?? null,
      refreshIntervalMinutes: 60,
      robotsPolicy: { respect: true },
      configuration: feed ? { seededBy: "seed-site-sources", query } : { seededBy: "seed-site-sources", query, engine: "crawl4ai", maxItems: 24 },
    });
    created += 1;
    const run = await fetchSourceNow(site.tenantId, source.id).catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
    console.log(`+ ${source.name} (${source.type}) ${url}`, run);
  }
  const rewriteShare = arg("rewrite-share");
  const setup = await setupSiteSources(site.tenantId, siteId, rewriteShare === undefined ? {} : { rewriteShare: Number(rewriteShare) });
  console.log(JSON.stringify({ searched: results.length, created, ...setup }));
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
