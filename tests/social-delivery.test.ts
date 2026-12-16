import test from "node:test";
import assert from "node:assert/strict";
import { Queue } from "bullmq";
import Fastify from "fastify";
import { registerStudioRoutes } from "../src/studio/routes";
import { getPrismaClient } from "../src/infrastructure/db/prisma";
import { closeProducerQueues, enqueueSocialJob } from "../src/infrastructure/queue/producer";
import { QUEUE_NAMES } from "../src/infrastructure/queue/queues";
import { getRedisConnectionOptions } from "../src/infrastructure/queue/redis";
import { handlePublishingJobFailure } from "../src/infrastructure/workers/worker-publishing";
import { handleSocialJobFailure, processPublish } from "../src/infrastructure/workers/worker-social";
import { runSchedulerTick } from "../src/infrastructure/workers/worker-scheduler";
import { sha256 } from "../src/shared/utils/hash";
import { runAutomationWatchdogTick } from "../src/studio/automation-watchdog";
import { MODE_FLAGS, type AutomationMode } from "../src/studio/automation-mode";
import { markSocialPublished, scheduleApprovedSocial } from "../src/studio/social";
import { reconcileBlockedWebsitePublications } from "../src/studio/publication";
import { setEmergencyStop } from "../src/studio/social-policy";
import { registerSocialIntegrationProvider, SocialRateLimitError, type SocialIntegrationProvider, type SocialPublishInput } from "../src/studio/social-provider";

const prisma = getPrismaClient();
const savedDryRun = process.env.PUBLISH_DRY_RUN;

// The only "network": counts what would have been sent.
let sends = 0;
let sendError: Error | null = null;
let lastPayload: SocialPublishInput | null = null;
const mockProvider: SocialIntegrationProvider = {
  name: "ayrshare",
  isConfigured: () => true,
  createSession: async () => { throw new Error("unused"); },
  exchangeConnection: async () => { throw new Error("unused"); },
  getConnectionStatus: async () => ({ state: "connected", message: "ok", profile: null }),
  publish: async (payload) => {
    sends += 1;
    lastPayload = payload;
    if (sendError) throw sendError;
    return { externalId: `real-${sends}`, externalUrl: "https://example.test/post", responsePayload: { ok: true }, dryRun: false };
  },
  deletePublication: async () => { throw new Error("unused"); },
  validateContent: () => ({ valid: true, errors: [] }),
};
registerSocialIntegrationProvider(() => mockProvider);

test.beforeEach(() => {
  sends = 0;
  sendError = null;
  process.env.PUBLISH_DRY_RUN = "false";
});
test.after(async () => {
  if (savedDryRun === undefined) delete process.env.PUBLISH_DRY_RUN;
  else process.env.PUBLISH_DRY_RUN = savedDryRun;
  await closeProducerQueues();
  await prisma.$disconnect();
});

type Fixture = Awaited<ReturnType<typeof createFixture>>;

async function createFixture(opts: { mode?: AutomationMode | null; approval?: "user" | "auto"; withAccount?: boolean; manualOverride?: boolean } = {}) {
  const seed = `del-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const tenant = await prisma.tenant.create({ data: { name: seed, apiKeyHash: sha256(`${seed}-k`), status: "active" } });
  const tenantId = tenant.id;
  const site = await prisma.site.create({ data: { tenantId, key: seed, name: "Sitio", type: "generic_rest", locale: "es-ES" } });
  const project = await prisma.contentProject.create({ data: { tenantId, siteId: site.id, title: "Artículo", brief: "Artículo" } });
  const version = await prisma.contentVersion.create({ data: { tenantId, projectId: project.id, versionNumber: 1, title: "Artículo", status: "approved" } });
  const mode = opts.mode === undefined ? "assisted" : opts.mode;
  if (mode) await prisma.automationPolicy.create({ data: { tenantId, siteId: site.id, mode, state: "active", ...MODE_FLAGS[mode] } });
  const account = opts.withAccount === false ? null : await prisma.publishingAccount.create({
    data: { tenantId, siteId: site.id, platform: "instagram", displayName: "Cuenta", provider: "ayrshare", providerProfileId: "profile", connectionStatus: "connected", status: "active" },
  });
  return { tenantId, siteId: site.id, projectId: project.id, versionId: version.id, accountId: account?.id ?? null, approval: opts.approval ?? "user", manualOverride: opts.manualOverride ?? false };
}

async function createPost(fixture: Fixture, over: { status?: "publishing" | "scheduled"; planItemId?: string } = {}) {
  const social = await prisma.socialContent.create({
    data: {
      tenantId: fixture.tenantId, projectId: fixture.projectId, versionId: fixture.versionId, channel: "instagram", contentType: "instagram_caption", body: "Hola",
      generationStatus: "done", editorialStatus: "approved", approvalSource: fixture.approval, planItemId: over.planItemId,
    },
  });
  const publication = await prisma.publication.create({
    data: {
      id: social.id, tenantId: fixture.tenantId, projectId: fixture.projectId, versionId: fixture.versionId, channel: "instagram", accountId: fixture.accountId, siteId: fixture.siteId,
      socialContentId: social.id, status: over.status ?? "publishing", currentAttempt: over.status === "scheduled" ? 0 : 1, scheduledFor: new Date(Date.now() - 1000), manualOverride: fixture.manualOverride,
    },
  });
  return { social, publication };
}

/** A publish job the scheduler already queued: the publication is publishing and its attempt is queued. */
async function queuePublish(fixture: Fixture, attemptStatus: "queued" | "running" = "queued") {
  const { publication } = await createPost(fixture);
  const attempt = await prisma.publicationAttempt.create({ data: { tenantId: fixture.tenantId, publicationId: publication.id, attemptNumber: 1, status: attemptStatus } });
  return { publicationId: publication.id, attemptId: attempt.id, data: { kind: "publish" as const, attemptId: attempt.id, publicationId: publication.id } };
}

async function remove({ tenantId }: Fixture) {
  await prisma.publicationAttempt.deleteMany({ where: { tenantId } });
  await prisma.publication.deleteMany({ where: { tenantId } });
  await prisma.socialDecision.deleteMany({ where: { tenantId } });
  await prisma.notification.deleteMany({ where: { tenantId } });
  await prisma.operation.deleteMany({ where: { tenantId } });
  await prisma.socialContent.deleteMany({ where: { tenantId } });
  await prisma.editorialPlanItem.deleteMany({ where: { tenantId } });
  await prisma.editorialPlan.deleteMany({ where: { tenantId } });
  await prisma.contentVersion.deleteMany({ where: { tenantId } });
  await prisma.contentProject.deleteMany({ where: { tenantId } });
  await prisma.site.deleteMany({ where: { tenantId } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
}

const state = async (publicationId: string) => prisma.publication.findUniqueOrThrow({ where: { id: publicationId } });
const decisions = (tenantId: string, kind: string) => prisma.socialDecision.findMany({ where: { tenantId, kind } });

// ---------------------------------------------------------------- delivery

test("a job runs once: delivered twice, the provider is called once", async () => {
  const fixture = await createFixture();
  try {
    const job = await queuePublish(fixture);
    await processPublish(job.data);
    assert.equal(sends, 1);
    const published = await state(job.publicationId);
    assert.deepEqual([published.status, published.externalId, published.retryCount], ["published", "real-1", 0]);
    assert.equal((await decisions(fixture.tenantId, "published")).length, 1);
    assert.equal(published.metadata, null, "a real post is not flagged as simulated");

    await processPublish(job.data);
    assert.equal(sends, 1, "the second delivery of the same job sends nothing");
    assert.equal((await state(job.publicationId)).status, "published");
    assert.equal(await prisma.publicationAttempt.count({ where: { publicationId: job.publicationId, status: "succeeded" } }), 1);
  } finally {
    await remove(fixture);
  }
});

test("a dry run keeps the stored status but says it was simulated", async () => {
  const fixture = await createFixture();
  try {
    process.env.PUBLISH_DRY_RUN = "true";
    const job = await queuePublish(fixture);
    await processPublish(job.data);
    assert.equal(sends, 0, "nothing reached the provider");
    const row = await state(job.publicationId);
    assert.equal(row.status, "published");
    assert.match(row.externalId ?? "", /^dryrun-/);
    assert.deepEqual(row.metadata, { simulated: true });
    const [decision] = await decisions(fixture.tenantId, "published");
    assert.match(decision.summary, /Simulado/);
  } finally {
    await remove(fixture);
  }
});

test("a pause while the job is queued stops it before the network, once, with no retry", async () => {
  const fixture = await createFixture({ mode: "autopilot" });
  try {
    const job = await queuePublish(fixture);
    await prisma.automationPolicy.updateMany({ where: { tenantId: fixture.tenantId }, data: { state: "paused" } });
    await assert.rejects(() => processPublish(job.data), /release_blocked:global_paused/);
    assert.equal(sends, 0);
    const row = await state(job.publicationId);
    assert.deepEqual([row.status, row.failureReason, row.retryCount, row.nextRetryAt], ["ready", "release_blocked", 0, null]);
    const attempt = await prisma.publicationAttempt.findUniqueOrThrow({ where: { id: job.attemptId } });
    assert.deepEqual([attempt.status, attempt.errorClass], ["failed", "release_blocked"]);
    assert.match(attempt.error ?? "", /global_paused/);
    const [decision] = await decisions(fixture.tenantId, "blocked");
    assert.equal((decision.snapshot as { reasons: Array<{ factor: string }> }).reasons[0].factor, "global_paused");

    // The queue's failed handler must not count the same attempt a second time.
    await handleSocialJobFailure(job.data, new Error("release_blocked:global_paused"));
    assert.equal((await state(job.publicationId)).retryCount, 0);
    assert.equal(await decisions(fixture.tenantId, "failed").then((items) => items.length), 0);

    // The same cause on the next attempt does not notify again.
    await prisma.publication.update({ where: { id: job.publicationId }, data: { status: "publishing", currentAttempt: 2 } });
    const second = await prisma.publicationAttempt.create({ data: { tenantId: fixture.tenantId, publicationId: job.publicationId, attemptNumber: 2, status: "queued" } });
    await assert.rejects(() => processPublish({ ...job.data, attemptId: second.id }), /release_blocked/);
    assert.equal(await prisma.notification.count({ where: { tenantId: fixture.tenantId, category: "publication" } }), 1);
    assert.equal(sends, 0);
  } finally {
    await remove(fixture);
  }
});

test("a mode change to manual while the job is queued stops it; a person's release still goes", async () => {
  const fixture = await createFixture({ mode: "assisted" });
  try {
    const blocked = await queuePublish(fixture);
    await prisma.siteSocialSettings.create({ data: { tenantId: fixture.tenantId, siteId: fixture.siteId, channelModes: { instagram: "manual" } } });
    await assert.rejects(() => processPublish(blocked.data), /release_blocked:channel_manual/);
    assert.equal(sends, 0);
    assert.equal((await state(blocked.publicationId)).status, "ready");

    await prisma.publication.updateMany({ where: { tenantId: fixture.tenantId }, data: { manualOverride: true, status: "publishing", currentAttempt: 2 } });
    const attempt = await prisma.publicationAttempt.create({ data: { tenantId: fixture.tenantId, publicationId: blocked.publicationId, attemptNumber: 2, status: "queued" } });
    await processPublish({ ...blocked.data, attemptId: attempt.id });
    assert.equal(sends, 1);
    assert.equal((await state(blocked.publicationId)).status, "published");
  } finally {
    await remove(fixture);
  }
});

test("the emergency stop stops a queued job even when a person asked for it", async () => {
  const fixture = await createFixture({ mode: "autopilot", manualOverride: true });
  try {
    const job = await queuePublish(fixture);
    await prisma.automationPolicy.updateMany({ where: { tenantId: fixture.tenantId }, data: { emergencyStopAt: new Date() } });
    await assert.rejects(() => processPublish(job.data), /release_blocked:emergency_stop/);
    assert.equal(sends, 0);
    assert.equal((await state(job.publicationId)).status, "ready");
  } finally {
    await remove(fixture);
  }
});

test("a post approved by the engine does not go out once the channel left autopilot", async () => {
  const fixture = await createFixture({ mode: "assisted", approval: "auto" });
  try {
    const job = await queuePublish(fixture);
    await assert.rejects(() => processPublish(job.data), /release_blocked:awaiting_approval/);
    assert.equal(sends, 0);
  } finally {
    await remove(fixture);
  }
});

test("a restart with the attempt already running does not send again and fails as delivery_uncertain", async () => {
  const fixture = await createFixture({ mode: "autopilot" });
  try {
    const job = await queuePublish(fixture, "running");
    await assert.rejects(() => processPublish(job.data), /delivery_uncertain/);
    assert.equal(sends, 0, "the post may already be out: nobody sends it again");
    const row = await state(job.publicationId);
    assert.deepEqual([row.status, row.failureReason, row.failureClass, row.nextRetryAt, row.retryCount], ["failed", "delivery_uncertain", "permanent", null, 0]);
    assert.equal(await prisma.notification.count({ where: { tenantId: fixture.tenantId, severity: "error" } }), 1);
    assert.equal((await decisions(fixture.tenantId, "failed")).length, 1);

    await handleSocialJobFailure(job.data, new Error("delivery_uncertain"));
    assert.equal((await state(job.publicationId)).retryCount, 0, "not counted twice");
    // The scheduler never reclaims it: no retry time.
    assert.equal(await prisma.publication.count({ where: { id: job.publicationId, nextRetryAt: { not: null } } }), 0);
  } finally {
    await remove(fixture);
  }
});

test("a job whose publication was canceled or moved on is closed without sending", async () => {
  const fixture = await createFixture({ mode: "autopilot" });
  try {
    const job = await queuePublish(fixture);
    await prisma.publication.update({ where: { id: job.publicationId }, data: { status: "canceled" } });
    await processPublish(job.data);
    assert.equal(sends, 0);
    assert.equal((await state(job.publicationId)).status, "canceled");
    assert.equal((await prisma.publicationAttempt.findUniqueOrThrow({ where: { id: job.attemptId } })).status, "failed");
  } finally {
    await remove(fixture);
  }
});

test("a send that fails is counted once, however many times the failure is reported", async () => {
  const fixture = await createFixture({ mode: "autopilot" });
  try {
    const job = await queuePublish(fixture);
    sendError = new Error("http_error status=503");
    await assert.rejects(() => processPublish(job.data), /503/);
    assert.equal(sends, 1);
    await handleSocialJobFailure(job.data, sendError);
    await handleSocialJobFailure(job.data, sendError);
    const row = await state(job.publicationId);
    assert.deepEqual([row.status, row.retryCount, row.failureReason], ["failed", 1, "awaiting_retry"]);
    assert.equal((await decisions(fixture.tenantId, "failed")).length, 1);
  } finally {
    await remove(fixture);
  }
});

test("a 429 that asks for a long wait is obeyed; a short ask never shortens the ladder", async () => {
  const fixture = await createFixture({ mode: "autopilot" });
  try {
    const job = await queuePublish(fixture);
    const error = new SocialRateLimitError("instagram", 3 * 3_600_000);
    sendError = error;
    await assert.rejects(() => processPublish(job.data), /rate_limited/);
    await handleSocialJobFailure(job.data, error);
    const row = await state(job.publicationId);
    assert.equal(row.failureReason, "awaiting_retry");
    assert.ok(row.nextRetryAt!.getTime() - Date.now() > 2.9 * 3_600_000, "waits what the network asked");

    const short = await queuePublish(fixture);
    const quick = new SocialRateLimitError("instagram", 1_000);
    sendError = quick;
    await assert.rejects(() => processPublish(short.data), /rate_limited/);
    await handleSocialJobFailure(short.data, quick);
    const wait = (await state(short.publicationId)).nextRetryAt!.getTime() - Date.now();
    assert.ok(wait > 50_000 && wait < 70_000, `first rung of the ladder, got ${wait}`);
  } finally {
    await remove(fixture);
  }
});

async function createXThread(fixture: Fixture, origin: "social" | "manual", sourceUrl: string | null) {
  await prisma.contentProject.update({ where: { id: fixture.projectId }, data: { origin } });
  const account = await prisma.publishingAccount.create({
    data: { tenantId: fixture.tenantId, siteId: fixture.siteId, platform: "x", displayName: "X", provider: "ayrshare", providerProfileId: "profile-x", connectionStatus: "connected", status: "active" },
  });
  const body = `${"Primer bloque del hilo. ".repeat(8).trim()}\n\n${"Segundo bloque del hilo. ".repeat(8).trim()}`;
  const social = await prisma.socialContent.create({
    data: {
      tenantId: fixture.tenantId, projectId: fixture.projectId, versionId: fixture.versionId, channel: "x", contentType: "x_thread", body,
      generationStatus: "done", editorialStatus: "approved", approvalSource: "user", metadata: sourceUrl ? { sourceUrl } : {},
    },
  });
  const publication = await prisma.publication.create({
    data: { id: social.id, tenantId: fixture.tenantId, projectId: fixture.projectId, versionId: fixture.versionId, channel: "x", accountId: account.id, siteId: fixture.siteId, socialContentId: social.id, status: "publishing", currentAttempt: 1, scheduledFor: new Date(Date.now() - 1000) },
  });
  const attempt = await prisma.publicationAttempt.create({ data: { tenantId: fixture.tenantId, publicationId: publication.id, attemptNumber: 1, status: "queued" } });
  return { publicationId: publication.id, data: { kind: "publish" as const, attemptId: attempt.id, publicationId: publication.id } };
}

test("an X thread written without an article goes out with its own text and the link it was written with", async () => {
  const fixture = await createFixture({ mode: "autopilot" });
  try {
    const job = await createXThread(fixture, "social", "https://example.test/fuente");
    await processPublish(job.data);
    assert.equal(sends, 1);
    assert.ok(lastPayload!.thread && lastPayload!.thread.length >= 2);
    assert.ok(lastPayload!.thread!.map(({ body }) => body).join("\n").includes("https://example.test/fuente"));
    assert.equal((await state(job.publicationId)).status, "published");
  } finally {
    await remove(fixture);
  }
});

test("an X thread that comes from an article that is not published still fails", async () => {
  const fixture = await createFixture({ mode: "autopilot" });
  try {
    const job = await createXThread(fixture, "manual", "https://example.test/fuente");
    await assert.rejects(() => processPublish(job.data), /x_thread_requires_published_article/);
    assert.equal(sends, 0);
  } finally {
    await remove(fixture);
  }
});

async function createWebsitePublication(fixture: Fixture, manualOverride: boolean) {
  process.env.TEST_SITE_CREDENTIALS = "token";
  await prisma.site.update({ where: { id: fixture.siteId }, data: { publishingCredentialsRef: "TEST_SITE_CREDENTIALS" } });
  const publication = await prisma.publication.create({
    data: { tenantId: fixture.tenantId, projectId: fixture.projectId, versionId: fixture.versionId, channel: "website", siteId: fixture.siteId, status: "publishing", currentAttempt: 1, manualOverride, scheduledFor: new Date(Date.now() - 1000) },
  });
  const attempt = await prisma.publicationAttempt.create({ data: { tenantId: fixture.tenantId, publicationId: publication.id, attemptNumber: 1, status: "running" } });
  return { publicationId: publication.id, attemptId: attempt.id };
}

test("a website article the emergency stop held back is counted once and returns to the schedule when the stop is lifted", async () => {
  const fixture = await createFixture({ mode: "autopilot" });
  try {
    const { publicationId, attemptId } = await createWebsitePublication(fixture, false);
    const { closeAttemptBlocked } = await import("../src/studio/publication");
    await closeAttemptBlocked(fixture.tenantId, attemptId, ["emergency_stop"]);
    // What the worker's failed handler does with the UnrecoverableError that follows.
    await handlePublishingJobFailure({ attemptId, publicationId }, new Error("release_blocked:emergency_stop"));
    const held = await state(publicationId);
    assert.deepEqual([held.status, held.retryCount, held.failureReason], ["ready", 0, "release_blocked"], "not counted as a failure");

    await setEmergencyStop(fixture.tenantId, fixture.siteId, { active: true, reason: "prueba" }, null);
    assert.equal(await reconcileBlockedWebsitePublications(), 0);
    assert.equal((await state(publicationId)).status, "ready");
    await setEmergencyStop(fixture.tenantId, fixture.siteId, { active: false }, null);
    assert.ok(await reconcileBlockedWebsitePublications() >= 1);
    const released = await state(publicationId);
    assert.deepEqual([released.status, released.failureReason], ["scheduled", null]);
  } finally {
    await remove(fixture);
  }
});

test("a website article a person released by hand stays for a person after the stop is lifted", async () => {
  const fixture = await createFixture({ mode: "autopilot" });
  try {
    const { publicationId, attemptId } = await createWebsitePublication(fixture, true);
    const { closeAttemptBlocked } = await import("../src/studio/publication");
    await closeAttemptBlocked(fixture.tenantId, attemptId, ["emergency_stop"]);
    await reconcileBlockedWebsitePublications();
    assert.equal((await state(publicationId)).status, "ready");
  } finally {
    await remove(fixture);
  }
});

test("publish jobs are queued with one attempt; generation keeps its retries", async () => {
  const queue = new Queue(QUEUE_NAMES.social, { connection: getRedisConnectionOptions() });
  const ids = [`test-publish-${Date.now()}`, `test-generate-${Date.now()}`];
  try {
    await enqueueSocialJob(ids[0], { kind: "publish", attemptId: ids[0], publicationId: ids[0] });
    await enqueueSocialJob(ids[1], { kind: "generate", tenantId: ids[1] });
    assert.equal((await queue.getJob(ids[0]))?.opts.attempts, 1);
    assert.ok(((await queue.getJob(ids[1]))?.opts.attempts ?? 0) > 1);
  } finally {
    for (const id of ids) await (await queue.getJob(id))?.remove();
    await queue.close();
  }
});

// ---------------------------------------------------------------- scheduler

test("the scheduler reports a blocked social post once, instead of failing silently", async () => {
  const fixture = await createFixture({ mode: "autopilot" });
  try {
    const { publication } = await createPost(fixture, { status: "scheduled" });
    await prisma.automationPolicy.updateMany({ where: { tenantId: fixture.tenantId }, data: { state: "paused" } });
    await runSchedulerTick();
    const row = await state(publication.id);
    assert.deepEqual([row.status, row.failureReason], ["ready", "release_blocked"]);
    assert.equal(await prisma.notification.count({ where: { tenantId: fixture.tenantId, category: "publication" } }), 1);
    assert.equal((await decisions(fixture.tenantId, "blocked")).length, 1);
    assert.equal(await prisma.publicationAttempt.count({ where: { publicationId: publication.id } }), 0, "nothing was queued");
  } finally {
    await remove(fixture);
  }
});

test("the watchdog watches the workers by the names they register under", async () => {
  const name = "control";
  const before = await prisma.workerHeartbeat.findUnique({ where: { name } });
  await prisma.workerHeartbeat.upsert({
    where: { name },
    create: { name, pid: 1, status: "running", startedAt: new Date(), lastBeatAt: new Date(Date.now() - 3_600_000) },
    update: { status: "running", lastBeatAt: new Date(Date.now() - 3_600_000) },
  });
  try {
    assert.ok((await runAutomationWatchdogTick()).staleWorkers >= 1);
  } finally {
    if (before) await prisma.workerHeartbeat.update({ where: { name }, data: { status: before.status, lastBeatAt: before.lastBeatAt } });
    else await prisma.workerHeartbeat.delete({ where: { name } });
  }
});

// ---------------------------------------------------------------- scheduling

test("manual mode leaves the approved post ready, and marking it published closes it once", async () => {
  const fixture = await createFixture({ mode: "manual" });
  try {
    const { social } = await createPost(fixture, { status: "scheduled" });
    await prisma.publication.delete({ where: { id: social.id } });
    const manual = await scheduleApprovedSocial(fixture.tenantId, social.id);
    assert.equal(manual?.status, "ready");
    assert.equal((await decisions(fixture.tenantId, "scheduled")).length, 1);
    assert.equal(await markSocialPublished(fixture.tenantId, social.id), true);
    assert.equal(await markSocialPublished(fixture.tenantId, social.id), false);
  } finally {
    await remove(fixture);
  }
});

test("scheduling uses the plan item's time and never puts two posts of a channel in one slot", async () => {
  const fixture = await createFixture({ mode: "assisted" });
  try {
    const plan = await prisma.editorialPlan.create({ data: { tenantId: fixture.tenantId, siteId: fixture.siteId, name: "Plan", dateFrom: new Date(), dateTo: new Date(Date.now() + 30 * 86_400_000) } });
    const planned = new Date(Date.now() + 5 * 86_400_000);
    planned.setUTCMinutes(17, 0, 0);
    const item = await prisma.editorialPlanItem.create({ data: { tenantId: fixture.tenantId, planId: plan.id, siteId: fixture.siteId, title: "Post", channel: "instagram", scheduledFor: planned } });
    const make = async (planItemId?: string) => {
      const { social, publication } = await createPost(fixture, { status: "scheduled", planItemId });
      await prisma.publication.delete({ where: { id: publication.id } });
      return social.id;
    };
    const first = await scheduleApprovedSocial(fixture.tenantId, await make(item.id));
    assert.equal(first?.status, "scheduled");
    assert.equal(first?.scheduledFor?.getTime(), planned.getTime(), "the plan item's own time");

    const clash = await scheduleApprovedSocial(fixture.tenantId, await make(await prisma.editorialPlanItem.create({ data: { tenantId: fixture.tenantId, planId: plan.id, siteId: fixture.siteId, title: "Otro", channel: "instagram", scheduledFor: planned } }).then((row) => row.id)));
    const free = [await scheduleApprovedSocial(fixture.tenantId, await make()), await scheduleApprovedSocial(fixture.tenantId, await make()), await scheduleApprovedSocial(fixture.tenantId, await make())];
    const times = [first, clash, ...free].map((publication) => publication?.scheduledFor?.getTime() ?? 0);
    assert.equal(new Set(times).size, 5, "every post has its own slot");
    assert.ok(times.every((time) => time > Date.now()));
    const sorted = [...times].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i += 1) assert.ok(sorted[i] - sorted[i - 1] >= 120 * 60_000, "minGapMinutes holds (default 120)");
    const perDay = new Map<string, number>();
    for (const time of times) perDay.set(new Date(time).toISOString().slice(0, 10), (perDay.get(new Date(time).toISOString().slice(0, 10)) ?? 0) + 1);
    assert.ok([...perDay.values()].every((count) => count <= 2), "maxPerDay holds (default 2)");
  } finally {
    await remove(fixture);
  }
});

test("content is never thrown away: no account or a disabled channel reports why nothing was scheduled", async () => {
  const noAccount = await createFixture({ mode: "assisted", withAccount: false });
  const disabled = await createFixture({ mode: "assisted" });
  try {
    for (const fixture of [noAccount, disabled]) {
      const { social, publication } = await createPost(fixture, { status: "scheduled" });
      await prisma.publication.delete({ where: { id: publication.id } });
      if (fixture === disabled) await prisma.siteSocialSettings.create({ data: { tenantId: fixture.tenantId, siteId: fixture.siteId, channelModes: { instagram: "disabled" } } });
      assert.equal(await scheduleApprovedSocial(fixture.tenantId, social.id), null);
      const [decision] = await decisions(fixture.tenantId, "blocked");
      assert.match(decision.summary, /No se programó/);
      assert.equal((await prisma.socialContent.findUniqueOrThrow({ where: { id: social.id } })).editorialStatus, "approved", "the post is untouched");
    }
  } finally {
    await remove(noAccount);
    await remove(disabled);
  }
});

test("approving through the API stamps the person and records the approval and the slot", async () => {
  const fixture = await createFixture({ mode: "assisted", approval: "auto" });
  const server = Fastify();
  server.decorateRequest("tenantId", "");
  server.addHook("preHandler", async (request) => {
    request.tenantId = fixture.tenantId;
  });
  registerStudioRoutes(server);
  try {
    const { social, publication } = await createPost(fixture, { status: "scheduled" });
    await prisma.publication.delete({ where: { id: publication.id } });
    await prisma.socialContent.update({ where: { id: social.id }, data: { editorialStatus: "draft" } });
    const response = await server.inject({ method: "PATCH", url: `/v2/social/${social.id}`, payload: { editorialStatus: "approved" } });
    assert.equal(response.statusCode, 200);
    const body = response.json() as { publication: { status: string } | null; needsAccount: boolean };
    assert.deepEqual([body.publication?.status, body.needsAccount], ["scheduled", false]);
    assert.equal((await prisma.socialContent.findUniqueOrThrow({ where: { id: social.id } })).approvalSource, "user", "an automatic approval is replaced by the person's");
    assert.equal((await decisions(fixture.tenantId, "approved")).length, 1);
    assert.equal((await decisions(fixture.tenantId, "scheduled")).length, 1);

    const rejected = await server.inject({ method: "PATCH", url: `/v2/social/${social.id}`, payload: { editorialStatus: "rejected" } });
    assert.equal(rejected.statusCode, 200);
    assert.equal((await prisma.socialContent.findUniqueOrThrow({ where: { id: social.id } })).approvalSource, null);
  } finally {
    await server.close();
    await remove(fixture);
  }
});
