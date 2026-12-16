import type { SocialChannel } from "@prisma/client";
import type { FastifyInstance, FastifyReply } from "fastify";
import { getPrismaClient } from "../infrastructure/db/prisma";
import { badRequest, conflict, isOneOf, isUuid, notFound, parseOptionalString, requireStudioContext, requireStudioPermission } from "./http-utils";
import { analyzeSocialPerformance } from "./social-generation";
import { ANALYTICS_GROUPS, getSocialAnalytics, type AnalyticsGroup } from "./social-analytics";
import { checkSocialBudget } from "./social-budget";
import { listPlatformCapabilities } from "./social-capabilities";
import { decideOptimization } from "./social-optimizer";
import { getSitePolicies } from "./social-policy";
import { resolveSocialStrategy } from "./social-strategy";
import { SOCIAL_CHANNELS } from "./social-types";

const prisma = getPrismaClient();
const DAY_MS = 86_400_000;

async function ownSite(tenantId: string, siteId: string, reply: FastifyReply): Promise<boolean> {
  if (!isUuid(siteId)) {
    badRequest(reply, "invalid site id");
    return false;
  }
  if (await prisma.site.findFirst({ where: { id: siteId, tenantId }, select: { id: true } })) return true;
  notFound(reply, "Sitio no encontrado.");
  return false;
}

function rejected(reply: FastifyReply, message: string): null {
  badRequest(reply, message);
  return null;
}

/** Null (and the reply already sent) when the query holds something that is not a date or a social network. */
function parseRange(query: { channel?: string; from?: string; to?: string }, reply: FastifyReply): { channel?: SocialChannel; from: Date; to: Date } | null {
  const channel = parseOptionalString(query.channel);
  if (channel && !isOneOf(channel, SOCIAL_CHANNELS)) return rejected(reply, `channel must be one of: ${SOCIAL_CHANNELS.join(", ")}`);
  const to = query.to ? new Date(query.to) : new Date();
  const from = query.from ? new Date(query.from) : new Date(to.getTime() - 30 * DAY_MS);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) return rejected(reply, "from and to must be dates, from before to");
  return { channel: channel as SocialChannel | undefined, from, to };
}

export function registerSocialInsightRoutes(fastify: FastifyInstance) {
  fastify.get("/v2/sites/:id/social/capabilities", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!await ownSite(context.tenantId, siteId, reply)) return;
    return reply.send({ items: await listPlatformCapabilities(context.tenantId, siteId) });
  });

  fastify.get("/v2/sites/:id/social/analytics", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "analytics.read");
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!await ownSite(context.tenantId, siteId, reply)) return;
    const query = request.query as { channel?: string; from?: string; to?: string; groupBy?: string };
    const range = parseRange(query, reply);
    if (!range) return;
    const groupBy = query.groupBy ?? "channel";
    if (!isOneOf(groupBy, ANALYTICS_GROUPS)) return badRequest(reply, `groupBy must be one of: ${ANALYTICS_GROUPS.join(", ")}`);
    return reply.send(await getSocialAnalytics(context.tenantId, siteId, { ...range, groupBy: groupBy as AnalyticsGroup }));
  });

  // One budgeted AI call over the numbers above: it reads them, never changes the strategy.
  fastify.post("/v2/sites/:id/social/analytics/analyze", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!await ownSite(context.tenantId, siteId, reply)) return;
    const body = (request.body ?? {}) as { channel?: string; from?: string; to?: string; groupBy?: string };
    const range = parseRange(body, reply);
    if (!range) return;
    const groupBy = body.groupBy ?? "channel";
    if (!isOneOf(groupBy, ANALYTICS_GROUPS)) return badRequest(reply, `groupBy must be one of: ${ANALYTICS_GROUPS.join(", ")}`);
    const analytics = await getSocialAnalytics(context.tenantId, siteId, { ...range, groupBy: groupBy as AnalyticsGroup });
    return reply.send({ analytics, analysis: await analyzeSocialPerformance(context.tenantId, siteId, analytics) });
  });

  fastify.get("/v2/sites/:id/social/optimizations", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "analytics.read");
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!await ownSite(context.tenantId, siteId, reply)) return;
    const items = await prisma.socialOptimization.findMany({ where: { tenantId: context.tenantId, siteId }, orderBy: { createdAt: "desc" }, take: 50 });
    return reply.send({ items });
  });

  fastify.post("/v2/social/optimizations/:id/:decision", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const { id, decision } = request.params as { id: string; decision: string };
    if (!isUuid(id)) return badRequest(reply, "invalid optimization id");
    if (decision !== "apply" && decision !== "reject") return badRequest(reply, "decision must be apply or reject");
    try {
      return reply.send(await decideOptimization(context.tenantId, id, decision, context.userId));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === "optimization_not_found") return notFound(reply, "Optimización no encontrada.");
      if (message === "optimization_not_decidable") return conflict(reply, "Esta optimización ya se resolvió.");
      throw error;
    }
  });

  fastify.get("/v2/sites/:id/social/overview", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!await ownSite(context.tenantId, siteId, reply)) return;
    const { tenantId } = context;
    const now = new Date();
    const ofSite = { tenantId, socialContent: { is: { tenantId, project: { siteId } } } };
    const [policy, strategy, posts, items, blocked, review] = await Promise.all([
      getSitePolicies(tenantId, siteId),
      resolveSocialStrategy(tenantId, siteId),
      prisma.publication.findMany({
        where: { ...ofSite, status: { in: ["ready", "scheduled", "queued"] }, scheduledFor: { gte: now } },
        orderBy: { scheduledFor: "asc" }, take: 10,
        select: { id: true, channel: true, status: true, scheduledFor: true, socialContentId: true, socialContent: { select: { title: true, body: true } } },
      }),
      prisma.editorialPlanItem.findMany({
        where: { tenantId, siteId, channel: { in: [...SOCIAL_CHANNELS] }, status: { in: ["proposed", "approved"] }, scheduledFor: { gte: now } },
        orderBy: { scheduledFor: "asc" }, take: 10,
        select: { id: true, channel: true, status: true, scheduledFor: true, title: true },
      }),
      prisma.publication.findMany({
        where: { ...ofSite, OR: [{ status: "failed" }, { status: "ready", failureReason: "release_blocked" }] },
        orderBy: { updatedAt: "desc" }, take: 20,
        select: { id: true, channel: true, status: true, failureReason: true, lastError: true, updatedAt: true, socialContentId: true },
      }),
      prisma.editorialPlanItem.findMany({
        where: { tenantId, siteId, channel: { in: [...SOCIAL_CHANNELS] }, status: "review_required" },
        orderBy: { updatedAt: "desc" }, take: 20,
        select: { id: true, channel: true, scheduledFor: true, title: true },
      }),
    ]);
    const budget = strategy.config.budget;
    const spend = await checkSocialBudget(tenantId, siteId, budget, 0);
    const next = [
      ...posts.map((post) => ({ kind: "post" as const, id: post.id, socialContentId: post.socialContentId, channel: post.channel, scheduledFor: post.scheduledFor, title: post.socialContent?.title || post.socialContent?.body.slice(0, 80) || "", status: post.status })),
      ...items.map((item) => ({ kind: "plan_item" as const, id: item.id, socialContentId: null, channel: item.channel, scheduledFor: item.scheduledFor, title: item.title, status: item.status })),
    ].sort((a, b) => (a.scheduledFor?.getTime() ?? 0) - (b.scheduledFor?.getTime() ?? 0)).slice(0, 10);
    const attention = [
      ...blocked.map((post) => ({ kind: "publication" as const, id: post.id, socialContentId: post.socialContentId, channel: post.channel, reason: post.failureReason ?? post.status, detail: post.lastError, at: post.updatedAt })),
      ...review.map((item) => ({ kind: "plan_item" as const, id: item.id, socialContentId: null, channel: item.channel, reason: "review_required", detail: item.title, at: item.scheduledFor })),
    ];
    return reply.send({
      policy,
      next,
      attention,
      spend: { todayUsd: spend.todayUsd, monthUsd: spend.monthUsd, dailyLimitUsd: budget.dailyUsd, monthlyLimitUsd: budget.monthlyUsd },
    });
  });
}
