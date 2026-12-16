import type { SocialChannel } from "@prisma/client";
import { getPrismaClient } from "../infrastructure/db/prisma";
import { resolveSocialStrategy } from "./social-strategy";
import type { SocialDimensions } from "./social-types";

const prisma = getPrismaClient();

export const ANALYTICS_GROUPS = ["channel", "campaign", "intent", "format", "pillar", "prompt_version", "audience", "hour", "weekday", "cta", "objective"] as const;
export type AnalyticsGroup = (typeof ANALYTICS_GROUPS)[number];

export const FIGURES = ["impressions", "reach", "likes", "comments", "shares", "saves", "clicks"] as const;
export type Figure = (typeof FIGURES)[number];
const INTERACTIONS = ["likes", "comments", "shares", "saves"] as const;

/** "estimated" is only for values derived from a partial base; "unavailable" means the network does not report it. */
export type MetricStatus = "measured" | "estimated" | "unavailable" | "insufficient_data";
export type MetricCell = { value: number | null; status: MetricStatus; /** Posts the value is computed from. */ samples: number };
export type AnalyticsGroupResult = { key: string; label: string; posts: number; measured: number; metrics: Record<string, MetricCell> };

const DRY_RUN_PREFIX = "dryrun-";
const NONE = "none";
const WEEKDAY_LABELS: Record<string, string> = { mon: "Lunes", tue: "Martes", wed: "Miércoles", thu: "Jueves", fri: "Viernes", sat: "Sábado", sun: "Domingo" };
const UNAVAILABLE: MetricCell = { value: null, status: "unavailable", samples: 0 };

export type SocialPostRow = {
  publicationId: string;
  channel: SocialChannel;
  publishedAt: Date | null;
  contentType: string;
  campaignId: string | null;
  promptVersionId: string | null;
  dimensions: Partial<SocialDimensions>;
  /** The latest read that has figures; null when the post was never read. */
  figures: Record<Figure, number | null> | null;
};

/** Published, real (not dry-run) posts of a site in a period, each with the latest good read of its figures. */
export async function loadSocialPostRows(tenantId: string, siteId: string, filter: { channel?: SocialChannel; from: Date; to: Date }): Promise<SocialPostRow[]> {
  const publications = await prisma.publication.findMany({
    where: {
      tenantId,
      status: "published",
      publishedAt: { gte: filter.from, lte: filter.to },
      socialContent: { is: { tenantId, project: { siteId }, ...(filter.channel ? { channel: filter.channel } : {}) } },
    },
    include: {
      socialContent: { select: { channel: true, contentType: true, dimensions: true, promptPresetVersionId: true } },
      // shortcut: the good read is looked up among the last five; after five failed reads in a row the post counts as unread.
      socialMetrics: { orderBy: { fetchedAt: "desc" }, take: 5 },
    },
    orderBy: { publishedAt: "desc" },
    take: 5000,
  });
  return publications
    .filter((publication) => publication.socialContent && !publication.externalId?.startsWith(DRY_RUN_PREFIX))
    .map((publication) => {
      const social = publication.socialContent!;
      const dimensions = (social.dimensions ?? {}) as Partial<SocialDimensions>;
      const read = publication.socialMetrics.find((metric) => !metric.error);
      return {
        publicationId: publication.id,
        channel: social.channel,
        publishedAt: publication.publishedAt,
        contentType: social.contentType,
        campaignId: dimensions.campaignId ?? publication.campaignId,
        promptVersionId: social.promptPresetVersionId,
        dimensions,
        figures: read ? Object.fromEntries(FIGURES.map((figure) => [figure, read[figure]])) as Record<Figure, number | null> : null,
      };
    });
}

/** The group key of a post, as a string ("none" when the post has no value for it). */
export function groupKeyOf(row: SocialPostRow, groupBy: AnalyticsGroup, timeZone = "UTC"): string {
  const { dimensions } = row;
  switch (groupBy) {
    case "channel": return row.channel;
    case "campaign": return row.campaignId ?? NONE;
    case "intent": return dimensions.intent ?? NONE;
    case "format": return dimensions.format ?? row.contentType;
    case "pillar": return dimensions.pillar ?? NONE;
    case "prompt_version": return row.promptVersionId ?? NONE;
    case "audience": return dimensions.audience ?? NONE;
    case "cta": return dimensions.cta ?? NONE;
    case "objective": return dimensions.objective ?? NONE;
    case "hour":
    case "weekday": {
      if (!row.publishedAt) return NONE;
      const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(row.publishedAt);
      if (groupBy === "hour") return parts.find((part) => part.type === "hour")!.value.padStart(2, "0");
      return parts.find((part) => part.type === "weekday")!.value.toLowerCase().slice(0, 3);
    }
  }
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** Interactions over impressions of one post; null when either side is unknown. */
function interactionsOf(figures: Record<Figure, number | null>): number | null {
  const known = INTERACTIONS.map((figure) => figures[figure]).filter((value): value is number => value !== null);
  return known.length ? sum(known) : null;
}

/** One cell per figure plus the derived engagement rate, for the posts of one group. */
export function summarizeRows(rows: SocialPostRow[], minSamples: number): Record<string, MetricCell> {
  const reads = rows.filter((row) => row.figures);
  const cells: Record<string, MetricCell> = {};
  for (const figure of FIGURES) {
    const values = reads.map((row) => row.figures![figure]).filter((value): value is number => value !== null);
    cells[figure] = values.length === 0
      ? { value: null, status: reads.length === 0 ? "insufficient_data" : "unavailable", samples: 0 }
      : { value: sum(values), status: values.length < minSamples ? "insufficient_data" : "measured", samples: values.length };
  }
  const eligible = reads.filter((row) => (row.figures!.impressions ?? 0) > 0 && interactionsOf(row.figures!) !== null);
  if (eligible.length === 0) {
    cells.engagement_rate = { value: null, status: reads.length === 0 ? "insufficient_data" : "unavailable", samples: 0 };
  } else {
    const rate = sum(eligible.map((row) => interactionsOf(row.figures!)!)) / sum(eligible.map((row) => row.figures!.impressions!));
    // Posts read without impressions, or missing some interaction figure, leave the base partial: the rate is then an estimate.
    const partial = eligible.length < reads.length || eligible.some((row) => INTERACTIONS.some((figure) => row.figures![figure] === null));
    cells.engagement_rate = { value: rate, status: eligible.length < minSamples ? "insufficient_data" : partial ? "estimated" : "measured", samples: eligible.length };
  }
  // No code reads site traffic by referrer or UTM, nor follower counts, so they are never guessed.
  cells.website_visits = { ...UNAVAILABLE };
  cells.follower_growth = { ...UNAVAILABLE };
  return cells;
}

/** The score the optimizer compares: engagement rate, or the mean per post of a count figure. Null when nothing was measured. */
export function scoreRows(rows: SocialPostRow[], metric: string): { samples: number; score: number } | null {
  const reads = rows.filter((row) => row.figures);
  if (metric === "engagement_rate") {
    const eligible = reads.filter((row) => (row.figures!.impressions ?? 0) > 0 && interactionsOf(row.figures!) !== null);
    return eligible.length ? { samples: eligible.length, score: sum(eligible.map((row) => interactionsOf(row.figures!)!)) / sum(eligible.map((row) => row.figures!.impressions!)) } : null;
  }
  const values = reads.map((row) => row.figures![metric as Figure]).filter((value): value is number => value !== null);
  return values.length ? { samples: values.length, score: sum(values) / values.length } : null;
}

export type SocialAnalytics = { groups: AnalyticsGroupResult[]; minSamples: number };

export async function getSocialAnalytics(
  tenantId: string,
  siteId: string,
  opts: { channel?: SocialChannel; from: Date; to: Date; groupBy: AnalyticsGroup; minSamples?: number },
): Promise<SocialAnalytics> {
  const minSamples = opts.minSamples ?? (await resolveSocialStrategy(tenantId, siteId, { channel: opts.channel })).config.optimization.minSamples;
  const rows = await loadSocialPostRows(tenantId, siteId, opts);
  const timeZone = (await prisma.siteSocialSettings.findUnique({ where: { siteId }, select: { timezone: true } }))?.timezone ?? "UTC";
  const byKey = new Map<string, SocialPostRow[]>();
  for (const row of rows) {
    const key = groupKeyOf(row, opts.groupBy, timeZone);
    byKey.set(key, [...(byKey.get(key) ?? []), row]);
  }
  const campaignNames = opts.groupBy === "campaign"
    ? new Map((await prisma.campaign.findMany({ where: { tenantId, id: { in: [...byKey.keys()].filter((key) => key !== NONE) } }, select: { id: true, name: true } })).map((campaign) => [campaign.id, campaign.name]))
    : new Map<string, string>();
  const groups = [...byKey].map(([key, group]) => ({
    key,
    label: key === NONE ? "Sin definir" : campaignNames.get(key) ?? (opts.groupBy === "weekday" ? WEEKDAY_LABELS[key] : opts.groupBy === "hour" ? `${key}:00` : key),
    posts: group.length,
    measured: group.filter((row) => row.figures).length,
    metrics: summarizeRows(group, minSamples),
  }));
  groups.sort((a, b) => b.posts - a.posts || a.key.localeCompare(b.key));
  return { groups, minSamples };
}
