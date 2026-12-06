import type { SocialPostMetrics } from "./social-provider";

const count = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null);
const sum = (...values: Array<number | null>): number | null =>
  values.some((value) => value !== null) ? values.reduce<number>((total, value) => total + (value ?? 0), 0) : null;
const first = (source: Record<string, unknown>, ...keys: string[]): number | null => {
  for (const key of keys) {
    const value = count(source[key]);
    if (value !== null) return value;
  }
  return null;
};

/** X API v2 `GET /2/tweets/:id?tweet.fields=public_metrics`. Link clicks are not public. */
export function parseXMetrics(body: unknown): SocialPostMetrics {
  const metrics = ((body as { data?: { public_metrics?: Record<string, unknown> } } | null)?.data?.public_metrics ?? {}) as Record<string, unknown>;
  return {
    impressions: count(metrics.impression_count),
    reach: null,
    likes: count(metrics.like_count),
    comments: count(metrics.reply_count),
    shares: sum(count(metrics.retweet_count), count(metrics.quote_count)),
    saves: count(metrics.bookmark_count),
    clicks: null,
    raw: metrics,
  };
}

/** Instagram Graph `GET /{media-id}/insights`: each metric is `{ name, values: [{ value }] }` or `{ name, total_value: { value } }`. */
export function parseInstagramInsights(body: unknown): SocialPostMetrics {
  const data = (body as { data?: Array<{ name?: string; values?: Array<{ value?: unknown }>; total_value?: { value?: unknown } }> } | null)?.data ?? [];
  const values = new Map(data.map((item) => [item.name, count(item.values?.[0]?.value ?? item.total_value?.value)]));
  return {
    impressions: values.get("views") ?? values.get("impressions") ?? null,
    reach: values.get("reach") ?? null,
    likes: values.get("likes") ?? null,
    comments: values.get("comments") ?? null,
    shares: values.get("shares") ?? null,
    saves: values.get("saved") ?? null,
    clicks: null,
    raw: { data },
  };
}

/**
 * Ayrshare `POST /analytics/post` answers per platform (`twitter`, `instagram`)
 * with an `analytics` object whose field names differ by network.
 * shortcut: field names follow Ayrshare's docs, not checked against a live account; extend the key lists if a figure stays empty.
 */
export function parseAyrshareAnalytics(body: unknown, platform: string): SocialPostMetrics {
  const analytics = ((body as Record<string, { analytics?: Record<string, unknown> }> | null)?.[platform]?.analytics ?? {}) as Record<string, unknown>;
  return {
    impressions: first(analytics, "impressionCount", "impressionsCount", "impressions", "viewsCount", "views"),
    reach: first(analytics, "reachCount", "reach"),
    likes: first(analytics, "likeCount", "likesCount", "likes"),
    comments: first(analytics, "replyCount", "commentsCount", "commentCount", "comments"),
    shares: sum(first(analytics, "retweetCount", "sharesCount", "shareCount", "shares"), first(analytics, "quoteCount")),
    saves: first(analytics, "bookmarkCount", "savedCount", "saved"),
    clicks: first(analytics, "urlLinkClicks", "linkClicks", "clicks"),
    raw: analytics,
  };
}
