import { Prisma } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getPrismaClient } from "../infrastructure/db/prisma";
import { QUEUE_NAMES } from "../infrastructure/queue/queues";
import {
  badRequest,
  conflict,
  isOneOf,
  isUuid,
  notFound,
  parseBody,
  parseOptionalString,
  parsePage,
  parsePageSize,
  requireStudioContext,
  requireStudioPermission,
} from "./http-utils";
import {
  createSource,
  deleteSource,
  fetchSourceNow,
  getSource,
  getSourceItemDetail,
  listSourceItems,
  listSources,
  markSourceItemsStatus,
  sanitizeSourceForClient,
  setSourceItemStatus,
  testSourceFetch,
  updateSource,
} from "./sources";
import { listStoryClusters, setClusterStatus } from "./editorial";
import { getSourceHealth } from "./source-health";
import { createProjectFromSourceItem } from "./planner";
import { getChannelPolicy, recordSocialReview } from "./social-policy";
import { getSiteSocialSettings, putSiteSocialSettings, type SiteSocialSettingsInput } from "./social-settings";
import {
  createPublication,
  deletePublication,
  getPublication,
  listPublications,
  retryPublication,
  unpublishPublication,
  updatePublicationSchedule,
} from "./publication";
import { listCalendarEvents } from "./calendar";
import { getPublicationReleaseReadiness } from "./release-readiness";
import { computePlanSlotsDetailed, PLAN_SLOT_LEAD_MINUTES, planRangeBounds, type PlanSlot, type PlanSlotRequest } from "./plan-slots";
import {
  createPlanPreset,
  deletePlanPreset,
  getSitePlanningSettings,
  listPlanningInventory,
  listPlanPresets,
  putSitePlanningSettings,
  siteTimezone,
  type PlanningSettingsInput,
  updatePlanPreset,
} from "./planning-settings";
import { MAX_PLAN_KEYWORDS, addPlanKeywords } from "./plan-keywords";
import { ensureMonthlyPlan, getMonthPlan } from "./autopilot-plan";
import { enrichPlanItemsWithKeywordMetrics } from "./keyword-metrics";
import { changePlanItemKeyword, getPlanItemSelection } from "./plan-item-keyword";
import { seoCapabilityAvailable } from "./seo-manager";
import { listWorkerHeartbeats } from "./worker-health";
import { recoverStuckAutoProjects } from "./automation-recovery";
import { getEnv } from "../shared/utils/env";
import {
  getAutomationStatus,
  getOrCreatePolicy,
  pauseAutomation,
  resumeAutomation,
  updatePolicy,
  type UpdatePolicyInput,
} from "./automation";
import { normalizeAutomationMode } from "./automation-mode";
import {
  appendSocialSlide,
  createSocialGenerationJobs,
  deleteSocialDraft,
  duplicateSocialContent,
  listSocialContent,
  listSiteSocialContent,
  markSocialPublished,
  scheduleApprovedSocial,
  regenerateSocial,
  REGENERATE_PARTS,
  type RegeneratePart,
  updateSocialContent,
  updateSocialMedia,
  validateSlideTexts,
} from "./social";
import { getSiteSocialMetrics, syncSocialMetrics } from "./social-metrics";
import { listRevisions, restoreRevision } from "./social-generation";
import { PromptRuleError } from "./social-prompts";
import { listAudit } from "./audit";
import { writeAudit } from "./audit";
import { computeConnectionState } from "./social-connections";
import { dedupeLegacyWebsiteAccounts, loadWebsiteDestinations } from "./destination-readiness";
import { crawlBrand, withCrawledBrand } from "./brand-colors";
import { resolveBrandSettings } from "./editorial-engine/structure";
import { previewBrandCards, readBrandSettings, resolveBrand } from "./editorial-engine/brand";
import { sanitizeEditorialHtml } from "./html-sanitizer";
import { buildAssetPublicUrl } from "./orchestration";
import {
  bulkApproveEditorialPlanItems,
  bulkDeleteEditorialPlanItems,
  bulkSetEditorialPlanItemStatus,
  deleteEditorialPlan,
  deleteEditorialPlanItem,
  enqueueEditorialPlanGeneration,
  enqueueFillMissingSlots,
  enqueueRegeneratePlanItem,
  enqueueExtendPlan,
  updateEditorialPlan,
  generateEditorialPlan,
  getEditorialPlan,
  listEditorialPlans,
  setEditorialPlanItemStatus,
  updateEditorialPlanItem,
  type GenerateEditorialPlanInput,
} from "./editorial-plan";
import { CONTENT_FORMATS, SEARCH_INTENTS, STRATEGY_MODES } from "./editorial-plan-schema";
import { startProductionForPlanItem } from "./production/pipeline";

const prisma = getPrismaClient();

async function resolveSiteLogo(tenantId: string, baseUrl: string | null, articleTargets: unknown): Promise<string | null> {
  return resolveBrandSettings(articleTargets).logoUrl
    || (await crawlBrand(tenantId, baseUrl).catch(() => null))?.logoUrl
    || null;
}

const SOURCE_TYPES = ["rss", "atom", "html", "sitemap", "api", "htmllist", "imdb", "manual"] as const;
const SOURCE_ITEM_STATUSES = [
  "discovered",
  "fetched",
  "parsed",
  "duplicate",
  "rejected",
  "candidate",
  "selected",
  "processed",
  "failed",
] as const;
const CLUSTER_STATUSES = ["open", "selected", "covered", "rejected", "archived"] as const;
const PUBLICATION_CHANNELS = ["website", "x", "instagram", "facebook"] as const;
const PUBLICATION_STATES = [
  "draft",
  "ready",
  "scheduled",
  "queued",
  "publishing",
  "published",
  "failed",
  "canceled",
  "deleted",
  "unpublished",
] as const;
const ACCOUNT_PLATFORMS = ["website", "x", "instagram", "facebook"] as const;
const ACCOUNT_STATUSES = ["pending", "active", "error", "disabled"] as const;
const SOCIAL_CHANNELS = ["x", "instagram", "facebook"] as const;
const SOCIAL_EDITORIAL_STATUSES = ["draft", "approved", "rejected"] as const;

function parseIsoDate(value: unknown): Date | null {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed;
}

// ────────────────────────────────────────────────────────────── Sources

export function registerEditorialRoutes(fastify: FastifyInstance) {
  fastify.get("/v2/sources", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const query = request.query as { page?: string; pageSize?: string; type?: string; enabled?: string };
    const page = parsePage(query.page, 1);
    const pageSize = parsePageSize(query.pageSize, 20);
    if (query.type && !isOneOf(query.type, SOURCE_TYPES)) {
      return badRequest(reply, `type must be one of: ${SOURCE_TYPES.join(", ")}`);
    }
    const sources = await listSources(context.tenantId, {
      page,
      pageSize,
      type: query.type,
      enabled: query.enabled === undefined ? undefined : query.enabled === "true",
    });
    return reply.send(sources);
  });

  fastify.post("/v2/sources", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "integrations.manage");
    if (!context) {
      return;
    }
    const body = parseBody<{
      siteId?: string;
      name?: string;
      type?: string;
      url?: string;
      domain?: string;
      enabled?: boolean;
      priority?: number;
      trustScore?: number;
      authorityScore?: number;
      language?: string;
      country?: string;
      categories?: string[];
      tags?: string[];
      refreshIntervalMinutes?: number;
      configuration?: Record<string, unknown>;
      rateLimitPolicy?: Record<string, unknown>;
      robotsPolicy?: Record<string, unknown>;
      extractionPolicy?: Record<string, unknown>;
      credentialsRef?: string;
      discoveryMethod?: string;
      restrictionsNote?: string;
    }>(request);

    if (!body.name?.trim() || !body.type) {
      return badRequest(reply, "name and type are required");
    }
    if (!isOneOf(body.type, SOURCE_TYPES)) {
      return badRequest(reply, `type must be one of: ${SOURCE_TYPES.join(", ")}`);
    }
    if (body.type !== "manual" && !body.url?.trim()) {
      return badRequest(reply, "url is required for this source type");
    }

    try {
      const source = await createSource(context.tenantId, {
        siteId: parseOptionalString(body.siteId),
        name: body.name.trim(),
        type: body.type as (typeof SOURCE_TYPES)[number],
        url: parseOptionalString(body.url),
        domain: parseOptionalString(body.domain),
        enabled: body.enabled ?? true,
        priority: body.priority ?? 0,
        trustScore: body.trustScore ?? 0.5,
        authorityScore: body.authorityScore ?? 0.5,
        language: body.language ?? "es",
        country: parseOptionalString(body.country),
        categories: body.categories ?? null,
        tags: body.tags ?? null,
        refreshIntervalMinutes: body.refreshIntervalMinutes ?? 30,
        configuration: body.configuration ?? null,
        rateLimitPolicy: body.rateLimitPolicy ?? null,
        robotsPolicy: body.robotsPolicy ?? null,
        extractionPolicy: body.extractionPolicy ?? null,
        credentialsRef: parseOptionalString(body.credentialsRef),
        discoveryMethod: parseOptionalString(body.discoveryMethod),
        restrictionsNote: parseOptionalString(body.restrictionsNote),
      });
      return reply.code(201).send(sanitizeSourceForClient(source));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/unique constraint|Unique constraint/i.test(message)) {
        return conflict(reply, "source name already exists");
      }
      return badRequest(reply, message);
    }
  });

  fastify.get("/v2/sources/:id", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const sourceId = (request.params as { id: string }).id;
    if (!isUuid(sourceId)) {
      return badRequest(reply, "invalid source id");
    }
    const source = await getSource(context.tenantId, sourceId);
    if (!source) {
      return notFound(reply, "source not found");
    }
    return reply.send(source);
  });

  fastify.patch("/v2/sources/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "integrations.manage");
    if (!context) {
      return;
    }
    const sourceId = (request.params as { id: string }).id;
    if (!isUuid(sourceId)) {
      return badRequest(reply, "invalid source id");
    }
    const body = parseBody<{
      siteId?: string;
      name?: string;
      type?: string;
      url?: string;
      domain?: string;
      enabled?: boolean;
      priority?: number;
      trustScore?: number;
      authorityScore?: number;
      language?: string;
      country?: string;
      categories?: string[];
      tags?: string[];
      refreshIntervalMinutes?: number;
      configuration?: Record<string, unknown>;
      rateLimitPolicy?: Record<string, unknown>;
      robotsPolicy?: Record<string, unknown>;
      extractionPolicy?: Record<string, unknown>;
      credentialsRef?: string;
      discoveryMethod?: string;
      restrictionsNote?: string;
      archived?: boolean;
    }>(request);
    if (body.type && !isOneOf(body.type, SOURCE_TYPES)) {
      return badRequest(reply, `type must be one of: ${SOURCE_TYPES.join(", ")}`);
    }

    const source = await updateSource(context.tenantId, sourceId, {
      siteId: parseOptionalString(body.siteId),
      name: body.name?.trim(),
      type: body.type as (typeof SOURCE_TYPES)[number] | undefined,
      url: parseOptionalString(body.url),
      domain: parseOptionalString(body.domain),
      enabled: body.enabled,
      priority: body.priority,
      trustScore: body.trustScore,
      authorityScore: body.authorityScore,
      language: body.language,
      country: parseOptionalString(body.country),
      categories: body.categories,
      tags: body.tags,
      refreshIntervalMinutes: body.refreshIntervalMinutes,
      configuration: body.configuration,
      rateLimitPolicy: body.rateLimitPolicy,
      robotsPolicy: body.robotsPolicy,
      extractionPolicy: body.extractionPolicy,
      credentialsRef: body.credentialsRef === undefined ? undefined : parseOptionalString(body.credentialsRef),
      discoveryMethod: parseOptionalString(body.discoveryMethod),
      restrictionsNote: parseOptionalString(body.restrictionsNote),
      archivedAt: body.archived === undefined ? undefined : body.archived ? new Date() : null,
    });
    if (!source) {
      return notFound(reply, "source not found");
    }
    return reply.send(sanitizeSourceForClient(source));
  });

  fastify.delete("/v2/sources/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "integrations.manage");
    if (!context) {
      return;
    }
    const sourceId = (request.params as { id: string }).id;
    if (!isUuid(sourceId)) {
      return badRequest(reply, "invalid source id");
    }
    const deleted = await deleteSource(context.tenantId, sourceId);
    if (!deleted) {
      return notFound(reply, "source not found");
    }
    return reply.send({ ok: true });
  });

  fastify.post("/v2/sources/:id/test", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "integrations.manage");
    if (!context) {
      return;
    }
    const sourceId = (request.params as { id: string }).id;
    if (!isUuid(sourceId)) {
      return badRequest(reply, "invalid source id");
    }
    const source = await getSource(context.tenantId, sourceId);
    if (!source) {
      return notFound(reply, "source not found");
    }
    try {
      const result = await testSourceFetch(context.tenantId, {
        type: source.type,
        url: source.url,
        configuration: source.configuration as Record<string, unknown> | null,
      });
      return reply.send(result);
    } catch (error) {
      return reply.code(502).send({
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  fastify.post("/v2/sources/:id/fetch", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "integrations.manage");
    if (!context) {
      return;
    }
    const sourceId = (request.params as { id: string }).id;
    if (!isUuid(sourceId)) {
      return badRequest(reply, "invalid source id");
    }
    try {
      const result = await fetchSourceNow(context.tenantId, sourceId);
      return reply.send(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === "source_not_found") {
        return notFound(reply, message);
      }
      return badRequest(reply, message);
    }
  });

  fastify.get("/v2/sources/:id/health", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const sourceId = (request.params as { id: string }).id;
    if (!isUuid(sourceId)) {
      return badRequest(reply, "invalid source id");
    }
    const health = await getSourceHealth(context.tenantId, sourceId);
    if (!health) {
      return notFound(reply, "source health not available");
    }
    return reply.send(health);
  });

  // ──────────────────────────────────────────────────────────── Inbox

  fastify.get("/v2/source-items", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const query = request.query as {
      page?: string;
      pageSize?: string;
      sourceId?: string;
      status?: string;
      clusterId?: string;
      search?: string;
      minScore?: string;
      sort?: string;
      direction?: string;
    };
    const page = parsePage(query.page, 1);
    const pageSize = parsePageSize(query.pageSize, 20);
    if (query.status && !isOneOf(query.status, SOURCE_ITEM_STATUSES)) {
      return badRequest(reply, `status must be one of: ${SOURCE_ITEM_STATUSES.join(", ")}`);
    }
    if (query.sort && !isOneOf(query.sort, ["discovered", "score"] as const)) {
      return badRequest(reply, "sort must be one of: discovered, score");
    }
    if (query.direction && !isOneOf(query.direction, ["asc", "desc"] as const)) {
      return badRequest(reply, "direction must be one of: asc, desc");
    }

    const items = await listSourceItems(context.tenantId, {
      page,
      pageSize,
      sourceId: query.sourceId,
      status: query.status as (typeof SOURCE_ITEM_STATUSES)[number] | undefined,
      clusterId: query.clusterId,
      search: parseOptionalString(query.search) ?? undefined,
      minScore: query.minScore ? Number.parseFloat(query.minScore) : undefined,
      sort: query.sort as "discovered" | "score" | undefined,
      direction: query.direction as "asc" | "desc" | undefined,
    });

    return reply.send(items);
  });

  fastify.get("/v2/source-items/:id", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const itemId = (request.params as { id: string }).id;
    if (!isUuid(itemId)) {
      return badRequest(reply, "invalid source item id");
    }
    const item = await getSourceItemDetail(context.tenantId, itemId);
    if (!item) {
      return notFound(reply, "source item not found");
    }
    return reply.send(item);
  });

  fastify.post("/v2/source-items/:id/select", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) {
      return;
    }
    const itemId = (request.params as { id: string }).id;
    if (!isUuid(itemId)) {
      return badRequest(reply, "invalid source item id");
    }
    const item = await setSourceItemStatus(context.tenantId, itemId, "selected", { userId: context.userId });
    if (!item) {
      return notFound(reply, "source item not found");
    }
    return reply.send(item);
  });

  fastify.post("/v2/source-items/:id/reject", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) {
      return;
    }
    const itemId = (request.params as { id: string }).id;
    if (!isUuid(itemId)) {
      return badRequest(reply, "invalid source item id");
    }
    const item = await setSourceItemStatus(context.tenantId, itemId, "rejected", { userId: context.userId });
    if (!item) {
      return notFound(reply, "source item not found");
    }
    return reply.send(item);
  });

  fastify.post("/v2/source-items/bulk", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) {
      return;
    }
    const body = parseBody<{ itemIds?: string[]; status?: string }>(request);
    if (!Array.isArray(body.itemIds) || !body.status) {
      return badRequest(reply, "itemIds and status are required");
    }
    if (!isOneOf(body.status, SOURCE_ITEM_STATUSES)) {
      return badRequest(reply, `status must be one of: ${SOURCE_ITEM_STATUSES.join(", ")}`);
    }
    const updated = await markSourceItemsStatus(
      context.tenantId,
      body.itemIds.filter(isUuid),
      body.status as (typeof SOURCE_ITEM_STATUSES)[number],
    );
    return reply.send({ updated: updated.count });
  });

  fastify.post("/v2/source-items/:id/create-project", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) {
      return;
    }
    const itemId = (request.params as { id: string }).id;
    if (!isUuid(itemId)) {
      return badRequest(reply, "invalid source item id");
    }
    const body = parseBody<{
      siteId?: string;
      goal?: string;
      allowUpdateExisting?: boolean;
    }>(request);
    if (!body.siteId || !isUuid(body.siteId)) {
      return badRequest(reply, "siteId is required");
    }
    if (body.goal && !isOneOf(body.goal, ["news_article", "article"] as const)) {
      return badRequest(reply, "goal must be one of: news_article, article");
    }

    try {
      const result = await createProjectFromSourceItem({
        tenantId: context.tenantId,
        siteId: body.siteId,
        sourceItemId: itemId,
        goal: body.goal as "news_article" | "article" | undefined,
        allowUpdateExisting: body.allowUpdateExisting ?? false,
        userId: context.userId,
      });
      return reply.code(201).send(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.startsWith("already_covered")) {
        return conflict(reply, message);
      }
      if (message === "source_item_not_found") {
        return notFound(reply, message);
      }
      if (message === "site_not_found") {
        return notFound(reply, message);
      }
      return badRequest(reply, message);
    }
  });

  // ──────────────────────────────────────────────────────────── Story clusters

  fastify.get("/v2/story-clusters", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const query = request.query as { page?: string; pageSize?: string; status?: string };
    const page = parsePage(query.page, 1);
    const pageSize = parsePageSize(query.pageSize, 20);
    if (query.status && !isOneOf(query.status, CLUSTER_STATUSES)) {
      return badRequest(reply, `status must be one of: ${CLUSTER_STATUSES.join(", ")}`);
    }
    return reply.send(
      await listStoryClusters(context.tenantId, { page, pageSize, status: query.status }),
    );
  });

  fastify.patch("/v2/story-clusters/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) {
      return;
    }
    const clusterId = (request.params as { id: string }).id;
    if (!isUuid(clusterId)) {
      return badRequest(reply, "invalid cluster id");
    }
    const body = parseBody<{ status?: string }>(request);
    if (!body.status || !isOneOf(body.status, CLUSTER_STATUSES)) {
      return badRequest(reply, `status must be one of: ${CLUSTER_STATUSES.join(", ")}`);
    }
    const cluster = await setClusterStatus(context.tenantId, clusterId, body.status as (typeof CLUSTER_STATUSES)[number]);
    if (!cluster) {
      return notFound(reply, "cluster not found");
    }
    return reply.send(cluster);
  });

  // ──────────────────────────────────────────────────────────── Publications

  // A schedule in the past would fire immediately; publish-now is the explicit way to do that.
  const isPastSchedule = (date: Date | null | undefined) => Boolean(date && date.getTime() < Date.now() - 60_000);

  fastify.get("/v2/publications", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const query = request.query as {
      page?: string;
      pageSize?: string;
      channel?: string;
      status?: string;
      projectId?: string;
      siteId?: string;
      search?: string;
      dateFrom?: string;
      dateTo?: string;
      sort?: string;
      direction?: string;
      failed?: string;
    };
    const page = parsePage(query.page, 1);
    const pageSize = parsePageSize(query.pageSize, 20);
    if (query.channel && !isOneOf(query.channel, PUBLICATION_CHANNELS)) {
      return badRequest(reply, `channel must be one of: ${PUBLICATION_CHANNELS.join(", ")}`);
    }
    if (query.status && !isOneOf(query.status, PUBLICATION_STATES)) {
      return badRequest(reply, `status must be one of: ${PUBLICATION_STATES.join(", ")}`);
    }
    if (query.sort && !isOneOf(query.sort, ["scheduled", "created", "updated"] as const)) {
      return badRequest(reply, "sort must be one of: scheduled, created, updated");
    }
    if (query.direction && !isOneOf(query.direction, ["asc", "desc"] as const)) {
      return badRequest(reply, "direction must be one of: asc, desc");
    }

    const publications = await listPublications(context.tenantId, {
      page,
      pageSize,
      channel: query.channel as (typeof PUBLICATION_CHANNELS)[number] | undefined,
      status: query.status as (typeof PUBLICATION_STATES)[number] | undefined,
      projectId: query.projectId,
      siteId: query.siteId,
      search: parseOptionalString(query.search) ?? undefined,
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
      sort: query.sort as "scheduled" | "created" | "updated" | undefined,
      direction: query.direction as "asc" | "desc" | undefined,
      failedOnly: query.failed === "true",
    });

    return reply.send({
      ...publications,
      items: await Promise.all(
        publications.items.map(async (publication) => ({
          ...publication,
          assetUrl: await buildAssetPublicUrl(publication.version.contentImage?.storagePath ?? null),
        })),
      ),
    });
  });

  fastify.get("/v2/publications/:id", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const publicationId = (request.params as { id: string }).id;
    if (!isUuid(publicationId)) {
      return badRequest(reply, "invalid publication id");
    }
    const publication = await getPublication(context.tenantId, publicationId);
    if (!publication) {
      return notFound(reply, "publication not found");
    }
    return reply.send({
      ...publication,
      assetUrl: await buildAssetPublicUrl(publication.version.contentImage?.storagePath ?? null),
    });
  });

  fastify.post("/v2/publications", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "publishing.manage");
    if (!context) {
      return;
    }
    const body = parseBody<{
      projectId?: string;
      versionId?: string;
      channel?: string;
      accountId?: string;
      siteId?: string;
      socialContentId?: string;
      scheduledFor?: string;
      campaignId?: string;
    }>(request);
    if (!body.projectId || !isUuid(body.projectId)) {
      return badRequest(reply, "projectId is required");
    }
    if (!body.channel || !isOneOf(body.channel, PUBLICATION_CHANNELS)) {
      return badRequest(reply, `channel must be one of: ${PUBLICATION_CHANNELS.join(", ")}`);
    }

    const project = await prisma.contentProject.findFirst({
      where: { id: body.projectId, tenantId: context.tenantId },
      include: { versions: { orderBy: { versionNumber: "desc" }, take: 1 } },
    });
    if (!project) {
      return notFound(reply, "project not found");
    }
    const versionId = body.versionId ?? project.versions[0]?.id;
    if (!versionId) {
      return badRequest(reply, "project has no versions");
    }
    if (isPastSchedule(parseIsoDate(body.scheduledFor))) {
      return badRequest(reply, "scheduled_in_past: pick a future time or use Publish now");
    }

    try {
      const publication = await createPublication({
        tenantId: context.tenantId,
        projectId: project.id,
        versionId,
        channel: body.channel as (typeof PUBLICATION_CHANNELS)[number],
        accountId: body.accountId ?? null,
        siteId: body.siteId ?? (body.channel === "website" ? project.siteId : null),
        socialContentId: body.socialContentId ?? null,
        scheduledFor: parseIsoDate(body.scheduledFor),
        campaignId: body.campaignId ?? null,
        manualOverride: true,
      });
      return reply.code(201).send(publication);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === "publication_in_flight" || message.startsWith("invalid_publication_transition")) {
        return conflict(reply, message);
      }
      return badRequest(reply, message);
    }
  });

  fastify.patch("/v2/publications/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "publishing.manage");
    if (!context) {
      return;
    }
    const publicationId = (request.params as { id: string }).id;
    if (!isUuid(publicationId)) {
      return badRequest(reply, "invalid publication id");
    }
    const body = parseBody<{ scheduledFor?: string; accountId?: string | null }>(request);
    if (isPastSchedule(parseIsoDate(body.scheduledFor))) {
      return badRequest(reply, "scheduled_in_past: pick a future time or use Publish now");
    }
    try {
      const publication = await updatePublicationSchedule(context.tenantId, publicationId, {
        scheduledFor: parseIsoDate(body.scheduledFor) ?? undefined,
        accountId: body.accountId,
      });
      if (!publication) {
        return notFound(reply, "publication not found");
      }
      return reply.send(publication);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === "publication_not_editable" || message.startsWith("invalid_publication_transition")) {
        return conflict(reply, message);
      }
      return badRequest(reply, message);
    }
  });

  fastify.delete("/v2/publications/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "publishing.manage");
    if (!context) {
      return;
    }
    const publicationId = (request.params as { id: string }).id;
    if (!isUuid(publicationId)) {
      return badRequest(reply, "invalid publication id");
    }
    try {
      const publication = await deletePublication(context.tenantId, publicationId);
      if (!publication) {
        return notFound(reply, "publication not found");
      }
      return reply.send(publication);
    } catch (error) {
      return conflict(reply, error instanceof Error ? error.message : String(error));
    }
  });

  fastify.post("/v2/publications/:id/schedule", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "publishing.manage");
    if (!context) {
      return;
    }
    const publicationId = (request.params as { id: string }).id;
    if (!isUuid(publicationId)) {
      return badRequest(reply, "invalid publication id");
    }
    const body = parseBody<{ scheduledFor?: string }>(request);
    const scheduledFor = parseIsoDate(body.scheduledFor);
    if (!scheduledFor) {
      return badRequest(reply, "scheduledFor (ISO date) is required");
    }
    if (isPastSchedule(scheduledFor)) {
      return badRequest(reply, "scheduled_in_past: pick a future time or use Publish now");
    }
    try {
      const publication = await updatePublicationSchedule(context.tenantId, publicationId, { scheduledFor });
      if (!publication) {
        return notFound(reply, "publication not found");
      }
      return reply.send(publication);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === "publication_not_editable" || message.startsWith("invalid_publication_transition")) {
        return conflict(reply, message);
      }
      return badRequest(reply, message);
    }
  });

  fastify.post("/v2/publications/:id/reschedule", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "publishing.manage");
    if (!context) {
      return;
    }
    const publicationId = (request.params as { id: string }).id;
    if (!isUuid(publicationId)) {
      return badRequest(reply, "invalid publication id");
    }
    const body = parseBody<{ scheduledFor?: string }>(request);
    const scheduledFor = parseIsoDate(body.scheduledFor);
    if (!scheduledFor) {
      return badRequest(reply, "scheduledFor (ISO date) is required");
    }
    if (isPastSchedule(scheduledFor)) {
      return badRequest(reply, "scheduled_in_past: pick a future time or use Publish now");
    }
    try {
      const publication = await updatePublicationSchedule(context.tenantId, publicationId, { scheduledFor });
      if (!publication) {
        return notFound(reply, "publication not found");
      }
      return reply.send(publication);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === "publication_not_editable" || message.startsWith("invalid_publication_transition")) {
        return conflict(reply, message);
      }
      return badRequest(reply, message);
    }
  });

  fastify.post("/v2/publications/:id/publish-now", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "publishing.manage");
    if (!context) {
      return;
    }
    const publicationId = (request.params as { id: string }).id;
    if (!isUuid(publicationId)) {
      return badRequest(reply, "invalid publication id");
    }
    const owned = await prisma.publication.findFirst({ where: { id: publicationId, tenantId: context.tenantId }, select: { id: true } });
    if (!owned) {
      return notFound(reply, "publication not found");
    }
    // A human release still needs a destination it can reach: surface blockers now, not at the next scheduler tick.
    const readiness = await getPublicationReleaseReadiness(publicationId, { manual: true });
    if (!readiness.ready) {
      return conflict(reply, `release_blocked:${readiness.blockers.join(",")}`);
    }
    try {
      const publication = await updatePublicationSchedule(context.tenantId, publicationId, {
        scheduledFor: new Date(Date.now() + 1000),
        auditAction: "publication.release_requested",
      });
      if (!publication) {
        return notFound(reply, "publication not found");
      }
      return reply.send(publication);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === "publication_not_editable" || message.startsWith("invalid_publication_transition")) {
        return conflict(reply, message);
      }
      return badRequest(reply, message);
    }
  });

  fastify.post("/v2/publications/:id/cancel", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "publishing.manage");
    if (!context) {
      return;
    }
    const publicationId = (request.params as { id: string }).id;
    if (!isUuid(publicationId)) {
      return badRequest(reply, "invalid publication id");
    }
    try {
      const publication = await updatePublicationSchedule(context.tenantId, publicationId, { cancel: true });
      if (!publication) {
        return notFound(reply, "publication not found");
      }
      return reply.send(publication);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === "publication_not_editable" || message.startsWith("invalid_publication_transition")) {
        return conflict(reply, message);
      }
      return badRequest(reply, message);
    }
  });

  fastify.post("/v2/publications/:id/retry", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "publishing.manage");
    if (!context) {
      return;
    }
    const publicationId = (request.params as { id: string }).id;
    if (!isUuid(publicationId)) {
      return badRequest(reply, "invalid publication id");
    }
    try {
      const publication = await retryPublication(context.tenantId, publicationId);
      if (!publication) {
        return notFound(reply, "publication not found");
      }
      return reply.send(publication);
    } catch (error) {
      return conflict(reply, error instanceof Error ? error.message : String(error));
    }
  });

  fastify.post("/v2/publications/:id/unpublish", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "publishing.manage");
    if (!context) {
      return;
    }
    const publicationId = (request.params as { id: string }).id;
    if (!isUuid(publicationId)) {
      return badRequest(reply, "invalid publication id");
    }
    try {
      const publication = await unpublishPublication(context.tenantId, publicationId);
      if (!publication) {
        return notFound(reply, "publication not found");
      }
      return reply.send(publication);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === "publication_missing_external_id") {
        return conflict(reply, "publication has no external id to unpublish");
      }
      return conflict(reply, message);
    }
  });

  // ──────────────────────────────────────────────────────────── Calendar

  fastify.get("/v2/calendar", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const query = request.query as { from?: string; to?: string; channel?: string; siteId?: string };
    const from = parseIsoDate(query.from) ?? new Date(Date.now() - 7 * 24 * 3_600_000);
    const to = parseIsoDate(query.to) ?? new Date(Date.now() + 7 * 24 * 3_600_000);
    if (query.channel && !isOneOf(query.channel, PUBLICATION_CHANNELS)) {
      return badRequest(reply, `channel must be one of: ${PUBLICATION_CHANNELS.join(", ")}`);
    }
    const events = await listCalendarEvents(context.tenantId, {
      from,
      to,
      channel: query.channel as (typeof PUBLICATION_CHANNELS)[number] | undefined,
      siteId: query.siteId,
    });
    // Wall-clock times are shown and entered in the site's timezone; scheduledFor stays UTC.
    const site = query.siteId && isUuid(query.siteId)
      ? await prisma.site.findFirst({ where: { id: query.siteId, tenantId: context.tenantId }, select: { timezone: true } })
      : null;
    // keywordMetrics=false tells the calendar why Volume/Difficulty show "—".
    return reply.send({ items: events, timeZone: site?.timezone ?? null, keywordMetrics: await seoCapabilityAvailable("keyword_metrics") });
  });

  // ──────────────────────────────────────────────────────────── Social

  fastify.get("/v2/projects/:id/social", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const projectId = (request.params as { id: string }).id;
    if (!isUuid(projectId)) {
      return badRequest(reply, "invalid project id");
    }
    const channel = parseOptionalString((request.query as { channel?: string }).channel);
    if (channel && !isOneOf(channel, SOCIAL_CHANNELS)) {
      return badRequest(reply, `channel must be one of: ${SOCIAL_CHANNELS.join(", ")}`);
    }
    const social = await listSocialContent(context.tenantId, {
      projectId,
      channel: channel as (typeof SOCIAL_CHANNELS)[number] | undefined,
    });
    return reply.send({ items: social });
  });

  fastify.post("/v2/projects/:id/social/generate", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) {
      return;
    }
    const projectId = (request.params as { id: string }).id;
    if (!isUuid(projectId)) {
      return badRequest(reply, "invalid project id");
    }
    const body = parseBody<{
      channels?: string[];
      threadLength?: number;
      versionId?: string;
      instagramFormat?: "instagram_carousel" | "instagram_story";
    }>(request);
    if (body.instagramFormat !== undefined && !isOneOf(body.instagramFormat, ["instagram_carousel", "instagram_story"] as const)) {
      return badRequest(reply, "invalid Instagram format");
    }
    if (body.channels !== undefined && !Array.isArray(body.channels)) {
      return badRequest(reply, "channels must be an array");
    }
    const channels = (body.channels ?? ["x", "instagram"]).filter((channel): channel is (typeof SOCIAL_CHANNELS)[number] =>
      isOneOf(channel, SOCIAL_CHANNELS),
    );
    if (channels.length === 0) {
      return badRequest(reply, "channels must include x, instagram and/or facebook");
    }

    const project = await prisma.contentProject.findFirst({
      where: { id: projectId, tenantId: context.tenantId },
      include: { versions: { orderBy: { versionNumber: "desc" }, take: 1 } },
    });
    if (!project) {
      return notFound(reply, "project not found");
    }
    const versionId = body.versionId ?? project.versions[0]?.id;
    if (!versionId) {
      return badRequest(reply, "project has no versions");
    }

    try {
      const result = await createSocialGenerationJobs(context.tenantId, {
        projectId,
        versionId,
        channels,
        threadLength: body.threadLength ?? 1,
        instagramFormat: body.instagramFormat,
      });
      return reply.code(202).send({ job_id: result.jobId, status: "queued" });
    } catch (error) {
      return badRequest(reply, error instanceof Error ? error.message : String(error));
    }
  });

  fastify.patch("/v2/social/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) {
      return;
    }
    const socialId = (request.params as { id: string }).id;
    if (!isUuid(socialId)) {
      return badRequest(reply, "invalid social content id");
    }
    const body = parseBody<{
      body?: string;
      title?: string;
      hashtags?: string[];
      editorialStatus?: string;
      mediaAssetIds?: string[];
    }>(request);
    if (body.editorialStatus && !isOneOf(body.editorialStatus, SOCIAL_EDITORIAL_STATUSES)) {
      return badRequest(reply, `editorialStatus must be one of: ${SOCIAL_EDITORIAL_STATUSES.join(", ")}`);
    }
    if (body.body !== undefined && typeof body.body !== "string") return badRequest(reply, "invalid social body");
    if (body.title !== undefined && typeof body.title !== "string") return badRequest(reply, "invalid social title");
    if (body.hashtags !== undefined && (!Array.isArray(body.hashtags) || body.hashtags.some((tag) => typeof tag !== "string"))) {
      return badRequest(reply, "invalid social hashtags");
    }
    if (body.mediaAssetIds !== undefined && (!Array.isArray(body.mediaAssetIds) || body.mediaAssetIds.some((id) => typeof id !== "string"))) {
      return badRequest(reply, "invalid social media assets");
    }
    let social;
    try {
      social = await updateSocialContent(context.tenantId, socialId, {
        body: body.body,
        title: body.title,
        hashtags: body.hashtags,
        editorialStatus: body.editorialStatus as "draft" | "approved" | "rejected" | undefined,
        mediaAssetIds: body.mediaAssetIds,
        userId: context.userId,
      });
    } catch (error) {
      return badRequest(reply, error instanceof Error ? error.message : String(error));
    }
    if (!social) {
      return notFound(reply, "social content not found");
    }
    const review = body.editorialStatus ? await recordSocialReview(context.tenantId, social.id, body.editorialStatus as "draft" | "approved" | "rejected", context.userId) : null;
    const publication = body.editorialStatus === "approved" ? await scheduleApprovedSocial(context.tenantId, social.id, new Date(), undefined, undefined, context.userId) : null;
    // approved but unscheduled ⇒ no connected account for this channel yet, or the channel is off: blockers say which.
    const unscheduled = body.editorialStatus === "approved" && !publication;
    const blockers = unscheduled && review ? (await getChannelPolicy(context.tenantId, review.siteId, social.channel, { contentType: social.contentType })).blockers : undefined;
    return reply.send({ ...social, publication, needsAccount: unscheduled, ...(blockers ? { blockers } : {}) });
  });

  fastify.get("/v2/sites/:id/social", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) {
      return badRequest(reply, "invalid site id");
    }
    const query = request.query as { channel?: string; postId?: string };
    const channel = parseOptionalString(query.channel);
    if (channel && !isOneOf(channel, SOCIAL_CHANNELS)) {
      return badRequest(reply, `channel must be one of: ${SOCIAL_CHANNELS.join(", ")}`);
    }
    const postId = parseOptionalString(query.postId);
    if (postId && !isUuid(postId)) return badRequest(reply, "invalid social content id");
    const items = await listSiteSocialContent(context.tenantId, siteId, channel as (typeof SOCIAL_CHANNELS)[number] | undefined, postId);
    return reply.send({ items });
  });

  fastify.post("/v2/social/:id/duplicate", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const id = (request.params as { id: string }).id;
    if (!isUuid(id)) return badRequest(reply, "invalid social content id");
    try {
      const copy = await duplicateSocialContent(context.tenantId, id);
      return copy ? reply.code(201).send(copy) : notFound(reply, "social content not found");
    } catch (error) {
      return badRequest(reply, error instanceof Error ? error.message : String(error));
    }
  });

  fastify.delete("/v2/social/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const id = (request.params as { id: string }).id;
    if (!isUuid(id)) return badRequest(reply, "invalid social content id");
    if (!await deleteSocialDraft(context.tenantId, id)) return conflict(reply, "Solo se pueden eliminar borradores sin historial de publicación.");
    return reply.code(204).send();
  });

  fastify.post("/v2/social/:id/slides", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const id = (request.params as { id: string }).id;
    if (!isUuid(id)) return badRequest(reply, "invalid social content id");
    const { headline, body } = parseBody<{ headline?: string; body?: string }>(request);
    if (typeof headline !== "string" || !headline.trim() || headline.trim().length > 60 ||
        typeof body !== "string" || body.trim().length > 180) {
      return badRequest(reply, "Escribe un título de hasta 60 caracteres y un texto de hasta 180.");
    }
    try {
      if (!await appendSocialSlide(context.tenantId, id, { headline: headline.trim(), body: body.trim() })) {
        return conflict(reply, "Solo se pueden añadir diapositivas a un carrusel en borrador.");
      }
      return reply.code(204).send();
    } catch (error) {
      return badRequest(reply, error instanceof Error ? error.message : String(error));
    }
  });

  fastify.post("/v2/social/:id/schedule", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "publishing.manage");
    if (!context) return;
    const id = (request.params as { id: string }).id;
    if (!isUuid(id)) return badRequest(reply, "invalid social content id");
    const body = parseBody<{ scheduledFor?: string; accountId?: string }>(request);
    const scheduledFor = parseIsoDate(body.scheduledFor);
    if (!scheduledFor || isPastSchedule(scheduledFor)) return badRequest(reply, "Elige una fecha y hora futuras.");
    if (body.accountId !== undefined && !isUuid(body.accountId)) return badRequest(reply, "invalid account id");
    try {
      const publication = await scheduleApprovedSocial(context.tenantId, id, new Date(), scheduledFor, body.accountId, context.userId);
      return publication ? reply.send(publication) : conflict(reply, "Aprueba el contenido y conecta una cuenta para programarlo.");
    } catch (error) {
      return conflict(reply, error instanceof Error ? error.message : String(error));
    }
  });

  fastify.post("/v2/social/:id/published", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "publishing.manage");
    if (!context) return;
    const id = (request.params as { id: string }).id;
    if (!isUuid(id)) return badRequest(reply, "invalid social content id");
    if (!await markSocialPublished(context.tenantId, id)) return conflict(reply, "Esta publicación ya está publicada o se está enviando.");
    return reply.code(204).send();
  });

  fastify.post("/v2/social/:id/regenerate", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) {
      return;
    }
    const socialId = (request.params as { id: string }).id;
    if (!isUuid(socialId)) {
      return badRequest(reply, "invalid social content id");
    }
    const { instructions, parts } = parseBody<{ instructions?: unknown; parts?: unknown }>(request);
    if (instructions !== undefined && (typeof instructions !== "string" || instructions.trim().length > 500)) {
      return badRequest(reply, "Las indicaciones admiten hasta 500 caracteres.");
    }
    if (parts !== undefined && (!Array.isArray(parts) || !parts.length || parts.some((part) => !(REGENERATE_PARTS as readonly unknown[]).includes(part)))) {
      return badRequest(reply, `parts admite solo: ${REGENERATE_PARTS.join(", ")}.`);
    }
    try {
      const result = await regenerateSocial(context.tenantId, socialId, instructions?.trim() || undefined, parts ? [...new Set(parts as RegeneratePart[])] : undefined);
      if (!result) {
        return notFound(reply, "social content not found");
      }
      return reply.code(202).send({ job_id: result.jobId, status: "queued" });
    } catch (error) {
      return conflict(reply, error instanceof Error ? error.message : String(error));
    }
  });

  fastify.get("/v2/social/:id/revisions", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const id = (request.params as { id: string }).id;
    if (!isUuid(id)) return badRequest(reply, "invalid social content id");
    const revisions = await listRevisions(context.tenantId, id);
    return revisions ? reply.send(revisions) : notFound(reply, "social content not found");
  });

  fastify.post("/v2/social/:id/revisions/:revision/restore", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const { id, revision } = request.params as { id: string; revision: string };
    if (!isUuid(id) || !/^\d{1,6}$/.test(revision)) return badRequest(reply, "invalid social content id or revision");
    try {
      const restored = await restoreRevision(context.tenantId, id, Number(revision), context.userId);
      return restored ? reply.send(restored) : notFound(reply, "social content not found");
    } catch (error) {
      if (error instanceof PromptRuleError) return notFound(reply, error.message);
      return conflict(reply, error instanceof Error ? error.message : String(error));
    }
  });

  fastify.put("/v2/social/:id/media", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const id = (request.params as { id: string }).id;
    if (!isUuid(id)) return badRequest(reply, "invalid social content id");
    const body = parseBody<{ slides?: unknown; imageAssetId?: string | null }>(request);
    if (body.imageAssetId !== undefined && body.imageAssetId !== null && !isUuid(body.imageAssetId)) return badRequest(reply, "invalid image asset id");
    if (body.slides === undefined && body.imageAssetId === undefined) return badRequest(reply, "Nada que cambiar.");
    try {
      const slides = body.slides === undefined ? undefined : validateSlideTexts(body.slides);
      if (!await updateSocialMedia(context.tenantId, id, { slides, imageAssetId: body.imageAssetId })) {
        return conflict(reply, "Solo se pueden cambiar las imágenes de un borrador sin publicar.");
      }
      return reply.code(204).send();
    } catch (error) {
      return badRequest(reply, error instanceof Error ? error.message : String(error));
    }
  });

  fastify.get("/v2/sites/:id/social/metrics", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const channel = parseOptionalString((request.query as { channel?: string }).channel);
    if (channel && !isOneOf(channel, SOCIAL_CHANNELS)) return badRequest(reply, `channel must be one of: ${SOCIAL_CHANNELS.join(", ")}`);
    return reply.send(await getSiteSocialMetrics(context.tenantId, siteId, channel as (typeof SOCIAL_CHANNELS)[number] | undefined));
  });

  fastify.post("/v2/sites/:id/social/metrics/sync", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "publishing.manage");
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    return reply.send(await syncSocialMetrics({ tenantId: context.tenantId, siteId, force: true, limit: 50 }));
  });

  // ──────────────────────────────────────────────────────────── Publishing accounts

  fastify.get("/v2/publishing-accounts", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const query = request.query as { platform?: string };
    if (query.platform && !isOneOf(query.platform, ACCOUNT_PLATFORMS)) {
      return badRequest(reply, `platform must be one of: ${ACCOUNT_PLATFORMS.join(", ")}`);
    }
    const accounts = await prisma.publishingAccount.findMany({
      where: {
        tenantId: context.tenantId,
        ...(query.platform ? { platform: query.platform as (typeof ACCOUNT_PLATFORMS)[number] } : {}),
      },
      orderBy: { platform: "asc" },
      include: { site: { select: { id: true, name: true, key: true } } },
    });
    return reply.send({
      items: accounts.map((account) => ({
        id: account.id,
        tenantId: account.tenantId,
        siteId: account.siteId,
        site: account.site,
        platform: account.platform,
        displayName: account.displayName,
        externalAccountId: account.externalAccountId,
        provider: account.provider,
        providerProfileId: account.providerProfileId,
        providerAccountId: account.providerAccountId,
        username: account.username,
        avatarUrl: account.avatarUrl,
        connectionStatus: account.connectionStatus,
        connectionMetadata: account.connectionMetadata,
        connectedAt: account.connectedAt,
        lastError: account.lastError,
        enabled: account.enabled,
        status: account.status,
        configuration: account.configuration,
        lastVerifiedAt: account.lastVerifiedAt,
        createdAt: account.createdAt,
        updatedAt: account.updatedAt,
        hasCredentials: Boolean(account.credentialsRef),
        // credentialsRef and credentialsCiphertext are intentionally never
        // serialized to the client (Phase 5 security hardening).
      })),
    });
  });

  fastify.post("/v2/publishing-accounts", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "integrations.manage");
    if (!context) {
      return;
    }
    const body = parseBody<{
      platform?: string;
      displayName?: string;
      externalAccountId?: string;
      credentialsRef?: string;
      siteId?: string;
      enabled?: boolean;
      configuration?: Record<string, unknown>;
    }>(request);
    if (!body.platform || !isOneOf(body.platform, ACCOUNT_PLATFORMS)) {
      return badRequest(reply, `platform must be one of: ${ACCOUNT_PLATFORMS.join(", ")}`);
    }
    if (!body.displayName?.trim()) {
      return badRequest(reply, "displayName is required");
    }
    if (body.platform !== "website" && !body.credentialsRef?.trim()) {
      return badRequest(reply, "credentialsRef (environment variable name) is required for social accounts");
    }
    const account = await prisma.publishingAccount.create({
      data: {
        tenantId: context.tenantId,
        siteId: parseOptionalString(body.siteId) ?? null,
        platform: body.platform as (typeof ACCOUNT_PLATFORMS)[number],
        displayName: body.displayName.trim(),
        externalAccountId: parseOptionalString(body.externalAccountId),
        credentialsRef: parseOptionalString(body.credentialsRef),
        enabled: body.enabled ?? true,
        configuration: body.configuration ? (body.configuration as Prisma.InputJsonObject) : Prisma.JsonNull,
      },
    });
    await writeAudit({
      tenantId: context.tenantId,
      actorType: "user",
      actorUserId: context.userId,
      action: "connection.created",
      entityType: "publishing_account",
      entityId: account.id,
      metadata: { platform: account.platform, siteId: account.siteId, hasCredentials: Boolean(account.credentialsRef) },
    });
    return reply.code(201).send({
      id: account.id,
      tenantId: account.tenantId,
      siteId: account.siteId,
      platform: account.platform,
      displayName: account.displayName,
      externalAccountId: account.externalAccountId,
      provider: account.provider,
      username: account.username,
      connectionStatus: account.connectionStatus,
      enabled: account.enabled,
      status: account.status,
      configuration: account.configuration,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
      hasCredentials: Boolean(account.credentialsRef),
    });
  });

  fastify.patch("/v2/publishing-accounts/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "integrations.manage");
    if (!context) {
      return;
    }
    const accountId = (request.params as { id: string }).id;
    if (!isUuid(accountId)) {
      return badRequest(reply, "invalid account id");
    }
    const body = parseBody<{
      displayName?: string;
      externalAccountId?: string;
      credentialsRef?: string;
      enabled?: boolean;
      status?: string;
      configuration?: Record<string, unknown>;
    }>(request);
    if (body.status && !isOneOf(body.status, ACCOUNT_STATUSES)) {
      return badRequest(reply, `status must be one of: ${ACCOUNT_STATUSES.join(", ")}`);
    }
    const existing = await prisma.publishingAccount.findFirst({ where: { id: accountId, tenantId: context.tenantId } });
    if (!existing) {
      return notFound(reply, "account not found");
    }
    const account = await prisma.publishingAccount.update({
      where: { id: existing.id },
      data: {
        displayName: body.displayName?.trim() || undefined,
        externalAccountId: parseOptionalString(body.externalAccountId) ?? undefined,
        credentialsRef: body.credentialsRef === undefined ? undefined : parseOptionalString(body.credentialsRef),
        enabled: body.enabled,
        status: body.status as (typeof ACCOUNT_STATUSES)[number] | undefined,
        configuration: body.configuration ? (body.configuration as Prisma.InputJsonObject) : undefined,
      },
    });
    await writeAudit({
      tenantId: context.tenantId,
      actorType: "user",
      actorUserId: context.userId,
      action: body.credentialsRef === undefined ? "connection.updated" : "connection.credential_replaced",
      entityType: "publishing_account",
      entityId: account.id,
      metadata: { platform: account.platform, enabled: account.enabled, hasCredentials: Boolean(account.credentialsRef) },
    });
    return reply.send({
      id: account.id,
      tenantId: account.tenantId,
      siteId: account.siteId,
      platform: account.platform,
      displayName: account.displayName,
      externalAccountId: account.externalAccountId,
      provider: account.provider,
      username: account.username,
      connectionStatus: account.connectionStatus,
      enabled: account.enabled,
      status: account.status,
      configuration: account.configuration,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
      hasCredentials: Boolean(account.credentialsRef),
    });
  });

  fastify.delete("/v2/publishing-accounts/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "integrations.manage");
    if (!context) {
      return;
    }
    const accountId = (request.params as { id: string }).id;
    if (!isUuid(accountId)) {
      return badRequest(reply, "invalid account id");
    }
    const existing = await prisma.publishingAccount.findFirst({ where: { id: accountId, tenantId: context.tenantId } });
    if (!existing) {
      return notFound(reply, "account not found");
    }
    await prisma.publishingAccount.delete({ where: { id: existing.id } });
    await writeAudit({
      tenantId: context.tenantId,
      actorType: "user",
      actorUserId: context.userId,
      action: "connection.deleted",
      entityType: "publishing_account",
      entityId: existing.id,
      metadata: { platform: existing.platform, siteId: existing.siteId },
    });
    return reply.send({ ok: true });
  });

  fastify.post("/v2/publishing-accounts/:id/verify", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "integrations.manage");
    if (!context) {
      return;
    }
    const accountId = (request.params as { id: string }).id;
    if (!isUuid(accountId)) {
      return badRequest(reply, "invalid account id");
    }
    const account = await prisma.publishingAccount.findFirst({ where: { id: accountId, tenantId: context.tenantId } });
    if (!account) {
      return notFound(reply, "account not found");
    }
    if (account.platform === "website") {
      return reply.send({ ok: true, message: "website_account_no_verification" });
    }
    const credentials = readCredentialsByRef(account.credentialsRef);
    if (!credentials) {
      return reply.send({ ok: false, message: "credentials_not_resolved" });
    }
    const { getSocialPublisher } = await import("./social-publishers");
    const publisher = getSocialPublisher(account.platform as "x" | "instagram" | "facebook");
    const result = await publisher.validateCredentials(credentials);
    await prisma.publishingAccount.update({
      where: { id: account.id },
      data: {
        status: result.ok ? "active" : "error",
        lastVerifiedAt: new Date(),
      },
    });
    await writeAudit({
      tenantId: context.tenantId,
      actorType: "user",
      actorUserId: context.userId,
      action: "connection.tested",
      entityType: "publishing_account",
      entityId: account.id,
      metadata: { platform: account.platform, ok: result.ok },
    });
    return reply.send(result);
  });

  // ──────────────────────────────────────────────────────────── Automation

  async function automationSiteId(tenantId: string, value: unknown, reply: FastifyReply): Promise<string | null | undefined> {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string" || !isUuid(value.trim())) {
      badRequest(reply, "invalid site id");
      return;
    }
    const site = await prisma.site.findFirst({ where: { id: value.trim(), tenantId }, select: { id: true } });
    if (!site) {
      notFound(reply, "site not found");
      return;
    }
    return site.id;
  }

  fastify.get("/v2/automation", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const siteId = await automationSiteId(context.tenantId, (request.query as { siteId?: string }).siteId, reply);
    if (siteId === undefined) return;
    const policy = await getOrCreatePolicy(context.tenantId, siteId);
    return reply.send({ ...policy, mode: normalizeAutomationMode(policy.mode, policy) });
  });

  fastify.patch("/v2/automation", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "workspace.manage");
    if (!context) {
      return;
    }
    const body = parseBody<UpdatePolicyInput & { siteId?: string }>(request);
    const siteId = await automationSiteId(context.tenantId, body.siteId, reply);
    if (siteId === undefined) return;
    try {
      const policy = await updatePolicy(
        context.tenantId,
        siteId,
        {
          enabled: body.enabled,
          timezone: body.timezone,
          articlesPerDay: body.articlesPerDay,
          maxArticlesPerDay: body.maxArticlesPerDay,
          xPostsPerDay: body.xPostsPerDay,
          instagramPostsPerDay: body.instagramPostsPerDay,
          minimumMinutesBetweenArticles: body.minimumMinutesBetweenArticles,
          activeDaysOfWeek: body.activeDaysOfWeek,
          publishingWindows: body.publishingWindows,
          autoGenerate: body.autoGenerate,
          autoApprove: body.autoApprove,
          autoSchedule: body.autoSchedule,
          autoPublish: body.autoPublish,
          minimumStoryScore: body.minimumStoryScore,
          categories: body.categories,
          excludedCategories: body.excludedCategories,
          priorityTopics: body.priorityTopics,
          imageRequired: body.imageRequired,
          socialRequired: body.socialRequired,
          maximumQueueSize: body.maximumQueueSize,
          articlesPerHour: body.articlesPerHour,
          socialPostsPerHour: body.socialPostsPerHour,
          maximumDailySocial: body.maximumDailySocial,
          socialTimingMinutesX: body.socialTimingMinutesX,
          socialTimingMinutesInstagram: body.socialTimingMinutesInstagram,
          sourceSelectionRules: body.sourceSelectionRules,
          mode: body.mode,
          autoRepair: body.autoRepair,
          maxRepairAttempts: body.maxRepairAttempts,
          autonomousQaThresholds: body.autonomousQaThresholds,
          sourceRequirements: body.sourceRequirements,
        },
        context.userId,
      );
      return reply.send(policy);
    } catch (error) {
      if (error instanceof Error && error.message === "publication_circuit_open") {
        return reply.code(409).send({ error: "conflict", message: error.message });
      }
      return badRequest(reply, error instanceof Error ? error.message : String(error));
    }
  });

  fastify.get("/v2/automation/status", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const siteId = await automationSiteId(context.tenantId, (request.query as { siteId?: string }).siteId, reply);
    if (siteId === undefined) return;
    return reply.send(await getAutomationStatus(context.tenantId, siteId));
  });

  fastify.post("/v2/automation/pause", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "workspace.manage");
    if (!context) {
      return;
    }
    const body = parseBody<{ siteId?: string; reason?: string }>(request);
    const siteId = await automationSiteId(context.tenantId, body.siteId, reply);
    if (siteId === undefined) return;
    const policy = await pauseAutomation(
      context.tenantId,
      siteId,
      parseOptionalString(body.reason) ?? "paused_manually",
      context.userId,
    );
    return reply.send(policy);
  });

  fastify.post("/v2/automation/resume", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "workspace.manage");
    if (!context) {
      return;
    }
    const body = parseBody<{ siteId?: string }>(request);
    const siteId = await automationSiteId(context.tenantId, body.siteId, reply);
    if (siteId === undefined) return;
    try {
      return reply.send(await resumeAutomation(context.tenantId, siteId, context.userId));
    } catch (error) {
      if (error instanceof Error && error.message === "publication_circuit_open") {
        return reply.code(409).send({ error: "conflict", message: error.message });
      }
      throw error;
    }
  });

  fastify.get("/v2/automation/health", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "workspace.manage");
    if (!context) {
      return;
    }
    const workers = await listWorkerHeartbeats();
    const policies = await prisma.automationPolicy.findMany({
      where: { tenantId: context.tenantId },
      select: {
        id: true,
        siteId: true,
        mode: true,
        enabled: true,
        state: true,
        circuitOpen: true,
        circuitOpenedAt: true,
        consecutivePublishFailures: true,
        pausedReason: true,
      },
    });
    const redisConfigured = Boolean(getEnv("REDIS_URL", ""));
    return reply.send({
      redisConfigured,
      workers,
      policies,
      degraded: !redisConfigured || workers.some((worker) => worker.stale) || policies.some((policy) => policy.circuitOpen),
    });
  });

  fastify.post("/v2/automation/recover", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "workspace.manage");
    if (!context) {
      return;
    }
    const body = parseBody<{ siteId?: string; dryRun?: boolean; statuses?: string[] }>(request);
    const siteId = await automationSiteId(context.tenantId, body.siteId, reply);
    if (siteId === undefined) return;
    const report = await recoverStuckAutoProjects({
      tenantId: context.tenantId,
      siteId,
      dryRun: body.dryRun === true,
      statuses: Array.isArray(body.statuses) ? body.statuses : undefined,
    });
    return reply.send(report);
  });

  // ──────────────────────────────────────────────────────────── Editorial plans

  fastify.get("/v2/editorial-plans", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const query = request.query as { page?: string; pageSize?: string; siteId?: string };
    return reply.send(await listEditorialPlans(
      context.tenantId,
      parsePage(query.page, 1),
      parsePageSize(query.pageSize, 20),
      query.siteId && isUuid(query.siteId) ? query.siteId : undefined,
    ));
  });

  fastify.get("/v2/editorial-plans/:id", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const planId = (request.params as { id: string }).id;
    if (!isUuid(planId)) return badRequest(reply, "invalid editorial plan id");
    const plan = await getEditorialPlan(context.tenantId, planId);
    if (!plan) return notFound(reply, "editorial plan not found");
    return reply.send(plan);
  });

  fastify.post("/v2/editorial-plans/generate", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const body = parseBody<{
      siteId?: string;
      briefId?: string;
      dateFrom?: string;
      dateTo?: string;
      objective?: string;
      channels?: string[];
      publicationCount?: number;
      frequency?: string;
      timezone?: string;
      accountIds?: string[];
      language?: string;
      audience?: string;
      topics?: string[];
      excludedTopics?: string[];
      strategyMode?: string;
      primaryIntent?: string;
      contentFormats?: string[];
      market?: string;
      campaignName?: string;
      existingCluster?: string;
      newCluster?: boolean;
      freeAiDiscovery?: boolean;
      seasonalEvents?: string[];
      brandsOrEntities?: string[];
      keywordSeeds?: string[];
      allowWithoutIntelligence?: boolean;
      async?: boolean;
      articlesPerDay?: number;
      weekdays?: number[];
      weekdayQuotas?: Record<string, number>;
      excludedDates?: string[];
      publishTimes?: string[];
    }>(request);
    let dateFrom = parseIsoDate(body.dateFrom);
    let dateTo = parseIsoDate(body.dateTo);
    const channels = (body.channels ?? []).filter((channel): channel is (typeof PUBLICATION_CHANNELS)[number] =>
      isOneOf(channel, PUBLICATION_CHANNELS),
    );
    if (!dateFrom || !dateTo) return badRequest(reply, "dateFrom and dateTo are required ISO dates");
    if (!body.siteId || !isUuid(body.siteId)) return badRequest(reply, "siteId is required and must be a valid id");
    if (channels.length === 0) return badRequest(reply, "channels must include website, x, or instagram");
    // Plans are scheduled in the destination site's timezone unless the request names one explicitly.
    const siteTz = await siteTimezone(context.tenantId, body.siteId);
    if (!siteTz) return notFound(reply, "site not found");
    const timezone = parseOptionalString(body.timezone) ?? siteTz;
    // Cadence mode: the app computes exact local-date slots; publicationCount is derived, never trusted.
    let slotRequest: PlanSlotRequest | undefined;
    let slots: PlanSlot[] | undefined;
    let skippedPast: Array<{ localDate: string; localTime: string }> = [];
    if (body.articlesPerDay !== undefined) {
      slotRequest = {
        dateFrom: String(body.dateFrom).slice(0, 10),
        dateTo: String(body.dateTo).slice(0, 10),
        timezone,
        articlesPerDay: Number(body.articlesPerDay),
        weekdays: Array.isArray(body.weekdays) ? body.weekdays.map(Number).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6) : undefined,
        weekdayQuotas: body.weekdayQuotas && typeof body.weekdayQuotas === "object" ? body.weekdayQuotas : undefined,
        excludedDates: Array.isArray(body.excludedDates) ? body.excludedDates.map(String) : undefined,
        publishTimes: Array.isArray(body.publishTimes) ? body.publishTimes.map(String) : undefined,
      };
      try {
        const computed = computePlanSlotsDetailed(slotRequest);
        slots = computed.slots;
        skippedPast = computed.skippedPast.map((slot) => ({ localDate: slot.localDate, localTime: slot.localTime }));
      } catch (error) {
        return badRequest(reply, error instanceof Error ? error.message : String(error));
      }
      if (slots.length === 0) {
        return badRequest(
          reply,
          skippedPast.length
            ? `all ${skippedPast.length} slots in the selected range are in the past (or start within ${PLAN_SLOT_LEAD_MINUTES} minutes); pick later dates`
            : "the selected dates, weekdays and quotas produce no publication slots",
        );
      }
      ({ from: dateFrom, to: dateTo } = planRangeBounds(slotRequest.dateFrom, slotRequest.dateTo, timezone));
    } else if (!body.publicationCount) {
      return badRequest(reply, "articlesPerDay (or legacy publicationCount) must be greater than zero");
    }
    try {
      const generationInput: GenerateEditorialPlanInput = {
        tenantId: context.tenantId,
        siteId: parseOptionalString(body.siteId),
        briefId: parseOptionalString(body.briefId),
        dateFrom,
        dateTo,
        objective: parseOptionalString(body.objective),
        channels,
        publicationCount: slots ? slots.length : Number(body.publicationCount),
        slots,
        slotRequest,
        frequency: parseOptionalString(body.frequency) ?? (slotRequest ? `${slotRequest.articlesPerDay}/day` : null),
        timezone,
        accountIds: body.accountIds ?? [],
        language: parseOptionalString(body.language) ?? "es",
        audience: parseOptionalString(body.audience),
        topics: body.topics ?? [],
        excludedTopics: body.excludedTopics ?? [],
        userId: context.userId,
        allowWithoutIntelligence: body.allowWithoutIntelligence === true,
        strategy: {
          mode: (parseOptionalString(body.strategyMode) ?? "balanced") as (typeof STRATEGY_MODES)[number],
          primaryIntent: parseOptionalString(body.primaryIntent) as (typeof SEARCH_INTENTS)[number] | null,
          contentFormats: (body.contentFormats ?? []).filter((format): format is (typeof CONTENT_FORMATS)[number] => isOneOf(format, CONTENT_FORMATS)),
          market: parseOptionalString(body.market),
          campaignName: parseOptionalString(body.campaignName),
          language: parseOptionalString(body.language) ?? "es",
          audience: parseOptionalString(body.audience),
          objective: parseOptionalString(body.objective),
          priorityTopics: body.topics ?? [],
          excludedTopics: body.excludedTopics ?? [],
          existingCluster: parseOptionalString(body.existingCluster),
          newCluster: body.newCluster === true,
          freeAiDiscovery: body.freeAiDiscovery === true,
          seasonalEvents: body.seasonalEvents ?? [],
          brandsOrEntities: body.brandsOrEntities ?? [],
          keywordSeeds: body.keywordSeeds ?? [],
        },
      };

      if (body.async !== false) {
        const enqueued = await enqueueEditorialPlanGeneration(generationInput);
        return reply.code(202).send({
          planId: enqueued.planId,
          operationId: enqueued.operationId,
          status: "generating",
          expectedCount: enqueued.expectedCount,
          slots: slots?.map((slot) => ({ localDate: slot.localDate, localTime: slot.localTime, scheduledFor: slot.scheduledFor.toISOString() })) ?? null,
          skippedPast,
          timezone,
        });
      }

      const plan = await generateEditorialPlan(generationInput);
      return reply.code(201).send(plan);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === "EDITORIAL_PLAN_STRUCTURED_OUTPUT_INVALID") {
        return badRequest(
          reply,
          "The AI returned an invalid planning response. Auctorio retried automatically but could not build a valid plan.",
        );
      }
      if (message === "site_intelligence_required") {
        return badRequest(reply, "Site intelligence is missing. Index the website before planning (or allowWithoutIntelligence for degraded mode).");
      }
      if (message === "EDITORIAL_PLAN_NO_RELEVANT_ITEMS") {
        return badRequest(reply, "The AI could not propose topics relevant to the selected website. Review the site profile and topic priorities.");
      }
      return badRequest(reply, message);
    }
  });

  // Missing-slot recovery and single-proposal regeneration: same durable runner, other items untouched.
  const extensionErrors: Record<string, number> = {
    editorial_plan_not_found: 404,
    editorial_plan_item_not_found: 404,
    editorial_plan_busy: 409,
    editorial_plan_not_extendable: 409,
    editorial_plan_has_no_unfilled_slots: 409,
    editorial_plan_item_not_replaceable: 409,
    editorial_plan_extend_too_many_items: 409,
  };
  const sendExtension = async (reply: FastifyReply, run: () => Promise<{ planId: string; operationId: string; expectedCount: number; skippedPast?: number }>) => {
    try {
      const accepted = await run();
      return reply.code(202).send({ ...accepted, status: "generating" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = extensionErrors[message];
      if (code === 404) return notFound(reply, message);
      if (code === 409) return conflict(reply, message);
      return badRequest(reply, message);
    }
  };

  fastify.post("/v2/editorial-plans/:id/fill", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const planId = (request.params as { id: string }).id;
    if (!isUuid(planId)) return badRequest(reply, "invalid editorial plan id");
    return sendExtension(reply, () => enqueueFillMissingSlots(context.tenantId, planId, context.userId));
  });

  fastify.post("/v2/editorial-plan-items/:id/regenerate", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const itemId = (request.params as { id: string }).id;
    if (!isUuid(itemId)) return badRequest(reply, "invalid editorial plan item id");
    return sendExtension(reply, () => enqueueRegeneratePlanItem(context.tenantId, itemId, context.userId));
  });

  // Extend: generates only the slots after the plan's current end date with the plan's stored cadence.
  fastify.post("/v2/editorial-plans/:id/extend", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const planId = (request.params as { id: string }).id;
    if (!isUuid(planId)) return badRequest(reply, "invalid editorial plan id");
    const body = parseBody<{ dateTo?: string; articlesPerDay?: number }>(request);
    if (typeof body.dateTo !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.dateTo)) return badRequest(reply, "dateTo must be a local date (YYYY-MM-DD)");
    if (body.articlesPerDay !== undefined && (!Number.isInteger(body.articlesPerDay) || body.articlesPerDay < 1 || body.articlesPerDay > 8)) {
      return badRequest(reply, "articlesPerDay must be an integer between 1 and 8");
    }
    return sendExtension(reply, () => enqueueExtendPlan(context.tenantId, planId, { dateTo: body.dateTo!, articlesPerDay: body.articlesPerDay }, context.userId));
  });

  fastify.patch("/v2/editorial-plans/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const planId = (request.params as { id: string }).id;
    if (!isUuid(planId)) return badRequest(reply, "invalid editorial plan id");
    const body = parseBody<{ name?: unknown; status?: unknown }>(request);
    if (body.status !== undefined && body.status !== "archived") return badRequest(reply, "status can only be set to archived");
    if (body.name !== undefined && (typeof body.name !== "string" || !body.name.trim() || body.name.length > 160)) return badRequest(reply, "name must be 1-160 characters");
    try {
      const updated = await updateEditorialPlan(context.tenantId, planId, { name: body.name as string | undefined, status: body.status as "archived" | undefined }, context.userId);
      if (!updated) return notFound(reply, "editorial plan not found");
      return reply.send(updated);
    } catch (error) {
      return conflict(reply, error instanceof Error ? error.message : String(error));
    }
  });

  fastify.delete("/v2/editorial-plans/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const planId = (request.params as { id: string }).id;
    if (!isUuid(planId)) return badRequest(reply, "invalid editorial plan id");
    try {
      const deleted = await deleteEditorialPlan(context.tenantId, planId, context.userId);
      if (!deleted) return notFound(reply, "editorial plan not found");
      return reply.send(deleted);
    } catch (error) {
      return conflict(reply, error instanceof Error ? error.message : String(error));
    }
  });

  // ──────────────────────────────────────────────────────────── Planning presets & site defaults

  fastify.get("/v2/editorial-plan-presets", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = (request.query as { siteId?: string }).siteId;
    if (siteId && !isUuid(siteId)) return badRequest(reply, "invalid site id");
    return reply.send({ items: await listPlanPresets(context.tenantId, siteId) });
  });

  fastify.post("/v2/editorial-plan-presets", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const body = parseBody<{ name?: unknown; siteId?: unknown; payload?: unknown }>(request);
    if (typeof body.name !== "string") return badRequest(reply, "name is required");
    if (body.siteId !== undefined && body.siteId !== null && (typeof body.siteId !== "string" || !isUuid(body.siteId))) return badRequest(reply, "invalid site id");
    try {
      return reply.code(201).send(await createPlanPreset(context.tenantId, { name: body.name, siteId: (body.siteId as string | null) ?? null, payload: body.payload }, context.userId));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return message === "site_not_found" ? notFound(reply, message) : badRequest(reply, message);
    }
  });

  fastify.patch("/v2/editorial-plan-presets/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const presetId = (request.params as { id: string }).id;
    if (!isUuid(presetId)) return badRequest(reply, "invalid preset id");
    const body = parseBody<{ name?: unknown; payload?: unknown }>(request);
    if (body.name !== undefined && typeof body.name !== "string") return badRequest(reply, "name must be a string");
    try {
      const updated = await updatePlanPreset(context.tenantId, presetId, { name: body.name as string | undefined, payload: body.payload }, context.userId);
      if (!updated) return notFound(reply, "preset not found");
      return reply.send(updated);
    } catch (error) {
      return badRequest(reply, error instanceof Error ? error.message : String(error));
    }
  });

  fastify.delete("/v2/editorial-plan-presets/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const presetId = (request.params as { id: string }).id;
    if (!isUuid(presetId)) return badRequest(reply, "invalid preset id");
    const deleted = await deletePlanPreset(context.tenantId, presetId, context.userId);
    if (!deleted) return notFound(reply, "preset not found");
    return reply.send(deleted);
  });

  fastify.get("/v2/sites/:id/social-settings", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    try {
      return reply.send(await getSiteSocialSettings(context.tenantId, siteId));
    } catch {
      return notFound(reply, "site not found");
    }
  });

  fastify.put("/v2/sites/:id/social-settings", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    try {
      return reply.send(await putSiteSocialSettings(context.tenantId, siteId, parseBody<SiteSocialSettingsInput>(request), context.userId));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return message === "site_not_found" ? notFound(reply, message) : badRequest(reply, message);
    }
  });

  fastify.get("/v2/sites/:id/planning-settings", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    try {
      return reply.send(await getSitePlanningSettings(context.tenantId, siteId));
    } catch {
      return notFound(reply, "site not found");
    }
  });

  // Settings › Writing › CTAs: the three cards exactly as articles will render them (same renderer, same sanitizer) for the draft brand.
  fastify.post("/v2/sites/:id/cta-preview", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const site = await prisma.site.findFirst({ where: { id: siteId, tenantId: context.tenantId }, select: { name: true, baseUrl: true, locale: true } });
    if (!site) return notFound(reply, "site not found");
    const { brand } = parseBody<{ brand?: unknown }>(request);
    // Same precedence as production: what Settings › Brand sets wins, empty colours/logo take the crawled site palette.
    const crawled = await crawlBrand(context.tenantId, site.baseUrl).catch(() => null);
    const cards = previewBrandCards(resolveBrand(withCrawledBrand(readBrandSettings(brand), crawled), site), site.locale?.toLowerCase().startsWith("en") ? "en" : "es");
    return reply.send({ cards: Object.fromEntries(Object.entries(cards).map(([kind, html]) => [kind, sanitizeEditorialHtml(html)])) });
  });

  // Settings › Brand: the palette and logo read from the site itself (cached 30 days); POST re-crawls it now.
  const detectedBrand = async (request: FastifyRequest, reply: FastifyReply, refresh: boolean) => {
    const context = refresh ? await requireStudioPermission(request, reply, "projects.manage") : await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const site = await prisma.site.findFirst({ where: { id: siteId, tenantId: context.tenantId }, select: { baseUrl: true } });
    if (!site) return notFound(reply, "site not found");
    return reply.send({ source: site.baseUrl, detected: await crawlBrand(context.tenantId, site.baseUrl, { refresh }).catch(() => null) });
  };
  fastify.get("/v2/sites/:id/brand-detected", (request, reply) => detectedBrand(request, reply, false));
  fastify.post("/v2/sites/:id/brand-detected/refresh", (request, reply) => detectedBrand(request, reply, true));

  fastify.put("/v2/sites/:id/planning-settings", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const body = parseBody<Record<string, unknown>>(request);
    const numbers = (value: unknown) => (Array.isArray(value) ? value.map(Number) : undefined);
    const strings = (value: unknown) => (Array.isArray(value) ? value.map(String) : undefined);
    if (body.defaultPresetId !== undefined && body.defaultPresetId !== null && (typeof body.defaultPresetId !== "string" || !isUuid(body.defaultPresetId))) {
      return badRequest(reply, "invalid defaultPresetId");
    }
    try {
      return reply.send(
        await putSitePlanningSettings(
          context.tenantId,
          siteId,
          {
            timezone: typeof body.timezone === "string" ? body.timezone : undefined,
            articlesPerDay: body.articlesPerDay === undefined ? undefined : Number(body.articlesPerDay),
            weekdays: numbers(body.weekdays),
            publishTimes: strings(body.publishTimes),
            channels: strings(body.channels),
            defaultPresetId: body.defaultPresetId as string | null | undefined,
            articleTargets: body.articleTargets as PlanningSettingsInput["articleTargets"],
            rewriteShare: body.rewriteShare === undefined ? undefined : Number(body.rewriteShare),
          },
          context.userId,
        ),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return message === "site_not_found" ? notFound(reply, message) : badRequest(reply, message);
    }
  });

  // Calendar "Add keywords": up to 50, duplicates and off-topic ones are dropped.
  fastify.post("/v2/sites/:id/plan-keywords", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const { keywords } = parseBody<{ keywords?: unknown }>(request);
    if (!Array.isArray(keywords) || keywords.length === 0 || keywords.length > MAX_PLAN_KEYWORDS || keywords.some((keyword) => typeof keyword !== "string" || keyword.length > 160)) {
      return badRequest(reply, `keywords must be 1-${MAX_PLAN_KEYWORDS} strings of up to 160 characters`);
    }
    const site = await prisma.site.findFirst({ where: { id: siteId, tenantId: context.tenantId }, select: { id: true } });
    if (!site) return notFound(reply, "site not found");
    return reply.send(await addPlanKeywords(context.tenantId, siteId, keywords as string[], context.userId));
  });

  // Modo y ritmo › Plan del mes: the next 30 days, the research behind them and the slots still empty.
  fastify.get("/v2/sites/:id/month-plan", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const site = await prisma.site.findFirst({ where: { id: siteId, tenantId: context.tenantId }, select: { id: true } });
    if (!site) return notFound(reply, "site not found");
    return reply.send(await getMonthPlan(context.tenantId, siteId));
  });

  // Plan del mes › "Medir palabras": buys volume/KD for the month's items still unmeasured (governor budgets apply).
  fastify.post("/v2/sites/:id/month-plan/measure", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const site = await prisma.site.findFirst({ where: { id: siteId, tenantId: context.tenantId }, select: { id: true } });
    if (!site) return notFound(reply, "site not found");
    const plans = await prisma.editorialPlanItem.findMany({
      where: { tenantId: context.tenantId, siteId, primaryKeyword: { not: null }, keywordMetricsSource: null, projectId: null, scheduledFor: { gte: new Date() } },
      distinct: ["planId"], select: { planId: true },
    });
    let measured = 0;
    for (const { planId } of plans) measured += await enrichPlanItemsWithKeywordMetrics(context.tenantId, planId);
    return reply.send({ plans: plans.length, measured });
  });

  fastify.post("/v2/sites/:id/month-plan/generate", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const site = await prisma.site.findFirst({ where: { id: siteId, tenantId: context.tenantId }, select: { id: true } });
    if (!site) return notFound(reply, "site not found");
    const policy = await getOrCreatePolicy(context.tenantId, siteId);
    try {
      const result = await ensureMonthlyPlan(policy, { manual: true, userId: context.userId });
      return reply.code(result.started ? 202 : 200).send(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return message === "editorial_plan_busy" ? conflict(reply, message) : badRequest(reply, message);
    }
  });

  fastify.get("/v2/editorial-plan-items/:id/selection", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const itemId = (request.params as { id: string }).id;
    if (!isUuid(itemId)) return badRequest(reply, "invalid editorial plan item id");
    const selection = await getPlanItemSelection(context.tenantId, itemId);
    return selection ? reply.send(selection) : notFound(reply, "editorial plan item not found");
  });

  fastify.post("/v2/editorial-plan-items/:id/keyword", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const itemId = (request.params as { id: string }).id;
    if (!isUuid(itemId)) return badRequest(reply, "invalid editorial plan item id");
    const { keyword } = parseBody<{ keyword?: unknown }>(request);
    if (typeof keyword !== "string" || !keyword.trim() || keyword.length > 160) return badRequest(reply, "keyword must be 1-160 characters");
    try {
      return reply.send(await changePlanItemKeyword(context.tenantId, itemId, keyword, context.userId));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === "editorial_plan_item_not_found") return notFound(reply, message);
      if (message === "editorial_plan_item_keyword_locked") return conflict(reply, message);
      if (message.startsWith("editorial_plan_keyword_")) return badRequest(reply, message);
      throw error;
    }
  });

  // Inventory the drawer may pick internal links / evidence from; PATCH re-validates every new URL server-side.
  fastify.get("/v2/sites/:id/planning-inventory", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    const query = request.query as { q?: string; limit?: string };
    return reply.send(await listPlanningInventory(context.tenantId, siteId, parseOptionalString(query.q) ?? null, Math.min(50, Math.max(1, Number(query.limit) || 20))));
  });

  fastify.patch("/v2/editorial-plan-items/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const itemId = (request.params as { id: string }).id;
    if (!isUuid(itemId)) return badRequest(reply, "invalid editorial plan item id");
    const body = parseBody<Record<string, unknown>>(request);
    const stringOrNull = (value: unknown) => (typeof value === "string" || value === null ? value : undefined);
    const stringArrayOrNull = (value: unknown) => (Array.isArray(value) && value.every((entry) => typeof entry === "string") ? value : value === null ? null : undefined);
    // Omitted scheduledFor must leave the date alone (it used to be cleared on every partial PATCH).
    const scheduledFor = body.scheduledFor === undefined ? undefined : body.scheduledFor === null ? null : parseIsoDate(body.scheduledFor);
    if (body.scheduledFor !== undefined && body.scheduledFor !== null && !scheduledFor) return badRequest(reply, "scheduledFor must be an ISO date");
    const evidence = body.sourceEvidence === null ? null : Array.isArray(body.sourceEvidence) ? body.sourceEvidence : undefined;
    if (evidence && !evidence.every((entry) => entry && typeof entry === "object" && typeof (entry as Record<string, unknown>).title === "string" && ((entry as Record<string, unknown>).url === undefined || typeof (entry as Record<string, unknown>).url === "string"))) {
      return badRequest(reply, "sourceEvidence entries need a title and an optional url");
    }
    const outline = Array.isArray(body.outline) ? body.outline : body.outline === null ? null : undefined;
    if (outline && !outline.every((entry) => entry && typeof entry === "object" && typeof (entry as Record<string, unknown>).heading === "string")) {
      return badRequest(reply, "outline entries need a heading");
    }
    const generation = body.generation === null ? null : body.generation && typeof body.generation === "object" && !Array.isArray(body.generation) ? (body.generation as Record<string, unknown>) : undefined;
    const optionalBool = (value: unknown) => (typeof value === "boolean" ? value : null);
    const optionalText = (value: unknown, max: number) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null);
    const wordMin = body.recommendedWordCountMin;
    const wordMax = body.recommendedWordCountMax;
    if (typeof wordMin === "number" && typeof wordMax === "number" && wordMin > wordMax) return badRequest(reply, "recommendedWordCountMin cannot exceed recommendedWordCountMax");
    const referenceUrl = optionalText(generation?.referenceUrl, 500);
    if (referenceUrl && !/^https?:\/\/[^\s]+$/i.test(referenceUrl)) return badRequest(reply, "referenceUrl must be an http(s) URL");
    const updated = await updateEditorialPlanItem(context.tenantId, itemId, {
      title: typeof body.title === "string" ? body.title : undefined,
      workingTitle: stringOrNull(body.workingTitle),
      topic: stringOrNull(body.topic),
      scheduledFor,
      secondaryKeywords: stringArrayOrNull(body.secondaryKeywords),
      relatedEntities: stringArrayOrNull(body.relatedEntities),
      audience: stringOrNull(body.audience),
      suggestedSlug: stringOrNull(body.suggestedSlug),
      sourceEvidence: evidence?.map((entry) => {
        const record = entry as Record<string, unknown>;
        return { title: String(record.title), ...(typeof record.url === "string" && record.url ? { url: record.url } : {}), ...(typeof record.sourceType === "string" ? { sourceType: record.sourceType } : {}) };
      }) ?? (evidence === null ? null : undefined),
      generation: generation === undefined
        ? undefined
        : generation === null
          ? null
          : {
              // Only the keys sent change: the calendar modal sends instructions and referenceUrl, the drawer sends all.
              ...("tone" in generation ? { tone: optionalText(generation.tone, 80) } : {}),
              ...("includeFaq" in generation ? { includeFaq: optionalBool(generation.includeFaq) } : {}),
              ...("includeImage" in generation ? { includeImage: optionalBool(generation.includeImage) } : {}),
              ...("instructions" in generation ? { instructions: optionalText(generation.instructions, 2000) } : {}),
              ...("referenceUrl" in generation ? { referenceUrl: referenceUrl ?? null } : {}),
            },
      primaryKeyword: stringOrNull(body.primaryKeyword),
      seoTitle: stringOrNull(body.seoTitle),
      metaDescription: stringOrNull(body.metaDescription),
      socialHook: stringOrNull(body.socialHook),
      imageConcept: stringOrNull(body.imageConcept),
      imageRequirements: stringOrNull(body.imageRequirements),
      priority: typeof body.priority === "number" ? body.priority : undefined,
      notes: stringOrNull(body.notes),
      contentType: stringOrNull(body.contentType),
      primaryIntent: stringOrNull(body.primaryIntent),
      secondaryIntents: stringArrayOrNull(body.secondaryIntents),
      funnelStage: stringOrNull(body.funnelStage),
      targetQuery: stringOrNull(body.targetQuery),
      semanticKeywords: stringArrayOrNull(body.semanticKeywords),
      questionsToAnswer: stringArrayOrNull(body.questionsToAnswer),
      topicCluster: stringOrNull(body.topicCluster),
      pillarPage: stringOrNull(body.pillarPage),
      finalSuggestedTitle: stringOrNull(body.finalSuggestedTitle),
      angle: stringOrNull(body.angle),
      editorialObjective: stringOrNull(body.editorialObjective),
      competitorAngle: stringOrNull(body.competitorAngle),
      suggestedInternalLinks: stringArrayOrNull(body.suggestedInternalLinks),
      suggestedExternalEvidenceTypes: stringArrayOrNull(body.suggestedExternalEvidenceTypes),
      faqCandidates: Array.isArray(body.faqCandidates) ? body.faqCandidates : body.faqCandidates === null ? null : undefined,
      schemaTypes: stringArrayOrNull(body.schemaTypes),
      outline: outline as Array<{ heading: string; subpoints?: string[] }> | null | undefined,
      recommendedWordCountMin: typeof body.recommendedWordCountMin === "number" || body.recommendedWordCountMin === null ? body.recommendedWordCountMin : undefined,
      recommendedWordCountMax: typeof body.recommendedWordCountMax === "number" || body.recommendedWordCountMax === null ? body.recommendedWordCountMax : undefined,
      difficultyEstimate: typeof body.difficultyEstimate === "number" || body.difficultyEstimate === null ? body.difficultyEstimate : undefined,
      confidence: typeof body.confidence === "number" || body.confidence === null ? body.confidence : undefined,
      rationale: stringOrNull(body.rationale),
      freshnessRequirement: stringOrNull(body.freshnessRequirement),
    }).catch((error: unknown) => {
      if (error instanceof Error && error.message.startsWith("editorial_plan_item_url_not_in_inventory")) return error;
      throw error;
    });
    if (updated instanceof Error) return badRequest(reply, updated.message);
    if (!updated) return notFound(reply, "editorial plan item not found");
    return reply.send(updated);
  });

  fastify.post("/v2/editorial-plan-items/:id/approve", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "review.approve");
    if (!context) return;
    const itemId = (request.params as { id: string }).id;
    if (!isUuid(itemId)) return badRequest(reply, "invalid editorial plan item id");
    const updated = await setEditorialPlanItemStatus(context.tenantId, itemId, "approved", context.userId);
    if (!updated) return notFound(reply, "editorial plan item not found");
    return reply.send(updated);
  });

  fastify.post("/v2/editorial-plan-items/bulk-approve", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "review.approve");
    if (!context) return;
    const body = parseBody<{ itemIds?: string[] }>(request);
    if (!Array.isArray(body.itemIds) || body.itemIds.length === 0 || body.itemIds.some((id) => !isUuid(id))) return badRequest(reply, "itemIds must contain valid ids");
    return reply.send(await bulkApproveEditorialPlanItems(context.tenantId, body.itemIds, context.userId));
  });

  fastify.post("/v2/editorial-plan-items/bulk-status", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "review.approve");
    if (!context) return;
    const body = parseBody<{ itemIds?: string[]; status?: string }>(request);
    if (!Array.isArray(body.itemIds) || body.itemIds.length === 0 || body.itemIds.some((id) => !isUuid(id))) return badRequest(reply, "itemIds must contain valid ids");
    if (!body.status || !["approved", "rejected", "proposed", "canceled"].includes(body.status)) return badRequest(reply, "status must be one of: approved, rejected, proposed, canceled");
    return reply.send(await bulkSetEditorialPlanItemStatus(context.tenantId, body.itemIds, body.status as "approved" | "rejected" | "proposed" | "canceled", context.userId));
  });

  fastify.post("/v2/editorial-plan-items/bulk-delete", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const body = parseBody<{ itemIds?: string[] }>(request);
    if (!Array.isArray(body.itemIds) || body.itemIds.length === 0 || body.itemIds.some((id) => !isUuid(id))) return badRequest(reply, "itemIds must contain valid ids");
    try {
      return reply.send(await bulkDeleteEditorialPlanItems(context.tenantId, body.itemIds, context.userId));
    } catch (error) {
      return conflict(reply, error instanceof Error ? error.message : String(error));
    }
  });

  fastify.delete("/v2/editorial-plan-items/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const itemId = (request.params as { id: string }).id;
    if (!isUuid(itemId)) return badRequest(reply, "invalid editorial plan item id");
    try {
      const deleted = await deleteEditorialPlanItem(context.tenantId, itemId, context.userId);
      if (!deleted) return notFound(reply, "editorial plan item not found");
      return reply.send(deleted);
    } catch (error) {
      return conflict(reply, error instanceof Error ? error.message : String(error));
    }
  });

  fastify.post("/v2/editorial-plan-items/:id/generate-content", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) return;
    const itemId = (request.params as { id: string }).id;
    if (!isUuid(itemId)) return badRequest(reply, "invalid editorial plan item id");
    try {
      const result = await startProductionForPlanItem(context.tenantId, itemId, context.userId);
      if (!result) return notFound(reply, "editorial plan item not found");
      return reply.code(202).send(result);
    } catch (error) {
      return badRequest(reply, error instanceof Error ? error.message : String(error));
    }
  });

  // ──────────────────────────────────────────────────────────── AI usage

  fastify.get("/v2/ai-usage", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "workspace.manage");
    if (!context) return;
    const [textGroups, imageGroups] = await Promise.all([
      prisma.contentText.groupBy({
        by: ["provider", "model"],
        where: { tenantId: context.tenantId },
        _count: { _all: true },
        _sum: { costUsd: true, tokensInput: true, tokensOutput: true },
      }),
      prisma.contentImage.groupBy({
        by: ["provider", "model"],
        where: { tenantId: context.tenantId },
        _count: { _all: true },
        _sum: { costUsd: true },
      }),
    ]);
    const rows = new Map<string, { provider: string; model: string; textCount: number; imageCount: number; tokensInput: number; tokensOutput: number; costUsd: number }>();
    for (const group of textGroups) {
      const key = `${group.provider ?? "unknown"}|${group.model ?? "unknown"}`;
      rows.set(key, {
        provider: group.provider ?? "unknown",
        model: group.model ?? "unknown",
        textCount: group._count._all,
        imageCount: 0,
        tokensInput: group._sum.tokensInput ?? 0,
        tokensOutput: group._sum.tokensOutput ?? 0,
        costUsd: Number(group._sum.costUsd ?? 0),
      });
    }
    for (const group of imageGroups) {
      const key = `${group.provider ?? "unknown"}|${group.model ?? "unknown"}`;
      const existing = rows.get(key);
      rows.set(key, {
        provider: existing?.provider ?? group.provider ?? "unknown",
        model: existing?.model ?? group.model ?? "unknown",
        textCount: existing?.textCount ?? 0,
        imageCount: group._count._all,
        tokensInput: existing?.tokensInput ?? 0,
        tokensOutput: existing?.tokensOutput ?? 0,
        costUsd: (existing?.costUsd ?? 0) + Number(group._sum.costUsd ?? 0),
      });
    }
    return reply.send({ rows: Array.from(rows.values()) });
  });

  // ──────────────────────────────────────────────────────────── Campaigns & briefs

  fastify.get("/v2/campaigns", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const campaigns = await prisma.campaign.findMany({
      where: { tenantId: context.tenantId },
      orderBy: { createdAt: "desc" },
      include: { _count: { select: { projects: true, publications: true } } },
    });
    return reply.send({ items: campaigns });
  });

  fastify.post("/v2/campaigns", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) {
      return;
    }
    const body = parseBody<{ name?: string; description?: string; startAt?: string; endAt?: string; tags?: string[] }>(request);
    if (!body.name?.trim()) {
      return badRequest(reply, "name is required");
    }
    const campaign = await prisma.campaign.create({
      data: {
        tenantId: context.tenantId,
        name: body.name.trim(),
        description: parseOptionalString(body.description),
        startAt: parseIsoDate(body.startAt),
        endAt: parseIsoDate(body.endAt),
        tags: body.tags && body.tags.length ? (body.tags as Prisma.InputJsonValue) : Prisma.JsonNull,
      },
    });
    return reply.code(201).send(campaign);
  });

  fastify.delete("/v2/campaigns/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) {
      return;
    }
    const campaignId = (request.params as { id: string }).id;
    if (!isUuid(campaignId)) {
      return badRequest(reply, "invalid campaign id");
    }
    const existing = await prisma.campaign.findFirst({ where: { id: campaignId, tenantId: context.tenantId } });
    if (!existing) {
      return notFound(reply, "campaign not found");
    }
    await prisma.campaign.delete({ where: { id: existing.id } });
    return reply.send({ ok: true });
  });

  fastify.get("/v2/briefs", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const briefs = await prisma.editorialBrief.findMany({
      where: { tenantId: context.tenantId },
      orderBy: { createdAt: "desc" },
    });
    return reply.send({ items: briefs });
  });

  fastify.post("/v2/briefs", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) {
      return;
    }
    const body = parseBody<{
      name?: string;
      topic?: string;
      audience?: string;
      tone?: string;
      keywords?: string[];
      seoIntent?: string;
      channels?: string[];
      imageStyle?: string;
      publicationFrequency?: string;
    }>(request);
    if (!body.name?.trim()) {
      return badRequest(reply, "name is required");
    }
    const brief = await prisma.editorialBrief.create({
      data: {
        tenantId: context.tenantId,
        name: body.name.trim(),
        topic: parseOptionalString(body.topic),
        audience: parseOptionalString(body.audience),
        tone: parseOptionalString(body.tone),
        keywords: body.keywords && body.keywords.length ? (body.keywords as Prisma.InputJsonValue) : Prisma.JsonNull,
        seoIntent: parseOptionalString(body.seoIntent),
        channels: body.channels && body.channels.length ? (body.channels as Prisma.InputJsonValue) : Prisma.JsonNull,
        imageStyle: parseOptionalString(body.imageStyle),
        publicationFrequency: parseOptionalString(body.publicationFrequency),
      },
    });
    return reply.code(201).send(brief);
  });

  fastify.delete("/v2/briefs/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "projects.manage");
    if (!context) {
      return;
    }
    const briefId = (request.params as { id: string }).id;
    if (!isUuid(briefId)) {
      return badRequest(reply, "invalid brief id");
    }
    const existing = await prisma.editorialBrief.findFirst({ where: { id: briefId, tenantId: context.tenantId } });
    if (!existing) {
      return notFound(reply, "brief not found");
    }
    await prisma.editorialBrief.delete({ where: { id: existing.id } });
    return reply.send({ ok: true });
  });

  // ──────────────────────────────────────────────────────────── Audit

  fastify.get("/v2/audit", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "workspace.manage");
    if (!context) {
      return;
    }
    const query = request.query as {
      page?: string;
      pageSize?: string;
      entityType?: string;
      entityId?: string;
      action?: string;
    };
    const page = parsePage(query.page, 1);
    const pageSize = parsePageSize(query.pageSize, 50);
    return reply.send(
      await listAudit(context.tenantId, {
        page,
        pageSize,
        entityType: query.entityType,
        entityId: query.entityId,
        action: query.action,
      }),
    );
  });

  fastify.get("/v2/sites/:id/logo", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");

    const site = await prisma.site.findFirst({
      where: { id: siteId, tenantId: context.tenantId },
      select: { baseUrl: true, planningSettings: { select: { articleTargets: true } } },
    });
    if (!site) return notFound(reply, "site not found");

    return { logoUrl: await resolveSiteLogo(context.tenantId, site.baseUrl, site.planningSettings?.articleTargets) };
  });

  // ──────────────────────────────────────────────────────────── Dashboard overview

  fastify.get("/v2/overview", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const tenantId = context.tenantId;
    // Optional active-site scope: counts must not present tenant-wide numbers as the active site's.
    const rawSite = (request.query as { siteId?: string }).siteId;
    const site = rawSite && isUuid(rawSite)
      ? await prisma.site.findFirst({
          where: { id: rawSite, tenantId },
          select: { id: true, baseUrl: true, planningSettings: { select: { articleTargets: true } } },
        })
      : null;
    const siteScope = site ? { siteId: site.id } : {};
    const dayStart = new Date();
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart.getTime() + 24 * 3_600_000);
    const weekEnd = new Date(dayStart.getTime() + 7 * 24 * 3_600_000);

    const [
      todayPlannedArticles,
      todayPublishedArticles,
      todayPlannedX,
      todayPlannedIg,
      inboxCandidates,
      draftsCount,
      reviewCount,
      scheduledCount,
      failedCount,
      sources,
      recentPublications,
      automation,
      connections,
      weekPlanItems,
      todayPlanCount,
      websiteInstallations,
      siteLogoUrl,
    ] = await Promise.all([
      prisma.publication.count({
        where: { tenantId, ...siteScope, channel: "website", scheduledFor: { gte: dayStart, lt: dayEnd }, status: { notIn: ["deleted", "canceled"] } },
      }),
      prisma.publication.count({
        where: { tenantId, ...siteScope, channel: "website", status: "published", publishedAt: { gte: dayStart, lt: dayEnd } },
      }),
      prisma.publication.count({
        where: { tenantId, ...siteScope, channel: "x", scheduledFor: { gte: dayStart, lt: dayEnd }, status: { notIn: ["deleted", "canceled"] } },
      }),
      prisma.publication.count({
        where: { tenantId, ...siteScope, channel: "instagram", scheduledFor: { gte: dayStart, lt: dayEnd }, status: { notIn: ["deleted", "canceled"] } },
      }),
      prisma.sourceItem.count({ where: { tenantId, processingStatus: "candidate" } }),
      prisma.contentProject.count({ where: { tenantId, ...siteScope, deletedAt: null, status: { in: ["draft", "ai_generated"] } } }),
      prisma.contentProject.count({ where: { tenantId, ...siteScope, deletedAt: null, status: { in: ["in_review", "qa_passed"] } } }),
      prisma.publication.count({ where: { tenantId, ...siteScope, status: { in: ["scheduled", "queued"] } } }),
      prisma.publication.count({ where: { tenantId, ...siteScope, status: "failed" } }),
      prisma.contentSource.findMany({
        where: { tenantId, ...siteScope },
        select: { id: true, name: true, type: true, enabled: true, lastSuccessAt: true, consecutiveFailures: true },
      }),
      prisma.publication.findMany({
        where: { tenantId, ...siteScope, status: { not: "deleted" } },
        orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
        take: 8,
        include: {
          project: { select: { id: true, title: true } },
          site: { select: { id: true, name: true } },
          account: { select: { id: true, displayName: true } },
        },
      }),
      getAutomationStatus(tenantId, siteScope.siteId ?? null),
      prisma.publishingAccount.findMany({
        where: { tenantId },
        orderBy: [{ platform: "asc" }, { displayName: "asc" }],
        select: {
          id: true,
          platform: true,
          displayName: true,
          enabled: true,
          status: true,
          provider: true,
          providerProfileId: true,
          username: true,
          connectionStatus: true,
          credentialsRef: true,
          lastVerifiedAt: true,
          siteId: true,
          site: { select: { name: true } },
        },
      }),
      prisma.editorialPlanItem.findMany({
        where: {
          tenantId,
          ...siteScope,
          scheduledFor: { gte: dayStart, lt: weekEnd },
          status: { notIn: ["canceled", "rejected"] },
        },
        select: { channel: true, status: true, projectId: true },
      }),
      prisma.editorialPlanItem.count({
        where: {
          tenantId,
          ...siteScope,
          scheduledFor: { gte: dayStart, lt: dayEnd },
          status: { notIn: ["canceled", "rejected"] },
        },
      }),
      // Website destinations (connector_installations) joined with site, probes and last publication.
      loadWebsiteDestinations(tenantId),
      resolveSiteLogo(tenantId, site?.baseUrl ?? null, site?.planningSettings?.articleTargets),
    ]);

    return reply.send({
      siteLogoUrl,
      today: {
        articlesPlanned: todayPlannedArticles,
        articlesPublished: todayPublishedArticles,
        xPosts: todayPlannedX,
        instagramPosts: todayPlannedIg,
      },
      pipeline: {
        inboxCandidates,
        drafts: draftsCount,
        review: reviewCount,
        scheduled: scheduledCount,
        failed: failedCount,
      },
      sources: {
        total: sources.length,
        enabled: sources.filter((source) => source.enabled).length,
        degraded: sources.filter((source) => source.enabled && source.consecutiveFailures > 0).length,
        failing: sources.filter((source) => source.enabled && source.consecutiveFailures >= 3).length,
      },
      automation: {
        enabled: automation.enabled,
        mode: automation.mode,
        state: automation.state,
        pausedReason: automation.pausedReason,
        warnings: automation.warnings,
        nextSlots: automation.nextSlots.slice(0, 5),
      },
      connections: [
        ...dedupeLegacyWebsiteAccounts(connections, websiteInstallations).map((connection) => ({
          id: connection.id,
          platform: connection.platform,
          displayName: connection.username ? `@${connection.username}` : connection.displayName,
          enabled: connection.enabled,
          status: connection.status,
          connectionState: computeConnectionState(connection as never),
          lastVerifiedAt: connection.lastVerifiedAt,
          siteId: connection.siteId,
          siteName: connection.site?.name ?? null,
        })),
        ...websiteInstallations,
      ],
      planCoverage: {
        today: todayPlanCount,
        week: {
          total: weekPlanItems.length,
          generated: weekPlanItems.filter((item) => item.projectId !== null).length,
          approved: weekPlanItems.filter((item) => item.status === "approved").length,
          website: weekPlanItems.filter((item) => item.channel === "website").length,
          x: weekPlanItems.filter((item) => item.channel === "x").length,
          instagram: weekPlanItems.filter((item) => item.channel === "instagram").length,
        },
      },
      recentPublications: recentPublications.map((publication) => ({
        id: publication.id,
        channel: publication.channel,
        status: publication.status,
        scheduledFor: publication.scheduledFor,
        publishedAt: publication.publishedAt,
        title: publication.project.title,
        destination:
          publication.channel === "website"
            ? publication.site?.name ?? "Website"
            : publication.account?.displayName ?? publication.channel,
        lastError: publication.lastError,
      })),
      failures: await prisma.publication.findMany({
        where: { tenantId, status: "failed" },
        orderBy: { updatedAt: "desc" },
        take: 5,
        select: {
          id: true,
          channel: true,
          lastError: true,
          failureClass: true,
          updatedAt: true,
          project: { select: { id: true, title: true } },
        },
      }),
    });
  });

  // ──────────────────────────────────────────────────────────── Worker health

  fastify.get("/v2/health/workers", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "workspace.manage");
    if (!context) {
      return;
    }
    try {
      const { Queue } = await import("bullmq");
      const { getRedisConnectionOptions } = await import("../infrastructure/queue/redis");
      const { webIntelligenceAvailability } = await import("./web-intelligence");
      const { providerAvailability } = await import("./social-connections");
      const connection = getRedisConnectionOptions();

      const entries = await Promise.all(
        Object.values(QUEUE_NAMES).map(async (name) => {
          const queue = new Queue(name, { connection });
          try {
            const counts = await queue.getJobCounts("waiting", "active", "delayed", "failed", "completed");
            return { queue: name, ...counts };
          } finally {
            await queue.close();
          }
        }),
      );

      // Recent connection health for social accounts.
      const accounts = await prisma.publishingAccount.findMany({
        where: { tenantId: context.tenantId, platform: { in: ["x", "instagram"] } },
        select: { platform: true, provider: true, connectionStatus: true, lastVerifiedAt: true, enabled: true, username: true },
        orderBy: { platform: "asc" },
      });

      return reply.send({
        workers: entries,
        providers: {
          social: providerAvailability(),
          webIntelligence: webIntelligenceAvailability(),
        },
        connections: accounts.map((account) => ({
          platform: account.platform,
          provider: account.provider,
          username: account.username,
          enabled: account.enabled,
          connectionStatus: account.connectionStatus ?? "unknown",
          lastVerifiedAt: account.lastVerifiedAt,
        })),
      });
    } catch (error) {
      return reply.code(503).send({ status: "degraded", message: error instanceof Error ? error.message : String(error) });
    }
  });
}

function readCredentialsByRef(credentialsRef: string | null | undefined): Record<string, unknown> | null {
  if (!credentialsRef) {
    return null;
  }
  const raw = getEnvValue(credentialsRef);
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function getEnvValue(name: string): string {
  return process.env[name] ?? "";
}
