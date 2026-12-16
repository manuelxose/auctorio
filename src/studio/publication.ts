import { Prisma } from "@prisma/client";
import type { Publication, PublicationAttemptStatus, PublicationChannel, PublicationState } from "@prisma/client";
import { getPrismaClient } from "../infrastructure/db/prisma";
import { fetchTenantUrl } from "../infrastructure/scraping";
import { getNumberEnv } from "../shared/utils/env";
import { getLatestVersion, getProjectById, getSiteById, updateProjectStatus } from "./repository";
import { writeAudit, type AuditEntryInput } from "./audit";
import { getPublisher, pageHasTitle } from "./publishers";
import { recordWebsitePublishFailure, resetWebsitePublishCircuit } from "./automation";
import { isWebsiteDestinationDisconnected } from "./connectors/installation";
import { notifyOperators } from "./notifications";
import { assertPublicationReleaseReady, getPublicationReleaseReadiness } from "./release-readiness";

const prisma = getPrismaClient();

// ────────────────────────────────────────────────────────────── State machine

export const PUBLICATION_STATES: PublicationState[] = [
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
];

const ALLOWED_TRANSITIONS: Record<PublicationState, PublicationState[]> = {
  draft: ["ready", "scheduled", "canceled", "deleted"],
  ready: ["scheduled", "queued", "canceled", "deleted"],
  scheduled: ["queued", "canceled", "deleted", "draft"],
  queued: ["publishing", "canceled", "failed", "deleted"],
  publishing: ["published", "failed", "unpublished"],
  published: ["unpublished", "ready", "deleted"],
  failed: ["queued", "scheduled", "canceled", "deleted", "draft"],
  canceled: ["scheduled", "deleted"],
  deleted: [],
  unpublished: ["deleted", "ready"],
};

export function canTransition(from: PublicationState, to: PublicationState): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export function transitionPublication(from: PublicationState, to: PublicationState): PublicationState {
  if (from === to) {
    return to;
  }
  if (!canTransition(from, to)) {
    throw new Error(`invalid_publication_transition ${from} -> ${to}`);
  }
  return to;
}

// ────────────────────────────────────────────────────────────── Error classification

export type FailureClass = "transient" | "permanent";

const TRANSIENT_PATTERNS = [
  /timeout/i,
  /timed out/i,
  /status=429/i,
  /status=5\d\d/i,
  /\b5\d{2}\b/,
  /ECONNRESET/i,
  /ECONNREFUSED/i,
  /ETIMEDOUT/i,
  /fetch failed/i,
  /network/i,
  /rate.?limit/i,
];

const PERMANENT_PATTERNS = [
  /^website_destination_disconnected$/,
  /invalid.*credential/i,
  /credentials?/i,
  /unauthorized/i,
  /status=401/i,
  /status=403/i,
  /\b40[13]\b/,
  /forbidden/i,
  /deleted account/i,
  /account.*suspend/i,
  /invalid.*media/i,
  /media.*not.*found/i,
  /permission denied/i,
  /missing_publishing_credentials/i,
  /validation/i,
  /invalid.*(api.?key|token|secret)/i,
  /already exists/i,
  /x_(?:thread_cleanup_failed|post_delivery_uncertain)/,
];

export function classifyPublicationError(message: string): FailureClass {
  if (PERMANENT_PATTERNS.some((pattern) => pattern.test(message))) {
    return "permanent";
  }
  if (TRANSIENT_PATTERNS.some((pattern) => pattern.test(message))) {
    return "transient";
  }
  return "transient";
}

/**
 * Bounded exponential backoff ladder for transient failures:
 * 1 min → 5 min → 15 min → 60 min (capped). Permanent failures never retry.
 */
export function nextRetryDelay(retryCount: number): number {
  const ladder = [60_000, 300_000, 900_000, 3_600_000];
  const index = Math.max(0, Math.min(retryCount, ladder.length - 1));
  const base = ladder[index];
  const jitterEnabled = getNumberEnv("PUBLICATION_RETRY_JITTER_MS", 0) > 0;
  if (!jitterEnabled) {
    return base;
  }
  const jitter = Math.floor(Math.random() * getNumberEnv("PUBLICATION_RETRY_JITTER_MS", 0));
  return Math.min(3_600_000, base + jitter);
}

export function maxPublicationRetries(): number {
  return Math.max(0, getNumberEnv("PUBLICATION_MAX_RETRIES", 3));
}

/** The website publication row for one version (publish-now creates it when the calendar did not). */
export async function ensureWebsitePublication(
  tenantId: string,
  siteId: string,
  projectId: string,
  versionId: string,
): Promise<Publication> {
  const existing = await prisma.publication.findFirst({
    where: { tenantId, projectId, versionId, channel: "website", status: { not: "deleted" } },
    orderBy: { createdAt: "desc" },
  });
  return (
    existing ??
    createPublication({ tenantId, projectId, versionId, channel: "website", siteId, scheduledFor: new Date(), manualOverride: true })
  );
}

export type WebsiteAttemptRequest = {
  targetStatus?: "draft" | "publish";
  /** Defaults to the row's metadata.unpublishRequested. */
  unpublish?: boolean;
  /** Publish this version instead of the row's (the scheduler always sends the latest). */
  versionId?: string;
  requestedBy: string;
  requestedByUserId?: string | null;
};

/**
 * One website delivery = one PublicationAttempt; the queue carries its id. The
 * conditional claim keeps a second call from starting a parallel attempt, and the
 * row's externalId makes a retry update the remote post instead of creating another.
 */
export async function startWebsiteAttempt(publicationId: string, request: WebsiteAttemptRequest) {
  const publication = await prisma.publication.findUnique({ where: { id: publicationId } });
  if (!publication) {
    throw new Error("publication_not_found");
  }
  const previous = publication.metadata && typeof publication.metadata === "object" ? (publication.metadata as Record<string, unknown>) : {};
  const unpublish = request.unpublish ?? previous.unpublishRequested === true;
  if (!unpublish && publication.siteId && await isWebsiteDestinationDisconnected(publication.tenantId, publication.siteId)) {
    throw new Error("website_destination_disconnected");
  }
  const targetStatus = request.targetStatus ?? "publish";
  const attemptNumber = publication.currentAttempt + 1;

  const claim = await prisma.publication.updateMany({
    where: { id: publication.id, status: { not: "publishing" }, currentAttempt: publication.currentAttempt },
    data: {
      status: "publishing",
      currentAttempt: attemptNumber,
      ...(request.versionId ? { versionId: request.versionId } : {}),
      metadata: { ...previous, unpublishRequested: unpublish, targetStatus } as Prisma.InputJsonObject,
    },
  });
  if (!claim.count) {
    return null;
  }

  const action = unpublish ? "unpublish" : "publish";
  const attempt = await prisma.publicationAttempt.create({
    data: {
      tenantId: publication.tenantId,
      publicationId: publication.id,
      attemptNumber,
      status: "queued",
      requestPayload: { action, targetStatus, requestedBy: request.requestedBy, requestedByUserId: request.requestedByUserId ?? null } as Prisma.InputJsonObject,
    },
  });
  await updateProjectStatus(publication.tenantId, publication.projectId, "publish_queued");

  const { createOperation } = await import("./operations");
  const operation = await createOperation({
    tenantId: publication.tenantId,
    siteId: publication.siteId,
    type: unpublish ? "unpublish" : "publish",
    initiatorUserId: request.requestedByUserId ?? null,
    entityType: "publication",
    entityId: publication.id,
    queueName: "queue_publishing",
    jobKey: attempt.id,
    metadata: { channel: "website", action, targetStatus },
  });
  const { enqueuePublishingJob } = await import("../infrastructure/queue/producer");
  await enqueuePublishingJob(attempt.id, { attemptId: attempt.id, publicationId: publication.id, operationId: operation.id });
  return attempt;
}

// ────────────────────────────────────────────────────────────── CRUD

export type CreatePublicationInput = {
  tenantId: string;
  projectId: string;
  versionId: string;
  channel: PublicationChannel;
  accountId?: string | null;
  siteId?: string | null;
  socialContentId?: string | null;
  scheduledFor?: Date | string | null;
  campaignId?: string | null;
  manualOverride?: boolean;
  /** A dated row that waits for a human release (assisted plan items). */
  status?: "ready";
};

export async function createPublication(input: CreatePublicationInput): Promise<Publication> {
  const scheduledFor = input.scheduledFor
    ? input.scheduledFor instanceof Date
      ? input.scheduledFor
      : new Date(input.scheduledFor)
    : null;

  const idempotencyKey = input.socialContentId ? `publication:social:${input.socialContentId}` : [
    "publication",
    input.projectId,
    input.versionId,
    input.channel,
    input.accountId ?? "default",
    scheduledFor ? scheduledFor.toISOString() : "now",
  ].join(":");

  const existing = await prisma.publication.findFirst({
    where: {
      tenantId: input.tenantId,
      ...(input.socialContentId ? { socialContentId: input.socialContentId } : { idempotencyKey }),
    },
  });
  if (existing) {
    return existing;
  }

  // One canonical delivery record per content + destination: a manual request to
  // schedule the same content again moves the open record instead of creating a
  // second one. Automation keeps its own path (the planner skips existing channels).
  const open = !input.manualOverride ? null : await prisma.publication.findFirst({
    where: {
      tenantId: input.tenantId,
      projectId: input.projectId,
      channel: input.channel,
      accountId: input.accountId ?? null,
      siteId: input.siteId ?? null,
      status: { in: ["draft", "ready", "scheduled", "queued", "publishing", "failed", "canceled"] },
    },
    orderBy: { createdAt: "desc" },
  });
  if (open) {
    if (open.status === "queued" || open.status === "publishing") {
      throw new Error("publication_in_flight");
    }
    if (!scheduledFor) {
      return open;
    }
    const moved = await updatePublicationSchedule(input.tenantId, open.id, { scheduledFor });
    return moved ?? open;
  }

  const publication = await prisma.publication.create({
    data: {
      id: input.socialContentId ?? undefined,
      tenantId: input.tenantId,
      projectId: input.projectId,
      versionId: input.versionId,
      channel: input.channel,
      accountId: input.accountId ?? null,
      siteId: input.siteId ?? null,
      socialContentId: input.socialContentId ?? null,
      campaignId: input.campaignId ?? null,
      scheduledFor,
      status: input.status ?? (scheduledFor ? "scheduled" : "draft"),
      manualOverride: input.manualOverride ?? false,
      idempotencyKey,
      metadata: Prisma.JsonNull,
    },
  }).catch(async (error: unknown) => {
    if (input.socialContentId && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const existing = await prisma.publication.findFirst({
        where: { tenantId: input.tenantId, socialContentId: input.socialContentId },
      });
      if (existing) return existing;
    }
    throw error;
  });

  await writeAudit({
    tenantId: input.tenantId,
    action: scheduledFor && !input.status ? "publication.scheduled" : "publication.created",
    entityType: "publication",
    entityId: publication.id,
    actorType: input.manualOverride ? "user" : "system",
    metadata: { channel: input.channel, scheduledFor: scheduledFor?.toISOString() ?? null },
  });

  return publication;
}

export async function getPublication(tenantId: string, publicationId: string) {
  return prisma.publication.findFirst({
    where: { id: publicationId, tenantId },
    include: {
      project: { select: { id: true, title: true, status: true } },
      version: {
        select: {
          id: true,
          versionNumber: true,
          status: true,
          title: true,
          contentImage: { select: { storagePath: true } },
        },
      },
      account: { select: { id: true, platform: true, displayName: true, status: true } },
      site: { select: { id: true, key: true, name: true, type: true } },
      socialContent: true,
      attempts: { orderBy: { attemptNumber: "desc" }, take: 10 },
    },
  });
}

export async function listPublications(
  tenantId: string,
  input: {
    page: number;
    pageSize: number;
    channel?: PublicationChannel;
    status?: PublicationState;
    projectId?: string;
    siteId?: string;
    search?: string;
    dateFrom?: string;
    dateTo?: string;
    sort?: "scheduled" | "created" | "updated";
    direction?: "asc" | "desc";
    failedOnly?: boolean;
  },
) {
  const skip = (input.page - 1) * input.pageSize;
  const where: Prisma.PublicationWhereInput = {
    tenantId,
    status: input.status ? input.status : { not: "deleted" },
    ...(input.channel ? { channel: input.channel } : {}),
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.siteId ? { siteId: input.siteId } : {}),
    ...(input.failedOnly ? { status: "failed" } : {}),
    ...(input.dateFrom || input.dateTo
      ? {
          scheduledFor: {
            ...(input.dateFrom ? { gte: new Date(input.dateFrom) } : {}),
            ...(input.dateTo ? { lte: new Date(input.dateTo) } : {}),
          },
        }
      : {}),
    ...(input.search
      ? {
          project: {
            title: { contains: input.search, mode: "insensitive" },
          },
        }
      : {}),
  };

  const sortField = input.sort ?? "scheduled";
  const direction = input.direction ?? "desc";
  const orderBy: Prisma.PublicationOrderByWithRelationInput[] =
    sortField === "scheduled"
      ? [{ scheduledFor: direction }]
      : sortField === "created"
        ? [{ createdAt: direction }]
        : [{ updatedAt: direction }];

  const [total, items] = await prisma.$transaction([
    prisma.publication.count({ where }),
    prisma.publication.findMany({
      where,
      orderBy,
      skip,
      take: input.pageSize,
      include: {
        project: { select: { id: true, title: true, status: true } },
        version: {
          select: {
            id: true,
            versionNumber: true,
            status: true,
            title: true,
            contentImage: { select: { storagePath: true } },
          },
        },
        account: { select: { id: true, platform: true, displayName: true } },
        site: { select: { id: true, key: true, name: true, type: true } },
        socialContent: { select: { id: true, contentType: true, channel: true, body: true, characterCount: true } },
      },
    }),
  ]);

  return {
    items,
    page: input.page,
    pageSize: input.pageSize,
    total,
  };
}

export async function updatePublicationSchedule(
  tenantId: string,
  publicationId: string,
  input: {
    scheduledFor?: Date | string;
    accountId?: string | null;
    cancel?: boolean;
    /** Audit action override, e.g. an explicit human release from publish-now. */
    auditAction?: string;
  },
  auditWriter: (input: AuditEntryInput, client: Prisma.TransactionClient) => Promise<void> = writeAudit,
): Promise<Publication | null> {
  return prisma.$transaction(async (tx) => {
    const publication = await tx.publication.findFirst({ where: { id: publicationId, tenantId } });
    if (!publication) {
      return null;
    }

    if (["publishing", "published", "deleted"].includes(publication.status)) {
      throw new Error("publication_not_editable");
    }

    const targetState = input.cancel ? "canceled" : "scheduled";
    transitionPublication(publication.status, targetState);

    const updated = await tx.publication.update({
      where: { id: publication.id },
      data: {
      status: targetState,
      ...(input.cancel
        ? {}
        : {
            scheduledFor: input.scheduledFor
              ? input.scheduledFor instanceof Date
                ? input.scheduledFor
                : new Date(input.scheduledFor)
              : publication.scheduledFor,
          }),
      ...(input.accountId !== undefined
        ? { accountId: input.accountId }
        : {}),
      manualOverride: true,
      scheduleLocked: true,
      lastError: input.cancel ? publication.lastError : null,
      nextRetryAt: input.cancel ? null : publication.nextRetryAt,
      failureReason: input.cancel ? null : publication.failureReason,
      failureClass: input.cancel ? null : publication.failureClass,
      },
    });

    await auditWriter({
      tenantId,
      action: input.auditAction ?? (input.cancel ? "publication.canceled" : "publication.rescheduled"),
      entityType: "publication",
      entityId: publication.id,
      actorType: "user",
      metadata: { scheduledFor: updated.scheduledFor?.toISOString() ?? null },
    }, tx);

    return updated;
  });
}

export async function retryPublication(tenantId: string, publicationId: string): Promise<Publication | null> {
  const publication = await prisma.publication.findFirst({ where: { id: publicationId, tenantId } });
  if (!publication) {
    return null;
  }
  if (publication.status !== "failed" && publication.status !== "canceled") {
    throw new Error(`publication_not_retryable ${publication.status}`);
  }

  const updated = await prisma.publication.update({
    where: { id: publication.id },
    data: {
      status: "scheduled",
      scheduledFor: publication.scheduledFor ?? new Date(),
      nextRetryAt: null,
      lastError: null,
      failureReason: null,
      failureClass: null,
    },
  });

  await writeAudit({
    tenantId,
    action: "publication.retried",
    entityType: "publication",
    entityId: publication.id,
    actorType: "user",
  });

  return updated;
}

export async function deletePublication(tenantId: string, publicationId: string): Promise<Publication | null> {
  const publication = await prisma.publication.findFirst({ where: { id: publicationId, tenantId } });
  if (!publication) {
    return null;
  }
  if (publication.status === "publishing") {
    throw new Error("publication_in_progress");
  }

  const updated = await prisma.publication.update({
    where: { id: publication.id },
    data: { status: "deleted", manualOverride: true },
  });

  await writeAudit({
    tenantId,
    action: "publication.deleted",
    entityType: "publication",
    entityId: publication.id,
    actorType: "user",
  });

  return updated;
}

export async function unpublishPublication(tenantId: string, publicationId: string): Promise<Publication | null> {
  const publication = await prisma.publication.findFirst({ where: { id: publicationId, tenantId } });
  if (!publication) {
    return null;
  }
  if (publication.status !== "published") {
    throw new Error(`publication_not_published ${publication.status}`);
  }
  if (!publication.externalId) {
    throw new Error("publication_missing_external_id");
  }

  const updated = await prisma.publication.update({
    where: { id: publication.id },
    data: {
      status: "queued",
      nextRetryAt: null,
      metadata: {
        ...(publication.metadata && typeof publication.metadata === "object" ? publication.metadata : {}),
        unpublishRequested: true,
      } as Prisma.InputJsonObject,
    },
  });

  await enqueuePublication(updated.id);

  return updated;
}

// ────────────────────────────────────────────────────────────── Post-publish verification

export type PublicationVerification = {
  ok: boolean;
  detail: string;
  externalId: string | null;
  externalUrl: string | null;
  checkedAt: string;
};

function hostMatches(baseUrl: string | null | undefined, externalUrl: string): boolean {
  if (!baseUrl) {
    return false;
  }
  try {
    return new URL(externalUrl).host === new URL(baseUrl).host;
  } catch {
    return false;
  }
}

/**
 * Destination verification for website publications. A publisher response
 * alone is not sufficient: where the connector supports it we verify the
 * returned external id/URL, HTTP accessibility and that the page carries the
 * expected title. On failure the durable publication stays `published`
 * (remote success must not be replayed) and an operator alert is raised.
 */
export async function verifyWebsitePublication(tenantId: string, publicationId: string): Promise<PublicationVerification> {
  const publication = await prisma.publication.findFirst({
    where: { id: publicationId, tenantId },
    include: {
      site: true,
      project: true,
      version: true,
    },
  });
  if (!publication || !publication.site) {
    return { ok: false, detail: "publication_or_site_not_found", externalId: null, externalUrl: null, checkedAt: new Date().toISOString() };
  }

  const expectedTitle = (publication.version.title || publication.project.title).trim().slice(0, 80);
  let ok = false;
  let detail = "no_verification_supported";

  try {
    const publisher = getPublisher(publication.site);
    if (typeof publisher.verifyPublication === "function") {
      const verdict = await publisher.verifyPublication(
        { site: publication.site, project: publication.project, version: publication.version },
        publication.externalId,
        publication.externalUrl,
        expectedTitle,
      );
      ok = verdict.ok;
      detail = verdict.detail;
    } else if (publication.externalUrl && hostMatches(publication.site.baseUrl, publication.externalUrl)) {
      // Generic HTTP fallback: only for same-origin external URLs.
      const response = await fetchTenantUrl(publication.externalUrl, {
        signal: AbortSignal.timeout(Math.max(5_000, getNumberEnv("PUBLISH_VERIFY_TIMEOUT_MS", 10_000))),
      });
      ok = response.ok && pageHasTitle(await response.text(), expectedTitle);
      detail = ok ? "http_accessible_and_title_present" : response.ok ? "title_not_found_on_page" : `http_${response.status}`;
    }
  } catch (error) {
    ok = false;
    detail = `verification_error: ${error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200)}`;
  }

  await prisma.publication.update({
    where: { id: publication.id },
    data: {
      metadata: {
        ...(publication.metadata && typeof publication.metadata === "object" ? publication.metadata : {}),
        verification: { state: ok ? "verified" : "failed", detail, checkedAt: new Date().toISOString() },
      } as Prisma.InputJsonObject,
    },
  });

  if (!ok) {
    await notifyOperators([tenantId], {
      category: "operations",
      severity: "warning",
      title: "Verificación post-publicación fallida",
      message: `La publicación ${publication.id} se envió al destino pero no pudo verificarse: ${detail}. El registro se mantiene como publicado para evitar duplicados.`,
      entityType: "publication",
      entityId: publication.id,
      actionUrl: "/studio/operations",
      dedupeKey: `publication.verify.${publication.id}`,
      dedupeWindowMs: 12 * 3_600_000,
    });
  }

  return {
    ok,
    detail,
    externalId: publication.externalId,
    externalUrl: publication.externalUrl,
    checkedAt: new Date().toISOString(),
  };
}

// ────────────────────────────────────────────────────────────── Scheduler

export async function claimDuePublications(batchSize = 20): Promise<string[]> {
  // Claim + status transition must be atomic: the FOR UPDATE SKIP LOCKED row
  // locks only protect concurrent schedulers while the transaction is open.
  // Running the UPDATE inside the same transaction guarantees that two
  // scheduler processes can never enqueue the same publication twice
  // (Phase 5 hardening).
  return prisma.$transaction(async (tx) => {
    // scheduled_for / next_retry_at are TIMESTAMP WITHOUT TIME ZONE columns
    // that Prisma writes as naive UTC. Comparing them directly against now()
    // (timestamptz) makes Postgres reinterpret the naive value in the session
    // timezone (Europe/Madrid → +2h in summer), firing publications hours
    // early. Cast now() to naive UTC so both sides are on the same clock.
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM publications
      WHERE status IN ('scheduled', 'failed')
        AND (
          (status = 'scheduled' AND scheduled_for <= (now() AT TIME ZONE 'UTC'))
          OR (status = 'failed' AND next_retry_at IS NOT NULL AND next_retry_at <= (now() AT TIME ZONE 'UTC'))
        )
      ORDER BY scheduled_for ASC NULLS LAST
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED
    `;

    const ids = rows.map((row) => row.id);
    if (ids.length === 0) {
      return [];
    }

    await tx.publication.updateMany({
      where: { id: { in: ids } },
      data: { status: "queued" },
    });

    return ids;
  });
}

/**
 * Bounded recovery for rows that entered a queue but never got a worker result
 * (lost job, crashed worker). The remote outcome is unknown, so the row fails
 * visibly without an automatic retry: an operator checks the destination and
 * retries from Publications, where the recorded external id prevents a second article.
 */
export async function recoverStalledPublications(now: Date = new Date()): Promise<number> {
  const minutes = Math.max(5, getNumberEnv("PUBLICATION_STALL_MINUTES", 60));
  const stalled = await prisma.publication.findMany({
    where: { status: { in: ["queued", "publishing"] }, updatedAt: { lt: new Date(now.getTime() - minutes * 60_000) } },
    select: { id: true, tenantId: true, status: true },
    take: 50,
  });
  let recovered = 0;
  for (const row of stalled) {
    const { count } = await prisma.publication.updateMany({
      where: { id: row.id, status: row.status },
      data: {
        status: "failed",
        failureClass: "transient",
        failureReason: "stalled",
        nextRetryAt: null,
        lastError: `stalled: no worker result after ${minutes} min while ${row.status}. Check the destination, then retry.`,
      },
    });
    if (!count) continue;
    recovered += 1;
    await writeAudit({
      tenantId: row.tenantId,
      action: "publication.stalled",
      entityType: "publication",
      entityId: row.id,
      actorType: "system",
      metadata: { from: row.status, minutes },
    });
    await notifyOperators([row.tenantId], {
      category: "operations",
      severity: "warning",
      title: "Publication stalled",
      message: `Publication ${row.id} got no worker result after ${minutes} min. Check the destination before retrying.`,
      entityType: "publication",
      entityId: row.id,
      actionUrl: `/studio/results?id=${row.id}`,
      dedupeKey: `ops.publication.${row.id}.stalled`,
      dedupeWindowMs: 6 * 3_600_000,
    });
  }
  return recovered;
}

export async function enqueuePublication(publicationId: string): Promise<void> {
  const publication = await prisma.publication.findUnique({
    where: { id: publicationId },
    include: { project: true, version: true },
  });
  if (!publication) {
    throw new Error("publication_not_found");
  }

  // Idempotency guard: an attempt already in flight must not be enqueued
  // again (defense against duplicate scheduler claims or manual double-fire).
  if (publication.status === "publishing") {
    return;
  }

  await assertPublicationReleaseReady(publicationId);

  if (publication.channel === "website") {
    await enqueueWebsitePublication(publication.id);
    return;
  }

  const { enqueueSocialJob } = await import("../infrastructure/queue/producer");
  const attemptNumber = publication.currentAttempt + 1;
  const attempt = await prisma.publicationAttempt.create({
    data: {
      tenantId: publication.tenantId,
      publicationId: publication.id,
      attemptNumber,
      status: "queued",
      requestPayload: {
        channel: publication.channel,
        scheduledFor: publication.scheduledFor?.toISOString() ?? null,
      } as Prisma.InputJsonObject,
    },
  });

  await prisma.publication.update({
    where: { id: publication.id },
    data: {
      status: "publishing",
      currentAttempt: attemptNumber,
    },
  });

  const { createOperation } = await import("./operations");
  const operation = await createOperation({
    tenantId: publication.tenantId,
    siteId: publication.siteId,
    type: "publish",
    initiatorUserId: null,
    entityType: "publication",
    entityId: publication.id,
    queueName: "queue_social",
    jobKey: attempt.id,
    metadata: { channel: publication.channel },
  });

  await enqueueSocialJob(attempt.id, {
    kind: "publish",
    attemptId: attempt.id,
    publicationId: publication.id,
    operationId: operation.id,
  });
}

async function enqueueWebsitePublication(publicationId: string): Promise<void> {
  const publication = await prisma.publication.findUnique({
    where: { id: publicationId },
  });
  if (!publication) {
    throw new Error("publication_not_found");
  }

  const project = await getProjectById(publication.tenantId, publication.projectId);
  if (!project || !publication.siteId) {
    throw new Error("website_publication_requires_site");
  }

  const version = await getLatestVersion(publication.projectId, publication.tenantId);
  if (!version) {
    throw new Error("version_not_found");
  }

  const site = await getSiteById(publication.tenantId, publication.siteId);
  if (!site) {
    throw new Error("site_not_found");
  }

  await startWebsiteAttempt(publication.id, { versionId: version.id, requestedBy: "scheduler" });
}

// ────────────────────────────────────────────────────────────── Attempt outcomes

export async function startAttempt(tenantId: string, attemptId: string) {
  return prisma.publicationAttempt.updateMany({
    where: { id: attemptId, tenantId },
    data: { status: "running", startedAt: new Date() },
  });
}

export type AttemptClaim = "claimed" | "running" | "finished" | "stale" | "missing";

/**
 * Atomic start of a social delivery. Only one worker gets "claimed". "running" means an earlier run
 * began this attempt and never reported back: it may have sent, so nobody sends again.
 * "stale" is a job whose publication moved on (canceled, rescheduled, a newer attempt): the attempt is closed.
 */
export async function claimAttempt(tenantId: string, attemptId: string): Promise<AttemptClaim> {
  const attempt = await prisma.publicationAttempt.findFirst({
    where: { id: attemptId, tenantId },
    include: { publication: { select: { status: true, currentAttempt: true } } },
  });
  if (!attempt) return "missing";
  if (attempt.status === "succeeded" || attempt.status === "failed") return "finished";
  if (attempt.publication.status !== "publishing" || attempt.publication.currentAttempt !== attempt.attemptNumber) {
    await prisma.publicationAttempt.updateMany({
      where: { id: attempt.id, status: { in: ["queued", "running"] } },
      data: { status: "failed", finishedAt: new Date(), error: "stale_attempt", errorClass: "stale_attempt" },
    });
    return "stale";
  }
  const { count } = await prisma.publicationAttempt.updateMany({
    where: { id: attempt.id, tenantId, status: "queued" },
    data: { status: "running", startedAt: new Date() },
  });
  return count ? "claimed" : "running";
}

/** Closes the attempt and returns the post to "ready" with no retry: the gate said no, nothing was sent. */
export async function closeAttemptBlocked(tenantId: string, attemptId: string, codes: string[]): Promise<{ publicationId: string } | null> {
  const attempt = await prisma.publicationAttempt.findFirst({ where: { id: attemptId, tenantId } });
  if (!attempt) return null;
  const message = `release_blocked:${codes.join(",")}`;
  await prisma.publicationAttempt.update({
    where: { id: attempt.id },
    data: { status: "failed", finishedAt: new Date(), error: message, errorClass: "release_blocked" },
  });
  await prisma.publication.updateMany({
    where: { id: attempt.publicationId, tenantId, status: "publishing", currentAttempt: attempt.attemptNumber },
    data: { status: "ready", lastError: message.slice(0, 500), failureReason: "release_blocked", failureClass: null, nextRetryAt: null },
  });
  return { publicationId: attempt.publicationId };
}

/**
 * Website articles the gate sent back to `ready` (emergency stop, paused automation) go back to the scheduler once
 * nothing blocks them. Those a person released by hand (manualOverride) wait for a person again.
 */
export async function reconcileBlockedWebsitePublications(): Promise<number> {
  const blocked = await prisma.publication.findMany({
    where: { channel: "website", status: "ready", failureReason: "release_blocked", manualOverride: false },
    orderBy: { updatedAt: "asc" },
    take: 50,
    select: { id: true, tenantId: true },
  });
  let released = 0;
  for (const { id, tenantId } of blocked) {
    if (!(await getPublicationReleaseReadiness(id)).ready) continue;
    const moved = await prisma.publication.updateMany({
      where: { id, tenantId, status: "ready", failureReason: "release_blocked", manualOverride: false },
      data: { status: "scheduled", scheduledFor: new Date(), failureReason: null, lastError: null, nextRetryAt: null },
    });
    released += moved.count;
  }
  return released;
}

/** A run died after the attempt began: the network may have the post. Fails for good so a person checks first. */
export async function failDeliveryUncertain(tenantId: string, attemptId: string): Promise<{ publicationId: string } | null> {
  const attempt = await prisma.publicationAttempt.findFirst({ where: { id: attemptId, tenantId } });
  if (!attempt) return null;
  const message = "delivery_uncertain: a previous run started sending and never finished. Check the network before retrying.";
  await prisma.publicationAttempt.updateMany({
    where: { id: attempt.id, status: "running" },
    data: { status: "failed", finishedAt: new Date(), error: message, errorClass: "permanent" },
  });
  await prisma.publication.updateMany({
    where: { id: attempt.publicationId, tenantId, status: "publishing", currentAttempt: attempt.attemptNumber },
    data: { status: "failed", lastError: message, failureClass: "permanent", failureReason: "delivery_uncertain", nextRetryAt: null },
  });
  await writeAudit({ tenantId, action: "publication.delivery_uncertain", entityType: "publication", entityId: attempt.publicationId, actorType: "automation", metadata: { attempt: attempt.attemptNumber } });
  return { publicationId: attempt.publicationId };
}

export async function succeedAttempt(
  tenantId: string,
  attemptId: string,
  input: {
    externalId?: string | null;
    externalUrl?: string | null;
    responsePayload?: Record<string, unknown> | null;
    /** The website kept it as a remote draft: the row goes back to ready, not published. */
    draft?: boolean;
  },
) {
  const attempt = await prisma.publicationAttempt.findFirst({ where: { id: attemptId, tenantId } });
  if (!attempt) {
    return null;
  }
  await prisma.publicationAttempt.update({
    where: { id: attempt.id },
    data: {
      status: "succeeded",
      finishedAt: new Date(),
      externalId: input.externalId ?? null,
      externalUrl: input.externalUrl ?? null,
      responsePayload: input.responsePayload ? (input.responsePayload as Prisma.InputJsonObject) : Prisma.JsonNull,
    },
  });

  const publication = await prisma.publication.findUnique({ where: { id: attempt.publicationId } });
  if (!publication) {
    return null;
  }

  const unpublishRequested =
    publication.metadata &&
    typeof publication.metadata === "object" &&
    (publication.metadata as Record<string, unknown>).unpublishRequested === true;

  const draft = !unpublishRequested && input.draft === true;
  await prisma.publication.update({
    where: { id: publication.id },
    data: {
      status: unpublishRequested ? "unpublished" : draft ? "ready" : "published",
      publishedAt: unpublishRequested ? null : draft ? undefined : new Date(),
      externalId: input.externalId ?? publication.externalId,
      externalUrl: input.externalUrl ?? publication.externalUrl,
      lastError: null,
      failureReason: null,
      failureClass: null,
      nextRetryAt: null,
    },
  });

  // A successful website publish resets the site circuit breaker and moves
  // the project to a durable published state.
  if (!unpublishRequested && publication.channel === "website" && publication.siteId) {
    await resetWebsitePublishCircuit(tenantId, publication.siteId);
  }
  if (!draft) {
    await prisma.contentProject.updateMany({
      where: { id: publication.projectId },
      data: { automationSubstate: "published" },
    });
  }

  await writeAudit({
    tenantId,
    action: unpublishRequested ? "publication.unpublished" : draft ? "publication.draft_synced" : "publication.published",
    entityType: "publication",
    entityId: publication.id,
    actorType: "automation",
    metadata: { externalId: input.externalId ?? null, channel: publication.channel },
  });

  return publication;
}

export async function failAttempt(
  tenantId: string,
  attemptId: string,
  error: Error,
): Promise<{ terminal: boolean } | null> {
  const attempt = await prisma.publicationAttempt.findFirst({ where: { id: attemptId, tenantId } });
  if (!attempt) {
    return null;
  }
  const failureClass = classifyPublicationError(error.message);

  await prisma.publicationAttempt.update({
    where: { id: attempt.id },
    data: {
      status: "failed",
      finishedAt: new Date(),
      error: error.message,
      errorClass: failureClass,
    },
  });

  const publication = await prisma.publication.findUnique({ where: { id: attempt.publicationId } });
  if (!publication) {
    return null;
  }

  const retryCount = publication.retryCount + 1;
  const terminal = failureClass === "permanent" || retryCount > maxPublicationRetries();
  // First retry waits 1 min, then 5, 15, 60 (capped).
  // A network that asked for a longer wait on 429 (SocialRateLimitError.retryAfterMs) is obeyed.
  const retryAfterMs = (error as { retryAfterMs?: unknown }).retryAfterMs;
  const wait = Math.max(nextRetryDelay(retryCount - 1), typeof retryAfterMs === "number" && retryAfterMs > 0 ? retryAfterMs : 0);
  const nextRetryAt = terminal ? null : new Date(Date.now() + wait);

  await prisma.publication.update({
    where: { id: publication.id },
    data: {
      status: "failed",
      retryCount,
      lastError: error.message,
      failureClass,
      failureReason: terminal ? (failureClass === "permanent" ? "permanent_failure" : "retries_exhausted") : "awaiting_retry",
      nextRetryAt,
    },
  });

  // Circuit breaker: too many consecutive terminal website failures pause
  // autopublishing for the site instead of continuing blindly.
  if (terminal && publication.channel === "website" && error.message !== "website_destination_disconnected") {
    await recordWebsitePublishFailure(tenantId, publication.siteId).catch(() => undefined);
  }
  if (terminal && publication.channel === "website" && publication.projectId) {
    await prisma.contentProject.updateMany({
      where: { id: publication.projectId },
      data: { automationSubstate: "retrying" },
    });
  }

  await writeAudit({
    tenantId,
    action: "publication.failed",
    entityType: "publication",
    entityId: publication.id,
    actorType: "automation",
    metadata: {
      channel: publication.channel,
      attempt: attempt.attemptNumber,
      failureClass,
      terminal,
      error: error.message.slice(0, 400),
    },
  });

  return { terminal };
}
