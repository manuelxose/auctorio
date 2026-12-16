import test from "node:test";
import assert from "node:assert/strict";
import type { SocialChannel } from "@prisma/client";
import { getPrismaClient } from "../src/infrastructure/db/prisma";
import { closeProducerQueues } from "../src/infrastructure/queue/producer";
import { sha256 } from "../src/shared/utils/hash";
import { listCalendarEvents, listSocialCalendar } from "../src/studio/calendar";
import { getOrCreatePolicy } from "../src/studio/automation";
import { ensureAutoPublications, progressDuePlanItems } from "../src/studio/planner";
import {
  createStandalonePost, ensureSocialPlan, planSiteChannel, previewSocialPlan, reconcileBlockedPosts, runSocialAutopilotTick, startDueSocialItems, startSocialPlanItem, updateSocialPlanItem,
} from "../src/studio/social-autopilot";
import { createCampaign, saveStrategyLevel } from "../src/studio/social-strategy";
import { SOCIAL_STRATEGY_DEFAULTS } from "../src/studio/social-strategy";

const prisma = getPrismaClient();
test.after(async () => {
  await closeProducerQueues();
  await prisma.$disconnect();
});

const NOW = new Date("2026-07-01T06:00:00Z");
const DAY = 86_400_000;
const cadence = { ...SOCIAL_STRATEGY_DEFAULTS.cadence, days: [0, 1, 2, 3, 4, 5, 6], times: ["09:00", "15:00"], timezone: "UTC", maxPerDay: 2, maxPerWeek: 14, minGapMinutes: 60 };
const noopEnqueue = async () => undefined;

async function world(label: string, modes: Record<string, string> = { x: "assisted" }) {
  const name = `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const { id: tenantId } = await prisma.tenant.create({ data: { name, apiKeyHash: sha256(name), status: "active" } });
  const site = await prisma.site.create({ data: { tenantId, key: name, name: "Sitio", type: "generic_rest", locale: "es-ES" } });
  await prisma.siteSocialSettings.create({ data: { tenantId, siteId: site.id, channelModes: modes } });
  await saveStrategyLevel(tenantId, { level: "site", siteId: site.id }, { cadence, origins: [{ id: "article", weight: 2 }, { id: "original", weight: 2 }, { id: "campaign", weight: 2 }] }, { userId: null });
  return { tenantId, siteId: site.id };
}
async function cleanup(...tenantIds: string[]) {
  for (const tenantId of tenantIds) {
    await prisma.socialDecision.deleteMany({ where: { tenantId } });
    await prisma.contentVersion.deleteMany({ where: { tenantId } });
    await prisma.contentProject.deleteMany({ where: { tenantId } });
    await prisma.editorialPlan.deleteMany({ where: { tenantId } });
    await prisma.notification.deleteMany({ where: { tenantId } });
    await prisma.operation.deleteMany({ where: { tenantId } });
    await prisma.publishingAccount.deleteMany({ where: { tenantId } });
    await prisma.automationPolicy.deleteMany({ where: { tenantId } });
    await prisma.site.deleteMany({ where: { tenantId } });
    await prisma.tenant.delete({ where: { id: tenantId } });
  }
}
async function addBacklog(tenantId: string, siteId: string, channel: SocialChannel, topics: string[]) {
  const plan = await ensureSocialPlan(tenantId, siteId, NOW);
  for (const topic of topics) {
    await prisma.editorialPlanItem.create({ data: { tenantId, planId: plan.id, siteId, channel, title: topic, topic, contentType: "social_topic", status: "approved", metadata: { backlog: { pillar: null, intent: null, brief: `Idea: ${topic}` } } } });
  }
}
async function addArticle(tenantId: string, siteId: string, title: string, url: string) {
  const project = await prisma.contentProject.create({ data: { tenantId, siteId, title, brief: title } });
  const version = await prisma.contentVersion.create({ data: { tenantId, projectId: project.id, versionNumber: 1, title, status: "published" } });
  await prisma.publication.create({ data: { tenantId, projectId: project.id, versionId: version.id, siteId, channel: "website", status: "published", publishedAt: new Date(NOW.getTime() - 3 * DAY), externalUrl: url } });
  return { projectId: project.id, versionId: version.id };
}
const WORDS = ["lluvia", "montaña", "cocina", "viaje", "música", "jardín", "trabajo", "ciudad", "libro", "bosque", "puente", "estrella"];
const topics = (n: number) => Array.from({ length: n }, (_, i) => `${WORDS[i % 12]} ${WORDS[(Math.floor(i / 12) + 5) % 12]} ${WORDS[(i * 7 + 3) % 12]}`);
const socialItems = (tenantId: string, siteId: string, where: object = {}) => prisma.editorialPlanItem.findMany({ where: { tenantId, siteId, channel: { in: ["x", "instagram", "facebook"] }, ...where }, orderBy: { scheduledFor: "asc" } });

test("blocked channels plan nothing, write nothing and spend nothing", async () => {
  const cases: Array<[string, Record<string, string>, (tenantId: string, siteId: string) => Promise<void>]> = [
    ["inherit without a policy is manual", {}, async () => undefined],
    ["manual", { x: "manual" }, async () => undefined],
    ["disabled", { x: "disabled" }, async () => undefined],
    ["review pending", { x: "assisted" }, async (tenantId, siteId) => void (await prisma.siteSocialSettings.update({ where: { siteId }, data: { policyReviewPending: true } }), tenantId)],
    ["workspace emergency stop", { x: "assisted" }, async (tenantId) => void (await prisma.automationPolicy.create({ data: { tenantId, emergencyStopAt: new Date() } }))],
    ["paused site", { x: "autopilot" }, async (tenantId, siteId) => void (await prisma.automationPolicy.create({ data: { tenantId, siteId, enabled: true, state: "paused", mode: "autopilot" } }))],
  ];
  for (const [label, modes, arrange] of cases) {
    const { tenantId, siteId } = await world("blocked", modes);
    try {
      await addBacklog(tenantId, siteId, "x", topics(10));
      await arrange(tenantId, siteId);
      const before = await prisma.editorialPlanItem.count({ where: { tenantId, scheduledFor: { not: null } } });
      assert.equal(await planSiteChannel(tenantId, siteId, "x", NOW), 0, label);
      assert.equal(await startDueSocialItems(tenantId, siteId, NOW, { enqueue: noopEnqueue }), 0, label);
      assert.equal(await prisma.editorialPlanItem.count({ where: { tenantId, scheduledFor: { not: null } } }), before, label);
      assert.equal(await prisma.socialContent.count({ where: { tenantId } }), 0, label);
      assert.equal(await prisma.operation.count({ where: { tenantId } }), 0, label);
      assert.equal(await prisma.aiSpendEvent.count({ where: { tenantId } }), 0, label);
    } finally {
      await cleanup(tenantId);
    }
  }
});

test("the tick plans 7 days, starts what is due in 24 h, and running it again creates nothing", async () => {
  const { tenantId, siteId } = await world("tick");
  try {
    await addBacklog(tenantId, siteId, "x", topics(24));
    const article = await addArticle(tenantId, siteId, "Guía completa para empezar a correr", "https://example.com/correr");
    const campaign = await createCampaign(tenantId, siteId, { name: "Verano", startAt: "2026-06-20T00:00:00Z", endAt: "2026-07-31T00:00:00Z", meta: { kind: "campaign", priority: 70, topics: ["Oferta especial de verano en bicicletas"], channels: ["x"], url: "https://example.com/verano" } });
    // This tick must not touch other sites: a site with nothing enabled stays empty.
    const idle = await world("tick-idle", {});

    const first = await runSocialAutopilotTick(NOW);
    const items = await socialItems(tenantId, siteId, { scheduledFor: { not: null } });
    assert.ok(items.length >= 10 && items.length <= 14, `planned ${items.length}`);
    assert.ok(first.planned >= items.length);
    assert.equal(new Set(items.map((item) => item.scheduledFor!.getTime())).size, items.length, "one item per slot");
    assert.ok(items.every((item) => item.scheduledFor! > NOW && item.scheduledFor! <= new Date(NOW.getTime() + 7 * DAY) && item.channel === "x"));
    // The approval is of the post, not the plan: even in assisted mode the items are approved plan items.
    assert.ok(items.every((item) => ["approved", "generating"].includes(item.status)));
    const meta = items.map((item) => (item.metadata as { social: { dimensions: { origin: string; campaignId: string | null; topic: string }; reasons: unknown[]; evidence: unknown[] } }).social);
    assert.ok(meta.every((social) => social.reasons.length >= 8));
    assert.ok(meta.some((social) => social.dimensions.origin === "article"), "the published article is offered");
    assert.ok(meta.some((social) => social.dimensions.campaignId === campaign.id), "the active campaign is offered");
    assert.equal(await prisma.socialDecision.count({ where: { tenantId, kind: "planned" } }), items.length);

    const posts = await prisma.socialContent.findMany({ where: { tenantId }, include: { planItem: true, project: true, version: true } });
    assert.ok(posts.length >= 1 && posts.length <= 2, `started ${posts.length}`);
    assert.ok(first.started >= posts.length);
    for (const post of posts) {
      assert.equal(post.generationStatus, "queued");
      assert.equal(post.editorialStatus, "draft");
      assert.ok(post.dimensions && post.planItem?.status === "generating");
      if ((post.dimensions as { origin: string }).origin === "article") assert.equal(post.projectId, article.projectId);
      else {
        // A post without an article hangs from a pack that holds its brief.
        assert.deepEqual([post.project.goal, post.project.origin, post.version.status], ["social_pack", "social", "approved"]);
        assert.ok(post.version.bodyHtml?.includes("<p>"));
      }
    }
    assert.equal(await prisma.operation.count({ where: { tenantId, type: "social_generation" } }), posts.length, "one writing job per post");

    const second = await runSocialAutopilotTick(NOW);
    assert.deepEqual([second.planned, second.started], [0, 0]);
    assert.equal(await prisma.socialContent.count({ where: { tenantId } }), posts.length);
    assert.equal((await socialItems(tenantId, siteId, { scheduledFor: { not: null } })).length, items.length);
    assert.equal(await prisma.operation.count({ where: { tenantId, type: "social_generation" } }), posts.length);

    assert.equal(await prisma.editorialPlanItem.count({ where: { tenantId: idle.tenantId } }), 0);
    await cleanup(idle.tenantId);
  } finally {
    await cleanup(tenantId);
  }
});

test("two ticks at once still make one item per slot and one post per item", async () => {
  const { tenantId, siteId } = await world("overlap");
  try {
    await addBacklog(tenantId, siteId, "x", topics(30));
    const results = await Promise.all([runSocialAutopilotTick(NOW), runSocialAutopilotTick(NOW)]);
    const items = await socialItems(tenantId, siteId, { scheduledFor: { not: null } });
    assert.equal(new Set(items.map((item) => item.scheduledFor!.getTime())).size, items.length);
    assert.ok(results[0].planned + results[1].planned >= items.length);
    const posts = await prisma.socialContent.findMany({ where: { tenantId } });
    assert.equal(new Set(posts.map((post) => post.planItemId)).size, posts.length);
    assert.equal(await prisma.operation.count({ where: { tenantId, type: "social_generation" } }), posts.length);
    assert.ok(results[0].started + results[1].started >= posts.length);
  } finally {
    await cleanup(tenantId);
  }
});

test("a rejected or canceled item keeps its slot: it is not started and not replanned", async () => {
  const { tenantId, siteId } = await world("rejected");
  try {
    await addBacklog(tenantId, siteId, "x", topics(30));
    await planSiteChannel(tenantId, siteId, "x", NOW);
    const [early, late] = await socialItems(tenantId, siteId, { scheduledFor: { not: null } });
    const lateItems = (await socialItems(tenantId, siteId, { scheduledFor: { not: null } })).slice(-1);
    await updateSocialPlanItem(tenantId, early.id, { status: "rejected" }, null);
    await updateSocialPlanItem(tenantId, lateItems[0].id, { status: "canceled" }, null);
    void late;
    const count = (await socialItems(tenantId, siteId, { scheduledFor: { not: null } })).length;
    assert.equal(await planSiteChannel(tenantId, siteId, "x", NOW), 0, "the freed slots are not given to something else");
    assert.equal((await socialItems(tenantId, siteId, { scheduledFor: { not: null } })).length, count);
    assert.equal(await startSocialPlanItem(tenantId, early.id, { enqueue: noopEnqueue }), null);
    await startDueSocialItems(tenantId, siteId, new Date(early.scheduledFor!.getTime() - 1000), { enqueue: noopEnqueue });
    assert.equal(await prisma.socialContent.count({ where: { tenantId, planItemId: early.id } }), 0);
    assert.equal(await prisma.socialDecision.count({ where: { tenantId, planItemId: early.id, kind: "rejected" } }), 1);
    // Back to approved by a person: it can be started.
    await updateSocialPlanItem(tenantId, early.id, { status: "approved" }, null);
    assert.ok(await startSocialPlanItem(tenantId, early.id, { enqueue: noopEnqueue }));
    await assert.rejects(() => updateSocialPlanItem(tenantId, early.id, { topic: "otro" }, null), /plan_item_started/);
  } finally {
    await cleanup(tenantId);
  }
});

test("a failing site is reported once and does not stop the other sites", async () => {
  const bad = await world("fail-bad");
  const good = await world("fail-good");
  try {
    await addBacklog(good.tenantId, good.siteId, "x", topics(20));
    await addBacklog(bad.tenantId, bad.siteId, "x", topics(20));
    // A stored configuration that slipped past validation (a timezone that does not exist).
    const row = await prisma.socialStrategy.findFirstOrThrow({ where: { tenantId: bad.tenantId } });
    await prisma.$executeRaw`UPDATE social_strategy_versions SET config = ${JSON.stringify({ cadence: { ...cadence, timezone: "Mars/Base" } })}::jsonb WHERE strategy_id = ${row.id}::uuid`.catch(async () => {
      // The table refuses updates by trigger: write a fresh strategy level instead.
      await prisma.socialStrategyVersion.create({ data: { tenantId: bad.tenantId, strategyId: row.id, version: 2, config: { cadence: { ...cadence, timezone: "Mars/Base" } } } });
      await prisma.socialStrategy.update({ where: { id: row.id }, data: { activeVersion: 2 } });
    });
    const first = await runSocialAutopilotTick(NOW);
    assert.ok(first.planned > 0, "the healthy site was still planned");
    assert.ok((await socialItems(good.tenantId, good.siteId, { scheduledFor: { not: null } })).length > 0);
    assert.equal((await socialItems(bad.tenantId, bad.siteId, { scheduledFor: { not: null } })).length, 0);
    await runSocialAutopilotTick(NOW);
    const alerts = await prisma.notification.findMany({ where: { tenantId: bad.tenantId, category: "automation" } });
    assert.equal(alerts.length, 1, "one alert, however many ticks fail");
    assert.equal(await prisma.notification.count({ where: { tenantId: good.tenantId } }), 0);
  } finally {
    await cleanup(bad.tenantId, good.tenantId);
  }
});

test("posts a person asks for follow the same path and are refused only when stopped", async () => {
  const { tenantId, siteId } = await world("standalone", { x: "manual", instagram: "disabled" });
  try {
    const created = await createStandalonePost(tenantId, siteId, { channel: "x", topic: "Anuncio del taller del sábado", brief: "Taller gratuito de 10 a 12", url: "https://example.com/taller", overrides: { intent: "commercial", cta: "Apúntate" } }, null, { now: NOW, enqueue: noopEnqueue });
    const post = await prisma.socialContent.findFirstOrThrow({ where: { id: created.id, tenantId }, include: { project: true, planItem: true } });
    assert.equal(post.planItemId, created.planItemId);
    assert.deepEqual(post.dimensions && { intent: (post.dimensions as { intent: string }).intent, cta: (post.dimensions as { cta: string }).cta, origin: (post.dimensions as { origin: string }).origin }, { intent: "commercial", cta: "Apúntate", origin: "original" });
    assert.equal(post.project.origin, "social");
    assert.equal((post.metadata as { sourceUrl: string }).sourceUrl, "https://example.com/taller");
    assert.deepEqual(post.overrides, { intent: "commercial", cta: "Apúntate" }, "what the person fixed travels with the post");
    assert.equal(post.planItem?.status, "generating");

    await assert.rejects(() => createStandalonePost(tenantId, siteId, { channel: "instagram", topic: "Algo" }, null, { now: NOW, enqueue: noopEnqueue }), /channel_blocked/);
    await assert.rejects(() => createStandalonePost(tenantId, siteId, { channel: "x", topic: "  " }, null, { enqueue: noopEnqueue }), /invalid_topic/);
    await assert.rejects(() => createStandalonePost(tenantId, siteId, { channel: "x", topic: "ok", url: "javascript:alert(1)" }, null, { enqueue: noopEnqueue }), /invalid_url/);
    await assert.rejects(() => createStandalonePost(tenantId, siteId, { channel: "x", topic: "ok", overrides: { evil: "x" } as never }, null, { enqueue: noopEnqueue }), /invalid_overrides: evil/);
    await assert.rejects(() => createStandalonePost(tenantId, siteId, { channel: "x", topic: "ok", format: "instagram_story" }, null, { enqueue: noopEnqueue }), /format_unsupported/);
    await prisma.automationPolicy.create({ data: { tenantId, emergencyStopAt: new Date() } });
    await assert.rejects(() => createStandalonePost(tenantId, siteId, { channel: "x", topic: "Otro" }, null, { now: NOW, enqueue: noopEnqueue }), /channel_blocked/);
    assert.equal(await prisma.socialContent.count({ where: { tenantId } }), 1);
  } finally {
    await cleanup(tenantId);
  }
});

test("blocked posts go back to the calendar one slot at a time, and a person's own ready posts are left alone", async () => {
  const { tenantId, siteId } = await world("reconcile");
  try {
    await prisma.publishingAccount.create({ data: { tenantId, siteId, platform: "x", displayName: "@cuenta", provider: "direct", credentialsCiphertext: "cifrado", connectionStatus: "connected", status: "active", enabled: true } });
    const project = await prisma.contentProject.create({ data: { tenantId, siteId, title: "Pack", brief: "x", origin: "social", goal: "social_pack" } });
    const version = await prisma.contentVersion.create({ data: { tenantId, projectId: project.id, versionNumber: 1, status: "approved" } });
    const account = await prisma.publishingAccount.findFirstOrThrow({ where: { tenantId } });
    const make = async (patch: object) => {
      const post = await prisma.socialContent.create({ data: { tenantId, projectId: project.id, versionId: version.id, channel: "x", contentType: "x_post", body: "Hola", generationStatus: "done", editorialStatus: "approved", approvalSource: "user" } });
      return prisma.publication.create({ data: { id: post.id, tenantId, projectId: project.id, versionId: version.id, siteId, channel: "x", accountId: account.id, socialContentId: post.id, status: "ready", scheduledFor: new Date(NOW.getTime() - DAY), ...patch } });
    };
    const blocked = await Promise.all(Array.from({ length: 5 }, () => make({ failureReason: "release_blocked", lastError: "release_blocked:x" })));
    const manual = await make({});
    const pinned = await make({ failureReason: "release_blocked", manualOverride: true });

    const released = await reconcileBlockedPosts(tenantId, siteId, NOW);
    assert.equal(released, 5);
    const rows = await prisma.publication.findMany({ where: { id: { in: blocked.map((row) => row.id) } } });
    assert.ok(rows.every((row) => row.status === "scheduled" && row.failureReason === null && row.lastError === null && row.scheduledFor! > NOW));
    const times = rows.map((row) => row.scheduledFor!.getTime()).sort((a, b) => a - b);
    assert.equal(new Set(times).size, 5, "never all at once: one slot each");
    assert.ok(times.every((time, index) => index === 0 || time - times[index - 1] >= 60 * 60_000));
    assert.equal((await prisma.publication.findUniqueOrThrow({ where: { id: manual.id } })).status, "ready");
    assert.equal((await prisma.publication.findUniqueOrThrow({ where: { id: pinned.id } })).failureReason, "release_blocked");
    assert.equal(await reconcileBlockedPosts(tenantId, siteId, NOW), 0, "nothing left to release");

    // While something still blocks them, they stay where they are.
    const again = await make({ failureReason: "release_blocked" });
    await prisma.publishingAccount.updateMany({ where: { tenantId }, data: { enabled: false } });
    assert.equal(await reconcileBlockedPosts(tenantId, siteId, NOW), 0);
    assert.equal((await prisma.publication.findUniqueOrThrow({ where: { id: again.id } })).status, "ready");
  } finally {
    await cleanup(tenantId);
  }
});

test("the website planner never takes social items, nor a post without an article", async () => {
  const { tenantId, siteId } = await world("website");
  try {
    await addBacklog(tenantId, siteId, "x", topics(12));
    await planSiteChannel(tenantId, siteId, "x", NOW);
    const policy = await getOrCreatePolicy(tenantId, siteId);
    const taken: string[] = [];
    const items = await socialItems(tenantId, siteId, { scheduledFor: { not: null } });
    assert.ok(items.length > 0 && items.every((item) => item.status === "approved"));
    await progressDuePlanItems({ ...policy, mode: "autopilot", enabled: true, state: "active", articlesPerDay: 50 }, { now: new Date(NOW.getTime() + 30 * DAY), start: async (_tenant, planItemId) => void taken.push(planItemId) });
    assert.deepEqual(taken, []);

    const project = await prisma.contentProject.create({ data: { tenantId, siteId, title: "Solo redes", brief: "x", goal: "social_pack", origin: "social" } });
    const version = await prisma.contentVersion.create({ data: { tenantId, projectId: project.id, versionNumber: 1, status: "approved" } });
    assert.equal(await ensureAutoPublications({ ...policy, mode: "autopilot", autoSchedule: true }, tenantId, project.id, version.id), 0);
    assert.equal(await prisma.publication.count({ where: { tenantId, projectId: project.id } }), 0);

    // The social plan does not look like the website's: it carries its own marker and month.
    const plan = await ensureSocialPlan(tenantId, siteId, NOW);
    assert.deepEqual(plan.configuration, { kind: "social", month: "2026-07" });
    assert.equal((await ensureSocialPlan(tenantId, siteId, new Date(NOW.getTime() + 2 * DAY))).id, plan.id, "one plan per site and month");
    assert.notEqual((await ensureSocialPlan(tenantId, siteId, new Date("2026-08-02T00:00:00Z"))).id, plan.id);
  } finally {
    await cleanup(tenantId);
  }
});

test("calendar: social items show with their reasons, and drafts no longer share one virtual slot", async () => {
  const { tenantId, siteId } = await world("calendar");
  try {
    await addBacklog(tenantId, siteId, "x", topics(24));
    await runSocialAutopilotTick(NOW);
    const calendar = await listSocialCalendar(tenantId, siteId, { from: NOW, to: new Date(NOW.getTime() + 8 * DAY) });
    assert.ok(calendar.some((item) => item.kind === "plan_item" && item.dimensions && item.reasons.length > 5 && item.postId === null));
    const started = calendar.filter((item) => item.kind === "post");
    assert.ok(started.length > 0 && started.every((item) => item.postId === item.id && item.dimensions));
    assert.equal((await listSocialCalendar(tenantId, siteId, { from: NOW, to: new Date(NOW.getTime() + 8 * DAY), channel: "instagram" })).length, 0);
    assert.deepEqual(calendar.map((item) => item.scheduledFor!.getTime()), [...calendar.map((item) => item.scheduledFor!.getTime())].sort((a, b) => a - b));

    // Virtual slots of unplanned drafts.
    const now = new Date();
    await prisma.siteSocialSettings.update({ where: { siteId }, data: { postDays: [0, 1, 2, 3, 4, 5, 6], postTime: "10:00" } });
    const project = await prisma.contentProject.create({ data: { tenantId, siteId, title: "Artículo", brief: "x" } });
    const version = await prisma.contentVersion.create({ data: { tenantId, projectId: project.id, versionNumber: 1 } });
    for (let i = 0; i < 3; i += 1) await prisma.socialContent.create({ data: { tenantId, projectId: project.id, versionId: version.id, channel: "facebook", contentType: "facebook_post", body: `Borrador ${i}`, generationStatus: "done", editorialStatus: "draft" } });
    const events = await listCalendarEvents(tenantId, { siteId, from: now, to: new Date(now.getTime() + 20 * DAY) });
    const drafts = events.filter((event) => event.kind === "social_draft");
    assert.equal(drafts.length, 3);
    assert.equal(new Set(drafts.map((event) => event.scheduledFor!.getTime())).size, 3, "three drafts, three slots");
    const planned = events.filter((event) => event.kind === "plan_item" && event.channel === "x");
    assert.ok(planned.every((event) => (event as { social?: unknown }).social));
  } finally {
    await cleanup(tenantId);
  }
});

test("preview reads and writes nothing; another workspace cannot touch any of it", async () => {
  const a = await world("iso-a");
  const b = await world("iso-b");
  try {
    await addBacklog(a.tenantId, a.siteId, "x", topics(20));
    const writes = async () => [await prisma.editorialPlanItem.count({ where: { tenantId: a.tenantId } }), await prisma.socialDecision.count({ where: { tenantId: a.tenantId } }), await prisma.operation.count({ where: { tenantId: a.tenantId } }), await prisma.aiSpendEvent.count({ where: { tenantId: a.tenantId } })];
    const before = await writes();
    const preview = await previewSocialPlan(a.tenantId, a.siteId, "x", NOW);
    assert.deepEqual(await writes(), before);
    assert.equal(preview.posts.length, 28, "two weeks of two daily slots");
    assert.ok(preview.posts.filter((post) => !post.empty).length >= 10);
    assert.ok(preview.distribution.intent.length > 0 && preview.distribution.format.every((row) => ["on_target", "under", "over"].includes(row.status)));
    assert.deepEqual(await previewSocialPlan(a.tenantId, a.siteId, "x", NOW), preview, "preview is deterministic");

    await planSiteChannel(a.tenantId, a.siteId, "x", NOW);
    const [item] = await socialItems(a.tenantId, a.siteId, { scheduledFor: { not: null } });
    await assert.rejects(() => previewSocialPlan(b.tenantId, a.siteId, "x", NOW), /site_not_found/);
    await assert.rejects(() => updateSocialPlanItem(b.tenantId, item.id, { status: "rejected" }, null), /plan_item_not_found/);
    assert.equal(await startSocialPlanItem(b.tenantId, item.id, { enqueue: noopEnqueue }), null);
    await assert.rejects(() => createStandalonePost(b.tenantId, a.siteId, { channel: "x", topic: "intruso" }, null, { enqueue: noopEnqueue }), /site_not_found/);
    assert.deepEqual(await listSocialCalendar(b.tenantId, a.siteId, { from: NOW, to: new Date(NOW.getTime() + 8 * DAY) }), []);
    await assert.rejects(() => planSiteChannel(b.tenantId, a.siteId, "x", NOW), /site_not_found/);
    assert.equal((await socialItems(a.tenantId, a.siteId, { id: item.id }))[0].status, "approved");
  } finally {
    await cleanup(a.tenantId, b.tenantId);
  }
});
