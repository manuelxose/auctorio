// Full article text for a source item before it is rewritten. Listings and sitemaps only give a title and a snippet;
// Crawl4AI (web_extract, governed by the SEO manager) reads the page, and a plain HTML fetch is the fallback.

import { getPrismaClient } from "../infrastructure/db/prisma";
import { structuredEvent } from "../shared/utils/logger";
import { fetchSourceHttp, robotsAllows } from "./adapters/http";
import { parseHtmlArticle } from "./adapters/html";
import { getWebIntelligenceProvider } from "./web-intelligence";

const prisma = getPrismaClient();

/** Below this many characters a source item is a snippet, not an article. */
export const MIN_ARTICLE_CHARS = 1_200;

export type EnrichResult = "complete" | "crawl4ai" | "html" | "unchanged" | "missing";
export type EnrichDeps = { fetchImpl?: typeof fetch; extract?: (url: string) => Promise<{ text: string | null; title?: string | null } | null>; fetchHtml?: (url: string) => Promise<string | null> };

const crawl4ai = (tenantId: string, siteId: string | null, fetchImpl?: typeof fetch) => async (url: string) => {
  const provider = getWebIntelligenceProvider({ tenantId, siteId, priority: "planning", fetchImpl });
  const page = provider ? await provider.scrape(url) : null;
  return page ? { text: page.articleText, title: page.title } : null;
};

async function plainHtml(url: string): Promise<string | null> {
  const target = new URL(url);
  if (!(await robotsAllows(target))) return null;
  const response = await fetchSourceHttp(target, { accept: "text/html" });
  return parseHtmlArticle(response.body, response.finalUrl || url).text;
}

/** Idempotent: an item that already has an article is left alone. Never throws for provider or network errors. */
export async function enrichSourceItem(tenantId: string, sourceItemId: string, deps: EnrichDeps = {}): Promise<EnrichResult> {
  const item = await prisma.sourceItem.findFirst({
    where: { id: sourceItemId, tenantId },
    select: { id: true, canonicalUrl: true, sourceUrl: true, cleanedText: true, source: { select: { siteId: true } } },
  });
  if (!item) return "missing";
  if ((item.cleanedText?.length ?? 0) >= MIN_ARTICLE_CHARS) return "complete";
  const url = item.canonicalUrl || item.sourceUrl;
  if (!url) return "unchanged";
  const extract = deps.extract ?? crawl4ai(tenantId, item.source?.siteId ?? null, deps.fetchImpl);
  const save = async (text: string, via: EnrichResult) => {
    await prisma.sourceItem.update({ where: { id: item.id }, data: { rawText: text, cleanedText: text } });
    structuredEvent("source_item.enriched", { tenantId, sourceItemId, via, chars: text.length });
    return via;
  };
  try {
    const page = await extract(url);
    if (page?.text && page.text.length > (item.cleanedText?.length ?? 0)) return await save(page.text, "crawl4ai");
  } catch (error) {
    structuredEvent("source_item.enrich_crawl4ai_failed", { tenantId, sourceItemId, error: error instanceof Error ? error.message : String(error) }, "warn");
  }
  try {
    const text = await (deps.fetchHtml ?? plainHtml)(url);
    if (text && text.length > (item.cleanedText?.length ?? 0)) return await save(text, "html");
  } catch (error) {
    structuredEvent("source_item.enrich_html_failed", { tenantId, sourceItemId, error: error instanceof Error ? error.message : String(error) }, "warn");
  }
  return "unchanged";
}
