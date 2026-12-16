import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { getPrismaClient } from "../src/infrastructure/db/prisma";
import { sha256 } from "../src/shared/utils/hash";
import { MODE_FLAGS, type AutomationMode } from "../src/studio/automation-mode";
import { getPublicationReleaseReadiness } from "../src/studio/release-readiness";
import { registerStudioRoutes } from "../src/studio/routes";
import {
  acceptPolicyMigration, getPostBlockers, getSitePolicies, isEmergencyStopped, previewPolicyMigration, resolveChannelPolicy,
  setChannelModes, setEmergencyStop, type PolicyRow, type ResolveChannelPolicyInput,
} from "../src/studio/social-policy";
import { getSiteSocialSettings, putSiteSocialSettings } from "../src/studio/social-settings";

const prisma = getPrismaClient();
test.after(() => prisma.$disconnect());

// ---------------------------------------------------------------- pure resolver

const now = new Date("2026-12-16T12:00:00Z");
const row = (over: Partial<PolicyRow> = {}): PolicyRow => ({
  enabled: true, state: "active", mode: "assisted", autoGenerate: true, autoApprove: false, autoSchedule: false, autoPublish: false,
  timezone: "UTC", xPostsPerDay: 5, instagramPostsPerDay: 2, socialPostsPerHour: 6, maximumDailySocial: 12,
  emergencyStopAt: null, emergencyStopReason: null, ...over,
});
const input = (over: Partial<ResolveChannelPolicyInput> = {}): ResolveChannelPolicyInput => ({
  siteId: "site", channel: "x", sitePolicy: row(), workspacePolicy: null, channelModes: {}, reviewPending: false,
  account: { id: "a", displayName: "A", provider: "ayrshare", state: "connected", hasCredentials: true },
  capabilityAvailable: true, workerHealthy: true, counts: { channelToday: 0, allToday: 0, allLastHour: 0 },
  strategyMaxPerDay: null, recentAttempts: [], budgetAllowed: true, dryRun: false, now, ...over,
});
const codes = (over: Partial<ResolveChannelPolicyInput> = {}) => resolveChannelPolicy(input(over)).blockers.map((item) => item.code);
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);

test("a channel that inherits takes the site mode; a disabled or missing site policy counts as manual", () => {
  for (const mode of ["manual", "assisted", "autopilot"] as const) {
    const policy = resolveChannelPolicy(input({ sitePolicy: row({ mode, ...MODE_FLAGS[mode] }) }));
    assert.equal(policy.effectiveMode, mode);
    assert.equal(policy.source, "global");
    assert.equal(policy.configuredMode, "inherit");
    assert.equal(policy.autoApprove, mode === "autopilot");
    assert.equal(policy.automationEnabled, mode !== "manual");
  }
  assert.equal(resolveChannelPolicy(input({ sitePolicy: row({ mode: "autopilot", enabled: false }) })).effectiveMode, "manual");
  assert.equal(resolveChannelPolicy(input({ sitePolicy: null })).effectiveMode, "manual");
  assert.equal(resolveChannelPolicy(input({ sitePolicy: null, workspacePolicy: row({ mode: "autopilot" }) })).effectiveMode, "autopilot");
});

test("an explicit channel mode wins over the site mode in both directions", () => {
  const down = resolveChannelPolicy(input({ sitePolicy: row({ mode: "autopilot" }), channelModes: { x: "manual" } }));
  assert.equal(down.effectiveMode, "manual");
  assert.equal(down.source, "channel");
  assert.equal(down.globalMode, "autopilot");
  const up = resolveChannelPolicy(input({ sitePolicy: row({ mode: "manual", enabled: false }), channelModes: { x: "autopilot" } }));
  assert.equal(up.effectiveMode, "autopilot");
  assert.equal(up.automationEnabled, true);
  assert.equal(resolveChannelPolicy(input({ channelModes: { instagram: "manual" } })).effectiveMode, "assisted", "another channel's override does not apply");
});

test("a disabled channel is off for people too", () => {
  const policy = resolveChannelPolicy(input({ channelModes: { x: "disabled" } }));
  assert.ok(policy.blockers.some((item) => item.code === "channel_disabled" && item.severity === "all"));
  assert.equal(policy.generationAuthorized, false);
  assert.equal(policy.publicationAuthorized, false);
  assert.equal(policy.publicationBlocked, true);
});

test("account problems block people too; a channel that inherits without an account writes nothing", () => {
  assert.ok(codes({ account: null }).includes("account_missing"));
  assert.ok(codes({ account: { id: "a", displayName: "A", provider: "direct", state: "expired", hasCredentials: true } }).includes("account_expired"));
  assert.ok(codes({ account: { id: "a", displayName: "A", provider: "direct", state: "permissions_required", hasCredentials: true } }).includes("account_permissions"));
  assert.ok(codes({ account: { id: "a", displayName: "A", provider: "direct", state: "connected", hasCredentials: false } }).includes("credentials_missing"));
  const missing = resolveChannelPolicy(input({ account: null }));
  assert.equal(missing.generationAuthorized, false, "rule 4: inherited channel, no account");
  assert.equal(missing.publicationBlocked, true);
  assert.equal(resolveChannelPolicy(input({ account: null, channelModes: { x: "assisted" } })).generationAuthorized, true, "set by hand to assisted it still writes drafts");
  const expired = resolveChannelPolicy(input({ account: { id: "a", displayName: "A", provider: "direct", state: "expired", hasCredentials: true } }));
  assert.equal(expired.accountConnected, true);
  assert.equal(expired.accountOperational, false);
});

test("worker down blocks automation, not a person's release", () => {
  const policy = resolveChannelPolicy(input({ workerHealthy: false }));
  const item = policy.blockers.find((entry) => entry.code === "worker_unhealthy");
  assert.equal(item?.severity, "automation");
  assert.equal(policy.publicationAuthorized, false);
  assert.equal(policy.publicationBlocked, false);
});

test("pause on the site row and on the workspace row both stop automation, neither stops a person", () => {
  for (const over of [{ sitePolicy: row({ state: "paused" }) }, { workspacePolicy: row({ state: "paused" }) }]) {
    const policy = resolveChannelPolicy(input(over));
    assert.ok(policy.blockers.some((item) => item.code === "global_paused" && item.severity === "automation"));
    assert.equal(policy.generationAuthorized, false);
    assert.equal(policy.publicationAuthorized, false);
    assert.equal(policy.publicationBlocked, false);
  }
  // "degraded" is the website's circuit: it must not stop social.
  assert.ok(!codes({ sitePolicy: row({ state: "degraded" as never }) }).includes("global_paused"));
});

test("the emergency stop on either row blocks everything", () => {
  for (const over of [{ sitePolicy: row({ emergencyStopAt: now }) }, { workspacePolicy: row({ emergencyStopAt: now }) }]) {
    const policy = resolveChannelPolicy(input({ channelModes: { x: "autopilot" }, ...over }));
    assert.ok(policy.blockers.some((item) => item.code === "emergency_stop" && item.severity === "all"));
    assert.equal(policy.publicationBlocked, true);
    assert.equal(policy.generationAuthorized, false);
  }
});

test("a site with its migration pending plans and writes nothing, but still publishes what a person approved", () => {
  const policy = resolveChannelPolicy(input({ reviewPending: true }));
  assert.ok(policy.blockers.some((item) => item.code === "policy_review_pending"));
  assert.equal(policy.generationAuthorized, false);
  assert.equal(policy.publicationAuthorized, true);
  assert.ok(!codes({ reviewPending: true, channelModes: { x: "manual" } }).includes("policy_review_pending"), "manual has nothing automatic to hold back");
});

test("daily quota is the smallest of the policy, the cadence and the all-channels cap; hourly counts every channel", () => {
  assert.ok(!codes({ counts: { channelToday: 4, allToday: 4, allLastHour: 0 } }).includes("daily_quota_reached"));
  assert.ok(codes({ counts: { channelToday: 5, allToday: 5, allLastHour: 0 } }).includes("daily_quota_reached"), "xPostsPerDay 5");
  assert.ok(codes({ strategyMaxPerDay: 2, counts: { channelToday: 2, allToday: 2, allLastHour: 0 } }).includes("daily_quota_reached"), "cadence maxPerDay 2 is smaller");
  assert.ok(!codes({ strategyMaxPerDay: 9, counts: { channelToday: 4, allToday: 4, allLastHour: 0 } }).includes("daily_quota_reached"));
  assert.ok(codes({ counts: { channelToday: 1, allToday: 12, allLastHour: 0 } }).includes("daily_quota_reached"), "maximumDailySocial");
  assert.ok(codes({ channel: "instagram", counts: { channelToday: 2, allToday: 2, allLastHour: 0 } }).includes("daily_quota_reached"), "instagramPostsPerDay 2");
  assert.ok(!codes({ channel: "facebook", counts: { channelToday: 9, allToday: 9, allLastHour: 0 } }).includes("daily_quota_reached"), "facebook has no channel quota of its own");
  assert.ok(codes({ counts: { channelToday: 0, allToday: 0, allLastHour: 6 } }).includes("hourly_quota_reached"));
  assert.equal(resolveChannelPolicy(input({ counts: { channelToday: 5, allToday: 5, allLastHour: 0 } })).blockers.find((item) => item.code === "daily_quota_reached")?.severity, "automation");
});

test("social circuit: three finished failures in a row, the last under an hour ago; the website circuit does not count", () => {
  const failed = (m: number) => ({ status: "failed" as const, finishedAt: minutesAgo(m) });
  assert.ok(codes({ recentAttempts: [failed(5), failed(30), failed(90)] }).includes("circuit_open"));
  assert.ok(!codes({ recentAttempts: [failed(61), failed(70), failed(90)] }).includes("circuit_open"), "latest failure is older than 60 minutes");
  assert.ok(!codes({ recentAttempts: [failed(5), failed(30)] }).includes("circuit_open"), "only two finished attempts");
  assert.ok(!codes({ recentAttempts: [failed(5), { status: "succeeded", finishedAt: minutesAgo(20) }, failed(90)] }).includes("circuit_open"), "a success in between");
  const websiteOpen = { ...row(), circuitOpen: true, state: "degraded" } as unknown as PolicyRow;
  assert.ok(!codes({ sitePolicy: websiteOpen }).includes("circuit_open"));
  assert.ok(!codes({ sitePolicy: websiteOpen }).includes("global_paused"));
});

// ---------------------------------------------------------------- database

type Fixture = Awaited<ReturnType<typeof createFixture>>;

async function createFixture(opts: { mode?: AutomationMode | null; approval?: "user" | "auto" | null; channelModes?: Record<string, string>; accountStatus?: string } = {}) {
  const seed = `pol-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const tenant = await prisma.tenant.create({ data: { name: seed, apiKeyHash: sha256(`${seed}-k`), status: "active" } });
  const tenantId = tenant.id;
  const site = await prisma.site.create({ data: { tenantId, key: seed, name: "Sitio", type: "generic_rest", locale: "es-ES" } });
  const project = await prisma.contentProject.create({ data: { tenantId, siteId: site.id, title: "Artículo", brief: "Artículo" } });
  const version = await prisma.contentVersion.create({ data: { tenantId, projectId: project.id, versionNumber: 1, title: "Artículo", status: "approved" } });
  const mode = opts.mode === undefined ? "assisted" : opts.mode;
  if (mode) await prisma.automationPolicy.create({ data: { tenantId, siteId: site.id, mode, state: "active", ...MODE_FLAGS[mode] } });
  if (opts.channelModes) await prisma.siteSocialSettings.create({ data: { tenantId, siteId: site.id, channelModes: opts.channelModes } });
  const account = await prisma.publishingAccount.create({
    data: { tenantId, siteId: site.id, platform: "instagram", displayName: "Cuenta", provider: "ayrshare", providerProfileId: "profile", connectionStatus: opts.accountStatus ?? "connected", status: "active" },
  });
  const social = await prisma.socialContent.create({
    data: {
      tenantId, projectId: project.id, versionId: version.id, channel: "instagram", contentType: "instagram_caption", body: "Hola",
      generationStatus: "done", editorialStatus: "approved", approvalSource: opts.approval === undefined ? "user" : opts.approval,
    },
  });
  const publication = await prisma.publication.create({
    data: { id: social.id, tenantId, projectId: project.id, versionId: version.id, channel: "instagram", accountId: account.id, siteId: site.id, socialContentId: social.id, status: "scheduled", scheduledFor: new Date() },
  });
  return { tenantId, siteId: site.id, accountId: account.id, socialId: social.id, publicationId: publication.id, projectId: project.id, versionId: version.id };
}

async function remove({ tenantId }: Fixture) {
  await prisma.publicationAttempt.deleteMany({ where: { tenantId } });
  await prisma.publication.deleteMany({ where: { tenantId } });
  await prisma.socialDecision.deleteMany({ where: { tenantId } });
  await prisma.notification.deleteMany({ where: { tenantId } });
  await prisma.operation.deleteMany({ where: { tenantId } });
  await prisma.socialContent.deleteMany({ where: { tenantId } });
  await prisma.contentVersion.deleteMany({ where: { tenantId } });
  await prisma.contentProject.deleteMany({ where: { tenantId } });
  await prisma.site.deleteMany({ where: { tenantId } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
}

test("with no account, a post is only capability_unsupported when no provider could publish its format", async () => {
  const fixture = await createFixture({ mode: "assisted" });
  try {
    await prisma.publication.update({ where: { id: fixture.publicationId }, data: { accountId: null } });
    await prisma.publishingAccount.delete({ where: { id: fixture.accountId } });
    const missing = (await getPostBlockers(fixture.publicationId)).map((item) => item.code);
    assert.ok(missing.includes("account_missing"));
    assert.ok(!missing.includes("capability_unsupported"), "an Instagram caption can be published by some provider");
    await prisma.socialContent.update({ where: { id: fixture.socialId }, data: { contentType: "x_thread" } });
    assert.ok((await getPostBlockers(fixture.publicationId)).some((item) => item.code === "capability_unsupported"), "no provider sends an X thread to Instagram");
  } finally {
    await remove(fixture);
  }
});

test("a mode change while the post waits changes what the gate says", async () => {
  const fixture = await createFixture({ mode: "assisted" });
  try {
    assert.deepEqual(await getPostBlockers(fixture.publicationId), [], "assisted + approved by a person: it goes out");
    await prisma.siteSocialSettings.create({ data: { tenantId: fixture.tenantId, siteId: fixture.siteId, channelModes: { instagram: "manual" } } });
    assert.deepEqual((await getPostBlockers(fixture.publicationId)).map((item) => item.code), ["channel_manual"]);
    assert.deepEqual(await getPostBlockers(fixture.publicationId, now, { manual: true }), [], "a person can still send it");
    await setChannelModes(fixture.tenantId, fixture.siteId, { instagram: "inherit" }, null);
    assert.deepEqual(await getPostBlockers(fixture.publicationId), []);
  } finally {
    await remove(fixture);
  }
});

test("a post whose text is being written or rewritten does not go out, even by a person's hand, and clears by itself", async () => {
  const fixture = await createFixture({ mode: "autopilot" });
  try {
    assert.deepEqual(await getPostBlockers(fixture.publicationId), [], "written by hand: done, so nothing blocks it");
    for (const generationStatus of ["queued", "processing"] as const) {
      await prisma.socialContent.update({ where: { id: fixture.socialId }, data: { generationStatus } });
      assert.deepEqual((await getPostBlockers(fixture.publicationId)).map((item) => item.code), ["content_generating"]);
      assert.deepEqual((await getPostBlockers(fixture.publicationId, now, { manual: true })).map((item) => item.code), ["content_generating"]);
    }
    await prisma.socialContent.update({ where: { id: fixture.socialId }, data: { generationStatus: "done" } });
    assert.deepEqual(await getPostBlockers(fixture.publicationId), []);
  } finally {
    await remove(fixture);
  }
});

test("an approval made by the engine only counts while the channel is on autopilot", async () => {
  const fixture = await createFixture({ mode: "assisted", approval: "auto" });
  try {
    assert.deepEqual((await getPostBlockers(fixture.publicationId)).map((item) => item.code), ["awaiting_approval"]);
    await setChannelModes(fixture.tenantId, fixture.siteId, { instagram: "autopilot" }, null);
    assert.deepEqual(await getPostBlockers(fixture.publicationId), []);
    await prisma.socialContent.update({ where: { id: fixture.socialId }, data: { editorialStatus: "draft" } });
    assert.deepEqual((await getPostBlockers(fixture.publicationId)).map((item) => item.code), ["awaiting_approval"]);
  } finally {
    await remove(fixture);
  }
});

test("a pause on the site row or the workspace row stops an automatic release but not a person's", async () => {
  const fixture = await createFixture({ mode: "autopilot" });
  try {
    await prisma.automationPolicy.updateMany({ where: { tenantId: fixture.tenantId, siteId: fixture.siteId }, data: { state: "paused" } });
    assert.deepEqual((await getPostBlockers(fixture.publicationId)).map((item) => item.code), ["global_paused"]);
    assert.deepEqual((await getPublicationReleaseReadiness(fixture.publicationId, { manual: true })).blockers, []);
    await prisma.automationPolicy.updateMany({ where: { tenantId: fixture.tenantId, siteId: fixture.siteId }, data: { state: "active" } });
    assert.deepEqual(await getPostBlockers(fixture.publicationId), []);
    await prisma.automationPolicy.create({ data: { tenantId: fixture.tenantId, siteId: null, enabled: false, mode: "manual", state: "paused" } });
    assert.deepEqual((await getPostBlockers(fixture.publicationId)).map((item) => item.code), ["global_paused"]);
  } finally {
    await remove(fixture);
  }
});

test("the emergency stop blocks publish-now, social and website, and lifting it restores the previous mode", async () => {
  const fixture = await createFixture({ mode: "autopilot" });
  try {
    assert.equal(await isEmergencyStopped(fixture.tenantId, fixture.siteId), false);
    assert.deepEqual((await getPublicationReleaseReadiness(fixture.publicationId, { manual: true })).blockers, []);
    await setEmergencyStop(fixture.tenantId, fixture.siteId, { active: true, reason: "prueba" }, null);
    assert.equal(await isEmergencyStopped(fixture.tenantId, fixture.siteId), true);
    assert.equal(await isEmergencyStopped(fixture.tenantId, null), false, "a site stop is not a workspace stop");
    assert.ok((await getPublicationReleaseReadiness(fixture.publicationId, { manual: true })).blockers.includes("emergency_stop"));
    assert.ok((await getPublicationReleaseReadiness(fixture.publicationId)).blockers.includes("emergency_stop"));
    const view = await getSitePolicies(fixture.tenantId, fixture.siteId);
    assert.deepEqual({ active: view.emergencyStop.active, scope: view.emergencyStop.scope, reason: view.emergencyStop.reason }, { active: true, scope: "site", reason: "prueba" });

    const website = await prisma.publication.create({
      data: { tenantId: fixture.tenantId, projectId: fixture.projectId, versionId: fixture.versionId, channel: "website", siteId: fixture.siteId, status: "scheduled", manualOverride: true },
    });
    assert.ok((await getPublicationReleaseReadiness(website.id, { manual: true })).blockers.includes("emergency_stop"), "website too");

    await setEmergencyStop(fixture.tenantId, fixture.siteId, { active: false }, null);
    assert.equal(await isEmergencyStopped(fixture.tenantId, fixture.siteId), false);
    assert.deepEqual(await getPostBlockers(fixture.publicationId), []);

    await setEmergencyStop(fixture.tenantId, null, { active: true }, null);
    assert.equal(await isEmergencyStopped(fixture.tenantId, fixture.siteId), true, "the workspace row covers the site");
    assert.equal((await getSitePolicies(fixture.tenantId, fixture.siteId)).emergencyStop.scope, "workspace");
    const audits = await prisma.auditLog.findMany({ where: { tenantId: fixture.tenantId, action: { startsWith: "automation.emergency_stop" } } });
    assert.equal(audits.length, 3);
  } finally {
    await remove(fixture);
  }
});

test("quota counts only real published posts of today in the policy timezone", async () => {
  const fixture = await createFixture({ mode: "autopilot" });
  try {
    await prisma.automationPolicy.updateMany({ where: { tenantId: fixture.tenantId, siteId: fixture.siteId }, data: { instagramPostsPerDay: 2, timezone: "UTC" } });
    const base = { tenantId: fixture.tenantId, projectId: fixture.projectId, versionId: fixture.versionId, channel: "instagram" as const, siteId: fixture.siteId, status: "published" as const };
    const at = new Date();
    await prisma.publication.create({ data: { ...base, publishedAt: at, externalId: "dryrun-instagram-abc" } });
    await prisma.publication.create({ data: { ...base, publishedAt: new Date(at.getTime() - 3 * 86_400_000), externalId: "real-old" } });
    await prisma.publication.create({ data: { ...base, publishedAt: at, externalId: "real-1" } });
    assert.deepEqual(await getPostBlockers(fixture.publicationId), [], "1 real post today of 2");
    await prisma.publication.create({ data: { ...base, publishedAt: at, externalId: null } });
    assert.deepEqual((await getPostBlockers(fixture.publicationId)).map((item) => item.code), ["daily_quota_reached"], "a post marked published by hand counts");
    assert.deepEqual(await getPostBlockers(fixture.publicationId, new Date(), { manual: true }), [], "quotas do not stop a person");
  } finally {
    await remove(fixture);
  }
});

test("migration: the preview proposes the old workflow's mode and accepting it clears the review flag", async () => {
  const fixture = await createFixture({ mode: "assisted" });
  try {
    await prisma.siteSocialSettings.create({ data: { tenantId: fixture.tenantId, siteId: fixture.siteId, workflow: "manual", policyReviewPending: true } });
    const preview = await previewPolicyMigration(fixture.tenantId, fixture.siteId);
    assert.equal(preview.pending, true);
    assert.deepEqual(preview.channels.map((item) => [item.channel, item.proposed]), [["x", "manual"], ["instagram", "manual"], ["facebook", "manual"]]);
    assert.equal((await getSitePolicies(fixture.tenantId, fixture.siteId)).reviewPending, true);
    await acceptPolicyMigration(fixture.tenantId, fixture.siteId, { x: "assisted" }, null);
    const after = await getSitePolicies(fixture.tenantId, fixture.siteId);
    assert.equal(after.reviewPending, false);
    assert.deepEqual(after.channels.map((item) => [item.channel, item.effectiveMode]), [["x", "assisted"], ["instagram", "manual"], ["facebook", "manual"]]);
    assert.equal((await previewPolicyMigration(fixture.tenantId, fixture.siteId)).pending, false);
    await assert.rejects(() => setChannelModes(fixture.tenantId, fixture.siteId, { x: "turbo" }, null), /invalid_modes/);
    await assert.rejects(() => setChannelModes(fixture.tenantId, fixture.siteId, { tiktok: "manual" }, null), /invalid_modes/);
    assert.ok(await prisma.auditLog.count({ where: { tenantId: fixture.tenantId, action: "social.policy_migration_accepted" } }) === 1);
  } finally {
    await remove(fixture);
  }
});

test("social-settings: workflow translates to modes without touching the legacy column; new sites inherit", async () => {
  const fixture = await createFixture({ mode: "assisted" });
  try {
    const fresh = await getSiteSocialSettings(fixture.tenantId, fixture.siteId);
    assert.deepEqual([fresh.workflow, fresh.channelModes, fresh.policyReviewPending], ["auto", {}, false]);

    const approve = await putSiteSocialSettings(fixture.tenantId, fixture.siteId, { workflow: "approve" });
    assert.deepEqual(approve.channelModes, { x: "assisted", instagram: "assisted", facebook: "assisted" });
    assert.equal(approve.workflow, "approve");
    assert.equal((await prisma.siteSocialSettings.findUniqueOrThrow({ where: { siteId: fixture.siteId } })).workflow, "approve", "the legacy column keeps its default, it is never written");

    const manual = await putSiteSocialSettings(fixture.tenantId, fixture.siteId, { workflow: "manual" });
    assert.deepEqual(manual.channelModes, { x: "manual", instagram: "manual", facebook: "manual" });
    assert.equal(manual.workflow, "manual");
    assert.equal((await prisma.siteSocialSettings.findUniqueOrThrow({ where: { siteId: fixture.siteId } })).workflow, "approve");

    const auto = await putSiteSocialSettings(fixture.tenantId, fixture.siteId, { workflow: "auto", postTime: "11:30" });
    assert.deepEqual(auto.channelModes, {});
    assert.equal(auto.workflow, "auto");
    assert.equal(auto.postTime, "11:30");

    await setChannelModes(fixture.tenantId, fixture.siteId, { x: "autopilot" }, null);
    assert.equal((await getSiteSocialSettings(fixture.tenantId, fixture.siteId)).workflow, "approve", "mixed modes read back as approve");
    await assert.rejects(() => putSiteSocialSettings(fixture.tenantId, fixture.siteId, { workflow: "bogus" }), /invalid_workflow/);
  } finally {
    await remove(fixture);
  }
});

// ---------------------------------------------------------------- routes and tenant isolation

function buildServer(tenantId: string) {
  const server = Fastify();
  server.decorateRequest("tenantId", "");
  server.addHook("preHandler", async (request) => {
    request.tenantId = tenantId;
  });
  registerStudioRoutes(server);
  return server;
}

test("every policy route works for the owner and answers 404 for another tenant", async () => {
  const owner = await createFixture({ mode: "autopilot" });
  const other = await createFixture({ mode: "assisted" });
  const mine = buildServer(owner.tenantId);
  const theirs = buildServer(other.tenantId);
  const call = (server: ReturnType<typeof buildServer>, method: "GET" | "PUT" | "POST", url: string, payload?: unknown) =>
    server.inject({ method, url, ...(payload ? { payload: payload as object } : {}) });
  try {
    const policy = await call(mine, "GET", `/v2/sites/${owner.siteId}/social/policy`);
    assert.equal(policy.statusCode, 200);
    const body = policy.json() as { siteMode: string; paused: boolean; reviewPending: boolean; channels: Array<{ channel: string }>; emergencyStop: { active: boolean } };
    assert.deepEqual([body.siteMode, body.paused, body.reviewPending, body.emergencyStop.active, body.channels.length], ["autopilot", false, false, false, 3]);

    const put = await call(mine, "PUT", `/v2/sites/${owner.siteId}/social/policy`, { modes: { x: "manual" } });
    assert.equal(put.statusCode, 200);
    assert.equal((put.json() as { channels: Array<{ channel: string; effectiveMode: string }> }).channels.find((item) => item.channel === "x")?.effectiveMode, "manual");
    assert.equal((await call(mine, "PUT", `/v2/sites/${owner.siteId}/social/policy`, { modes: { x: "turbo" } })).statusCode, 400);
    assert.equal((await call(mine, "GET", `/v2/sites/${owner.siteId}/social/policy/migration`)).statusCode, 200);
    assert.equal((await call(mine, "POST", `/v2/sites/${owner.siteId}/social/policy/migration`, { modes: {} })).statusCode, 200);
    assert.equal((await call(mine, "GET", `/v2/social/${owner.socialId}/blockers`)).statusCode, 200);
    const stop = await call(mine, "POST", "/v2/automation/emergency-stop", { active: true, siteId: owner.siteId, reason: "x" });
    assert.deepEqual([stop.statusCode, stop.json()], [200, { active: true }]);
    assert.equal((await call(mine, "POST", "/v2/automation/emergency-stop", { active: "yes" })).statusCode, 400);

    // The other tenant sees none of it.
    assert.equal((await call(theirs, "GET", `/v2/sites/${owner.siteId}/social/policy`)).statusCode, 404);
    assert.equal((await call(theirs, "PUT", `/v2/sites/${owner.siteId}/social/policy`, { modes: { x: "disabled" } })).statusCode, 404);
    assert.equal((await call(theirs, "GET", `/v2/sites/${owner.siteId}/social/policy/migration`)).statusCode, 404);
    assert.equal((await call(theirs, "POST", `/v2/sites/${owner.siteId}/social/policy/migration`, { modes: {} })).statusCode, 404);
    assert.equal((await call(theirs, "GET", `/v2/social/${owner.socialId}/blockers`)).statusCode, 404);
    assert.equal((await call(theirs, "POST", "/v2/automation/emergency-stop", { active: true, siteId: owner.siteId })).statusCode, 404);
    assert.equal((await call(theirs, "GET", `/v2/sites/${owner.siteId}/social-settings`)).statusCode, 404);
    assert.equal((await call(theirs, "PUT", `/v2/sites/${owner.siteId}/social-settings`, { workflow: "manual" })).statusCode, 404);
    assert.equal(await isEmergencyStopped(other.tenantId, other.siteId), false);
    assert.equal(await prisma.automationPolicy.count({ where: { tenantId: other.tenantId, emergencyStopAt: { not: null } } }), 0);
    assert.equal(await prisma.siteSocialSettings.count({ where: { tenantId: other.tenantId } }), 0, "nothing was written for the other tenant");
  } finally {
    await mine.close();
    await theirs.close();
    await remove(owner);
    await remove(other);
  }
});
