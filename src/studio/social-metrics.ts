import type { SocialChannel } from "@prisma/client";
import { getPrismaClient } from "../infrastructure/db/prisma";
import { getNumberEnv } from "../shared/utils/env";
import { structuredEvent } from "../shared/utils/logger";
import { getSocialIntegrationProvider } from "./social-provider";
import { freshAccountCredentials } from "./social-connections";
import { getPlatformCapabilities } from "./social-capabilities";
import { runDailySocialOptimizations } from "./social-optimizer";
import { SOCIAL_CHANNELS } from "./social-types";

const prisma = getPrismaClient();

const FIGURES = ["impressions", "reach", "likes", "comments", "shares", "saves", "clicks"] as const;
type Figure = (typeof FIGURES)[number];
const WINDOW_DAYS = 30;
const DRY_RUN_PREFIX = "dryrun-";
/** After this many failed reads in a row a post is left alone until someone forces a sync. */
export const METRICS_MAX_FAILURES = 5;
/** Providers that can read figures; which networks they can read comes from the capability table. */
const READABLE_PROVIDERS = ["direct", "ayrshare"];
const canRead = (channel: string, provider: string | null) => getPlatformCapabilities(channel as never, provider).operations.metrics === "supported";
const READABLE_CHANNELS = SOCIAL_CHANNELS.filter((channel) => READABLE_PROVIDERS.some((provider) => canRead(channel, provider)));

/** Each failed read in a row doubles the wait before the next try. */
export function metricsRetryDelay(interval: number, failures: number): number {
  return interval * 2 ** Math.min(failures, 4);
}

function leadingFailures(reads: Array<{ error: string | null }>): number {
  const firstGood = reads.findIndex((read) => !read.error);
  return firstGood === -1 ? reads.length : firstGood;
}

/** How long a read stays fresh; a post is read again once it is older. */
export function socialMetricsInterval(): number {
  return Math.max(15 * 60_000, getNumberEnv("SOCIAL_METRICS_INTERVAL_MS", 6 * 60 * 60_000));
}

/**
 * Reads engagement for published social posts of the last 30 days whose last
 * read is older than the interval (all of them with `force`). Only accounts
 * connected through a provider (direct OAuth or Ayrshare) can be read;
 * simulated (dry-run) publications are skipped.
 */
export async function syncSocialMetrics(input: { tenantId?: string; siteId?: string; force?: boolean; limit?: number; now?: Date } = {}) {
  const now = input.now ?? new Date();
  const candidates = await prisma.publication.findMany({
    where: {
      ...(input.tenantId ? { tenantId: input.tenantId } : {}),
      ...(input.siteId ? { socialContent: { is: { project: { siteId: input.siteId } } } } : {}),
      channel: { in: READABLE_CHANNELS },
      status: "published",
      socialContentId: { not: null },
      externalId: { not: null },
      NOT: { externalId: { startsWith: DRY_RUN_PREFIX } },
      publishedAt: { gte: new Date(now.getTime() - WINDOW_DAYS * 86_400_000) },
      account: { is: { provider: { in: ["direct", "ayrshare"] } } },
    },
    include: { account: true, socialMetrics: { orderBy: { fetchedAt: "desc" }, take: METRICS_MAX_FAILURES, select: { fetchedAt: true, error: true } } },
    orderBy: { publishedAt: "desc" },
    take: 200,
  });
  const interval = socialMetricsInterval();
  const due = candidates
    .filter((publication) => {
      if (!canRead(publication.channel, publication.account?.provider ?? null)) return false;
      if (input.force) return true;
      const last = publication.socialMetrics[0];
      if (!last) return true;
      const failures = leadingFailures(publication.socialMetrics);
      return failures < METRICS_MAX_FAILURES && now.getTime() - last.fetchedAt.getTime() >= metricsRetryDelay(interval, failures);
    })
    .slice(0, input.limit ?? 20);
  let synced = 0;
  let failed = 0;
  for (const publication of due) {
    const account = publication.account!;
    try {
      const provider = getSocialIntegrationProvider(account.provider);
      const credentials = await freshAccountCredentials(account);
      if (!credentials || !provider.fetchMetrics) throw new Error("social_metrics_unavailable");
      const { raw, ...figures } = await provider.fetchMetrics(publication.externalId!, credentials, account);
      await prisma.socialPostMetric.create({
        data: { tenantId: publication.tenantId, publicationId: publication.id, fetchedAt: now, ...figures, raw: (raw ?? undefined) as never },
      });
      synced += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await prisma.socialPostMetric.create({ data: { tenantId: publication.tenantId, publicationId: publication.id, fetchedAt: now, error: message.slice(0, 500) } });
      structuredEvent("social.metrics.failed", { publicationId: publication.id, platform: account.platform, error: message.slice(0, 200) }, "warn");
      failed += 1;
    }
  }
  return { synced, failed, waiting: candidates.length - due.length };
}

let lastScheduledSync = 0;

/** Called from the scheduler tick: at most one bounded sync every 15 minutes, never throws. */
export async function maybeSyncSocialMetrics(now = Date.now()): Promise<void> {
  if (now - lastScheduledSync < 15 * 60_000) return;
  lastScheduledSync = now;
  try {
    const result = await syncSocialMetrics();
    if (result.synced || result.failed) structuredEvent("social.metrics.synced", result);
  } catch (error) {
    structuredEvent("social.metrics.sync_failed", { error: error instanceof Error ? error.message : String(error) }, "warn");
  }
  await runDailySocialOptimizations(new Date(now)).catch((error) => {
    structuredEvent("social.optimization.failed", { error: error instanceof Error ? error.message : String(error) }, "warn");
  });
}

/** Published posts of a site with their latest successful read and the totals across them. */
export async function getSiteSocialMetrics(tenantId: string, siteId: string, channel?: SocialChannel) {
  const publications = await prisma.publication.findMany({
    where: {
      tenantId,
      status: "published",
      socialContent: { is: { project: { siteId }, ...(channel ? { channel } : {}) } },
    },
    include: {
      account: { select: { displayName: true, provider: true } },
      socialContent: { select: { id: true, title: true, channel: true, contentType: true, project: { select: { title: true } } } },
      // shortcut: the latest read with figures is looked up among the last five; after five failed reads in a row the post shows none.
      socialMetrics: { orderBy: { fetchedAt: "desc" }, take: 5 },
    },
    orderBy: { publishedAt: "desc" },
    take: 100,
  });
  // null = no read reported it; a real zero stays 0.
  const totals = Object.fromEntries(FIGURES.map((figure) => [figure, null])) as Record<Figure, number | null>;
  let measured = 0;
  let syncedAt: Date | null = null;
  const posts = publications.map((publication) => {
    const latest = publication.socialMetrics.find((metric) => !metric.error) ?? null;
    const lastRead = publication.socialMetrics[0] ?? null;
    if (latest) {
      measured += 1;
      for (const figure of FIGURES) if (latest[figure] !== null) totals[figure] = (totals[figure] ?? 0) + latest[figure]!;
    }
    if (lastRead && (!syncedAt || lastRead.fetchedAt > syncedAt)) syncedAt = lastRead.fetchedAt;
    const social = publication.socialContent!;
    return {
      publicationId: publication.id,
      socialContentId: social.id,
      channel: social.channel,
      contentType: social.contentType,
      title: social.title || social.project.title,
      publishedAt: publication.publishedAt,
      externalUrl: publication.externalUrl,
      account: publication.account?.displayName ?? null,
      simulated: Boolean(publication.externalId?.startsWith(DRY_RUN_PREFIX)),
      readable: canRead(social.channel, publication.account?.provider ?? null),
      fetchedAt: latest?.fetchedAt ?? null,
      metrics: latest ? Object.fromEntries(FIGURES.map((figure) => [figure, latest[figure]])) as Record<Figure, number | null> : null,
      lastError: lastRead?.error ?? null,
    };
  });
  return { syncedAt, published: posts.length, measured, totals, posts, intervalMs: socialMetricsInterval() };
}
