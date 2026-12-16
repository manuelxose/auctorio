import type { SocialChannel } from "@prisma/client";
import type { FastifyInstance, FastifyReply } from "fastify";
import { getPrismaClient } from "../infrastructure/db/prisma";
import { badRequest, conflict, errorBody, isOneOf, isUuid, notFound, parseOptionalString, requireStudioContext, requireStudioPermission } from "./http-utils";
import { analyzeSocialPerformance } from "./social-generation";
import { PromptRuleError } from "./social-prompts";
import { replyPromptError } from "./routes-social-prompts";
import { ANALYTICS_GROUPS, getSocialAnalytics, type AnalyticsGroup } from "./social-analytics";
import { checkSocialBudget } from "./social-budget";
import { listPlatformCapabilities } from "./social-capabilities";
import { decideOptimization } from "./social-optimizer";
import { getSitePolicies } from "./social-policy";
import { resolveSocialStrategy } from "./social-strategy";
import { SOCIAL_CHANNELS } from "./social-types";
import { snippet } from "../shared/utils/text";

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
    try {
      return reply.send({ analytics, analysis: await analyzeSocialPerformance(context.tenantId, siteId, analytics) });
    } catch (error) {
      if (error instanceof PromptRuleError) return replyPromptError(reply, error);
      request.log.error({ err: error }, "social analytics analysis failed");
      return reply.code(502).send(errorBody(reply, "analysis_failed", "No se pudo analizar el rendimiento: el modelo no respondió bien. Inténtalo de nuevo en unos minutos."));
    }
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
    // Only the first part of a thread counts, and posts of an archived project stay out.
    const waiting = { tenantId, project: { siteId, deletedAt: null }, OR: [{ threadPosition: null }, { threadPosition: 0 }] };
    const drafts = { ...waiting, generationStatus: "done" as const, editorialStatus: "draft" as const };
    const failedPosts = { ...waiting, generationStatus: "failed" as const };
    const postSelect = { id: true, channel: true, updatedAt: true, title: true, body: true } as const;
    const [policy, strategy, posts, items, blocked, review, draftPosts, failedWrites, draftCount, failedCount] = await Promise.all([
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
        select: { id: true, channel: true, status: true, failureReason: true, lastError: true, updatedAt: true, socialContentId: true, socialContent: { select: { title: true, body: true } } },
      }),
      prisma.editorialPlanItem.findMany({
        where: { tenantId, siteId, channel: { in: [...SOCIAL_CHANNELS] }, status: "review_required" },
        orderBy: { updatedAt: "desc" }, take: 20,
        select: { id: true, channel: true, scheduledFor: true, title: true, socialContent: { select: { id: true } } },
      }),
      prisma.socialContent.findMany({ where: drafts, orderBy: { updatedAt: "desc" }, take: 20, select: postSelect }),
      prisma.socialContent.findMany({ where: failedPosts, orderBy: { updatedAt: "desc" }, take: 20, select: postSelect }),
      prisma.socialContent.count({ where: drafts }),
      prisma.socialContent.count({ where: failedPosts }),
    ]);
    const budget = strategy.config.budget;
    const spend = await checkSocialBudget(tenantId, siteId, budget, 0);
    const next = [
      ...posts.map((post) => ({ kind: "post" as const, id: post.id, socialContentId: post.socialContentId, channel: post.channel, scheduledFor: post.scheduledFor, title: post.socialContent?.title || snippet(post.socialContent?.body ?? "", 80) || "", status: post.status })),
      ...items.map((item) => ({ kind: "plan_item" as const, id: item.id, socialContentId: null, channel: item.channel, scheduledFor: item.scheduledFor, title: item.title, status: item.status })),
    ].sort((a, b) => (a.scheduledFor?.getTime() ?? 0) - (b.scheduledFor?.getTime() ?? 0)).slice(0, 10);
    const attention: Array<{ kind: "publication" | "post" | "plan_item"; id: string; socialContentId: string | null; channel: string; reason: string; detail: string | null; title: string; at: Date | null }> = [
      ...blocked.map((post) => ({ kind: "publication" as const, id: post.id, socialContentId: post.socialContentId, channel: post.channel, reason: post.failureReason ?? post.status, detail: post.lastError, title: post.socialContent?.title || snippet(post.socialContent?.body ?? "", 80) || "", at: post.updatedAt })),
    ];
    // A post is listed once: by its failed publication first, then as a draft or failed writing, and its plan item last.
    const seen = new Set(attention.map((entry) => entry.socialContentId));
    const writing = (reason: string) => (row: (typeof draftPosts)[number]) => seen.has(row.id) ? [] : (seen.add(row.id), [{ kind: "post" as const, id: row.id, socialContentId: row.id, channel: row.channel, reason, detail: row.title || snippet(row.body, 80), title: row.title || snippet(row.body, 80), at: row.updatedAt }]);
    attention.push(...draftPosts.flatMap(writing("draft_review")), ...failedWrites.flatMap(writing("generation_failed")));
    attention.push(...review.filter((item) => !item.socialContent || !seen.has(item.socialContent.id))
      .map((item) => ({ kind: "plan_item" as const, id: item.id, socialContentId: null, channel: item.channel, reason: "review_required", detail: item.title, title: item.title, at: item.scheduledFor })));
    return reply.send({
      policy,
      next,
      attention,
      // True totals: `attention` is cut at 20 per kind.
      pendingPosts: { drafts: draftCount, failed: failedCount },
      spend: { todayUsd: spend.todayUsd, monthUsd: spend.monthUsd, dailyLimitUsd: budget.dailyUsd, monthlyLimitUsd: budget.monthlyUsd },
    });
  });
}
