import { withAiTenant } from "../ai/ai-settings";
import { UnrecoverableError, Worker } from "bullmq";
import { getNumberEnv } from "../../shared/utils/env";
import { getPrismaClient } from "../db/prisma";
import { QUEUE_NAMES } from "../queue/queues";
import { getRedisConnectionOptions } from "../queue/redis";
import { findPublishedArticleUrl, runSocialGenerationJob, type SocialGenerationJobData } from "../../studio/social";
import { formatXThread, xArticleText } from "../../studio/social-x";
import { claimAttempt, closeAttemptBlocked, failAttempt, failDeliveryUncertain, startAttempt, succeedAttempt } from "../../studio/publication";
import { getPublicationReleaseReadiness, reportSocialReleaseBlocked } from "../../studio/release-readiness";
import { recordDecision } from "../../studio/social-decisions";
import { notifyOperators } from "../../studio/notifications";
import type { DecisionReason } from "../../studio/social-types";
import { buildDryRunResult, dryRunGate, getSocialPublisher, readSocialCredentials } from "../../studio/social-publishers";
import { socialAssetUrlForVersion } from "../../studio/social";
import { writeAudit } from "../../studio/audit";
import { structuredEvent } from "../../shared/utils/logger";
import { completeOperationForJob, failOperationForJob } from "./operation-hooks";
import { bullWorkerOptions, registerBullWorkerShutdown } from "./worker-runtime";
import { getSocialIntegrationProvider, validateXPayload, type SocialPublishInput } from "../../studio/social-provider";
import { freshAccountCredentials, runConnectionHealthCheck } from "../../studio/social-connections";
import { assertRedisConfigured } from "../queue/redis";

const prisma = getPrismaClient();

export type SocialPublishJobData = {
  kind: "publish";
  attemptId: string;
  publicationId: string;
};

type SocialGenerateJobData = SocialGenerationJobData & { kind: "generate" };

type SocialUnpublishJobData = {
  kind: "unpublish";
  attemptId: string;
  publicationId: string;
};

type SocialJobData = SocialGenerateJobData | SocialPublishJobData | SocialUnpublishJobData;

function slideImageUrls(metadata: unknown): string[] {
  const slides = (metadata as { slides?: Array<{ imageUrl?: unknown }> } | null)?.slides;
  return Array.isArray(slides) ? slides.map((slide) => slide.imageUrl).filter((url): url is string => typeof url === "string" && url.length > 0) : [];
}

async function buildPublishInput(publication: Awaited<ReturnType<typeof loadPublication>>): Promise<SocialPublishInput> {
  // An image the editor picked from the library wins over the article cover.
  const custom = (publication.socialContent?.metadata as { customImageUrl?: unknown } | null)?.customImageUrl;
  const imageUrl = typeof custom === "string" && custom ? custom : await socialAssetUrlForVersion(publication.versionId, publication.tenantId);
  const text = publication.socialContent?.body ?? "";
  if (publication.account.platform === "x") {
    let thread: SocialPublishInput["thread"];
    const social = publication.socialContent;
    if (social?.contentType === "x_thread") {
      let body = text;
      if (social.threadPosition !== null) {
        const replies = await prisma.socialContent.findMany({
          where: {
            tenantId: publication.tenantId,
            versionId: publication.versionId,
            channel: "x",
            contentType: "x_thread",
            createdAt: social.createdAt,
            threadPosition: { gt: 0 },
          },
          orderBy: { threadPosition: "asc" },
        });
        if (!replies.length || replies.some((reply) => reply.generationStatus !== "done")) {
          throw new Error("x_thread_incomplete");
        }
        body = [text, ...replies.map((reply) => reply.body)].join("\n\n");
      }
      // A post written without an article keeps its own text and the link it was written with.
      const standalone = (await prisma.contentProject.findFirst({ where: { id: publication.projectId, tenantId: publication.tenantId }, select: { origin: true } }))?.origin === "social";
      const sourceUrl = (social.metadata as { sourceUrl?: unknown } | null)?.sourceUrl;
      const articleUrl = standalone ? (typeof sourceUrl === "string" && sourceUrl ? sourceUrl : null) : await findPublishedArticleUrl(publication.tenantId, publication.projectId);
      if (!articleUrl && !standalone) throw new Error("x_thread_requires_published_article");
      thread = formatXThread(xArticleText(body, articleUrl));
      if (thread.length < 2) throw new Error("x_thread_requires_two_posts");
    }
    return { text, mediaUrls: imageUrl ? [imageUrl] : [], mediaType: imageUrl ? "photo" : "text", thread };
  }
  const slideUrls = slideImageUrls(publication.socialContent?.metadata);
  if (slideUrls.length > 0) {
    return { text, mediaUrls: slideUrls, mediaType: slideUrls.length > 1 ? "carousel" : "photo" };
  }
  const mediaType = publication.socialContent?.contentType === "instagram_story" ? "story" : "photo";

  return {
    text,
    mediaUrls: imageUrl ? [imageUrl] : [],
    mediaType,
  };
}

type LoadedPublication = {
  id: string;
  tenantId: string;
  siteId: string | null;
  socialContentId: string | null;
  versionId: string;
  projectId: string;
  channel: string;
  externalId: string | null;
  account: {
    id: string;
    platform: "x" | "instagram" | "facebook" | "website";
    credentialsRef: string | null;
    provider: string;
    providerProfileId: string | null;
    providerAccountId: string | null;
    credentialsCiphertext: string | null;
  };
  socialContent: { body: string; contentType: string; metadata: unknown; threadPosition: number | null; createdAt: Date } | null;
};

async function loadPublication(publicationId: string): Promise<LoadedPublication> {
  const publication = await prisma.publication.findUnique({
    where: { id: publicationId },
    include: { account: true, socialContent: true },
  });
  if (!publication || !publication.account || publication.account.platform === "website") {
    throw new Error("publication_or_account_not_found");
  }
  return publication as unknown as LoadedPublication;
}

/** The decision log of a delivery; it never blocks the delivery itself. */
async function recordDelivery(publication: LoadedPublication, kind: "published" | "failed", summary: string, reasons: DecisionReason[]) {
  if (!publication.siteId || publication.account.platform === "website") return;
  await recordDecision({
    tenantId: publication.tenantId,
    siteId: publication.siteId,
    channel: publication.account.platform,
    kind,
    summary,
    snapshot: { reasons },
    socialContentId: publication.socialContentId,
    publicationId: publication.id,
  }).catch((error) => structuredEvent("social.decision.failed", { publicationId: publication.id, error: error instanceof Error ? error.message : String(error) }, "warn"));
}

export async function processPublish(data: SocialPublishJobData) {
  const publication = await loadPublication(data.publicationId);
  const account = publication.account;

  const claim = await claimAttempt(publication.tenantId, data.attemptId);
  if (claim === "missing") throw new UnrecoverableError("attempt_not_found");
  // Already done, or the publication moved on (canceled, rescheduled, newer attempt): sending would be a second post.
  if (claim === "finished" || claim === "stale") {
    structuredEvent("social.publish.skipped", { attemptId: data.attemptId, publicationId: publication.id, reason: claim }, "warn");
    return;
  }
  if (claim === "running") {
    // A previous run began this attempt and never reported back: the post may exist. Do not send again.
    await failDeliveryUncertain(publication.tenantId, data.attemptId);
    await notifyOperators([publication.tenantId], {
      category: "publication",
      severity: "error",
      siteId: publication.siteId,
      title: "No se sabe si la publicación llegó a la red",
      message: "Un proceso se detuvo mientras enviaba la publicación. Comprueba la red antes de reintentarla.",
      entityType: "publication",
      entityId: publication.id,
      actionUrl: `/studio/results?id=${publication.id}`,
      dedupeKey: `social.delivery_uncertain.${publication.id}`,
      dedupeWindowMs: 24 * 3_600_000,
    });
    await recordDelivery(publication, "failed", "No se sabe si la red recibió la publicación: no se ha reenviado.", [{ factor: "delivery_uncertain", detail: "El intento ya estaba en curso cuando volvió a llegar el trabajo." }]);
    throw new UnrecoverableError("delivery_uncertain");
  }

  // The gate runs again right before the network: a pause, a mode change or an account that expired while the job waited stops it.
  const readiness = await getPublicationReleaseReadiness(publication.id);
  if (!readiness.ready) {
    await closeAttemptBlocked(publication.tenantId, data.attemptId, readiness.blockers);
    await reportSocialReleaseBlocked(publication.id, readiness.blockers);
    throw new UnrecoverableError(`release_blocked:${readiness.blockers.join(",")}`);
  }

  const payload = await buildPublishInput(publication);
  if (account.platform === "x") {
    const errors = validateXPayload(payload);
    if (errors.length) throw new Error(`platform_content_validation_failed: ${errors.join("; ")}`);
  }
  const dryRunSeed = JSON.stringify(payload);
  let result;
  if (account.provider && account.provider !== "legacy") {
    const provider = getSocialIntegrationProvider(account.provider);
    const credentials = await freshAccountCredentials(account as never);
    const dryRun = dryRunGate(Boolean(credentials));
    if (dryRun.enabled || !credentials) {
      result = buildDryRunResult(account.platform, dryRunSeed);
    } else {
      const validation = provider.validateContent(payload, account.platform as "x" | "instagram" | "facebook");
      if (!validation.valid) {
        throw new Error(`platform_content_invalid: ${validation.errors.join("; ")}`);
      }
      result = await provider.publish(payload, credentials, account);
    }
  } else {
    const credentials = readSocialCredentials(account.credentialsRef);
    const dryRun = dryRunGate(Boolean(credentials));
    const publisher = getSocialPublisher(account.platform as "x" | "instagram" | "facebook");
    if (dryRun.enabled || !credentials) {
      result = buildDryRunResult(account.platform, dryRunSeed);
    } else {
      const legacyPayload = {
        text: payload.text,
        imageUrls: payload.mediaUrls,
        mediaType: payload.mediaType,
        thread: payload.thread,
      };
      result = await publisher.publish(legacyPayload, credentials);
    }
  }

  structuredEvent("social.publish.completed", {
    tenantId: publication.tenantId,
    publicationId: publication.id,
    platform: account.platform,
    provider: account.provider,
    externalId: result.externalId,
    dryRun: result.dryRun,
  });

  await succeedAttempt(publication.tenantId, data.attemptId, {
    externalId: result.externalId,
    externalUrl: result.externalUrl,
    responsePayload: result.responsePayload ?? undefined,
  });
  // The row keeps the normal "published" status; the flag and the decision say nothing reached the network.
  if (result.dryRun) {
    await prisma.publication.update({ where: { id: publication.id }, data: { metadata: { simulated: true } } });
  }
  await recordDelivery(
    publication,
    "published",
    result.dryRun ? "Simulado en modo de prueba: no se envió nada a la red." : `Publicado en ${account.platform}.`,
    [{ factor: result.dryRun ? "simulated" : "delivered", detail: result.dryRun ? "PUBLISH_DRY_RUN activo o sin credenciales: respuesta simulada." : (result.externalUrl ?? result.externalId ?? "sin id") }],
  );
}

async function processUnpublish(data: SocialUnpublishJobData) {
  const publication = await loadPublication(data.publicationId);
  const account = publication.account;
  if (!publication.externalId) {
    throw new Error("publication_or_external_id_not_found");
  }

  await startAttempt(publication.tenantId, data.attemptId);
  const externalIds = [publication.externalId];
  if (account.platform === "x") {
    const published = await prisma.publicationAttempt.findFirst({
      where: { publicationId: publication.id, status: "succeeded", externalId: publication.externalId },
      orderBy: { attemptNumber: "desc" },
      select: { responsePayload: true },
    });
    const tweetIds = (published?.responsePayload as { tweetIds?: string[] } | null)?.tweetIds;
    if (tweetIds?.[0] === publication.externalId) externalIds.splice(0, 1, ...[...tweetIds].reverse());
  }

  let result;
  if (account.provider && account.provider !== "legacy") {
    const provider = getSocialIntegrationProvider(account.provider);
    const credentials = await freshAccountCredentials(account as never);
    const dryRun = dryRunGate(Boolean(credentials));
    if (dryRun.enabled || !credentials) {
      result = buildDryRunResult(account.platform, `delete:${publication.externalId}`);
    } else {
      for (const id of externalIds) result = await provider.deletePublication(id, credentials, account);
    }
  } else {
    const credentials = readSocialCredentials(account.credentialsRef);
    const dryRun = dryRunGate(Boolean(credentials));
    const publisher = getSocialPublisher(account.platform as "x" | "instagram" | "facebook");
    if (!publisher.capabilities.delete && !publisher.capabilities.unpublish) {
      throw new Error(`${account.platform}_unpublish_not_supported`);
    }
    if (dryRun.enabled || !credentials) {
      result = buildDryRunResult(account.platform, `delete:${publication.externalId}`);
    } else {
      for (const id of externalIds) result = await publisher.delete(id, credentials);
    }
  }

  if (!result) throw new Error("missing_delete_result");
  await succeedAttempt(publication.tenantId, data.attemptId, {
    externalId: null,
    externalUrl: null,
    responsePayload: result.responsePayload ?? undefined,
  });

  await prisma.publication.update({
    where: { id: publication.id },
    data: { status: "unpublished", publishedAt: null },
  });

  await writeAudit({
    tenantId: publication.tenantId,
    action: "publication.unpublished",
    entityType: "publication",
    entityId: publication.id,
    actorType: "automation",
    metadata: { channel: publication.channel },
  });
}

/** A failed publish job closes its attempt once: one the processor already closed (gate, uncertain delivery) is left alone. */
export async function handleSocialJobFailure(data: { kind: string; attemptId?: string } | undefined, err: Error) {
  if (data && data.kind !== "generate" && data.attemptId) {
    const attempt = await prisma.publicationAttempt.findFirst({ where: { id: data.attemptId } });
    if (attempt && (attempt.status === "queued" || attempt.status === "running")) {
      await failAttempt(attempt.tenantId, data.attemptId, err);
      if (data.kind === "publish") {
        const publication = await prisma.publication.findUnique({ where: { id: attempt.publicationId }, include: { account: true } });
        if (publication?.siteId && publication.account && publication.account.platform !== "website") {
          await recordDecision({
            tenantId: publication.tenantId,
            siteId: publication.siteId,
            channel: publication.account.platform,
            kind: "failed",
            summary: "La publicación falló al enviarse.",
            snapshot: { reasons: [{ factor: "error", detail: err.message.slice(0, 300) }] },
            socialContentId: publication.socialContentId,
            publicationId: publication.id,
          }).catch(() => undefined);
        }
      }
    }
    structuredEvent("social.publish.failed", { attemptId: data.attemptId, error: err.message }, "error");
  }
}

export async function runSocialWorker() {
  assertRedisConfigured();

  const worker = new Worker(
    QUEUE_NAMES.social,
    async (job) => withAiTenant((job.data as SocialJobData).kind === "generate" ? (job.data as SocialGenerateJobData).tenantId : null, async () => {
      const data = job.data as SocialJobData;
      if (data.kind === "generate") {
        await runSocialGenerationJob(data);
        return;
      }
      if (data.kind === "unpublish") {
        await processUnpublish(data);
        return;
      }
      try {
        await processPublish(data);
      } catch (error) {
        if (error instanceof Error && /^x_(thread_cleanup_failed|post_delivery_uncertain)/.test(error.message)) {
          throw new UnrecoverableError(error.message);
        }
        throw error;
      }
    }),
    {
      connection: getRedisConnectionOptions(),
      ...bullWorkerOptions("social", 1),
    },
  );

  worker.on("failed", async (job, err) => {
    await failOperationForJob(job?.data, err);
    await handleSocialJobFailure(job?.data as SocialJobData | undefined, err);
  });

  worker.on("completed", async (job) => {
    await completeOperationForJob(job?.data);
  });

  // Periodic social connection health checks so broken tokens surface in the
  // UI before a scheduled publication fails.
  let healthRunning = false;
  const runHealthCheck = async () => {
    if (healthRunning) {
      return;
    }
    healthRunning = true;
    try {
      await runConnectionHealthCheck();
    } catch (error) {
      structuredEvent("social.connection.health.error", { error: error instanceof Error ? error.message : String(error) }, "error");
    } finally {
      healthRunning = false;
    }
  };
  const healthIntervalMs = Math.max(60_000, getNumberEnv("SOCIAL_CONNECTION_HEALTH_MS", 6 * 3_600_000));
  const healthTimer = setInterval(() => void runHealthCheck(), healthIntervalMs);
  setTimeout(() => void runHealthCheck(), 30_000);

  // Shared graceful shutdown: close the BullMQ worker (finish or release the
  // in-flight job), clear the health timer, then exit.
  registerBullWorkerShutdown(worker, "social");
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      clearInterval(healthTimer);
    });
  }

  console.log("[worker:social] started", { queue: QUEUE_NAMES.social, healthIntervalMs });
}
