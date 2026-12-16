import { Prisma } from "@prisma/client";
import type { EditorialPlan, SocialChannel, SocialContentType } from "@prisma/client";
import { getPrismaClient } from "../infrastructure/db/prisma";
import { structuredEvent } from "../shared/utils/logger";
import { notifyOperators } from "./notifications";
import { createOperation } from "./operations";
import { recordDecision } from "./social-decisions";
import {
  buildSocialSlots,
  distributionStatus,
  normalizeTopic,
  planSocialPosts,
  type DistributionRow,
  type PlanInput,
  type PlannedPost,
  type PlannerHistory,
} from "./social-planner";
import { getChannelPolicy, getPostBlockers, isEmergencyStopped, nextFreeSocialSlot } from "./social-policy";
import { requiresImage, textSimilarity } from "./social-quality";
import { supportsFormat } from "./social-capabilities";
import { discoverSocialTopics } from "./social-generation";
import { expectedMetricFor, listActiveCampaigns, resolveSocialStrategy } from "./social-strategy";
import {
  SOCIAL_CHANNELS,
  type DecisionReason,
  type EffectiveChannelPolicy,
  type EvidenceRef,
  type ResolvedSocialStrategy,
  type SocialDimensions,
  type SocialPlanMeta,
  type SocialPostOverrides,
} from "./social-types";
import { utcMinute } from "../shared/utils/text";

const prisma = getPrismaClient();

export const SOCIAL_PLAN_HORIZON_DAYS = 7;
/** An approved plan item is written this long before its slot. */
export const START_LEAD_HOURS = 24;
const HISTORY_DAYS = 60;
const DAY_MS = 86_400_000;
const TOPIC_BATCH = 8;
const TOPIC_DISCOVERY_EVERY_MS = DAY_MS;
const START_PER_CHANNEL = 20;
/** An approved item this much past its slot is closed, not written: after a long pause it would publish stale content. */
const LATE_CLOSE_HOURS = 24;
const PLAN_LOCK = 41_001;
const FORMAT_IDS: SocialContentType[] = ["x_post", "x_thread", "instagram_caption", "instagram_story", "social_post", "instagram_carousel", "facebook_post"];
const BACKLOG_TYPE = "social_topic";
const OPEN_BACKLOG = { in: ["proposed", "approved"] as Array<"proposed" | "approved"> };

const FORMATS_OF: Record<SocialChannel, SocialContentType[]> = {
  x: ["x_post", "x_thread"],
  instagram: ["instagram_carousel", "instagram_story", "instagram_caption", "social_post"],
  facebook: ["facebook_post", "social_post"],
};
/** With no connected account a person posts by hand, so any format of the network can still be written; with one, the connection decides. */
const canWrite = (channel: SocialChannel, provider: string | null, format: SocialContentType) =>
  FORMATS_OF[channel].includes(format) && (provider === null || supportsFormat(channel, provider, format));

/** The marker of a social plan. The website planner only reads `channel: "website"` items, so these never reach it. */
const SOCIAL_PLAN: Prisma.EditorialPlanWhereInput = { configuration: { path: ["kind"], equals: "social" } };

type ItemSource = PlannedPost["source"];
type ItemMeta = {
  social?: SocialPlanMeta;
  source?: ItemSource;
  brief?: string;
  url?: string | null;
  backlog?: { pillar: string | null; intent: string | null; brief: string; evidence?: EvidenceRef[] };
};
const readMeta = (metadata: unknown): ItemMeta => (metadata && typeof metadata === "object" && !Array.isArray(metadata) ? (metadata as ItemMeta) : {});
const asJson = (value: unknown) => value as Prisma.InputJsonValue;
const monthKeyOf = (date: Date) => date.toISOString().slice(0, 7);
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

// ---------------------------------------------------------------- the monthly plan

/** One plan per site and month. Created under an advisory lock so two ticks never make two. */
export async function ensureSocialPlan(tenantId: string, siteId: string, date: Date): Promise<EditorialPlan> {
  const month = monthKeyOf(date);
  const find = (client: Prisma.TransactionClient | typeof prisma) => client.editorialPlan.findFirst({
    where: { tenantId, siteId, AND: [SOCIAL_PLAN, { configuration: { path: ["month"], equals: month } }] },
    orderBy: { createdAt: "asc" },
  });
  const existing = await find(prisma);
  if (existing) return existing;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${PLAN_LOCK}::int, hashtext(${`${siteId}:${month}`}))`;
    return (await find(tx)) ?? tx.editorialPlan.create({
      data: {
        tenantId,
        siteId,
        name: `Redes sociales ${month}`,
        status: "ready",
        dateFrom: new Date(`${month}-01T00:00:00Z`),
        dateTo: new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0, 23, 59, 59)),
        channels: [...SOCIAL_CHANNELS],
        timezone: "UTC",
        objective: "Redes sociales",
        configuration: { kind: "social", month },
      },
    });
  });
}

// ---------------------------------------------------------------- state the planner reads

const settled = { notIn: ["rejected", "canceled"] as Array<"rejected" | "canceled"> };

async function loadPlanInput(
  tenantId: string,
  siteId: string,
  channel: SocialChannel,
  now: Date,
  strategy: ResolvedSocialStrategy,
  provider: string | null,
  horizonDays: number,
): Promise<{ input: PlanInput; occupied: Date[] }> {
  const { config } = strategy;
  const since = new Date(now.getTime() - HISTORY_DAYS * DAY_MS);
  const [items, loose, publications, articles, news, campaigns] = await Promise.all([
    prisma.editorialPlanItem.findMany({
      where: { tenantId, siteId, channel: { in: [...SOCIAL_CHANNELS] }, plan: SOCIAL_PLAN, OR: [{ scheduledFor: { gte: since } }, { scheduledFor: null, contentType: BACKLOG_TYPE }] },
      select: { id: true, channel: true, scheduledFor: true, status: true, title: true, topic: true, contentType: true, metadata: true, socialContent: { select: { body: true } } },
      take: 2000,
    }),
    prisma.socialContent.findMany({
      where: { tenantId, planItemId: null, createdAt: { gte: since }, editorialStatus: { not: "rejected" }, project: { siteId }, OR: [{ threadPosition: null }, { threadPosition: 0 }] },
      select: { channel: true, createdAt: true, body: true, title: true, dimensions: true, projectId: true, project: { select: { origin: true } } },
      take: 500,
    }),
    prisma.publication.findMany({
      where: {
        tenantId, siteId, channel, status: { notIn: ["canceled", "failed", "deleted", "unpublished", "draft"] }, scheduledFor: { gte: new Date(now.getTime() - DAY_MS) },
        OR: [{ socialContentId: null }, { socialContent: { planItemId: null } }],
      },
      select: { scheduledFor: true },
    }),
    prisma.publication.findMany({
      where: { tenantId, siteId, channel: "website", status: "published", publishedAt: { not: null }, project: { origin: { not: "social" }, deletedAt: null } },
      orderBy: { publishedAt: "desc" },
      take: 80,
      select: { projectId: true, versionId: true, publishedAt: true, externalUrl: true, project: { select: { title: true } }, version: { select: { title: true, contentImage: { select: { storagePath: true } } } } },
    }),
    prisma.sourceItem.findMany({
      where: {
        tenantId, source: { siteId }, processingStatus: { notIn: ["rejected", "duplicate", "failed"] },
        OR: [{ publishedAt: { gte: new Date(now.getTime() - config.sources.maxAgeDays * DAY_MS) } }, { publishedAt: null, discoveredAt: { gte: new Date(now.getTime() - config.sources.maxAgeDays * DAY_MS) } }],
      },
      orderBy: { discoveredAt: "desc" },
      take: 40,
      select: { id: true, title: true, canonicalUrl: true, sourceUrl: true, publishedAt: true, discoveredAt: true, categories: true },
    }),
    listActiveCampaigns(tenantId, siteId, now, channel),
  ]);

  const history: PlannerHistory[] = [];
  const occupied: Date[] = publications.flatMap((row) => (row.scheduledFor ? [row.scheduledFor] : []));
  const backlog: PlanInput["candidates"]["backlog"] = [];
  const pillarIds = new Set(config.pillars.map((pillar) => pillar.id));
  for (const item of items) {
    const meta = readMeta(item.metadata);
    const social = item.channel as SocialChannel;
    if (!item.scheduledFor) {
      if (item.channel === channel && item.contentType === BACKLOG_TYPE && OPEN_BACKLOG.in.includes(item.status as "proposed" | "approved")) {
        const entry = meta.backlog;
        backlog.push({ id: item.id, topic: item.topic ?? item.title, pillar: entry?.pillar && pillarIds.has(entry.pillar) ? entry.pillar : null, intent: entry?.intent ?? null, brief: entry?.brief ?? item.title, evidence: entry?.evidence });
      }
      continue;
    }
    if (item.channel === channel) occupied.push(item.scheduledFor);
    if (item.status === "rejected" || item.status === "canceled") continue;
    history.push({
      channel: social,
      at: item.scheduledFor,
      topic: meta.social?.dimensions.topic ?? item.topic ?? item.title,
      text: item.socialContent?.body || item.title,
      articleId: meta.source?.articleId ?? null,
      dimensions: meta.social?.dimensions ?? {},
    });
  }
  for (const row of loose) {
    const dimensions = (row.dimensions ?? {}) as Partial<SocialDimensions>;
    history.push({
      channel: row.channel,
      at: row.createdAt,
      topic: dimensions.topic ?? row.title ?? row.body.slice(0, 100),
      text: row.body,
      articleId: row.project.origin === "social" ? null : row.projectId,
      dimensions,
    });
  }

  const seen = new Set<string>();
  const input: PlanInput = {
    channel,
    slots: buildSocialSlots({ cadence: config.cadence, from: now, days: horizonDays, occupied }),
    strategy: config,
    supportedFormats: FORMAT_IDS.filter((format) => canWrite(channel, provider, format)),
    history,
    candidates: {
      articles: articles.flatMap((row) => {
        if (seen.has(row.projectId) || !row.publishedAt) return [];
        seen.add(row.projectId);
        return [{ id: row.projectId, title: row.version?.title || row.project.title, url: row.externalUrl, publishedAt: row.publishedAt, topics: [], projectId: row.projectId, versionId: row.versionId, hasImage: Boolean(row.version?.contentImage?.storagePath) }];
      }),
      news: news.map((row) => {
        const url = row.canonicalUrl ?? row.sourceUrl;
        return { id: row.id, title: row.title, url, publishedAt: row.publishedAt ?? row.discoveredAt, topics: Array.isArray(row.categories) ? row.categories.map(String) : [], evidence: [{ type: "source_item" as const, id: row.id, title: row.title, url }] };
      }),
      campaigns: campaigns.map((campaign) => ({ id: campaign.id, name: campaign.name, kind: campaign.meta.kind, priority: campaign.meta.priority, topics: campaign.meta.topics, url: campaign.meta.url ?? null, description: campaign.description })),
      backlog,
    },
    seed: `${tenantId}:${siteId}:${channel}`,
    now,
  };
  return { input, occupied };
}

/** The strategy for a site and channel, with the own strategy of the most important active campaign laid on top. */
async function strategyFor(tenantId: string, siteId: string, channel: SocialChannel, now: Date) {
  const campaigns = await listActiveCampaigns(tenantId, siteId, now, channel);
  const lead = [...campaigns].sort((a, b) => b.meta.priority - a.meta.priority)[0];
  return resolveSocialStrategy(tenantId, siteId, { channel, campaignId: lead?.id ?? null, now });
}

// ---------------------------------------------------------------- preview

const DIMENSIONS = ["objective", "intent", "audience", "pillar", "funnel", "format", "origin"] as const;

/** What the strategy would plan for the next two weeks. Reads only: nothing is saved and no model is called. */
export async function previewSocialPlan(tenantId: string, siteId: string, channel: SocialChannel, now = new Date()): Promise<{ posts: PlannedPost[]; distribution: Record<string, DistributionRow[]> }> {
  const [strategy, policy] = await Promise.all([strategyFor(tenantId, siteId, channel, now), getChannelPolicy(tenantId, siteId, channel, { now })]);
  const { input } = await loadPlanInput(tenantId, siteId, channel, now, strategy, policy.account?.provider ?? null, 14);
  const posts = planSocialPosts(input);
  const { config } = strategy;
  const weights: Record<(typeof DIMENSIONS)[number], Array<{ id: string; weight: number }>> = {
    objective: [config.objectives.primary, ...config.objectives.secondary].map((id, index) => ({ id, weight: index === 0 ? 3 : 1 })),
    intent: config.intents,
    audience: config.audiences,
    pillar: config.pillars,
    funnel: config.funnel,
    format: config.formats.filter((entry) => input.supportedFormats.includes(entry.id)),
    origin: config.origins,
  };
  const distribution = Object.fromEntries(DIMENSIONS.map((name) => {
    const actual: Record<string, number> = {};
    for (const post of posts) {
      const value = post.dimensions?.[name];
      if (value) actual[value] = (actual[value] ?? 0) + 1;
    }
    return [name, distributionStatus(Object.fromEntries(weights[name].map((entry) => [entry.id, entry.weight])), actual)];
  }));
  return { posts, distribution };
}

// ---------------------------------------------------------------- planning

const itemData = (tenantId: string, siteId: string, planId: string, channel: SocialChannel, post: PlannedPost) => {
  const dimensions = post.dimensions!;
  const meta: ItemMeta = {
    social: { dimensions, evidence: post.evidence, reasons: post.reasons },
    source: post.source,
    brief: post.brief,
    url: post.url,
  };
  return {
    tenantId,
    planId,
    siteId,
    channel,
    scheduledFor: post.slot,
    title: dimensions.topic.slice(0, 280),
    topic: dimensions.topic,
    objective: dimensions.objective,
    audience: dimensions.audience,
    primaryIntent: dimensions.intent,
    funnelStage: dimensions.funnel,
    contentType: dimensions.format,
    newsOrEvergreen: dimensions.origin === "news" ? "news" : dimensions.origin === "evergreen" ? "evergreen" : null,
    cta: dimensions.cta,
    campaignId: dimensions.campaignId,
    // Not `projectId`: the website planner schedules an article by any plan item that points at its project.
    sourceItemId: post.source.sourceItemId,
    sourceEvidence: asJson(post.evidence),
    rationale: post.reasons.map((reason) => reason.detail).join(" "),
    // The approval is of the post, not of the plan: an approved item only gets a draft written.
    status: "approved" as const,
    approvalStatus: "approved",
    metadata: asJson(meta),
  };
};

/**
 * Fills the free slots of the next 7 days. A channel that is off, blocked, paused or still waiting for the migration
 * review plans nothing, so it can spend nothing either.
 */
export async function planSiteChannel(
  tenantId: string,
  siteId: string,
  channel: SocialChannel,
  now: Date,
  opts: { policy?: EffectiveChannelPolicy; manual?: boolean } = {},
): Promise<number> {
  const policy = opts.policy ?? await getChannelPolicy(tenantId, siteId, channel, { now });
  const stopped = policy.blockers.some((entry) => entry.code === "emergency_stop" || entry.code === "channel_disabled");
  if (opts.manual ? stopped : !(policy.automationEnabled && policy.generationAuthorized)) return 0;
  const strategy = await strategyFor(tenantId, siteId, channel, now);
  const { input } = await loadPlanInput(tenantId, siteId, channel, now, strategy, policy.account?.provider ?? null, SOCIAL_PLAN_HORIZON_DAYS);
  let planned = 0;
  const plans = new Map<string, EditorialPlan>();
  for (const post of planSocialPosts(input)) {
    if (post.empty || !post.dimensions) continue;
    const month = monthKeyOf(post.slot);
    if (!plans.has(month)) plans.set(month, await ensureSocialPlan(tenantId, siteId, post.slot));
    const plan = plans.get(month)!;
    const created = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${PLAN_LOCK}::int, hashtext(${`${siteId}:${channel}`}))`;
      // Another tick may have taken the slot between reading and now.
      if (await tx.editorialPlanItem.findFirst({ where: { tenantId, siteId, channel, scheduledFor: post.slot, plan: SOCIAL_PLAN }, select: { id: true } })) return false;
      const data = itemData(tenantId, siteId, plan.id, channel, post);
      let planItemId: string;
      if (post.source.backlogItemId) {
        const taken = await tx.editorialPlanItem.updateMany({
          where: { id: post.source.backlogItemId, tenantId, scheduledFor: null, contentType: BACKLOG_TYPE, status: OPEN_BACKLOG },
          data: { ...data, planId: undefined, tenantId: undefined, siteId: undefined, channel: undefined },
        });
        if (taken.count !== 1) return false;
        planItemId = post.source.backlogItemId;
      } else {
        planItemId = (await tx.editorialPlanItem.create({ data, select: { id: true } })).id;
      }
      await recordDecision({
        tenantId, siteId, channel, kind: "planned", planItemId,
        summary: `Planificada para ${utcMinute(post.slot)}: ${post.dimensions!.topic}`,
        snapshot: { strategy: strategy.versions, dimensions: post.dimensions!, evidence: post.evidence, scheduledFor: post.slot.toISOString(), reasons: post.reasons, automationMode: policy.effectiveMode },
      }, tx);
      return true;
    });
    if (created) planned += 1;
  }
  return planned;
}

// ---------------------------------------------------------------- topic backlog

/** Asks for new topics at most once a day per channel, and only when the strategy wants original or evergreen posts and none is left. */
async function topUpBacklog(tenantId: string, siteId: string, channel: SocialChannel, strategy: ResolvedSocialStrategy, now: Date): Promise<number> {
  const { config } = strategy;
  if (!config.origins.some((entry) => (entry.id === "original" || entry.id === "evergreen") && entry.weight > 0)) return 0;
  if (await prisma.editorialPlanItem.count({ where: { tenantId, siteId, channel, scheduledFor: null, contentType: BACKLOG_TYPE, status: OPEN_BACKLOG, plan: SOCIAL_PLAN } }) > 0) return 0;

  const plan = await ensureSocialPlan(tenantId, siteId, now);
  // The attempt is claimed before the model runs, so a failing call still counts as today's one.
  const claimed = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${PLAN_LOCK}::int, hashtext(${`${siteId}:discovery`}))`;
    const recent = await tx.editorialPlan.findMany({ where: { tenantId, siteId, ...SOCIAL_PLAN }, orderBy: { createdAt: "desc" }, take: 3, select: { configuration: true } });
    const last = Math.max(0, ...recent.map((row) => Date.parse(String(((row.configuration as { topicDiscovery?: Record<string, string> } | null)?.topicDiscovery ?? {})[channel] ?? "")) || 0));
    if (now.getTime() - last < TOPIC_DISCOVERY_EVERY_MS) return false;
    const current = await tx.editorialPlan.findUniqueOrThrow({ where: { id: plan.id }, select: { configuration: true } });
    const configuration = (current.configuration ?? {}) as { topicDiscovery?: Record<string, string> };
    await tx.editorialPlan.update({ where: { id: plan.id }, data: { configuration: asJson({ ...configuration, topicDiscovery: { ...configuration.topicDiscovery, [channel]: now.toISOString() } }) } });
    return true;
  });
  if (!claimed) return 0;

  // The model call is one budgeted attempt; its failure must not stop planning or writing.
  const topics = await discoverSocialTopics(tenantId, siteId, channel, TOPIC_BATCH).catch((error) => {
    structuredEvent("social.autopilot.discovery_failed", { tenantId, siteId, channel, error: errorText(error) }, "error");
    return [];
  });
  const known = (await prisma.editorialPlanItem.findMany({ where: { tenantId, siteId, plan: SOCIAL_PLAN, scheduledFor: { gte: new Date(now.getTime() - HISTORY_DAYS * DAY_MS) } }, select: { topic: true, title: true }, take: 500 })).map((item) => item.topic ?? item.title);
  const pillarIds = new Set(config.pillars.map((pillar) => pillar.id));
  const blocked = config.prohibited.topics.map(normalizeTopic).filter(Boolean);
  let created = 0;
  for (const entry of topics) {
    const topic = entry.topic.trim().slice(0, 280);
    if (!topic || blocked.some((word) => normalizeTopic(topic).includes(word))) continue;
    if (known.some((other) => textSimilarity(topic, other) >= config.originality.maxSimilarity)) continue;
    known.push(topic);
    await prisma.editorialPlanItem.create({
      data: {
        tenantId, planId: plan.id, siteId, channel, title: topic, topic, scheduledFor: null, contentType: BACKLOG_TYPE, status: "approved", approvalStatus: "approved",
        primaryIntent: entry.intent, metadata: asJson({ backlog: { pillar: entry.pillar && pillarIds.has(entry.pillar) ? entry.pillar : null, intent: entry.intent, brief: entry.brief } } satisfies ItemMeta),
      },
    });
    created += 1;
  }
  return created;
}

// ---------------------------------------------------------------- writing

export type StartEnqueue = (jobId: string, data: Record<string, unknown>) => Promise<unknown>;
const defaultEnqueue: StartEnqueue = async (jobId, data) => (await import("../infrastructure/queue/producer")).enqueueSocialJob(jobId, data);

const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Creates the post of an approved plan item and queues its writing. The unique `planItemId` makes a repeat harmless:
 * the second attempt finds the post and does nothing. Returns the new post id, or null when there was nothing to start.
 */
export async function startSocialPlanItem(tenantId: string, planItemId: string, opts: { enqueue?: StartEnqueue } = {}): Promise<string | null> {
  const item = await prisma.editorialPlanItem.findFirst({
    where: { id: planItemId, tenantId, plan: SOCIAL_PLAN, channel: { in: [...SOCIAL_CHANNELS] }, status: "approved", scheduledFor: { not: null } },
    include: { socialContent: { select: { id: true } }, site: { select: { id: true, locale: true } } },
  });
  if (!item || item.socialContent || !item.siteId || !item.site) return null;
  const channel = item.channel as SocialChannel;
  const meta = readMeta(item.metadata);
  const dimensions = meta.social?.dimensions;
  if (!dimensions) return null;
  const source = meta.source;
  const articleBased = (dimensions.origin === "article" || dimensions.origin === "repurpose") && source?.projectId && source.versionId;
  const article = articleBased
    ? await prisma.contentVersion.findFirst({ where: { id: source!.versionId!, tenantId, projectId: source!.projectId!, project: { siteId: item.siteId, deletedAt: null } }, select: { id: true, projectId: true } })
    : null;
  const id = crypto.randomUUID();
  const campaignId = dimensions.campaignId ? (await prisma.campaign.findFirst({ where: { id: dimensions.campaignId, tenantId }, select: { id: true } }))?.id ?? null : null;
  const strategy = await resolveSocialStrategy(tenantId, item.siteId, { channel, campaignId: dimensions.campaignId });
  const language = strategy.config.languages[0] ?? item.site.locale.slice(0, 2);
  const threadLength = dimensions.format === "x_thread" ? 4 : 1;
  let projectId: string;
  let versionId: string;
  try {
    ({ projectId, versionId } = await prisma.$transaction(async (tx) => {
      let target = article ? { projectId: article.projectId, versionId: article.id } : null;
      if (!target) {
        // A post without an article hangs from a pack that holds its brief. Origin "social" keeps it off the website.
        const brief = meta.brief?.trim() || dimensions.topic;
        const project = await tx.contentProject.create({
          data: { tenantId, siteId: item.siteId!, title: dimensions.topic.slice(0, 280), brief, goal: "social_pack", origin: "social", primaryLanguage: language, campaignId, metadata: asJson({ source: "social_autopilot", url: meta.url ?? null }) },
        });
        const evidence = (meta.social?.evidence ?? []).map((ref) => `<li>${escapeHtml(ref.title)}${ref.url ? ` (${escapeHtml(ref.url)})` : ""}</li>`).join("");
        const version = await tx.contentVersion.create({
          data: {
            tenantId, projectId: project.id, versionNumber: 1, status: "approved", title: dimensions.topic.slice(0, 280), excerpt: brief.slice(0, 500),
            bodyHtml: `<p>${escapeHtml(brief)}</p>${meta.url ? `<p>${escapeHtml(meta.url)}</p>` : ""}${evidence ? `<ul>${evidence}</ul>` : ""}`,
            approvedAt: new Date(), approvedBy: "automation/social",
          },
        });
        target = { projectId: project.id, versionId: version.id };
      }
      await tx.socialContent.create({
        data: {
          id, tenantId, ...target, channel, contentType: dimensions.format, body: "", generationStatus: "queued", editorialStatus: "draft",
          planItemId: item.id, dimensions: asJson(dimensions), ...(meta.social?.overrides ? { overrides: asJson(meta.social.overrides) } : {}),
          metadata: asJson({ topic: dimensions.topic, brief: meta.brief ?? dimensions.topic, sourceUrl: meta.url ?? null, evidence: meta.social?.evidence ?? [], ...(threadLength > 1 ? { threadLength } : {}) }),
        },
      });
      await tx.editorialPlanItem.update({ where: { id: item.id }, data: { status: "generating", contentGenerationStatus: "generating" } });
      return target;
    }));
  } catch (error) {
    // Unique planItemId: another tick already started this item.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
    throw error;
  }

  try {
    const jobId = `social-item-${item.id}`;
    const operation = await createOperation({ tenantId, siteId: item.siteId, type: "social_generation", initiatorUserId: null, entityType: "social_content", entityId: id, queueName: "queue_social", jobKey: jobId });
    await (opts.enqueue ?? defaultEnqueue)(jobId, { kind: "generate", jobId, tenantId, operationId: operation.id, projectId, versionId, threadLength, socialContentIds: [id], planItemId: item.id });
  } catch (error) {
    await prisma.socialContent.updateMany({ where: { id, tenantId }, data: { generationStatus: "failed", metadata: asJson({ topic: dimensions.topic, error: errorText(error) }) } });
    await prisma.editorialPlanItem.updateMany({ where: { id: item.id, tenantId }, data: { status: "review_required", contentGenerationStatus: "failed" } });
    throw error;
  }
  return id;
}

/** Starts the approved items due in the next 24 h on the channels that may write now, and closes those more than 24 h late. */
export async function startDueSocialItems(
  tenantId: string,
  siteId: string,
  now: Date,
  opts: { policies?: Map<SocialChannel, EffectiveChannelPolicy>; enqueue?: StartEnqueue } = {},
): Promise<number> {
  let started = 0;
  for (const channel of SOCIAL_CHANNELS) {
    const policy = opts.policies?.get(channel) ?? await getChannelPolicy(tenantId, siteId, channel, { now });
    if (!(policy.automationEnabled && policy.generationAuthorized)) continue;
    const lateBefore = new Date(now.getTime() - LATE_CLOSE_HOURS * 3_600_000);
    const stale = await prisma.editorialPlanItem.findMany({
      where: { tenantId, siteId, channel, plan: SOCIAL_PLAN, status: "approved", socialContent: { is: null }, scheduledFor: { not: null, lt: lateBefore } },
      orderBy: { scheduledFor: "asc" }, take: 200, select: { id: true, scheduledFor: true, metadata: true },
    });
    for (const item of stale) {
      const closed = await prisma.editorialPlanItem.updateMany({ where: { id: item.id, tenantId, status: "approved", socialContent: { is: null } }, data: { status: "canceled", approvalStatus: "rejected" } });
      if (!closed.count) continue;
      await recordDecision({
        tenantId, siteId, channel, kind: "rejected", planItemId: item.id,
        summary: "Se canceló este hueco: su hora pasó hace más de 24 horas y no se escribe a destiempo.",
        snapshot: { dimensions: readMeta(item.metadata).social?.dimensions, scheduledFor: item.scheduledFor?.toISOString() ?? null, reasons: [{ factor: "time_passed", detail: `Previsto para ${item.scheduledFor ? utcMinute(item.scheduledFor) : "antes"}; el límite de retraso es de ${LATE_CLOSE_HOURS} horas.` }] },
      });
    }
    const due = await prisma.editorialPlanItem.findMany({
      where: { tenantId, siteId, channel, plan: SOCIAL_PLAN, status: "approved", socialContent: { is: null }, scheduledFor: { gte: lateBefore, lte: new Date(now.getTime() + START_LEAD_HOURS * 3_600_000) } },
      orderBy: { scheduledFor: "asc" },
      take: START_PER_CHANNEL,
      select: { id: true },
    });
    for (const item of due) {
      try {
        if (await startSocialPlanItem(tenantId, item.id, { enqueue: opts.enqueue })) started += 1;
      } catch (error) {
        structuredEvent("social.autopilot.start_failed", { tenantId, siteId, planItemId: item.id, error: errorText(error) }, "error");
      }
    }
  }
  return started;
}

// ---------------------------------------------------------------- blocked posts

const RELEASE_LOOKAHEAD_DAYS = 60;

/**
 * Posts the release gate sent back to `ready` go back to the calendar once nothing blocks them, one per free slot of
 * the cadence so a long blockage never turns into a burst. Posts a person marked ready by hand are left alone.
 */
export async function reconcileBlockedPosts(tenantId: string, siteId: string, now: Date = new Date()): Promise<number> {
  const blocked = await prisma.publication.findMany({
    where: { tenantId, siteId, channel: { in: [...SOCIAL_CHANNELS] }, status: "ready", failureReason: "release_blocked", manualOverride: false, socialContentId: { not: null } },
    orderBy: [{ scheduledFor: "asc" }, { createdAt: "asc" }],
    take: 50,
    select: { id: true, channel: true },
  });
  let released = 0;
  const cadences = new Map<SocialChannel, { days: number[]; times: string[]; timezone: string; maxPerDay: number; minGapMinutes: number }>();
  for (const publication of blocked) {
    const channel = publication.channel as SocialChannel;
    const blockers = await getPostBlockers(publication.id, now);
    if (blockers.some((entry) => entry.severity !== "info")) continue;
    if (!cadences.has(channel)) cadences.set(channel, (await resolveSocialStrategy(tenantId, siteId, { channel, now })).config.cadence);
    const slot = await nextFreeSocialSlot(tenantId, siteId, channel, cadences.get(channel)!, now, publication.id);
    if (!slot || slot.getTime() > now.getTime() + RELEASE_LOOKAHEAD_DAYS * DAY_MS) continue;
    const moved = await prisma.publication.updateMany({
      where: { id: publication.id, tenantId, status: "ready", failureReason: "release_blocked", manualOverride: false },
      data: { status: "scheduled", scheduledFor: slot, failureReason: null, failureClass: null, lastError: null, nextRetryAt: null },
    });
    released += moved.count;
  }
  return released;
}

// ---------------------------------------------------------------- the tick

export async function runSocialAutopilotTick(now: Date = new Date()): Promise<{ planned: number; started: number; released: number }> {
  const totals = { planned: 0, started: 0, released: 0 };
  const sites = await prisma.site.findMany({ where: { tenant: { status: "active" } }, select: { id: true, tenantId: true }, orderBy: { id: "asc" } });
  for (const { id: siteId, tenantId } of sites) {
    // One failing site is reported once and never stops the others.
    try {
      if (await isEmergencyStopped(tenantId, siteId)) continue;
      const policies = new Map<SocialChannel, EffectiveChannelPolicy>();
      for (const channel of SOCIAL_CHANNELS) policies.set(channel, await getChannelPolicy(tenantId, siteId, channel, { now }));
      for (const [channel, policy] of policies) {
        if (!(policy.automationEnabled && policy.generationAuthorized)) continue;
        totals.planned += await planSiteChannel(tenantId, siteId, channel, now, { policy });
        await topUpBacklog(tenantId, siteId, channel, await strategyFor(tenantId, siteId, channel, now), now);
      }
      totals.started += await startDueSocialItems(tenantId, siteId, now, { policies });
      totals.released += await reconcileBlockedPosts(tenantId, siteId, now);
    } catch (error) {
      structuredEvent("social.autopilot.site_failed", { tenantId, siteId, error: errorText(error) }, "error");
      await notifyOperators([tenantId], {
        siteId, category: "automation", severity: "warning",
        title: "La automatización de redes ha fallado",
        message: `No se pudo planificar o escribir las publicaciones de redes de este sitio: ${errorText(error).slice(0, 200)}`,
        entityType: "site", entityId: siteId, actionUrl: "/studio/social",
        dedupeKey: `social.autopilot.${siteId}`, dedupeWindowMs: 6 * 3_600_000,
      }).catch(() => 0);
    }
  }
  return totals;
}

// ---------------------------------------------------------------- posts and items a person asks for

const OVERRIDE_TEXT_KEYS = ["objective", "intent", "audience", "pillar", "funnel", "cta"] as const;

/** Throws `invalid_overrides: <key>`. Only what a post can override is kept. */
export function validateOverrides(value: unknown): SocialPostOverrides {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_overrides: overrides");
  const input = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(input)) {
    const entry = input[key];
    if ((OVERRIDE_TEXT_KEYS as readonly string[]).includes(key)) {
      if (entry !== null && (typeof entry !== "string" || entry.length > 200)) throw new Error(`invalid_overrides: ${key}`);
    } else if (key === "promptVersionId") {
      if (entry !== null && (typeof entry !== "string" || !/^[0-9a-f-]{36}$/i.test(entry))) throw new Error(`invalid_overrides: ${key}`);
    } else if (key === "instructions") {
      if (typeof entry !== "string" || entry.length > 2000) throw new Error(`invalid_overrides: ${key}`);
    } else {
      throw new Error(`invalid_overrides: ${key}`);
    }
    out[key] = entry;
  }
  return out as SocialPostOverrides;
}

export type StandalonePostInput = {
  channel: SocialChannel;
  topic: string;
  brief?: string;
  url?: string;
  format?: SocialContentType;
  scheduledFor?: Date | null;
  overrides?: SocialPostOverrides;
};

const heaviest = <T extends { id: string; weight: number }>(items: T[]) => items.filter((item) => item.weight > 0).sort((a, b) => b.weight - a.weight)[0] ?? null;

/**
 * A post a person asks for. It follows the same path as a planned one (plan item, post, writing job) but needs no
 * slot and no automatic authorization; only an emergency stop or a disabled channel refuses it.
 */
export async function createStandalonePost(
  tenantId: string,
  siteId: string,
  input: StandalonePostInput,
  userId: string | null,
  opts: { now?: Date; enqueue?: StartEnqueue } = {},
): Promise<{ id: string; planItemId: string }> {
  const now = opts.now ?? new Date();
  if (!(SOCIAL_CHANNELS as readonly string[]).includes(input.channel)) throw new Error("invalid_channel");
  const topic = input.topic?.trim();
  if (!topic || topic.length > 280) throw new Error("invalid_topic");
  if (input.brief !== undefined && (typeof input.brief !== "string" || input.brief.length > 4000)) throw new Error("invalid_brief");
  if (input.url !== undefined && !/^https?:\/\/\S{1,2000}$/.test(input.url)) throw new Error("invalid_url");
  const overrides = input.overrides ? validateOverrides(input.overrides) : undefined;
  const site = await prisma.site.findFirst({ where: { id: siteId, tenantId }, select: { id: true } });
  if (!site) throw new Error("site_not_found");
  const policy = await getChannelPolicy(tenantId, siteId, input.channel, { now });
  if (policy.blockers.some((entry) => entry.code === "emergency_stop" || entry.code === "channel_disabled")) throw new Error("channel_blocked");
  const strategy = await resolveSocialStrategy(tenantId, siteId, { channel: input.channel, now });
  const { config } = strategy;
  const provider = policy.account?.provider ?? null;
  const format = input.format
    ?? config.formats.filter((entry) => canWrite(input.channel, provider, entry.id) && !requiresImage(input.channel, entry.id)).sort((a, b) => b.weight - a.weight)[0]?.id
    ?? FORMATS_OF[input.channel][0];
  if (!canWrite(input.channel, provider, format)) throw new Error("format_unsupported");

  const objective = overrides?.objective ?? config.objectives.primary;
  const dimensions: SocialDimensions = {
    objective,
    intent: overrides?.intent ?? heaviest(config.intents)?.id ?? "informational",
    audience: overrides?.audience ?? heaviest(config.audiences)?.id ?? null,
    pillar: overrides?.pillar ?? heaviest(config.pillars)?.id ?? null,
    funnel: overrides?.funnel ?? heaviest(config.funnel)?.id ?? null,
    format,
    origin: "original",
    topic,
    cta: overrides?.cta ?? null,
    campaignId: null,
    expectedMetric: expectedMetricFor(config, objective),
  };
  const scheduledFor = input.scheduledFor ?? now;
  const reasons: DecisionReason[] = [{ factor: "user_request", detail: "Publicación pedida por una persona; no sale del plan automático." }];
  const plan = await ensureSocialPlan(tenantId, siteId, scheduledFor);
  const meta: ItemMeta = { social: { dimensions, evidence: [], reasons, ...(overrides ? { overrides } : {}) }, source: { articleId: null, projectId: null, versionId: null, sourceItemId: null, backlogItemId: null, campaignId: null }, brief: input.brief?.trim() || topic, url: input.url ?? null };
  const item = await prisma.editorialPlanItem.create({
    data: {
      tenantId, planId: plan.id, siteId, channel: input.channel, scheduledFor, title: topic, topic, objective, audience: dimensions.audience, primaryIntent: dimensions.intent,
      funnelStage: dimensions.funnel, contentType: format, cta: dimensions.cta, status: "approved", approvalStatus: "approved", rationale: reasons[0].detail, metadata: asJson(meta),
    },
    select: { id: true },
  });
  await recordDecision({ tenantId, siteId, channel: input.channel, kind: "planned", planItemId: item.id, actorUserId: userId, summary: `Publicación pedida: ${topic}`, snapshot: { dimensions, evidence: [], scheduledFor: scheduledFor.toISOString(), reasons, ...(overrides ? { overrides } : {}) } });
  const id = await startSocialPlanItem(tenantId, item.id, { enqueue: opts.enqueue });
  if (!id) throw new Error("post_not_started");
  return { id, planItemId: item.id };
}

export type PlanItemPatch = { topic?: string; scheduledFor?: Date | null; status?: "proposed" | "approved" | "rejected" | "canceled"; overrides?: SocialPostOverrides };

/**
 * "Escribir ahora": starts one approved plan item at once, for a person. A repeat returns the same post.
 * Throws plan_item_not_found, plan_item_not_startable, channel_disabled or emergency_stop.
 */
export async function startSocialPlanItemNow(tenantId: string, planItemId: string, opts: { enqueue?: StartEnqueue } = {}): Promise<string> {
  const item = await prisma.editorialPlanItem.findFirst({
    where: { id: planItemId, tenantId, plan: SOCIAL_PLAN, channel: { in: [...SOCIAL_CHANNELS] } },
    select: { siteId: true, channel: true, status: true, socialContent: { select: { id: true } } },
  });
  if (!item || !item.siteId) throw new Error("plan_item_not_found");
  if (item.socialContent) return item.socialContent.id;
  if (item.status !== "approved") throw new Error("plan_item_not_startable");
  const { blockers } = await getChannelPolicy(tenantId, item.siteId, item.channel as SocialChannel);
  if (blockers.some((entry) => entry.code === "emergency_stop")) throw new Error("emergency_stop");
  if (blockers.some((entry) => entry.code === "channel_disabled")) throw new Error("channel_disabled");
  const id = await startSocialPlanItem(tenantId, planItemId, opts);
  // null: nothing to start, or another request got there first and its post is the answer.
  const post = id ?? (await prisma.socialContent.findFirst({ where: { tenantId, planItemId }, select: { id: true } }))?.id;
  if (!post) throw new Error("plan_item_not_startable");
  return post;
}

/** Edits a social plan item before its post exists. Once the post is written, it is edited as a post. */
export async function updateSocialPlanItem(tenantId: string, planItemId: string, patch: PlanItemPatch, userId: string | null) {
  const item = await prisma.editorialPlanItem.findFirst({
    where: { id: planItemId, tenantId, plan: SOCIAL_PLAN, channel: { in: [...SOCIAL_CHANNELS] } },
    include: { socialContent: { select: { id: true } } },
  });
  if (!item || !item.siteId) throw new Error("plan_item_not_found");
  if (item.socialContent) throw new Error("plan_item_started");
  const meta = readMeta(item.metadata);
  const data: Prisma.EditorialPlanItemUpdateInput = {};
  const kinds: Array<"edited" | "rejected"> = [];
  if (patch.topic !== undefined) {
    const topic = patch.topic.trim();
    if (!topic || topic.length > 280) throw new Error("invalid_topic");
    data.title = topic;
    data.topic = topic;
    if (meta.social) meta.social.dimensions.topic = topic;
    kinds.push("edited");
  }
  if (patch.scheduledFor !== undefined) {
    if (patch.scheduledFor === null && item.contentType !== BACKLOG_TYPE) throw new Error("invalid_scheduledFor");
    if (patch.scheduledFor && Number.isNaN(patch.scheduledFor.getTime())) throw new Error("invalid_scheduledFor");
    data.scheduledFor = patch.scheduledFor;
    kinds.push("edited");
  }
  if (patch.status !== undefined) {
    if (!["proposed", "approved", "rejected", "canceled"].includes(patch.status)) throw new Error("invalid_status");
    data.status = patch.status;
    data.approvalStatus = patch.status === "approved" ? "approved" : patch.status === "proposed" ? "pending" : "rejected";
    kinds.push(patch.status === "rejected" || patch.status === "canceled" ? "rejected" : "edited");
  }
  if (patch.overrides !== undefined) {
    if (!meta.social) throw new Error("invalid_overrides: overrides");
    meta.social.overrides = validateOverrides(patch.overrides);
    kinds.push("edited");
  }
  if (!kinds.length) return item;
  data.metadata = asJson(meta);
  const updated = await prisma.editorialPlanItem.update({ where: { id: item.id }, data });
  const kind = kinds.includes("rejected") ? "rejected" : "edited";
  await recordDecision({
    tenantId, siteId: item.siteId, channel: item.channel as SocialChannel, kind, planItemId: item.id, actorUserId: userId,
    summary: kind === "rejected" ? "Una persona descartó este hueco del plan." : "Una persona editó este hueco del plan.",
    snapshot: { dimensions: meta.social?.dimensions, scheduledFor: updated.scheduledFor?.toISOString() ?? null, reasons: [{ factor: "user_edit", detail: "Cambio hecho por una persona." }], ...(meta.social?.overrides ? { overrides: meta.social.overrides } : {}) },
  });
  return updated;
}
