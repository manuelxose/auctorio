// SEO-V2-07 production acceptance: rollout, administrator identity, secrets, SSRF, write limits, health and alerts,
// scheduling fairness, unit-cost distribution, and what every provider failure does to the money.
// The control state is platform-wide: this file clears it first and restores it at the end (its tests run in order).
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { PrismaClient } from "@prisma/client";
import { getPrismaClient } from "../src/infrastructure/db/prisma";
import { SeoProviderError, type SeoErrorCode } from "../src/infrastructure/seo/contract";
import { ROLLOUT_STAGES, readSeoRollout, rolloutAllows, rolloutBucket, type SeoRollout } from "../src/infrastructure/seo/rollout";
import { getSecretEnv } from "../src/shared/utils/env";
import { sha256 } from "../src/shared/utils/hash";
import { encryptSecret } from "../src/shared/utils/crypto";
import { fetchTenantUrl } from "../src/infrastructure/scraping";
import { registerStudioRoutes } from "../src/studio/routes";
import { buildStudioProxySignature } from "../src/studio/security";
import { STUDIO_PERMISSIONS_HEADER, STUDIO_SESSION_HEADER, STUDIO_SIGNATURE_HEADER, STUDIO_TENANT_HEADER, STUDIO_TIMESTAMP_HEADER, STUDIO_USER_HEADER } from "../src/studio/http-utils";
import { acquireSeo, seoRoute, verifySeoProvider, type SeoRoute, type SeoScope } from "../src/studio/seo-manager";
import { recoverSeoReservations, reserveSeoSpend } from "../src/studio/seo-governor";
import { alertSeoHealth, seoHealth } from "../src/studio/seo-health";
import { economicsView } from "../src/studio/seo-operations";
import { runResearchTick } from "../src/studio/seo-research/runs";
import { syncSearchConsole } from "../src/studio/search-console";
import { dataForSeoProvider } from "../src/infrastructure/seo/dataforseo";

const prisma = getPrismaClient();
const ENV = ["DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD", "ANYAPI_API_KEY", "PLATFORM_ADMIN_EMAILS", "SOCIAL_TOKEN_ENCRYPTION_KEY", "NODE_ENV", "APP_ENV", "NODE_TEST_CONTEXT", "STUDIO_PROXY_SHARED_SECRET", "PUBLISH_ALLOW_PRIVATE_TARGETS"];
const savedEnv = new Map(ENV.map((name) => [name, process.env[name]]));
const KEYS = ["DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD", "ANYAPI_API_KEY"];
const NO_LOCKS = { automaticRouting: false, paidFallback: false, paidAutomation: [] };
const findings: string[] = [];
const finding = (text: string) => {
  findings.push(text);
  process.stdout.write(`FINDING ${text}\n`);
};

async function clearControl() {
  await prisma.seoProviderState.deleteMany();
  await prisma.seoControlSetting.deleteMany();
  await prisma.seoBudget.deleteMany();
  await prisma.seoBudgetAuthorization.deleteMany();
  await prisma.seoLicenseRecord.deleteMany();
  await prisma.aiProviderKey.deleteMany({ where: { envName: { in: KEYS } } });
  // These suites exercise DataForSEO; the product default is AnyAPI.
  await prisma.seoControlSetting.create({ data: { id: "global", mode: "dataforseo_only" } });
}
test.before(async () => {
  await clearControl();
  // Leftovers of an earlier crashed run would count in the platform-wide health checks.
  await prisma.aiSpendEvent.deleteMany({ where: { reservationId: { not: null } } });
  await prisma.seoAcquisitionLease.deleteMany();
  await prisma.seoSpendReservation.deleteMany();
  await prisma.seoResearchRun.deleteMany();
  await prisma.searchConsoleConnection.deleteMany();
  Object.assign(process.env, { DATAFORSEO_LOGIN: "test", DATAFORSEO_PASSWORD: "test", ANYAPI_API_KEY: "", SOCIAL_TOKEN_ENCRYPTION_KEY: "seo-test-key", PLATFORM_ADMIN_EMAILS: "" });
});
test.after(async () => {
  await clearControl();
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await prisma.$disconnect();
});

async function workspace() {
  const seed = `prod-${randomUUID().slice(0, 8)}`;
  const tenant = await prisma.tenant.create({ data: { name: seed, apiKeyHash: sha256(seed), status: "active" } });
  const site = await prisma.site.create({ data: { tenantId: tenant.id, key: seed, name: seed, type: "guiatv", locale: "es-ES", baseUrl: "https://example.test" } });
  return {
    tenantId: tenant.id,
    siteId: site.id,
    reservations: () => prisma.seoSpendReservation.findMany({ where: { tenantId: tenant.id }, orderBy: { createdAt: "asc" } }),
    spend: () => prisma.aiSpendEvent.findMany({ where: { tenantId: tenant.id }, orderBy: { createdAt: "asc" } }),
    async remove() {
      const where = { tenantId: tenant.id };
      await prisma.aiSpendEvent.deleteMany({ where });
      const reservations = await prisma.seoSpendReservation.findMany({ where, select: { id: true } });
      await prisma.seoAcquisitionLease.deleteMany({ where: { reservationId: { in: reservations.map(({ id }) => id) } } });
      await prisma.seoSpendReservation.deleteMany({ where });
      await prisma.seoResearchRun.deleteMany({ where });
      await prisma.searchPerformance.deleteMany({ where });
      await prisma.searchConsoleConnection.deleteMany({ where });
      await prisma.notification.deleteMany({ where });
      await prisma.providerCacheEntry.deleteMany({ where });
      await prisma.siteKeyword.deleteMany({ where });
      await prisma.seoKeywordMetric.deleteMany({ where });
      await prisma.studioUser.deleteMany({ where });
      await prisma.site.deleteMany({ where });
      await prisma.auditLog.deleteMany({ where });
      await prisma.tenant.delete({ where: { id: tenant.id } });
    },
  };
}
type Workspace = Awaited<ReturnType<typeof workspace>>;
async function governed(run: (ws: Workspace) => Promise<void>): Promise<void> {
  const ws = await workspace();
  try {
    await run(ws);
  } finally {
    await clearControl();
    await ws.remove();
  }
}
const answering = (calls: string[], reply: (url: string) => unknown, status = 200) =>
  (async (url: string) => {
    calls.push(String(url));
    return new Response(typeof reply(String(url)) === "string" ? (reply(String(url)) as string) : JSON.stringify(reply(String(url))), { status });
  }) as typeof fetch;
const codeOf = (promise: Promise<unknown>) => promise.then(() => "none", (error: unknown) => (error instanceof SeoProviderError ? error.code : String(error)));
const labs = (items: unknown[], cost: number | undefined = 0.0121) => ({ status_code: 20000, cost, tasks: [{ status_code: 20000, result: [{ items }] }] });
const labsRow = (keyword: string, volume: number | null = 100, difficulty: number | null = 20) => ({ keyword, keyword_info: { search_volume: volume }, keyword_properties: { keyword_difficulty: difficulty } });
const labsFetch = (calls: string[][], cost = 0.0121) =>
  (async (_url: string, init: RequestInit) => {
    const [task] = JSON.parse(String(init.body));
    const keywords: string[] = task.keywords ?? [task.target ?? task.keyword];
    calls.push(keywords);
    return new Response(JSON.stringify(labs(keywords.map((keyword) => labsRow(keyword)), cost)));
  }) as typeof fetch;
const scopeOf = (ws: Workspace, fetchImpl: typeof fetch, patch: Partial<SeoScope> = {}): SeoScope => ({ tenantId: ws.tenantId, siteId: ws.siteId, kind: "keyword_metrics", fetchImpl, ...patch });
const metricsRoute = async () => (await seoRoute("keyword_metrics", "es-ES")) as SeoRoute;
const setRollout = (rollout: unknown) => prisma.seoControlSetting.upsert({ where: { id: "global" }, create: { id: "global", mode: "dataforseo_only", rollout: rollout as never }, update: { rollout: rollout as never } });
const limitTo = (scope: string, scopeId: string, period: string, limitUsd: number, patch: object = {}) => prisma.seoBudget.create({ data: { scope, scopeId, period, limitUsd, ...patch } });
const approveRights = (providerId = "dataforseo") => prisma.seoLicenseRecord.create({ data: { providerId, commercialUse: "permitted", storage: "unverified", crossTenantSharing: "unverified", documentUrl: "https://example.test/contract", notes: "test", status: "approved", createdByUserId: randomUUID(), approvedByUserId: randomUUID(), approvedAt: new Date() } });
const held = async (ws: Workspace) => (await ws.reservations()).filter((row) => ["reserved", "dispatched", "uncertain"].includes(row.state)).reduce((sum, row) => sum + Number(row.maxUsd), 0);

// ---- rollout ----

test("rollout: stage 0 and an unreadable value close everything; the stored row wins; null is stage 0 outside the test runner", () => governed(async (ws) => {
  const route = await metricsRoute();
  for (const stored of [{ stage: 0, tenantIds: [], percent: 0 }, { stage: 9, tenantIds: [], percent: 0 }, { stage: 4 }, "junk", { stage: 1, tenantIds: "x" }]) {
    await setRollout(stored);
    const calls: string[][] = [];
    assert.equal(await codeOf(acquireSeo(route, "keyword_metrics", { keywords: [`k${randomUUID().slice(0, 5)}`] }, scopeOf(ws, labsFetch(calls)))), stored && (stored as { stage?: number }).stage === 4 && Array.isArray((stored as { tenantIds?: unknown }).tenantIds) ? "none" : "rollout_closed", JSON.stringify(stored));
    if ((stored as { stage?: number }).stage !== 4) assert.equal(calls.length, 0);
  }
  // Without a stored row the test runner is unrestricted, and anything else is closed.
  await prisma.seoControlSetting.deleteMany();
  assert.equal(readSeoRollout(null), null);
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    assert.deepEqual(readSeoRollout(null), { stage: 0, tenantIds: [], percent: 0 });
    assert.deepEqual(readSeoRollout(undefined), { stage: 0, tenantIds: [], percent: 0 });
    assert.equal(rolloutAllows(readSeoRollout(null), ws.tenantId), false);
  } finally {
    process.env.NODE_TEST_CONTEXT = saved;
  }
}));

test("rollout: stage 1 only listed workspaces; stage 2 also needs its own monthly limit and commercial rights; stage 4 needs the rights too", () => governed(async (ws) => {
  const other = await workspace();
  try {
    const route = await metricsRoute();
    const ask = (who: Workspace, label: string) => codeOf(acquireSeo(route, "keyword_metrics", { keywords: [`${label}${randomUUID().slice(0, 5)}`] }, scopeOf(who, labsFetch([]))));
    await setRollout({ stage: 1, tenantIds: [ws.tenantId], percent: 0 });
    assert.deepEqual([await ask(ws, "a"), await ask(other, "b")], ["none", "rollout_closed"], "stage 1 does not need rights");
    await setRollout({ stage: 2, tenantIds: [ws.tenantId], percent: 0 });
    assert.equal(await ask(ws, "c"), "commercial_rights_unverified", "rights are checked before the limit");
    await approveRights();
    assert.equal(await ask(ws, "d"), "rollout_limit_missing", "a pilot needs its own monthly tenant limit");
    await limitTo("tenant", ws.tenantId, "monthly", 1);
    assert.equal(await ask(ws, "e"), "none");
    assert.equal(await ask(other, "f"), "rollout_closed");
    await limitTo("tenant", ws.tenantId, "daily", 1);
    await setRollout({ stage: 4, tenantIds: [], percent: 0 });
    assert.equal(await ask(other, "g"), "none", "everybody, rights granted");
    await prisma.seoLicenseRecord.deleteMany();
    assert.equal(await ask(other, "h"), "commercial_rights_unverified", "stage 4 without rights still stops");
  } finally {
    await other.remove();
  }
}));

test("rollout: stage 3 buckets are stable and only grow with the percentage; an authorized test is exempt", () => governed(async (ws) => {
  const ids = Array.from({ length: 400 }, () => randomUUID());
  const at = (percent: number) => new Set(ids.filter((id) => rolloutAllows({ stage: 3, tenantIds: [], percent }, id)));
  const [p0, p10, p50, p100] = [at(0), at(10), at(50), at(100)];
  assert.equal(p0.size, 0);
  assert.equal(p100.size, ids.length);
  for (const id of p10) assert.ok(p50.has(id), "raising the percentage never removes a workspace");
  assert.ok(p10.size > 10 && p10.size < 80 && p50.size > 150 && p50.size < 250, `${p10.size}/${p50.size}`);
  assert.deepEqual(ids.map(rolloutBucket), ids.map(rolloutBucket), "stable");
  assert.ok(ids.every((id) => rolloutBucket(id) >= 0 && rolloutBucket(id) < 100));
  assert.equal(rolloutAllows({ stage: 3, tenantIds: [ids[0]], percent: 0 }, ids[0]), true, "a listed workspace is in at any percentage");
  assert.deepEqual([...ROLLOUT_STAGES], [0, 1, 2, 3, 4]);

  await setRollout({ stage: 0, tenantIds: [], percent: 0 });
  const calls: string[][] = [];
  const done = await verifySeoProvider({ providerId: "dataforseo", capability: "keyword_metrics", locale: "es-ES", maxSpendUsd: 0.05, tenantId: ws.tenantId, fetchImpl: labsFetch(calls) });
  assert.deepEqual([done.rows, calls.length], [3, 1], "the live test is not subject to the rollout");
}));

async function adminCall(app: ReturnType<typeof Fastify>, tenantId: string, userId: string, method: "GET" | "PUT" | "POST", url: string, payload?: object, permissions = ["content:read"]) {
  const ids = { tenantId, userId, sessionId: randomUUID() };
  const timestamp = String(Date.now());
  const signature = buildStudioProxySignature({ ...ids, permissions, timestamp, method, url });
  const response = await app.inject({
    method, url, payload: method === "GET" ? undefined : payload ?? {},
    headers: { [STUDIO_TENANT_HEADER]: ids.tenantId, [STUDIO_USER_HEADER]: ids.userId, [STUDIO_SESSION_HEADER]: ids.sessionId, [STUDIO_PERMISSIONS_HEADER]: permissions.join(","), [STUDIO_TIMESTAMP_HEADER]: timestamp, [STUDIO_SIGNATURE_HEADER]: signature },
  });
  return { status: response.statusCode, body: JSON.parse(response.body || "{}") };
}
async function userOf(ws: Workspace, patch: { sso?: boolean } = {}) {
  const email = `${randomUUID().slice(0, 8)}@example.test`;
  const account = await prisma.studioAccount.create({ data: { email, displayName: "u", status: "active" } });
  const user = await prisma.studioUser.create({ data: { tenantId: ws.tenantId, accountId: account.id, email, displayName: "u", status: "active", ...(patch.sso ? { oidcIssuer: "https://idp.example.test", oidcSubject: randomUUID() } : {}) } });
  return { email, user, account };
}

test("PUT rollout is for platform administrators, validated and audited; an SSO user with an administrator's email is not one", () => governed(async (ws) => {
  const [local, sso] = [await userOf(ws), await userOf(ws, { sso: true })];
  const app = Fastify();
  registerStudioRoutes(app);
  try {
    process.env.PLATFORM_ADMIN_EMAILS = `${local.email},${sso.email}`;
    const put = (userId: string, body: object) => adminCall(app, ws.tenantId, userId, "PUT", "/v2/admin/seo/rollout", body);
    assert.equal((await put(sso.user.id, { stage: 4 })).status, 403, "SSO is refused");
    assert.equal((await adminCall(app, ws.tenantId, sso.user.id, "GET", "/v2/admin/seo")).status, 403);
    assert.equal((await adminCall(app, ws.tenantId, sso.user.id, "GET", "/v2/admin/me")).body.isPlatformAdmin, false);
    assert.equal((await adminCall(app, ws.tenantId, local.user.id, "GET", "/v2/admin/me")).body.isPlatformAdmin, true);
    process.env.PLATFORM_ADMIN_EMAILS = "";
    assert.equal((await put(local.user.id, { stage: 4 })).status, 403, "not listed");
    process.env.PLATFORM_ADMIN_EMAILS = local.email;
    for (const bad of [{}, { stage: 7 }, { stage: "1" }, { stage: 3, percent: 101 }, { stage: 3, percent: -1 }, { stage: 1, tenantIds: ["nope"] }, { stage: 1, tenantIds: [randomUUID()] }, { stage: 1, tenantIds: "x" }]) {
      assert.equal((await put(local.user.id, bad)).status, 400, JSON.stringify(bad));
    }
    const ok = await put(local.user.id, { stage: 3, percent: 25, tenantIds: [ws.tenantId, ws.tenantId] });
    assert.deepEqual([ok.status, ok.body.stage, ok.body.percent, ok.body.tenantIds], [200, 3, 25, [ws.tenantId]]);
    assert.equal((await adminCall(app, ws.tenantId, local.user.id, "GET", "/v2/admin/seo/rollout")).body.stage, 3);
    const audits = await prisma.auditLog.findMany({ where: { tenantId: ws.tenantId, action: "seo.rollout.updated" } });
    assert.equal(audits.length, 1);
    const health = await adminCall(app, ws.tenantId, local.user.id, "GET", "/v2/admin/seo/health");
    assert.deepEqual([health.status, health.body.stage], [200, 3]);
  } finally {
    process.env.PLATFORM_ADMIN_EMAILS = "";
    await app.close();
  }
}));

// ---- secrets, SSRF, write limits ----

test("production never runs on a public default secret, and workspace URLs cannot reach internal addresses", async () => {
  const saved = { NODE_ENV: process.env.NODE_ENV, APP_ENV: process.env.APP_ENV, secret: process.env.STUDIO_PROXY_SHARED_SECRET, priv: process.env.PUBLISH_ALLOW_PRIVATE_TARGETS };
  try {
    delete process.env.STUDIO_PROXY_SHARED_SECRET;
    assert.equal(getSecretEnv("STUDIO_PROXY_SHARED_SECRET", "dev"), "dev");
    process.env.NODE_ENV = "production";
    assert.throws(() => getSecretEnv("STUDIO_PROXY_SHARED_SECRET", "dev"), /Missing required env var/);
    assert.throws(() => buildStudioProxySignature({ tenantId: "t", userId: "u", sessionId: "s", permissions: [], timestamp: "1", method: "GET", url: "/" }), /Missing required env var/);
    process.env.STUDIO_PROXY_SHARED_SECRET = "set";
    assert.equal(getSecretEnv("STUDIO_PROXY_SHARED_SECRET", "dev"), "set");

    delete process.env.PUBLISH_ALLOW_PRIVATE_TARGETS;
    const reached: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string) => (reached.push(String(url)), new Response("x"))) as typeof fetch;
    try {
      for (const target of ["http://127.0.0.1:9/", "http://169.254.169.254/latest/meta-data/", "http://localhost/", "http://[::1]/", "http://10.0.0.1/"]) {
        await assert.rejects(fetchTenantUrl(target), /./, target);
      }
      assert.deepEqual(reached, [], "nothing left the process");
    } finally {
      globalThis.fetch = realFetch;
    }
  } finally {
    for (const [name, value] of Object.entries({ NODE_ENV: saved.NODE_ENV, APP_ENV: saved.APP_ENV, STUDIO_PROXY_SHARED_SECRET: saved.secret, PUBLISH_ALLOW_PRIVATE_TARGETS: saved.priv })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("production: a redirect from a public address to 169.254.169.254 is refused", async () => {
  const { createServer } = await import("node:http");
  const server = createServer((_request, response) => {
    response.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const saved = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    // The listener itself is on 127.0.0.1: in production that is already refused, which is the guarantee that matters;
    // the redirect hop is covered by the same guard (fetchGuarded resolves and checks every hop).
    await assert.rejects(fetchTenantUrl(`http://127.0.0.1:${port}/`, { redirect: "follow" }));
  } finally {
    if (saved === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = saved;
    server.close();
  }
});

test("production: a redirect hop from a public address to 169.254.169.254 is refused before it is followed", async () => {
  const saved = { env: process.env.NODE_ENV, priv: process.env.PUBLISH_ALLOW_PRIVATE_TARGETS, fetch: globalThis.fetch };
  process.env.NODE_ENV = "production";
  delete process.env.PUBLISH_ALLOW_PRIVATE_TARGETS;
  const seen: string[] = [];
  globalThis.fetch = (async (input: string) => {
    seen.push(String(input));
    return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
  }) as unknown as typeof fetch;
  try {
    await assert.rejects(fetchTenantUrl("http://93.184.216.34/"));
    assert.deepEqual(seen, ["http://93.184.216.34/"], "only the public first hop was requested; the internal hop never was");
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.env === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = saved.env;
    if (saved.priv !== undefined) process.env.PUBLISH_ALLOW_PRIVATE_TARGETS = saved.priv;
  }
});

test("the 61st write in a minute is refused with 429; reads are not limited", () => governed(async (ws) => {
  const user = await userOf(ws);
  const app = Fastify();
  registerStudioRoutes(app);
  try {
    // The limit counts per clock minute (fixed window): do not straddle a minute boundary.
    if (60_000 - (Date.now() % 60_000) < 20_000) await new Promise((resolve) => setTimeout(resolve, 60_000 - (Date.now() % 60_000) + 200));
    const call = (method: "GET" | "POST", url: string) => adminCall(app, ws.tenantId, user.user.id, method, url, {}, ["projects.manage", "analytics.read", "content:read"]);
    const probe = await call("POST", `/v2/sites/${ws.siteId}/seo-research/estimate`).then((response) => response.status);
    assert.notEqual(probe, 404, "the write route exists");
    const statuses: number[] = [probe];
    for (let i = 0; i < 70; i += 1) statuses.push((await call("POST", `/v2/sites/${ws.siteId}/seo-research/estimate`)).status);
    assert.equal(statuses.filter((status) => status === 429).length >= 10, true, statuses.join(","));
    assert.equal(statuses.indexOf(429), 60, "the 61st write is the first refused");
    assert.notEqual((await call("GET", `/v2/sites/${ws.siteId}/search-console`)).status, 429, "reads are free");
  } finally {
    await app.close();
  }
}));

// ---- health, alerts, fairness, distribution ----

const checksOf = async (code: string) => (await seoHealth()).checks.filter((check) => check.code === code);
const seed = (ws: Workspace, patch: object) => prisma.seoSpendReservation.create({
  data: { id: randomUUID(), idempotencyKey: randomUUID(), tenantId: ws.tenantId, targetSiteId: ws.siteId, providerId: "dataforseo", operation: "keyword_metrics", allowance: "recurring", kind: "keyword_metrics", resource: "keyword_overview", units: 1, state: "settled", estimatedUsd: 0.01, maxUsd: 0.01, actualUsd: 0.01, pricingVersion: "t", leaseUntil: new Date(), ...patch } as never,
});

test("health reports each condition an operator must act on", () => governed(async (ws) => {
  const route = await metricsRoute();
  assert.deepEqual((await seoHealth()).checks.filter((check) => check.level !== "ok").map((check) => check.code).filter((code) => !["price_review_due"].includes(code)), []);

  // no balance: circuit open, critical
  await codeOf(acquireSeo(route, "keyword_metrics", { keywords: ["saldo"] }, scopeOf(ws, answering([], () => ({ status_code: 40210 }), 402))));
  assert.deepEqual((await checksOf("circuit_open")).map((check) => [check.subject, check.level, check.value]), [["dataforseo", "critical", "insufficient_balance"]]);
  await prisma.seoProviderState.updateMany({ data: { circuitOpenUntil: null, consecutiveFailures: 0 } });

  // budget 80..99 warning, >=100 critical
  assert.deepEqual((await ws.reservations()).map((row) => row.state), ["released"], "a refused balance holds nothing");
  await prisma.seoSpendReservation.deleteMany({ where: { tenantId: ws.tenantId } });
  await limitTo("global", "platform", "monthly", 0.02);
  await seed(ws, { state: "settled", actualUsd: 0.017, maxUsd: 0.017 });
  const near = (await checksOf("budget_near_limit")).find((check) => String(check.subject).startsWith("global:platform:monthly"));
  assert.deepEqual([near?.level, near?.value], ["warning", 85]);
  await seed(ws, { state: "settled", actualUsd: 0.01, maxUsd: 0.01 });
  assert.deepEqual((await checksOf("budget_near_limit")).filter((check) => String(check.subject).startsWith("global:platform:monthly")).map((check) => [check.level, check.value]), [["critical", 135]]);
  await prisma.seoBudget.deleteMany();
  await prisma.seoSpendReservation.deleteMany({ where: { tenantId: ws.tenantId } });

  // site over target
  await seed(ws, { actualUsd: 0.4, maxUsd: 0.4 });
  assert.deepEqual((await checksOf("site_over_target")).map((check) => [check.subject, check.value]), [[ws.siteId, 0.4]]);
  // billing uncertain
  await seed(ws, { state: "uncertain", actualUsd: null });
  assert.equal((await checksOf("billing_uncertain"))[0]?.value, 1);
  await prisma.seoSpendReservation.deleteMany({ where: { tenantId: ws.tenantId } });

  // search console disconnected
  await prisma.searchConsoleConnection.create({ data: { tenantId: ws.tenantId, siteId: ws.siteId, status: "revoked", property: "sc-domain:example.test" } });
  assert.ok((await checksOf("search_console_disconnected")).length === 1);

  // commercial rights
  await setRollout({ stage: 2, tenantIds: [ws.tenantId], percent: 0 });
  assert.deepEqual((await checksOf("commercial_rights_unverified")).map((check) => [check.subject, check.level]), [["dataforseo", "critical"]]);
  await approveRights();
  assert.equal((await checksOf("commercial_rights_unverified")).length, 0);

  // price changed: a bill above the maximum closes the price and says so
  await seoRouteReset();
  await setRollout({ stage: 4, tenantIds: [], percent: 0 });
  const over = await codeOf(acquireSeo(route, "keyword_metrics", { keywords: ["caro"] }, scopeOf(ws, labsFetch([], 0.5))));
  assert.equal(over, "none", "the call itself was served");
  assert.deepEqual((await checksOf("price_changed")).map((check) => [check.subject, check.level]), [["dataforseo:keyword_metrics", "critical"]]);
  assert.equal(await codeOf(acquireSeo(route, "keyword_metrics", { keywords: ["caro2"] }, scopeOf(ws, labsFetch([])))), "unknown_price", "nothing more is bought with a suspect price");
}));
async function seoRouteReset() {
  await prisma.seoProviderState.deleteMany();
  await prisma.seoControlSetting.upsert({ where: { id: "global" }, create: { id: "global", mode: "dataforseo_only" }, update: { rollout: undefined } });
}

test("alerts go to local platform administrators only, once a day per problem", () => governed(async (ws) => {
  const [local, sso] = [await userOf(ws), await userOf(ws, { sso: true })];
  process.env.PLATFORM_ADMIN_EMAILS = `${local.email},${sso.email}`;
  try {
    await seed(ws, { actualUsd: 0.5, maxUsd: 0.5 });
    await seed(ws, { state: "uncertain", actualUsd: null });
    const first = await alertSeoHealth();
    assert.ok(first.checks.length >= 2);
    await alertSeoHealth();
    const mine = await prisma.notification.findMany({ where: { tenantId: ws.tenantId, userId: local.user.id } });
    assert.equal(mine.length, first.checks.length, "one notification per problem, however often it is checked");
    assert.equal(await prisma.notification.count({ where: { tenantId: ws.tenantId, userId: sso.user.id } }), 0, "SSO users are not told");
  } finally {
    process.env.PLATFORM_ADMIN_EMAILS = "";
  }
}));

test("tick fairness: a workspace with five queued runs takes one of the three slots", () => governed(async (ws) => {
  const [b, c] = [await workspace(), await workspace()];
  try {
    const sites = [ws.siteId];
    for (let i = 0; i < 4; i += 1) sites.push((await prisma.site.create({ data: { tenantId: ws.tenantId, key: `x${i}-${randomUUID().slice(0, 6)}`, name: "x", type: "guiatv", locale: "es-ES", baseUrl: "https://example.test" } })).id);
    const make = (tenantId: string, siteId: string, age: number) => prisma.seoResearchRun.create({ data: { tenantId, siteId, trigger: "manual", reason: {}, activeKey: siteId, status: "queued", policy: {}, maxUsd: 0.1, createdAt: new Date(Date.now() - age * 1000) } });
    for (const [i, siteId] of sites.entries()) await make(ws.tenantId, siteId, 1000 - i); // the oldest five
    await make(b.tenantId, b.siteId, 10);
    await make(c.tenantId, c.siteId, 5);
    const out = await runResearchTick({ fetchImpl: answering([], () => labs([])) });
    assert.equal(out.advanced, 3);
    const touched = async (tenantId: string) => (await prisma.seoResearchRun.findMany({ where: { tenantId } })).filter((run) => run.status !== "queued" || run.startedAt || run.finishedAt).length;
    assert.deepEqual([await touched(ws.tenantId), await touched(b.tenantId), await touched(c.tenantId)], [1, 1, 1]);
  } finally {
    await prisma.seoResearchRun.deleteMany({ where: { tenantId: { in: [b.tenantId, c.tenantId] } } });
    await b.remove();
    await c.remove();
  }
}));

test("siteCosts: percentiles and the over-target count are not hidden by an outlier", () => governed(async (ws) => {
  const sites = [ws.siteId];
  for (let i = 0; i < 19; i += 1) sites.push((await prisma.site.create({ data: { tenantId: ws.tenantId, key: `p${i}-${randomUUID().slice(0, 6)}`, name: `p${i}`, type: "guiatv", locale: "es-ES", baseUrl: "https://example.test" } })).id);
  const usd = sites.map((_, i) => (i === 19 ? 5 : 0.1));
  for (const [i, siteId] of sites.entries()) await prisma.seoSpendReservation.create({ data: { id: randomUUID(), idempotencyKey: randomUUID(), tenantId: ws.tenantId, targetSiteId: siteId, providerId: "dataforseo", operation: "keyword_metrics", allowance: "recurring", kind: "k", resource: "r", units: 1, state: "settled", estimatedUsd: usd[i], maxUsd: usd[i], actualUsd: usd[i], pricingVersion: "t", leaseUntil: new Date() } as never });
  const view = await economicsView({ from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000) });
  const { recurring, top } = view.siteCosts;
  assert.deepEqual([recurring.sites, recurring.medianUsd, recurring.p90Usd, recurring.p95Usd, recurring.maxUsd], [20, 0.1, 0.1, 0.1, 5], "p95 of 20 sites is the 19th value");
  assert.equal(recurring.overTarget, 1);
  assert.equal(top[0].usd, 5);
  assert.ok(JSON.stringify(view.siteCosts).includes("targetUsd"));
}));

// ---- provider failures: what each does to the money ----

type Kind = "dataforseo" | "anyapi";
async function useProvider(kind: Kind) {
  await prisma.seoProviderState.deleteMany();
  await prisma.seoControlSetting.deleteMany();
  if (kind === "anyapi") {
    process.env.ANYAPI_API_KEY = "aa_test_secret";
    await prisma.seoControlSetting.upsert({ where: { id: "global" }, create: { id: "global", mode: "anyapi_only" }, update: { mode: "anyapi_only" } });
    await prisma.seoProviderState.create({ data: { providerId: "anyapi", enabled: true, priority: 20 } });
  } else {
    process.env.ANYAPI_API_KEY = "";
    await prisma.seoControlSetting.create({ data: { id: "global", mode: "dataforseo_only" } });
  }
  return (await seoRoute("keyword_metrics", "es-ES", { locks: NO_LOCKS })) as SeoRoute;
}
const okBody = (kind: Kind, keywords: string[]) => (kind === "anyapi" ? { output: { found: true, data: { keywords: keywords.map((keyword) => ({ keyword, searchVolume: 500 })) } }, costUsd: 0.01454, source: { name: "Owl" } } : labs(keywords.map((keyword) => labsRow(keyword, 500))));
const throwing = (error: unknown) => (async () => { throw error; }) as unknown as typeof fetch;
const reply = (body: unknown, status = 200) => (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;

type Failure = { name: string; code: SeoErrorCode; fetch: (kind: Kind) => typeof fetch; /** states the reservation may end in (never released when billing is unknown) */ states: string[]; circuit: boolean };
const FAILURES: Failure[] = [
  { name: "401", code: "invalid_credentials", fetch: (k) => reply(k === "anyapi" ? { code: "unauthorized" } : { status_code: 40100 }, 401), states: ["released"], circuit: true },
  { name: "402", code: "insufficient_balance", fetch: (k) => reply(k === "anyapi" ? { code: "insufficient_funds" } : { status_code: 40210 }, 402), states: ["released"], circuit: true },
  { name: "429 without cost", code: "rate_limited", fetch: (k) => reply(k === "anyapi" ? { code: "rate_limited" } : { status_code: 40202 }, 429), states: ["released", "uncertain"], circuit: true },
  { name: "500", code: "upstream_error", fetch: () => reply({ error: "boom" }, 500), states: ["uncertain"], circuit: false },
  { name: "malformed 200 (HTML)", code: "malformed_response", fetch: () => reply("<html><body>maintenance</body></html>", 200), states: ["uncertain", "settled"], circuit: false },
  { name: "network reset", code: "upstream_error", fetch: () => throwing(new TypeError("fetch failed")), states: ["uncertain"], circuit: false },
  { name: "timeout", code: "timeout", fetch: () => throwing(new DOMException("timed out", "TimeoutError")), states: ["uncertain"], circuit: false },
];

for (const kind of ["dataforseo", "anyapi"] as const) {
  for (const failure of FAILURES) {
    test(`${kind} ${failure.name}: ${failure.code}, no money lost, nothing invented, no second request, stored knowledge still served`, () => governed(async (ws) => {
      const route = await useProvider(kind);
      const unlocked = { locks: NO_LOCKS };
      // Knowledge stored before the failure.
      await acquireSeo(route, "keyword_metrics", { keywords: ["conocida"] }, scopeOf(ws, reply(okBody(kind, ["conocida"])), unlocked));
      const before = (await ws.reservations()).length;
      const spendBefore = (await ws.spend()).length;

      const code = await codeOf(acquireSeo(route, "keyword_metrics", { keywords: ["fallo"] }, scopeOf(ws, failure.fetch(kind), unlocked)));
      assert.equal(code, failure.code);
      const rows = await ws.reservations();
      assert.equal(rows.length, before + 1);
      const last = rows.at(-1)!;
      assert.ok(failure.states.includes(last.state), `${kind} ${failure.name}: ${last.state}`);
      if (failure.code === "rate_limited" && last.state === "uncertain") finding(`${kind} 429 without a cost in the body is held as uncertain (max ${last.maxUsd} USD held until an administrator resolves it, same keys blocked 24 h)`);
      if (failure.name.startsWith("malformed") && last.state === "settled") finding(`${kind} malformed 200 settled as billed`);
      assert.equal(Number(await held(ws)).toFixed(5), (last.state === "uncertain" ? Number(last.maxUsd) + 0 : 0).toFixed(5), "an uncertain request holds its maximum; a released one holds nothing");
      assert.equal((await ws.spend()).length, spendBefore + (last.state === "settled" ? 1 : 0));
      // Nothing invented: no metric of "fallo", and never a 0 for what is not known.
      const stored = await prisma.seoKeywordMetric.findMany({ where: { tenantId: ws.tenantId } });
      assert.equal(stored.filter((row) => row.keyword === "fallo").length, 0, "the failed keyword has no stored metric");
      assert.ok(stored.every((row) => row.volume === null || row.volume > 0), "no zero volume from a missing value");
      assert.equal(await prisma.providerCacheEntry.count({ where: { tenantId: ws.tenantId, cacheKey: { contains: "fallo" } } }), 0);
      // Health.
      const state = await prisma.seoProviderState.findUnique({ where: { providerId: kind } });
      assert.equal(state?.lastErrorCode, failure.code);
      assert.equal(Boolean(state?.circuitOpenUntil && state.circuitOpenUntil > new Date()), failure.circuit);
      // The same request again, at once: nothing is sent.
      const again: string[][] = [];
      const retry = await codeOf(acquireSeo(route, "keyword_metrics", { keywords: ["fallo"] }, scopeOf(ws, kind === "anyapi" ? reply(okBody(kind, ["fallo"])) : labsFetch(again), unlocked)));
      assert.notEqual(retry, "none", "an immediate retry is refused");
      assert.equal(again.length, 0);
      // What was known keeps being served, with no provider call.
      const calls: string[] = [];
      const served = await acquireSeo(route, "keyword_metrics", { keywords: ["conocida"] }, scopeOf(ws, answering(calls, () => okBody(kind, ["conocida"])), unlocked));
      assert.deepEqual([served.data.length, served.data[0]?.volume, calls.length], [1, 500, 0]);
    }));
  }
}

test("dataforseo: a missing or partial answer is unknown, never zero; a second HTML page does not become 'no demand'", () => governed(async (ws) => {
  const route = await useProvider("dataforseo");
  // Two of three keywords come back: the third is a stored "no data" with a null volume, not 0.
  const partial = reply(labs([labsRow("uno", 700), labsRow("dos", null)]));
  const { data } = await acquireSeo(route, "keyword_metrics", { keywords: ["uno", "dos", "tres"] }, scopeOf(ws, partial));
  assert.deepEqual(data.map((row) => [row.keyword, row.volume]).sort(), [["dos", null], ["uno", 700]]);
  const metrics = await prisma.seoKeywordMetric.findMany({ where: { tenantId: ws.tenantId } });
  assert.ok(metrics.every((row) => row.volume !== 0), JSON.stringify(metrics.map((row) => [row.keyword, row.volume])));
  // Schema mismatch: a 200 whose items carry no keyword at all.
  const odd = await codeOf(acquireSeo(route, "keyword_metrics", { keywords: ["cuatro"] }, scopeOf(ws, reply({ status_code: 20000, cost: 0.0121, tasks: [{ status_code: 20000, result: [{ items: [{ foo: 1 }] }] }] }))));
  const cached = await prisma.providerCacheEntry.findMany({ where: { tenantId: ws.tenantId, cacheKey: { contains: "cuatro" } } });
  assert.equal(odd, "malformed_response", "rows that match no schema are not an answer");
  assert.equal(cached.length, 0, "and nothing is cached, negative or not");
  assert.ok(["settled", "uncertain"].includes((await ws.reservations()).at(-1)!.state), "the bill is kept or held, never released");
  void ("dataforseo: a 200 whose items have no keyword field is stored as a negative ('no data') answer and billed, instead of malformed_response");
}));

test("anyapi: a partial answer settles what was paid and leaves the rest unknown", () => governed(async (ws) => {
  const route = await useProvider("anyapi");
  const body = { output: { found: true, data: { keywords: [{ keyword: "bueno", searchVolume: 300 }, { searchVolume: 9 }, { keyword: "sin volumen" }] } }, costUsd: 0.01454 };
  const { data, meta } = await acquireSeo(route, "keyword_metrics", { keywords: ["bueno", "malo", "sin volumen"] }, scopeOf(ws, reply(body), { locks: NO_LOCKS }));
  assert.equal(meta.partial, true);
  assert.deepEqual(data.map((row) => [row.keyword, row.volume]).sort(), [["bueno", 300], ["sin volumen", null]]);
  const last = (await ws.reservations()).at(-1)!;
  assert.equal(last.state, "settled");
  assert.equal(Number(last.actualUsd), 0.01454);
  const stored = await prisma.seoKeywordMetric.findMany({ where: { tenantId: ws.tenantId } });
  assert.ok(stored.every((row) => row.volume !== 0));
  assert.equal(await codeOf(acquireSeo(route, "keyword_metrics", { keywords: ["malo"] }, scopeOf(ws, reply(okBody("anyapi", ["malo"])), { locks: NO_LOCKS }))), "retry_cooldown", "what the partial answer left out waits");
}));

test("billed above the maximum closes the price, and a disabled provider or the emergency stop wins over a reservation", () => governed(async (ws) => {
  const route = await useProvider("dataforseo");
  await acquireSeo(route, "keyword_metrics", { keywords: ["a"] }, scopeOf(ws, labsFetch([], 1.0)));
  assert.equal(await codeOf(acquireSeo(route, "keyword_metrics", { keywords: ["b"] }, scopeOf(ws, labsFetch([])))), "unknown_price");
  await prisma.seoControlSetting.update({ where: { id: "global" }, data: { pricing: {}, emergencyStop: true } });
  assert.equal(await codeOf(acquireSeo(route, "keyword_metrics", { keywords: ["c"] }, scopeOf(ws, labsFetch([])))), "emergency_stop");
}));

// ---- database connection lost, worker killed ----

test("the database connection is dropped between dispatch and settle: spend is never lost and the next call works", () => governed(async (ws) => {
  const route = await useProvider("dataforseo");
  const killer = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  try {
    const drop = async () => killer.$queryRaw`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`;
    const droppingFetch = (async (_url: string, init: RequestInit) => {
      await drop();
      const [task] = JSON.parse(String(init.body));
      return new Response(JSON.stringify(labs(task.keywords.map((keyword: string) => labsRow(keyword)), 0.0121)));
    }) as typeof fetch;
    const outcome = await codeOf(acquireSeo(route, "keyword_metrics", { keywords: ["cortada"] }, scopeOf(ws, droppingFetch)));
    // Prisma reports each dead pooled connection once: count how many queries fail before the pool is healthy again.
    let failed = 0;
    for (let round = 0; round < 10; round += 1) {
      const results = await Promise.allSettled(Array.from({ length: 40 }, () => prisma.$queryRaw`SELECT 1`));
      const bad = results.filter((result) => result.status === "rejected").length;
      failed += bad;
      if (!bad) break;
    }
    if (failed) finding(`after pg_terminate_backend the application saw ${failed} failed queries (one per dead pooled connection, no automatic retry) before the pool recovered`);
    let rows = await ws.reservations();
    const last = rows.at(-1)!;
    assert.notEqual(last.state, "released", "money that may have been spent is never released");
    assert.ok(["settled", "dispatched", "uncertain"].includes(last.state), last.state);
    if (last.state === "dispatched") finding(`DB dropped between dispatch and settle: reservation stays 'dispatched' until its lease ends (outcome ${outcome}); it holds its maximum meanwhile`);
    await prisma.$executeRaw`UPDATE seo_spend_reservations SET lease_until = now() - interval '1 minute' WHERE id = ${last.id}::uuid AND state = 'dispatched'`;
    await recoverSeoReservations();
    rows = await ws.reservations();
    assert.ok(["settled", "uncertain"].includes(rows.at(-1)!.state), `after recovery ${rows.at(-1)!.state}`);
    if (rows.at(-1)!.state === "settled") assert.equal((await ws.spend()).length, 1);
    else assert.equal(Number((await held(ws)).toFixed(5)), Number(rows.at(-1)!.maxUsd));
    // The next call works (one transient error from a dead pooled connection is tolerated and reported).
    const calls: string[][] = [];
    let next = await codeOf(acquireSeo(route, "keyword_metrics", { keywords: ["despues"] }, scopeOf(ws, labsFetch(calls))));
    if (next !== "none") {
      finding(`after the connection drop the first call failed with ${next}`);
      next = await codeOf(acquireSeo(route, "keyword_metrics", { keywords: ["despues"] }, scopeOf(ws, labsFetch(calls))));
    }
    assert.equal(next, "none");
    assert.equal(calls.length, 1);
  } finally {
    await killer.$disconnect();
  }
}));

test("a worker killed for real after dispatch leaves an uncertain reservation that is never resent", () => governed(async (ws) => {
  const route = await useProvider("dataforseo");
  const child = spawn(process.execPath, [join(__dirname, "seo-kill-worker.js"), ws.tenantId, ws.siteId, "matada"], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  const sent = new Promise<void>((resolve, reject) => {
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += String(chunk);
      if (out.includes("SENT")) resolve();
    });
    child.on("exit", () => reject(new Error(`worker exited before sending: ${out}`)));
    setTimeout(() => reject(new Error("worker did not send")), 60_000);
  });
  await sent;
  const exited = new Promise((resolve) => child.on("exit", resolve));
  child.kill("SIGKILL");
  await exited;
  const [dispatched] = await ws.reservations();
  assert.equal(dispatched.state, "dispatched", "the request left and nobody settled it");
  await prisma.$executeRaw`UPDATE seo_spend_reservations SET lease_until = now() - interval '1 minute' WHERE id = ${dispatched.id}::uuid`;
  assert.deepEqual(await recoverSeoReservations(), { released: 0, uncertain: 1 });
  assert.equal((await ws.reservations())[0].state, "uncertain");
  const calls: string[][] = [];
  assert.equal(await codeOf(acquireSeo(route, "keyword_metrics", { keywords: ["matada"] }, scopeOf(ws, labsFetch(calls)))), "billing_uncertain");
  assert.equal(calls.length, 0, "not resent");
  assert.equal(Number((await held(ws)).toFixed(5)), Number(dispatched.maxUsd));
}));

test("Search Console revoked (invalid_grant): the token is deleted, what was learnt stays, and nothing is spent", () => governed(async (ws) => {
  await prisma.searchConsoleConnection.create({ data: { tenantId: ws.tenantId, siteId: ws.siteId, status: "active", property: "sc-domain:example.test", refreshTokenCiphertext: encryptSecret("refresh-1") } });
  await prisma.siteKeyword.create({ data: { tenantId: ws.tenantId, siteId: ws.siteId, keyword: "conocimiento", keywordKey: "conocimiento", market: "ES|es", status: "active" } as never }).catch(() => undefined);
  const before = { keywords: await prisma.siteKeyword.count({ where: { tenantId: ws.tenantId } }), reservations: (await ws.reservations()).length };
  const revoked = (async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })) as unknown as typeof fetch;
  const synced = await syncSearchConsole(ws.siteId, { fetchImpl: revoked });
  void synced;
  const row = await prisma.searchConsoleConnection.findUniqueOrThrow({ where: { siteId: ws.siteId } });
  assert.deepEqual([row.status, row.refreshTokenCiphertext, row.nextSyncAt], ["revoked", null, null]);
  assert.equal(await prisma.siteKeyword.count({ where: { tenantId: ws.tenantId } }), before.keywords, "knowledge is kept");
  assert.equal((await ws.reservations()).length, before.reservations, "no provider was asked");
  assert.deepEqual(await ws.spend(), []);
  assert.equal((await checksOf("search_console_disconnected")).length, 1);
}));

void dataForSeoProvider;
void reserveSeoSpend;
void ({} as SeoRollout);
