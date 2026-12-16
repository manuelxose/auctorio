import { withAiTenant } from "../ai/ai-settings";
import { UnrecoverableError, Worker } from "bullmq";
import { getNumberEnv } from "../../shared/utils/env";
import { getPrismaClient } from "../db/prisma";
import { QUEUE_NAMES } from "../queue/queues";
import { getRedisConnectionOptions } from "../queue/redis";
import { findPublishedArticleUrl, runSocialGenerationJob, type SocialGenerationJobData } from "../../studio/social";
import { formatXThread, xArticleText } from "../../studio/social-x";
import { failAttempt, startAttempt, succeedAttempt } from "../../studio/publication";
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

type SocialPublishJobData = {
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
      const articleUrl = await findPublishedArticleUrl(publication.tenantId, publication.projectId);
      if (!articleUrl) throw new Error("x_thread_requires_published_article");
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

async function processPublish(data: SocialPublishJobData) {
  const publication = await loadPublication(data.publicationId);
  const account = publication.account;

  await startAttempt(publication.tenantId, data.attemptId);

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
    const data = job?.data as SocialJobData | undefined;
    if (data && data.kind !== "generate" && data.attemptId) {
      const attempt = await prisma.publicationAttempt.findFirst({ where: { id: data.attemptId } });
      if (attempt) {
        await failAttempt(attempt.tenantId, data.attemptId, err);
      }
      structuredEvent("social.publish.failed", { attemptId: data.attemptId, error: err.message }, "error");
    }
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
