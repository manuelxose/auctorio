import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { SocialChannel, SocialContentType } from "@prisma/client";
import { badRequest, conflict, isUuid, notFound, parseBody, requireStudioContext, requireStudioPermission } from "./http-utils";
import { listSocialCalendar } from "./calendar";
import { hasStudioPermission } from "./security";
import { getPrismaClient } from "../infrastructure/db/prisma";
import { createStandalonePost, planSiteChannel, previewSocialPlan, startSocialPlanItemNow, updateSocialPlanItem, validateOverrides, type PlanItemPatch } from "./social-autopilot";
import { listDecisions } from "./social-decisions";
import {
  STRATEGY_TEMPLATES, assertSite, createCampaign, deleteCampaign, getStrategyLevel, listCampaigns, listStrategyVersions, resolveSocialStrategy, restoreStrategyVersion,
  saveStrategyLevel, updateCampaign, type CampaignInput,
} from "./social-strategy";
import { SOCIAL_CHANNELS, type StrategyScope } from "./social-types";

const prisma = getPrismaClient();
const LEVELS = ["tenant", "site", "channel", "campaign"] as const;
const MAX_CALENDAR_DAYS = 93;

/** A thrown validation or missing-row error becomes the matching reply; anything else is a real failure. */
function failure(reply: FastifyReply, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/^(site|campaign|plan_item|strategy_version)_not_found$/.test(message)) return notFound(reply, message);
  if (/^invalid_|^format_unsupported$/.test(message)) return badRequest(reply, message);
  if (message === "channel_blocked" || message === "plan_item_started") return conflict(reply, message);
  throw error;
}

/** A prompt version picked for a post must be an approved one of this workspace: the regex of the override only checks its shape. */
async function ownPromptVersion(tenantId: string, overrides: unknown): Promise<boolean> {
  const id = (overrides as { promptVersionId?: unknown } | null | undefined)?.promptVersionId;
  return typeof id !== "string" || Boolean(await prisma.studioPromptVersion.findFirst({ where: { id, status: "approved", preset: { tenantId } }, select: { id: true } }));
}

const siteIdOf = (request: FastifyRequest) => (request.params as { id: string }).id;
const asChannel = (value: unknown): SocialChannel | null | undefined =>
  value === undefined || value === "" ? undefined : (SOCIAL_CHANNELS as readonly unknown[]).includes(value) ? (value as SocialChannel) : null;

/** The level a request talks about: the most specific one its parameters name. */
function scopeOf(siteId: string, input: { level?: unknown; channel?: unknown; campaignId?: unknown }): StrategyScope | string {
  const channel = asChannel(input.channel);
  if (channel === null) return "invalid channel";
  if (input.campaignId !== undefined && input.campaignId !== "" && (typeof input.campaignId !== "string" || !isUuid(input.campaignId))) return "invalid campaignId";
  const level = input.level ?? (input.campaignId ? "campaign" : channel ? "channel" : "site");
  if (!(LEVELS as readonly unknown[]).includes(level)) return "invalid level";
  if (level === "tenant") return { level: "tenant" };
  if (level === "site") return { level: "site", siteId };
  if (level === "channel") return channel ? { level: "channel", siteId, channel } : "channel is required";
  return typeof input.campaignId === "string" && input.campaignId ? { level: "campaign", siteId, campaignId: input.campaignId } : "campaignId is required";
}

async function strategyView(tenantId: string, siteId: string, scope: StrategyScope, channel?: SocialChannel, campaignId?: string | null) {
  const [effective, level] = await Promise.all([
    resolveSocialStrategy(tenantId, siteId, { channel, campaignId }),
    getStrategyLevel(tenantId, scope),
  ]);
  return { effective, level, templates: STRATEGY_TEMPLATES };
}

const dateParam = (value: unknown, fallback: Date) => {
  if (typeof value !== "string" || !value) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export function registerSocialStrategyRoutes(fastify: FastifyInstance) {
  fastify.get("/v2/sites/:id/social/strategy", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = siteIdOf(request);
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const query = request.query as { level?: string; channel?: string; campaignId?: string };
    const scope = scopeOf(siteId, query);
    if (typeof scope === "string") return badRequest(reply, scope);
    try {
      return reply.send(await strategyView(context.tenantId, siteId, scope, asChannel(query.channel) ?? undefined, query.campaignId || null));
    } catch (error) {
      return failure(reply, error);
    }
  });

  fastify.put("/v2/sites/:id/social/strategy", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const siteId = siteIdOf(request);
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const body = parseBody<{ level?: unknown; channel?: unknown; campaignId?: unknown; patch?: unknown; note?: unknown }>(request);
    const scope = scopeOf(siteId, { level: body.level ?? "site", channel: body.channel, campaignId: body.campaignId });
    if (typeof scope === "string") return badRequest(reply, scope);
    if (scope.level === "tenant" && !hasStudioPermission(context.permissions, "workspace.manage")) {
      return reply.code(403).send({ error: "forbidden", message: "Missing permission: workspace.manage" });
    }
    if (body.note !== undefined && (typeof body.note !== "string" || body.note.length > 500)) return badRequest(reply, "invalid note");
    try {
      await assertSite(context.tenantId, siteId); // the tenant level has no site of its own to check
      await saveStrategyLevel(context.tenantId, scope, body.patch as never, { userId: context.userId, note: body.note as string | undefined, source: "user" });
      return reply.send(await strategyView(context.tenantId, siteId, scope, scope.level === "channel" ? scope.channel : asChannel(body.channel) ?? undefined, scope.level === "campaign" ? scope.campaignId : null));
    } catch (error) {
      return failure(reply, error);
    }
  });

  fastify.get("/v2/sites/:id/social/strategy/versions", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = siteIdOf(request);
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const scope = scopeOf(siteId, request.query as Record<string, unknown>);
    if (typeof scope === "string") return badRequest(reply, scope);
    try {
      await resolveSocialStrategy(context.tenantId, siteId);
      return reply.send({ items: await listStrategyVersions(context.tenantId, scope) });
    } catch (error) {
      return failure(reply, error);
    }
  });

  fastify.post("/v2/sites/:id/social/strategy/restore", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const siteId = siteIdOf(request);
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const body = parseBody<{ level?: unknown; channel?: unknown; campaignId?: unknown; version?: unknown }>(request);
    const scope = scopeOf(siteId, { level: body.level ?? "site", channel: body.channel, campaignId: body.campaignId });
    if (typeof scope === "string") return badRequest(reply, scope);
    if (scope.level === "tenant" && !hasStudioPermission(context.permissions, "workspace.manage")) {
      return reply.code(403).send({ error: "forbidden", message: "Missing permission: workspace.manage" });
    }
    if (typeof body.version !== "number" || !Number.isInteger(body.version) || body.version < 1) return badRequest(reply, "invalid version");
    try {
      await resolveSocialStrategy(context.tenantId, siteId);
      await restoreStrategyVersion(context.tenantId, scope, body.version, context.userId);
      return reply.send(await strategyView(context.tenantId, siteId, scope, scope.level === "channel" ? scope.channel : undefined, scope.level === "campaign" ? scope.campaignId : null));
    } catch (error) {
      return failure(reply, error);
    }
  });

  fastify.get("/v2/sites/:id/social/strategy/preview", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = siteIdOf(request);
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const channel = asChannel((request.query as { channel?: string }).channel);
    if (!channel) return badRequest(reply, "invalid channel");
    try {
      await resolveSocialStrategy(context.tenantId, siteId);
      return reply.send(await previewSocialPlan(context.tenantId, siteId, channel));
    } catch (error) {
      return failure(reply, error);
    }
  });

  // ---------------------------------------------------------------- campaigns

  fastify.get("/v2/sites/:id/social/campaigns", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = siteIdOf(request);
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    try {
      await resolveSocialStrategy(context.tenantId, siteId);
      return reply.send({ items: await listCampaigns(context.tenantId, siteId, { status: (request.query as { status?: string }).status || undefined }) });
    } catch (error) {
      return failure(reply, error);
    }
  });

  fastify.post("/v2/sites/:id/social/campaigns", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const siteId = siteIdOf(request);
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    try {
      return reply.code(201).send(await createCampaign(context.tenantId, siteId, parseBody<CampaignInput>(request)));
    } catch (error) {
      return failure(reply, error);
    }
  });

  fastify.patch("/v2/social/campaigns/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const id = siteIdOf(request);
    if (!isUuid(id)) return badRequest(reply, "invalid campaign id");
    try {
      const campaign = await updateCampaign(context.tenantId, id, parseBody<CampaignInput>(request));
      return campaign ? reply.send(campaign) : notFound(reply, "campaign not found");
    } catch (error) {
      return failure(reply, error);
    }
  });

  fastify.delete("/v2/social/campaigns/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const id = siteIdOf(request);
    if (!isUuid(id)) return badRequest(reply, "invalid campaign id");
    return (await deleteCampaign(context.tenantId, id)) ? reply.code(204).send() : notFound(reply, "campaign not found");
  });

  // ---------------------------------------------------------------- calendar, plan, posts

  fastify.get("/v2/sites/:id/social/calendar", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = siteIdOf(request);
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const query = request.query as { from?: string; to?: string; channel?: string };
    const channel = asChannel(query.channel);
    const from = dateParam(query.from, new Date());
    const to = from ? dateParam(query.to, new Date(from.getTime() + 30 * 86_400_000)) : null;
    if (channel === null || !from || !to || to < from) return badRequest(reply, "invalid range or channel");
    if (to.getTime() - from.getTime() > MAX_CALENDAR_DAYS * 86_400_000) return badRequest(reply, `range is limited to ${MAX_CALENDAR_DAYS} days`);
    try {
      await resolveSocialStrategy(context.tenantId, siteId);
      return reply.send({ items: await listSocialCalendar(context.tenantId, siteId, { from, to, channel }) });
    } catch (error) {
      return failure(reply, error);
    }
  });

  fastify.post("/v2/sites/:id/social/plan", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const siteId = siteIdOf(request);
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const channel = asChannel(parseBody<{ channel?: unknown }>(request).channel);
    if (channel === null) return badRequest(reply, "invalid channel");
    try {
      await resolveSocialStrategy(context.tenantId, siteId);
      let planned = 0;
      const now = new Date();
      for (const entry of channel ? [channel] : SOCIAL_CHANNELS) planned += await planSiteChannel(context.tenantId, siteId, entry, now, { manual: true });
      return reply.send({ planned });
    } catch (error) {
      return failure(reply, error);
    }
  });

  fastify.post("/v2/sites/:id/social/posts", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const siteId = siteIdOf(request);
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const body = parseBody<{ channel?: unknown; topic?: unknown; brief?: unknown; url?: unknown; format?: unknown; scheduledFor?: unknown; overrides?: unknown }>(request);
    if (typeof body.topic !== "string") return badRequest(reply, "invalid_topic");
    let scheduledFor: Date | null | undefined;
    if (body.scheduledFor !== undefined && body.scheduledFor !== null) {
      scheduledFor = new Date(String(body.scheduledFor));
      if (Number.isNaN(scheduledFor.getTime())) return badRequest(reply, "invalid_scheduledFor");
    }
    if (!(await ownPromptVersion(context.tenantId, body.overrides))) return notFound(reply, "prompt version not found");
    try {
      const created = await createStandalonePost(context.tenantId, siteId, {
        channel: body.channel as SocialChannel,
        topic: body.topic,
        brief: body.brief as string | undefined,
        url: body.url as string | undefined,
        format: body.format as SocialContentType | undefined,
        scheduledFor,
        overrides: body.overrides as never,
      }, context.userId);
      return reply.code(201).send({ id: created.id });
    } catch (error) {
      return failure(reply, error);
    }
  });

  fastify.patch("/v2/social/plan-items/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const id = siteIdOf(request);
    if (!isUuid(id)) return badRequest(reply, "invalid plan item id");
    const body = parseBody<{ topic?: unknown; scheduledFor?: unknown; status?: unknown; overrides?: unknown }>(request);
    const patch: PlanItemPatch = {};
    if (body.topic !== undefined) {
      if (typeof body.topic !== "string") return badRequest(reply, "invalid_topic");
      patch.topic = body.topic;
    }
    if (body.scheduledFor !== undefined) {
      patch.scheduledFor = body.scheduledFor === null ? null : new Date(String(body.scheduledFor));
      if (patch.scheduledFor && Number.isNaN(patch.scheduledFor.getTime())) return badRequest(reply, "invalid_scheduledFor");
    }
    if (body.status !== undefined) patch.status = body.status as PlanItemPatch["status"];
    if (body.overrides !== undefined) patch.overrides = body.overrides as never;
    if (!(await ownPromptVersion(context.tenantId, body.overrides))) return notFound(reply, "prompt version not found");
    try {
      return reply.send(await updateSocialPlanItem(context.tenantId, id, patch, context.userId));
    } catch (error) {
      return failure(reply, error);
    }
  });

  // "Escribir ahora": the post is made and its writing queued, which spends AI.
  fastify.post("/v2/social/plan-items/:id/start", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const id = siteIdOf(request);
    if (!isUuid(id)) return badRequest(reply, "invalid plan item id");
    try {
      return reply.send({ id: await startSocialPlanItemNow(context.tenantId, id) });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message === "plan_item_not_found") return notFound(reply, "No se encontró ese hueco del plan.");
      if (message === "plan_item_not_startable") return conflict(reply, "Este hueco no se puede escribir ahora: tiene que estar aprobado y tener fecha.");
      if (message === "channel_disabled") return conflict(reply, "Esta red está desactivada. Actívala en Automatización para escribir publicaciones.");
      if (message === "emergency_stop") return conflict(reply, "La parada de emergencia está activada. Desactívala para escribir publicaciones.");
      return failure(reply, error);
    }
  });

  fastify.patch("/v2/social/:id/overrides", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const id = siteIdOf(request);
    if (!isUuid(id)) return badRequest(reply, "invalid social content id");
    try {
      const overrides = validateOverrides(parseBody<unknown>(request));
      if (!(await ownPromptVersion(context.tenantId, overrides))) return notFound(reply, "prompt version not found");
      const updated = await prisma.socialContent.updateMany({ where: { id, tenantId: context.tenantId }, data: { overrides: overrides as never } });
      if (!updated.count) return notFound(reply, "social content not found");
      return reply.send(await prisma.socialContent.findFirst({ where: { id, tenantId: context.tenantId } }));
    } catch (error) {
      return failure(reply, error);
    }
  });

  fastify.get("/v2/social/:id/decisions", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const id = siteIdOf(request);
    if (!isUuid(id)) return badRequest(reply, "invalid social content id");
    if (!await prisma.socialContent.findFirst({ where: { id, tenantId: context.tenantId }, select: { id: true } })) return notFound(reply, "social content not found");
    const rows = await listDecisions(context.tenantId, { socialContentId: id });
    return reply.send({ items: rows.map(({ kind, summary, snapshot, createdAt, actorUserId }) => ({ kind, summary, snapshot, createdAt, actorUserId })) });
  });
}
