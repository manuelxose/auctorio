import test from "node:test";
import assert from "node:assert/strict";
import type { TextGenerationInput, TextGenerationResult, TextProvider } from "../src/infrastructure/ai/text";
import { getPrismaClient } from "../src/infrastructure/db/prisma";
import { closeProducerQueues } from "../src/infrastructure/queue/producer";
import { processPublish } from "../src/infrastructure/workers/worker-social";
import { runSchedulerTick } from "../src/infrastructure/workers/worker-scheduler";
import { sha256 } from "../src/shared/utils/hash";
import { MODE_FLAGS, type AutomationMode } from "../src/studio/automation-mode";
import { getChannelPolicy, recordSocialReview, setEmergencyStop } from "../src/studio/social-policy";
import { scheduleApprovedSocial, updateSocialContent } from "../src/studio/social";
import { ensureSocialPlan, reconcileBlockedPosts, runSocialAutopilotTick } from "../src/studio/social-autopilot";
import { listDecisions } from "../src/studio/social-decisions";
import { generateSocialPost } from "../src/studio/social-generation";
import { registerSocialIntegrationProvider, type SocialIntegrationProvider } from "../src/studio/social-provider";
import { SOCIAL_STRATEGY_DEFAULTS, saveStrategyLevel } from "../src/studio/social-strategy";

const prisma = getPrismaClient();
const savedDryRun = process.env.PUBLISH_DRY_RUN;

// The only "network": counts what would have been sent.
let sends = 0;
registerSocialIntegrationProvider(() => ({
  name: "ayrshare",
  isConfigured: () => true,
  createSession: async () => { throw new Error("unused"); },
  exchangeConnection: async () => { throw new Error("unused"); },
  getConnectionStatus: async () => ({ state: "connected", message: "ok", profile: null }),
  publish: async () => {
    sends += 1;
    return { externalId: `real-${sends}`, externalUrl: "https://example.test/post", responsePayload: { ok: true }, dryRun: false };
  },
  deletePublication: async () => { throw new Error("unused"); },
  validateContent: () => ({ valid: true, errors: [] }),
} satisfies SocialIntegrationProvider));

const W = ["lluvia", "montaña", "cocina", "viaje", "música", "jardín", "trabajo", "ciudad", "libro", "bosque", "puente", "estrella"];

/** The only "AI": answers a different short post every call and counts them. */
const ai = {
  calls: 0,
  async generate(_input: TextGenerationInput): Promise<TextGenerationResult> {
    ai.calls += 1;
    const post = `${W[ai.calls % 12]} ${W[(ai.calls * 5 + 1) % 12]} ${W[(ai.calls * 7 + 2) % 12]} ${W[(ai.calls * 11 + 3) % 12]}. ¿Y tú?`;
    return { output: JSON.stringify({ post, hashtags: [] }), provider: "stub", model: "claude-sonnet-5-5", usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 } };
  },
} satisfies TextProvider & { calls: number };

test.beforeEach(() => {
  sends = 0;
  ai.calls = 0;
  process.env.PUBLISH_DRY_RUN = "false";
});
test.after(async () => {
  if (savedDryRun === undefined) delete process.env.PUBLISH_DRY_RUN;
  else process.env.PUBLISH_DRY_RUN = savedDryRun;
  await closeProducerQueues();
  await prisma.$disconnect();
});

const WORDS = ["lluvia", "montaña", "cocina", "viaje", "música", "jardín", "trabajo", "ciudad", "libro", "bosque", "puente", "estrella"];
const cadence = { ...SOCIAL_STRATEGY_DEFAULTS.cadence, days: [0, 1, 2, 3, 4, 5, 6], times: ["06:00", "12:00", "18:00", "23:00"], timezone: "UTC", maxPerDay: 4, maxPerWeek: 28, minGapMinutes: 60 };

async function world(mode: AutomationMode, opts: { account?: boolean } = {}) {
  const name = `flow-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const { id: tenantId } = await prisma.tenant.create({ data: { name, apiKeyHash: sha256(name), status: "active" } });
  const site = await prisma.site.create({ data: { tenantId, key: name, name: "Sitio", type: "generic_rest", locale: "es-ES" } });
  const siteId = site.id;
  await prisma.automationPolicy.create({ data: { tenantId, siteId, mode, state: "active", ...MODE_FLAGS[mode] } });
  // Reviewed policy, channel inherits the site mode.
  await prisma.siteSocialSettings.create({ data: { tenantId, siteId, channelModes: {}, policyReviewPending: false } });
  await saveStrategyLevel(tenantId, { level: "site", siteId }, { cadence, origins: [{ id: "original", weight: 1 }], formats: [{ id: "x_post", weight: 1 }] }, { userId: null });
  if (opts.account !== false) {
    await prisma.publishingAccount.create({
      data: { tenantId, siteId, platform: "x", displayName: "Cuenta", provider: "ayrshare", providerProfileId: "profile", connectionStatus: "connected", status: "active" },
    });
  }
  const plan = await ensureSocialPlan(tenantId, siteId, new Date());
  for (let i = 0; i < 12; i += 1) {
    const topic = `${WORDS[i]} ${WORDS[(i + 5) % 12]} ${WORDS[(i * 7 + 3) % 12]}`;
    await prisma.editorialPlanItem.create({ data: { tenantId, planId: plan.id, siteId, channel: "x", title: topic, topic, contentType: "social_topic", status: "approved", metadata: { backlog: { pillar: null, intent: null, brief: `Idea: ${topic}` } } } });
  }
  return { tenantId, siteId };
}
type World = Awaited<ReturnType<typeof world>>;

async function cleanup({ tenantId }: World) {
  await prisma.publicationAttempt.deleteMany({ where: { tenantId } });
  await prisma.publication.deleteMany({ where: { tenantId } });
  await prisma.socialDecision.deleteMany({ where: { tenantId } });
  await prisma.aiSpendEvent.deleteMany({ where: { tenantId } });
  await prisma.notification.deleteMany({ where: { tenantId } });
  await prisma.operation.deleteMany({ where: { tenantId } });
  await prisma.socialContent.deleteMany({ where: { tenantId } });
  await prisma.editorialPlanItem.deleteMany({ where: { tenantId } });
  await prisma.editorialPlan.deleteMany({ where: { tenantId } });
  await prisma.contentVersion.deleteMany({ where: { tenantId } });
  await prisma.contentProject.deleteMany({ where: { tenantId } });
  await prisma.publishingAccount.deleteMany({ where: { tenantId } });
  await prisma.automationPolicy.deleteMany({ where: { tenantId } });
  await prisma.site.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

const posts = (w: World) => prisma.socialContent.findMany({ where: { tenantId: w.tenantId }, orderBy: { createdAt: "asc" } });
const publications = (w: World) => prisma.publication.findMany({ where: { tenantId: w.tenantId }, orderBy: { createdAt: "asc" } });
const kinds = async (w: World, socialContentId: string) =>
  new Set((await listDecisions(w.tenantId, { socialContentId })).map((decision) => decision.kind));

/** What the generation worker does with each queued post. */
async function writeAll(w: World) {
  for (const post of await posts(w)) await generateSocialPost(w.tenantId, post.id, { reason: "generated", providerOverride: ai });
}
/** The scheduler claims what is due and the worker sends each queued attempt. Slots are in the future, so they are moved to the past first. */
async function deliverDue(w: World) {
  await prisma.publication.updateMany({ where: { tenantId: w.tenantId, status: "scheduled" }, data: { scheduledFor: new Date(Date.now() - 60_000) } });
  await runSchedulerTick();
  const attempts = await prisma.publicationAttempt.findMany({ where: { tenantId: w.tenantId, status: "queued" } });
  for (const attempt of attempts) await processPublish({ kind: "publish", attemptId: attempt.id, publicationId: attempt.publicationId }).catch(() => undefined);
  return attempts.length;
}

test("autopilot: planned, written, approved, scheduled, claimed by the scheduler and sent once", async () => {
  const w = await world("autopilot");
  try {
    const first = await runSocialAutopilotTick();
    assert.ok(first.planned >= 1 && first.started >= 1, JSON.stringify(first));
    const started = await posts(w);
    assert.equal(started.length, first.started);
    assert.ok(started.every((post) => post.generationStatus === "queued"));
    assert.equal(ai.calls, 0, "planning and starting spend nothing");

    await writeAll(w);
    assert.equal(ai.calls, started.length, "one AI call per post");
    for (const post of await posts(w)) {
      assert.deepEqual([post.generationStatus, post.editorialStatus, post.approvalSource], ["done", "approved", "auto"]);
      assert.ok(post.body.length > 0);
    }
    const pubs = await publications(w);
    assert.equal(pubs.length, started.length);
    assert.ok(pubs.every((pub) => pub.status === "scheduled" && pub.scheduledFor && pub.scheduledFor > new Date() && pub.accountId));

    // The tick again changes nothing: no new post, no new AI call.
    const again = await runSocialAutopilotTick();
    assert.equal(again.started, 0);
    assert.equal((await posts(w)).length, started.length);
    await writeAll(w);
    assert.equal(ai.calls, started.length);

    assert.equal(await deliverDue(w), started.length);
    assert.equal(sends, started.length);
    for (const pub of await publications(w)) assert.deepEqual([pub.status, pub.externalId?.startsWith("real-")], ["published", true]);
    for (const post of await posts(w)) {
      const seen = await kinds(w, post.id);
      for (const kind of ["planned", "generated", "approved", "scheduled", "published"]) assert.ok(seen.has(kind), `${kind} in ${[...seen]}`);
    }

    // A second pass of the scheduler and worker sends nothing more.
    await deliverDue(w);
    assert.equal(sends, started.length);
  } finally {
    await cleanup(w);
  }
});

test("assisted: stops at draft, and goes out only after a person approves", async () => {
  const w = await world("assisted");
  try {
    await runSocialAutopilotTick();
    await writeAll(w);
    const written = await posts(w);
    assert.ok(written.length >= 1);
    assert.ok(written.every((post) => post.editorialStatus === "draft" && post.approvalSource === null && post.body));
    assert.equal((await publications(w)).filter((pub) => pub.status === "scheduled").length, 0);
    assert.equal(await deliverDue(w), 0);
    assert.equal(sends, 0);

    const [post] = written;
    await updateSocialContent(w.tenantId, post.id, { editorialStatus: "approved", userId: null });
    await recordSocialReview(w.tenantId, post.id, "approved", null);
    const publication = await scheduleApprovedSocial(w.tenantId, post.id, new Date(), undefined, undefined, null);
    assert.equal(publication?.status, "scheduled");
    assert.equal(await deliverDue(w), 1);
    assert.equal(sends, 1);
    assert.equal((await kinds(w, post.id)).has("published"), true);
    assert.equal((await prisma.socialContent.findUniqueOrThrow({ where: { id: post.id } })).approvalSource, "user");
  } finally {
    await cleanup(w);
  }
});

test("no account: nothing is planned or written, no AI call, and the reason is account_missing", async () => {
  const w = await world("autopilot", { account: false });
  try {
    const result = await runSocialAutopilotTick();
    assert.deepEqual([result.started, (await posts(w)).length, ai.calls], [0, 0, 0]);
    const policy = await getChannelPolicy(w.tenantId, w.siteId, "x");
    assert.equal(policy.generationAuthorized, false);
    assert.ok(policy.blockers.some((blocker) => blocker.code === "account_missing"));
    assert.equal(await prisma.aiSpendEvent.count({ where: { tenantId: w.tenantId } }), 0);
  } finally {
    await cleanup(w);
  }
});

test("emergency stop between queue and send: not sent, back to ready, and it returns once the stop is lifted", async () => {
  const w = await world("autopilot");
  try {
    await runSocialAutopilotTick();
    await writeAll(w);
    const written = await posts(w);
    await prisma.publication.updateMany({ where: { tenantId: w.tenantId, status: "scheduled" }, data: { scheduledFor: new Date(Date.now() - 60_000) } });
    await runSchedulerTick();
    const attempts = await prisma.publicationAttempt.findMany({ where: { tenantId: w.tenantId, status: "queued" } });
    assert.equal(attempts.length, written.length, "queued, not yet sent");

    await setEmergencyStop(w.tenantId, null, { active: true, reason: "prueba" }, null);
    for (const attempt of attempts) {
      await processPublish({ kind: "publish", attemptId: attempt.id, publicationId: attempt.publicationId }).catch(() => undefined);
    }
    assert.equal(sends, 0);
    for (const pub of await publications(w)) assert.deepEqual([pub.status, pub.failureReason], ["ready", "release_blocked"]);
    assert.equal(await runSocialAutopilotTick().then((r) => r.released), 0, "still stopped: nothing is released");

    await setEmergencyStop(w.tenantId, null, { active: false }, null);
    assert.equal(await reconcileBlockedPosts(w.tenantId, w.siteId), written.length);
    assert.ok((await publications(w)).every((pub) => pub.status === "scheduled"));
    assert.equal(await deliverDue(w), written.length);
    assert.equal(sends, written.length);
  } finally {
    await cleanup(w);
  }
});
