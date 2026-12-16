import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { getPrismaClient } from "../src/infrastructure/db/prisma";
import { encryptSecret } from "../src/shared/utils/crypto";
import { registerSocialInsightRoutes } from "../src/studio/routes-social-insights";
import { listSocialCalendar } from "../src/studio/calendar";
import { ensureSocialPlan } from "../src/studio/social-autopilot";
import { getSocialAnalytics } from "../src/studio/social-analytics";
import { getSiteSocialMetrics, METRICS_MAX_FAILURES, metricsRetryDelay, socialMetricsInterval, syncSocialMetrics } from "../src/studio/social-metrics";
import { addAccount, addPost, withSite } from "./social-insights-fixture";

const prisma = getPrismaClient();
const realFetch = globalThis.fetch;
const range = { from: new Date(Date.now() - 30 * 86_400_000), to: new Date(Date.now() + 60_000) };

process.env.SOCIAL_TOKEN_ENCRYPTION_KEY ||= "test-key";
test.afterEach(() => { globalThis.fetch = realFetch; });
test.after(() => prisma.$disconnect());

const cell = (analytics: Awaited<ReturnType<typeof getSocialAnalytics>>, key: string, metric: string) => analytics.groups.find((group) => group.key === key)!.metrics[metric];

test("groups by a dimension, with insufficient_data under minSamples and measured above it", async () => {
  await withSite(async (fixture) => {
    for (const impressions of [100, 200]) await addPost(fixture, { dimensions: { intent: "educational" }, reads: [{ impressions, likes: 10, comments: 0, shares: 0, saves: 0 }] });
    await addPost(fixture, { dimensions: { intent: "news" }, reads: [{ impressions: 50, likes: 5, comments: 0, shares: 0, saves: 0 }] });
    await addPost(fixture, { dimensions: {} });
    const analytics = await getSocialAnalytics(fixture.tenantId, fixture.siteId, { ...range, groupBy: "intent", minSamples: 2 });
    assert.equal(analytics.minSamples, 2);
    assert.deepEqual(analytics.groups.map((group) => [group.key, group.posts, group.measured]), [["educational", 2, 2], ["news", 1, 1], ["none", 1, 0]]);
    assert.deepEqual(cell(analytics, "educational", "impressions"), { value: 300, status: "measured", samples: 2 });
    assert.equal(cell(analytics, "news", "impressions").status, "insufficient_data");
    assert.equal(cell(analytics, "none", "impressions").status, "insufficient_data");
    assert.equal(cell(analytics, "none", "impressions").value, null);
  });
});

test("a figure the network did not report is unavailable, never zero; a reported zero stays zero", async () => {
  await withSite(async (fixture) => {
    await addPost(fixture, { dimensions: { intent: "a" }, reads: [{ impressions: 100, likes: 0, comments: 2, shares: null, saves: null, clicks: null }] });
    const analytics = await getSocialAnalytics(fixture.tenantId, fixture.siteId, { ...range, groupBy: "intent", minSamples: 1 });
    assert.deepEqual(cell(analytics, "a", "likes"), { value: 0, status: "measured", samples: 1 });
    for (const metric of ["shares", "saves", "clicks", "reach"]) assert.deepEqual(cell(analytics, "a", metric), { value: null, status: "unavailable", samples: 0 });
    for (const metric of ["website_visits", "follower_growth"]) assert.equal(cell(analytics, "a", metric).status, "unavailable");
  });
});

test("engagement rate is estimated over a partial base and measured over a full one", async () => {
  await withSite(async (fixture) => {
    await addPost(fixture, { dimensions: { intent: "full" }, reads: [{ impressions: 100, likes: 4, comments: 1, shares: 0, saves: 0 }] });
    await addPost(fixture, { dimensions: { intent: "partial" }, reads: [{ impressions: 100, likes: 4, comments: 1, shares: 0, saves: 0 }] });
    await addPost(fixture, { dimensions: { intent: "partial" }, reads: [{ impressions: null, likes: 9 }] });
    const analytics = await getSocialAnalytics(fixture.tenantId, fixture.siteId, { ...range, groupBy: "intent", minSamples: 1 });
    assert.equal(cell(analytics, "full", "engagement_rate").value, 0.05);
    assert.equal(cell(analytics, "full", "engagement_rate").status, "measured");
    assert.equal(cell(analytics, "partial", "engagement_rate").status, "estimated");
    assert.equal(cell(analytics, "partial", "engagement_rate").samples, 1);
  });
});

test("dry-run posts never count, and a failed read falls back to the latest good one", async () => {
  await withSite(async (fixture) => {
    await addPost(fixture, { dimensions: { intent: "a" }, externalId: "dryrun-x-123", reads: [{ impressions: 999, likes: 99 }] });
    await addPost(fixture, { dimensions: { intent: "a" }, reads: [{ impressions: 10, likes: 1 }, "x_metrics_failed status=500"] });
    const analytics = await getSocialAnalytics(fixture.tenantId, fixture.siteId, { ...range, groupBy: "intent", minSamples: 1 });
    assert.equal(analytics.groups.length, 1);
    assert.equal(analytics.groups[0].posts, 1);
    assert.equal(cell(analytics, "a", "impressions").value, 10);
  });
});

test("groups by hour and weekday in the site timezone, by channel, and by format", async () => {
  await withSite(async (fixture) => {
    await prisma.siteSocialSettings.create({ data: { tenantId: fixture.tenantId, siteId: fixture.siteId, timezone: "Europe/Madrid" } });
    // Monday 2026-03-02 09:30 UTC is 10:30 in Madrid.
    await addPost(fixture, { channel: "instagram", dimensions: { format: "instagram_carousel" }, publishedAt: new Date("2026-03-02T09:30:00Z"), reads: [{ impressions: 10 }] });
    const wide = { from: new Date("2026-01-01"), to: new Date("2026-12-31") };
    const hour = await getSocialAnalytics(fixture.tenantId, fixture.siteId, { ...wide, groupBy: "hour", minSamples: 1 });
    assert.deepEqual(hour.groups.map((group) => [group.key, group.label]), [["10", "10:00"]]);
    const weekday = await getSocialAnalytics(fixture.tenantId, fixture.siteId, { ...wide, groupBy: "weekday", minSamples: 1 });
    assert.deepEqual(weekday.groups.map((group) => [group.key, group.label]), [["mon", "Lunes"]]);
    assert.equal((await getSocialAnalytics(fixture.tenantId, fixture.siteId, { ...wide, groupBy: "format", minSamples: 1 })).groups[0].key, "instagram_carousel");
    assert.equal((await getSocialAnalytics(fixture.tenantId, fixture.siteId, { ...wide, groupBy: "channel", channel: "x", minSamples: 1 })).groups.length, 0);
  });
});

test("analytics and metrics never cross tenants", async () => {
  await withSite(async (one) => {
    await withSite(async (two) => {
      await addPost(one, { dimensions: { intent: "a" }, reads: [{ impressions: 10, likes: 1 }] });
      assert.equal((await getSocialAnalytics(two.tenantId, one.siteId, { ...range, groupBy: "intent", minSamples: 1 })).groups.length, 0);
      assert.equal((await getSiteSocialMetrics(two.tenantId, one.siteId)).published, 0);
      assert.equal((await getSiteSocialMetrics(one.tenantId, one.siteId)).published, 1);
    });
  });
});

test("site totals keep unavailable apart from zero", async () => {
  await withSite(async (fixture) => {
    await addPost(fixture, { reads: [{ impressions: 10, likes: 0, saves: null }] });
    const { totals } = await getSiteSocialMetrics(fixture.tenantId, fixture.siteId);
    assert.equal(totals.impressions, 10);
    assert.equal(totals.likes, 0);
    assert.equal(totals.saves, null);
    assert.equal(totals.clicks, null);
  });
});

test("facebook posts are listed as not readable; instagram through a direct account is readable", async () => {
  await withSite(async (fixture) => {
    const fb = await addAccount(fixture, "facebook");
    const ig = await addAccount(fixture, "instagram");
    await addPost(fixture, { channel: "facebook", accountId: fb.id });
    await addPost(fixture, { channel: "instagram", accountId: ig.id });
    const { posts } = await getSiteSocialMetrics(fixture.tenantId, fixture.siteId);
    assert.deepEqual(Object.fromEntries(posts.map((post) => [post.channel, post.readable])), { facebook: false, instagram: true });
  });
});

test("a failing metrics read waits longer each time and stops after repeated failures", async () => {
  await withSite(async (fixture) => {
    const account = await addAccount(fixture, "x", "direct", { credentialsCiphertext: encryptSecret(JSON.stringify({ accessToken: "t" })) });
    const { publicationId } = await addPost(fixture, { channel: "x", accountId: account.id, publishedAt: new Date(Date.now() - 3600_000) });
    let calls = 0;
    globalThis.fetch = (async () => { calls += 1; return new Response("{}", { status: 400 }); }) as typeof fetch;
    const interval = socialMetricsInterval();
    const rows = () => prisma.socialPostMetric.count({ where: { publicationId } });
    const run = (at: number) => syncSocialMetrics({ tenantId: fixture.tenantId, siteId: fixture.siteId, now: new Date(at) });
    const start = Date.now();

    assert.equal((await run(start)).failed, 1);
    assert.equal(await rows(), 1);
    // After one failure the wait doubles: one interval is not enough, two are.
    assert.equal((await run(start + interval + 60_000)).failed, 0);
    assert.equal((await run(start + 2 * interval + 60_000)).failed, 1);
    assert.equal(metricsRetryDelay(interval, 2), 4 * interval);
    let at = start + 2 * interval + 60_000;
    for (let attempt = 0; attempt < 8; attempt += 1) { at += 8 * interval; await run(at); }
    assert.equal(await rows(), METRICS_MAX_FAILURES);
    assert.equal(calls, METRICS_MAX_FAILURES);
    // A person forcing a sync still tries once more.
    assert.equal((await syncSocialMetrics({ tenantId: fixture.tenantId, siteId: fixture.siteId, force: true, now: new Date(at) })).failed, 1);
  });
});

test("the insight routes answer for their own site and refuse another tenant's", async () => {
  await withSite(async (one) => {
    await withSite(async (two) => {
      await addPost(one, { dimensions: { intent: "a" }, reads: [{ impressions: 10, likes: 1 }] });
      const as = async (tenantId: string, method: "GET" | "POST", url: string, payload?: object) => {
        const server = Fastify();
        server.decorateRequest("tenantId", "");
        server.addHook("preHandler", async (request) => { request.tenantId = tenantId; });
        registerSocialInsightRoutes(server);
        try { return await server.inject({ method, url, payload }); } finally { await server.close(); }
      };
      const site = `/v2/sites/${one.siteId}/social`;
      for (const path of ["capabilities", "analytics", "optimizations", "overview"]) {
        assert.equal((await as(two.tenantId, "GET", `${site}/${path}`)).statusCode, 404, path);
        assert.equal((await as(one.tenantId, "GET", `${site}/${path}`)).statusCode, 200, path);
      }
      assert.equal((await as(two.tenantId, "POST", `${site}/analytics/analyze`, {})).statusCode, 404);
      assert.equal((await as(one.tenantId, "GET", `${site}/analytics?groupBy=mood`)).statusCode, 400);
      assert.equal((await as(one.tenantId, "GET", `${site}/analytics?channel=tiktok`)).statusCode, 400);
      assert.equal((await as(one.tenantId, "GET", `${site}/analytics?from=ayer`)).statusCode, 400);
      assert.equal((await as(one.tenantId, "POST", "/v2/social/optimizations/not-a-uuid/apply")).statusCode, 400);
      assert.equal((await as(one.tenantId, "POST", "/v2/social/optimizations/00000000-0000-4000-8000-000000000000/maybe")).statusCode, 400);
      assert.equal((await as(one.tenantId, "POST", "/v2/social/optimizations/00000000-0000-4000-8000-000000000000/apply")).statusCode, 404);

      const capabilities = (await as(one.tenantId, "GET", `${site}/capabilities`)).json() as { items: Array<{ platform: string }> };
      assert.deepEqual(capabilities.items.map((item) => item.platform), ["x", "instagram", "facebook", "reddit", "quora"]);
      const analytics = (await as(one.tenantId, "GET", `${site}/analytics?groupBy=intent`)).json() as { groups: Array<{ key: string }>; minSamples: number };
      assert.deepEqual(analytics.groups.map((group) => group.key), ["a"]);
      const overview = (await as(one.tenantId, "GET", `${site}/overview`)).json() as { spend: Record<string, unknown>; next: unknown[]; attention: unknown[] };
      assert.deepEqual(Object.keys(overview.spend).sort(), ["dailyLimitUsd", "monthUsd", "monthlyLimitUsd", "todayUsd"]);
      assert.ok(Array.isArray(overview.next) && Array.isArray(overview.attention));
    });
  });
});

async function asTenant(tenantId: string, method: "GET" | "POST", url: string, payload?: object) {
  const server = Fastify();
  server.decorateRequest("tenantId", "");
  server.addHook("preHandler", async (request) => { request.tenantId = tenantId; });
  registerSocialInsightRoutes(server);
  try { return await server.inject({ method, url, payload }); } finally { await server.close(); }
}

test("the overview lists the posts waiting for a person once each, with true counts, and leaves out thread parts and archived projects", async () => {
  await withSite(async (fixture) => {
    const base = { tenantId: fixture.tenantId, projectId: fixture.projectId, versionId: fixture.versionId, channel: "x" as const, contentType: "x_post" as const, body: "Texto por aprobar" };
    const draft = await prisma.socialContent.create({ data: { ...base, generationStatus: "done", editorialStatus: "draft" } });
    await prisma.socialContent.create({ data: { ...base, generationStatus: "done", editorialStatus: "draft", threadPosition: 1 } });
    await prisma.socialContent.create({ data: { ...base, generationStatus: "done", editorialStatus: "approved" } });
    const failed = await prisma.socialContent.create({ data: { ...base, channel: "facebook", contentType: "facebook_post", generationStatus: "failed", editorialStatus: "draft" } });
    // A draft whose publication already failed is listed by the publication only.
    const both = await prisma.socialContent.create({ data: { ...base, generationStatus: "done", editorialStatus: "draft" } });
    await prisma.publication.create({ data: { tenantId: fixture.tenantId, projectId: fixture.projectId, versionId: fixture.versionId, channel: "x", status: "failed", socialContentId: both.id, siteId: fixture.siteId } });
    const archived = await prisma.contentProject.create({ data: { tenantId: fixture.tenantId, siteId: fixture.siteId, title: "A", brief: "B", deletedAt: new Date() } });
    await prisma.socialContent.create({ data: { ...base, projectId: archived.id, generationStatus: "done", editorialStatus: "draft" } });

    const overview = (await asTenant(fixture.tenantId, "GET", `/v2/sites/${fixture.siteId}/social/overview`)).json() as {
      attention: Array<{ kind: string; socialContentId: string | null; reason: string; title: string }>; pendingPosts: { drafts: number; failed: number };
    };
    const posts = overview.attention.filter((entry) => entry.socialContentId);
    assert.deepEqual(posts.map((entry) => [entry.kind, entry.socialContentId, entry.reason]).sort(), [
      ["post", draft.id, "draft_review"], ["post", failed.id, "generation_failed"], ["publication", both.id, "failed"],
    ].sort());
    assert.deepEqual(overview.pendingPosts, { drafts: 2, failed: 1 });
    // Every item carries the first words of its post, also the one listed by its failed publication.
    assert.ok(posts.every((entry) => entry.title === "Texto por aprobar"));
  });
});

test("analysis answers 502 with a message when the model cannot be reached, not a bare 500", async () => {
  await withSite(async (fixture) => {
    const saved = process.env.TEXT_PROVIDER;
    process.env.TEXT_PROVIDER = "unreachable";
    try {
      const answer = await asTenant(fixture.tenantId, "POST", `/v2/sites/${fixture.siteId}/social/analytics/analyze`, {});
      assert.equal(answer.statusCode, 502);
      assert.match((answer.json() as { error: { message: string } }).error.message, /No se pudo analizar/);
    } finally {
      process.env.TEXT_PROVIDER = saved;
    }
  });
});

test("the calendar says whether a published post was simulated and returns the stored overrides of a plan item and a post", async () => {
  await withSite(async (fixture) => {
    const at = new Date(Date.now() + 3_600_000);
    const range = { from: new Date(Date.now() - 60_000), to: new Date(Date.now() + 86_400_000) };
    const make = async (externalId: string | null, metadata?: object) => {
      const post = await prisma.socialContent.create({
        data: { tenantId: fixture.tenantId, projectId: fixture.projectId, versionId: fixture.versionId, channel: "x", contentType: "x_post", body: externalId ?? "meta", generationStatus: "done", editorialStatus: "approved", overrides: { cta: "x" } },
      });
      await prisma.publication.create({ data: { tenantId: fixture.tenantId, projectId: fixture.projectId, versionId: fixture.versionId, channel: "x", status: "published", socialContentId: post.id, siteId: fixture.siteId, scheduledFor: at, externalId, metadata } });
      return post.id;
    };
    const dry = await make("dryrun-abc");
    const flagged = await make("real-1", { simulated: true });
    const real = await make("real-2");
    const plan = await ensureSocialPlan(fixture.tenantId, fixture.siteId, at);
    const item = await prisma.editorialPlanItem.create({
      data: { tenantId: fixture.tenantId, planId: plan.id, siteId: fixture.siteId, channel: "x", scheduledFor: at, title: "Hueco", topic: "Hueco", contentType: "x_post", status: "approved", metadata: { social: { dimensions: { topic: "Hueco" }, evidence: [], reasons: [], overrides: { instructions: "Más breve", promptVersionId: null } } } },
    });
    const calendar = await listSocialCalendar(fixture.tenantId, fixture.siteId, range);
    const by = (id: string) => calendar.find((entry) => entry.id === id)!;
    assert.deepEqual([dry, flagged, real].map((id) => by(id).simulated), [true, true, false]);
    assert.deepEqual(by(real).overrides, { cta: "x" });
    assert.equal(by(item.id).simulated, false);
    assert.deepEqual(by(item.id).overrides, { instructions: "Más breve", promptVersionId: null });
    await prisma.editorialPlanItem.deleteMany({ where: { tenantId: fixture.tenantId } });
    await prisma.editorialPlan.deleteMany({ where: { tenantId: fixture.tenantId } });
  });
});
