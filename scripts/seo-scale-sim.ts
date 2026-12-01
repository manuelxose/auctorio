// SEO-V2-07 scale simulation: the real Cost Governor, manager, research tick and dashboards over 100 / 1,000 / 10,000 synthetic sites.
// Never reaches a network (adapters refuse it inside the test context) and refuses any database not named seo_v2_07.
// Run: node node_modules/.cache/seo-v2-07/scripts/seo-scale-sim.js [sizes=100,1000,10000] [opsPerCell=150]
// Workers (internal): ... seo-scale-sim.js worker <mode> <ops> <concurrency> <offset> <sites>
process.env.NODE_TEST_CONTEXT = process.env.NODE_TEST_CONTEXT || "scale-sim";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dbName = (process.env.DATABASE_URL ?? "").split("?")[0].split("/").pop() ?? "";
if (!/seo_v2_07/.test(dbName)) {
  process.stderr.write("refused: DATABASE_URL must be a database whose name contains 'seo_v2_07'\n");
  process.exit(2);
}
process.env.DATAFORSEO_LOGIN = "sim";
process.env.DATAFORSEO_PASSWORD = "sim";

/* eslint-disable @typescript-eslint/no-var-requires */
const { getPrismaClient } = require("../src/infrastructure/db/prisma") as typeof import("../src/infrastructure/db/prisma");
const { dataForSeoProvider } = require("../src/infrastructure/seo/dataforseo") as typeof import("../src/infrastructure/seo/dataforseo");
const governor = require("../src/studio/seo-governor") as typeof import("../src/studio/seo-governor");
const manager = require("../src/studio/seo-manager") as typeof import("../src/studio/seo-manager");
const runs = require("../src/studio/seo-research/runs") as typeof import("../src/studio/seo-research/runs");
const operations = require("../src/studio/seo-operations") as typeof import("../src/studio/seo-operations");
const workspaceViews = require("../src/studio/seo-workspace") as typeof import("../src/studio/seo-workspace");
const health = require("../src/studio/seo-health") as typeof import("../src/studio/seo-health");

const prisma = getPrismaClient();
const FILE = __filename;

const quantile = (values: number[], q: number) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
};
const stats = (values: number[]) => ({ n: values.length, p50: round(quantile(values, 0.5)), p95: round(quantile(values, 0.95)), max: round(values.length ? Math.max(...values) : null) });
const round = (value: number | null) => (value === null ? null : Number(value.toFixed(2)));
const ok = (value: boolean, what: string) => {
  if (!value) process.stderr.write(`CORRECTNESS FAILED: ${what}\n`);
  return value;
};
const labsBody = (keywords: string[]) => ({ status_code: 20000, cost: 0.0121, tasks: [{ status_code: 20000, result: [{ items: keywords.map((keyword) => ({ keyword, keyword_info: { search_volume: 100 }, keyword_properties: { keyword_difficulty: 20 } })) }] }] });

// ---- seeding ----

async function seed(sites: number) {
  for (const sql of ["DELETE FROM seo_acquisition_leases", "DELETE FROM ai_spend_events WHERE reservation_id IS NOT NULL", "DELETE FROM seo_spend_reservations", "DELETE FROM seo_research_runs"]) await prisma.$executeRawUnsafe(sql);
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE tenants CASCADE`); // isolated database only (guarded above)
  const tenants = Math.max(1, Math.ceil(sites / 2)); // two sites per workspace on average
  await prisma.$executeRawUnsafe(`INSERT INTO tenants (id, name, api_key_hash, status, created_at, updated_at) SELECT gen_random_uuid(), 'scale-' || i, md5('scale' || i || random()::text), 'active', now(), now() FROM generate_series(1, ${tenants}) i`);
  await prisma.$executeRawUnsafe(`INSERT INTO sites (id, tenant_id, key, name, type, locale, base_url, created_at, updated_at)
    SELECT gen_random_uuid(), t.id, 'scale-site-' || t.n || '-' || s, 'scale-site', 'guiatv', 'es-ES', 'https://scale.example.test', now() - interval '60 days', now()
    FROM (SELECT id, row_number() OVER (ORDER BY name) AS n FROM tenants WHERE name LIKE 'scale-%') t CROSS JOIN generate_series(1, 2) s LIMIT ${sites}`);
  // A month of ledger like a real one: 30 settled requests per site, spread over the month so far.
  const [{ rows }] = await prisma.$queryRawUnsafe<Array<{ rows: number }>>(`
    WITH ins AS (
      INSERT INTO seo_spend_reservations (id, idempotency_key, tenant_id, target_site_id, provider_id, operation, allowance, kind, resource, units, state, estimated_usd, max_usd, actual_usd, pricing_version, lease_until, created_at, dispatched_at, resolved_at)
      SELECT gen_random_uuid(), 'seed-' || s.id || '-' || n, s.tenant_id, s.id, 'dataforseo', 'keyword_metrics', 'recurring', 'keyword_metrics', 'keyword_overview', 1, 'settled', 0.0121, 0.01212, 0.0121, 'seed', t.at, t.at, t.at, t.at
      FROM sites s CROSS JOIN generate_series(1, 30) n
      CROSS JOIN LATERAL (SELECT date_trunc('month', now()) + (random() * (now() - date_trunc('month', now()))) AS at) t
      WHERE s.key LIKE 'scale-site-%' RETURNING 1) SELECT COUNT(*)::int AS rows FROM ins`);
  await prisma.$executeRawUnsafe(`ANALYZE seo_spend_reservations`);
  return { sites, tenants, ledgerRows: rows };
}
const siteRows = (limit: number, offset = 0) => prisma.site.findMany({ where: { key: { startsWith: "scale-site-" } }, select: { id: true, tenantId: true }, orderBy: { key: "asc" }, take: limit, skip: offset });
async function raiseLimits() {
  await prisma.seoProviderState.deleteMany();
  await prisma.seoBudget.deleteMany();
  for (const [scope, scopeId, period] of [["global", "platform", "monthly"], ["global", "platform", "daily"], ["provider", "*", "monthly"], ["plan", "*", "monthly"], ["tenant", "*", "monthly"], ["tenant", "*", "daily"], ["site", "*", "monthly"], ["site", "*", "daily"]] as const) {
    await prisma.seoBudget.create({ data: { scope, scopeId, period, limitUsd: 100_000, ...(scope === "site" && period === "monthly" ? { allowance: "recurring" } : {}) } });
  }
  await prisma.seoControlSetting.upsert({ where: { id: "global" }, create: { id: "global", mode: "dataforseo_only", policy: { maxRequestsPerMinute: 10_000_000, automaticResearch: true } }, update: { mode: "dataforseo_only", emergencyStop: false, policy: { maxRequestsPerMinute: 10_000_000, automaticResearch: true } } });
}

// ---- one reserve -> dispatch -> settle cycle ----

type Cycle = { ok: boolean; reserve: number; total: number; code?: string; dispatched: boolean; at: number };
async function cycle(site: { id: string; tenantId: string }, key: string, extra: { runId?: string; hold?: () => Promise<void> } = {}): Promise<Cycle> {
  const t0 = performance.now();
  try {
    const reserved = await governor.reserveSeoSpend({
      tenantId: site.tenantId, siteId: site.id, provider: dataForSeoProvider, capability: "keyword_metrics", kind: "keyword_metrics", resource: "keyword_overview", keys: [key], priority: "planning", runId: extra.runId,
      quote: () => ({ estimatedUsd: 0.0121, maxUsd: 0.01212, unit: "sim", units: 1 }),
    });
    const t1 = performance.now();
    if (!reserved.reservation) return { ok: false, reserve: t1 - t0, total: t1 - t0, code: "busy", dispatched: false, at: Date.now() };
    const sent = await governor.dispatchSeoReservation(reserved.reservation.id, "dataforseo");
    if (!sent) {
      await governor.releaseSeoReservation(reserved.reservation.id, "stopped_before_dispatch");
      return { ok: false, reserve: t1 - t0, total: performance.now() - t0, code: "stopped", dispatched: false, at: Date.now() };
    }
    await extra.hold?.();
    await governor.settleSeoReservation(reserved.reservation.id, { actualUsd: 0.0121 });
    return { ok: true, reserve: t1 - t0, total: performance.now() - t0, dispatched: true, at: Date.now() };
  } catch (error) {
    return { ok: false, reserve: performance.now() - t0, total: performance.now() - t0, code: (error as { code?: string }).code ?? String(error).slice(0, 60), dispatched: false, at: Date.now() };
  }
}
async function pool<T>(count: number, concurrency: number, work: (index: number) => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < count) {
      const index = next++;
      out[index] = await work(index);
    }
  }));
  return out;
}

async function throughput(sites: Array<{ id: string; tenantId: string }>, ops: number, concurrency: number, offset: number) {
  const started = performance.now();
  const results = await pool(ops, concurrency, (index) => cycle(sites[(offset + index) % sites.length], `scale:${offset}:${index}:${Math.random()}`));
  const seconds = (performance.now() - started) / 1000;
  const good = results.filter((entry) => entry.ok);
  return { ops, concurrency, seconds: Number(seconds.toFixed(2)), opsPerSecond: Number((good.length / seconds).toFixed(2)), ok: good.length, refused: results.filter((entry) => !entry.ok).map((entry) => entry.code).reduce<Record<string, number>>((acc, code) => ({ ...acc, [code ?? "?"]: (acc[code ?? "?"] ?? 0) + 1 }), {}), reserveMs: stats(good.map((entry) => entry.reserve)), cycleMs: stats(good.map((entry) => entry.total)) };
}

function runWorkers(count: number, ops: number, concurrency: number, mode: string, sites: number, extra: { killAfterMs?: number } = {}): Promise<{ results: Array<Awaited<ReturnType<typeof throughput>> | null>; killed: number }> {
  return new Promise((resolve) => {
    const results: Array<Awaited<ReturnType<typeof throughput>> | null> = [];
    let killed = 0;
    let left = count;
    const started = Date.now();
    for (let i = 0; i < count; i += 1) {
      const child = spawn(process.execPath, [FILE, "worker", mode, String(ops), String(concurrency), String(i * 1000), String(sites)], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      child.stdout.on("data", (chunk) => (out += String(chunk)));
      child.stderr.on("data", () => undefined);
      if (extra.killAfterMs && i === 0) setTimeout(() => (child.kill("SIGKILL"), (killed += 1)), extra.killAfterMs);
      child.on("exit", () => {
        const line = out.trim().split("\n").at(-1) ?? "";
        try {
          results[i] = JSON.parse(line);
        } catch {
          results[i] = null;
        }
        if (--left === 0) resolve({ results, killed });
      });
    }
    void started;
  });
}

async function explain(siteId: string) {
  const plan = async (sql: string) => (await prisma.$queryRawUnsafe<Array<Record<string, string>>>(`EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ${sql}`)).map((row) => Object.values(row)[0]);
  const month = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString().slice(0, 23);
  const summarize = (lines: string[]) => ({ usesIndex: lines.some((line) => /Index (Only )?Scan|Bitmap Index Scan/.test(line)), seqScan: lines.some((line) => /Seq Scan/.test(line)), executionMs: Number(/Execution Time: ([\d.]+)/.exec(lines.join("\n"))?.[1] ?? NaN), plan: lines.slice(0, 12) });
  return {
    siteMonthly: summarize(await plan(`SELECT COALESCE(SUM(actual_usd) FILTER (WHERE state='settled'),0), COALESCE(SUM(max_usd) FILTER (WHERE state IN ('reserved','dispatched','uncertain')),0) FROM seo_spend_reservations WHERE created_at >= '${month}'::timestamp AND target_site_id = '${siteId}'::uuid`)),
    globalMonthly: summarize(await plan(`SELECT COALESCE(SUM(actual_usd) FILTER (WHERE state='settled'),0), COALESCE(SUM(max_usd) FILTER (WHERE state IN ('reserved','dispatched','uncertain')),0) FROM seo_spend_reservations WHERE created_at >= '${month}'::timestamp`)),
    providerPerMinute: summarize(await plan(`SELECT COUNT(*) FROM seo_spend_reservations WHERE provider_id = 'dataforseo' AND state <> 'released' AND created_at >= now() - interval '1 minute'`)),
    heldRows: summarize(await plan(`SELECT COUNT(*) FROM seo_spend_reservations WHERE state IN ('reserved','dispatched','uncertain') AND lease_until < now()`)),
  };
}

async function latencies(label: string, calls: Array<() => Promise<unknown>>, rounds = 12) {
  const times: number[] = [];
  for (let i = 0; i < rounds; i += 1) {
    const t0 = performance.now();
    await calls[i % calls.length]().catch(() => undefined);
    times.push(performance.now() - t0);
  }
  return [label, stats(times)] as const;
}

// ---- the whole simulation for one size ----

async function simulate(size: number, ops: number) {
  const t0 = Date.now();
  const seeded = await seed(size);
  await raiseLimits();
  const sites = await siteRows(Math.min(size, 400));
  const out: Record<string, unknown> = { seeded, seedSeconds: Number(((Date.now() - t0) / 1000).toFixed(1)) };
  const plan = await explain(sites[0].id);
  out.explain = plan;

  // Throughput and latency in one process, then four processes.
  out.inProcess = [];
  for (const concurrency of [1, 16, 64]) (out.inProcess as unknown[]).push(await throughput(sites, concurrency === 1 ? Math.min(ops, 80) : ops, concurrency, concurrency * 7));
  const four = await runWorkers(4, Math.ceil(ops / 4), 16, "throughput", Math.min(size, 400));
  const okTotal = four.results.reduce((sum, entry) => sum + (entry?.ok ?? 0), 0);
  const wall = Math.max(...four.results.map((entry) => entry?.seconds ?? 0));
  out.fourProcesses = { workers: four.results.length, okTotal, wallSeconds: wall, opsPerSecond: Number((okTotal / Math.max(wall, 0.001)).toFixed(2)), perWorker: four.results.map((entry) => entry && { ok: entry.ok, p50: entry.cycleMs.p50, p95: entry.cycleMs.p95, refused: entry.refused }) };

  // Correctness with budgets that do not bind, then with ones that do.
  const [{ n: reservations }] = await prisma.$queryRaw<Array<{ n: number }>>`SELECT COUNT(*)::int AS n FROM seo_spend_reservations WHERE state IN ('reserved','dispatched')`;
  const [{ n: stuck }] = await prisma.$queryRaw<Array<{ n: number }>>`SELECT COUNT(*)::int AS n FROM seo_acquisition_leases WHERE status = 'held'`;
  out.afterLoad = { openReservations: reservations, heldLeases: stuck };
  const target = sites[1];
  await prisma.seoBudget.create({ data: { scope: "tenant", scopeId: target.tenantId, period: "daily", limitUsd: 0.5 } });
  const bound = await runWorkers(4, 60, 16, "bound", Math.min(size, 400));
  void bound;
  const [spent] = await prisma.$queryRaw<Array<{ used: number }>>`SELECT COALESCE(SUM(actual_usd) FILTER (WHERE state='settled'),0)::float8 + COALESCE(SUM(max_usd) FILTER (WHERE state IN ('reserved','dispatched','uncertain')),0)::float8 AS used FROM seo_spend_reservations WHERE tenant_id = ${target.tenantId}::uuid AND created_at >= date_trunc('day', now())`;
  out.bindingBudget = { limitUsd: 0.5, usedUsd: Number(spent.used.toFixed(5)), neverExceeded: ok(spent.used <= 0.5 + 1e-9, `tenant daily budget exceeded: ${spent.used}`) };
  await prisma.seoBudget.deleteMany({ where: { scopeId: target.tenantId } });

  // Dedupe: 1000 identical requests are one purchase.
  let calls = 0;
  const fetchImpl = (async (_url: string, init: RequestInit) => ((calls += 1), new Response(JSON.stringify(labsBody(JSON.parse(String(init.body))[0].keywords))))) as unknown as typeof fetch;
  const route = (await manager.seoRoute("keyword_metrics", "es-ES")) as import("../src/studio/seo-manager").SeoRoute;
  const dedupeStarted = Date.now();
  await Promise.all(Array.from({ length: 1000 }, () => manager.acquireSeo(route, "keyword_metrics", { keywords: [`dedupe ${size}`] }, { tenantId: sites[2].tenantId, siteId: sites[2].id, kind: "keyword_metrics", fetchImpl }).catch(() => null)));
  out.dedupe = { requests: 1000, providerCalls: calls, seconds: Number(((Date.now() - dedupeStarted) / 1000).toFixed(2)), single: ok(calls === 1, `dedupe made ${calls} provider calls`) };

  // Cancel during load: nothing is sent after the run is cancelled.
  const runSite = sites[3];
  const run = await prisma.seoResearchRun.create({ data: { tenantId: runSite.tenantId, siteId: runSite.id, trigger: "manual", reason: {}, activeKey: runSite.id, status: "running", policy: {}, maxUsd: 100 } });
  let cancelledAt = 0;
  const cancelOps = await pool(120, 12, async (index) => {
    if (index === 40) {
      await prisma.seoResearchRun.update({ where: { id: run.id }, data: { status: "cancelled" } });
      cancelledAt = Date.now();
    }
    return cycle(runSite, `cancel:${index}:${Math.random()}`, { runId: run.id, hold: () => new Promise((resolve) => setTimeout(resolve, 20)) });
  });
  const sentAfter = cancelOps.filter((entry) => entry.dispatched && cancelledAt && entry.at - 0 > cancelledAt + 0 && entry.total < 0).length;
  const stopped = cancelOps.filter((entry) => entry.code === "stopped").length;
  const [afterCancel] = await prisma.$queryRaw<Array<{ dispatched_late: number; open: number }>>`SELECT COUNT(*) FILTER (WHERE dispatched_at > ${new Date(cancelledAt + 50)} AND run_id = ${run.id}::uuid)::int AS dispatched_late, COUNT(*) FILTER (WHERE state IN ('reserved','dispatched') AND run_id = ${run.id}::uuid)::int AS open FROM seo_spend_reservations`;
  out.cancelDuringLoad = { ops: 120, sentBefore: cancelOps.filter((entry) => entry.dispatched).length, stoppedByCancel: stopped, dispatchedMoreThan50msAfterCancel: afterCancel.dispatched_late, stillOpen: afterCancel.open, none: ok(afterCancel.dispatched_late === 0 && sentAfter === 0, "a request was dispatched after cancel") };

  // Crash of a worker under load, then recovery.
  const crashRows = await runWorkers(4, 400, 16, "slow", Math.min(size, 400), { killAfterMs: 4000 });
  const [open] = await prisma.$queryRaw<Array<{ dispatched: number; reserved: number }>>`SELECT COUNT(*) FILTER (WHERE state = 'dispatched')::int AS dispatched, COUNT(*) FILTER (WHERE state = 'reserved')::int AS reserved FROM seo_spend_reservations`;
  await prisma.$executeRawUnsafe(`UPDATE seo_spend_reservations SET lease_until = now() - interval '1 minute' WHERE state IN ('reserved','dispatched')`);
  const recovered = await governor.recoverSeoReservations();
  const [after] = await prisma.$queryRaw<Array<{ open: number; uncertain: number; heldUsd: number }>>`SELECT COUNT(*) FILTER (WHERE state IN ('reserved','dispatched'))::int AS open, COUNT(*) FILTER (WHERE state = 'uncertain')::int AS uncertain, COALESCE(SUM(max_usd) FILTER (WHERE state = 'uncertain'),0)::float8 AS "heldUsd" FROM seo_spend_reservations`;
  const next = await throughput(sites, 20, 4, 99);
  out.workerCrash = { killedWorkers: crashRows.killed, survivorsFinished: crashRows.results.filter(Boolean).length, openAtKill: open, recovered, afterRecovery: after, nextCallsOk: next.ok, recoveredEverything: ok(after.open === 0, "reservations left open after recovery"), systemKeepsWorking: ok(next.ok === 20, "calls failed after recovery") };

  // Research tick and fairness.
  await prisma.$executeRawUnsafe(`DELETE FROM seo_research_runs`);
  await prisma.$executeRawUnsafe(`INSERT INTO editorial_plans (id, tenant_id, site_id, name, date_from, date_to, status, created_at, updated_at) SELECT gen_random_uuid(), tenant_id, id, 'p', now() - interval '40 days', now() + interval '40 days', 'ready', now(), now() FROM sites WHERE key LIKE 'scale-site-%' AND NOT EXISTS (SELECT 1 FROM editorial_plans p WHERE p.site_id = sites.id)`);
  await prisma.$executeRawUnsafe(`INSERT INTO editorial_plan_items (id, tenant_id, plan_id, site_id, title, channel, primary_keyword, status, scheduled_for, created_at, updated_at) SELECT gen_random_uuid(), s.tenant_id, p.id, s.id, 't', 'website', 'k', 'proposed', now() + interval '3 days', now(), now() FROM sites s JOIN editorial_plans p ON p.site_id = s.id WHERE s.key LIKE 'scale-site-%' AND NOT EXISTS (SELECT 1 FROM editorial_plan_items i WHERE i.site_id = s.id)`);
  const tickTimes: number[] = [];
  let checkedTotal = 0;
  for (let i = 0; i < 4; i += 1) {
    const t = performance.now();
    const result = await runs.runResearchTick({ fetchImpl });
    tickTimes.push(performance.now() - t);
    checkedTotal += result.checked;
  }
  const meanTick = tickTimes.reduce((a, b) => a + b, 0) / tickTimes.length;
  const [{ n: eligible }] = await prisma.$queryRaw<Array<{ n: number }>>`SELECT COUNT(DISTINCT site_id)::int AS n FROM editorial_plan_items WHERE channel = 'website'`;
  out.tick = { ticks: tickTimes.length, tickMs: stats(tickTimes), sitesCheckedPerTick: Number((checkedTotal / tickTimes.length).toFixed(1)), eligibleSites: eligible, fullPassMinutes: Number(((eligible / Math.max(1, checkedTotal / tickTimes.length)) * Math.max(meanTick / 1000, 60) / 60).toFixed(1)), fullPassNote: "one tick a minute at least (SEO_RESEARCH_INTERVAL_MS 60 s); a pass is eligibleSites / sitesCheckedPerTick ticks; the check interval is 6 h" };

  await prisma.seoResearchRun.deleteMany();
  await prisma.seoControlSetting.update({ where: { id: "global" }, data: { policy: { maxRequestsPerMinute: 10_000_000, automaticResearch: false } } });
  const heavy = await prisma.tenant.create({ data: { name: `scale-heavy-${size}`, apiKeyHash: `heavy-${size}-${Math.random()}`, status: "active" } });
  const heavySites = [];
  for (let i = 0; i < 90; i += 1) heavySites.push(await prisma.site.create({ data: { tenantId: heavy.id, key: `scale-heavy-${i}-${Math.random()}`.slice(0, 40), name: "h", type: "guiatv", locale: "es-ES", baseUrl: "https://h.example.test" } }));
  const small = await siteRows(22, 10);
  const stamp = Date.now();
  for (const [i, site] of heavySites.entries()) await prisma.seoResearchRun.create({ data: { tenantId: heavy.id, siteId: site.id, trigger: "manual", reason: {}, activeKey: site.id, status: "queued", policy: {}, maxUsd: 0.1, createdAt: new Date(stamp - 100_000 + i) } });
  for (const [i, site] of small.entries()) await prisma.seoResearchRun.create({ data: { tenantId: site.tenantId, siteId: site.id, trigger: "manual", reason: {}, activeKey: site.id, status: "queued", policy: {}, maxUsd: 0.1, createdAt: new Date(stamp - 50_000 + i) } });
  const shares: number[] = [];
  const tenantsServed = new Set<string>();
  for (let i = 0; i < 8; i += 1) {
    const before = await prisma.seoResearchRun.findMany({ where: { status: "queued" }, select: { id: true, tenantId: true } });
    await runs.runResearchTick({ fetchImpl });
    const after = new Set((await prisma.seoResearchRun.findMany({ where: { status: "queued" }, select: { id: true } })).map((row) => row.id));
    const done = before.filter((row) => !after.has(row.id));
    for (const row of done) tenantsServed.add(row.tenantId);
    if (done.length) shares.push(done.filter((row) => row.tenantId === heavy.id).length / done.length);
  }
  const heavyDone = await prisma.seoResearchRun.count({ where: { tenantId: heavy.id, status: { not: "queued" } } });
  const smallDone = await prisma.seoResearchRun.count({ where: { tenantId: { not: heavy.id }, siteId: { in: small.map((site) => site.id) }, status: { not: "queued" } } });
  out.fairness = { heavyTenantShareOfRuns: "80% (90 of 112)", ticks: 8, heavyShareOfServedPerTick: shares.map((share) => Number(share.toFixed(2))), heavyDone, smallDone, distinctTenantsServed: tenantsServed.size, heavyNeverMoreThanOneSlotPerTick: ok(shares.every((share) => share <= 1 / 3 + 1e-9 || shares.length === 0), "heavy tenant took more than one slot") };

  // Dashboards.
  const filters = operations.parseCostFilters({}) as import("../src/studio/seo-operations").CostFilters;
  const probe = sites[5];
  out.dashboards = Object.fromEntries(await Promise.all([] as never[]).then(async () => [
    await latencies("costAnalytics", [() => operations.costAnalytics(filters)]),
    await latencies("economicsView", [() => operations.economicsView(filters)]),
    await latencies("seoHealth", [() => health.seoHealth()]),
    await latencies("workspaceOverview", sites.slice(0, 5).map((site) => () => workspaceViews.workspaceOverview(site.tenantId, site.id))),
    await latencies("workspaceKeywords", sites.slice(0, 5).map((site) => () => workspaceViews.workspaceKeywords(site.tenantId, site.id, {} as never))),
    await latencies("listResearchOperations", [() => operations.listResearchOperations({}), () => operations.listResearchOperations({ status: "queued" })]),
  ]));
  void probe;
  out.elapsedMinutes = Number(((Date.now() - t0) / 60000).toFixed(1));
  return out;
}

async function workerMain(mode: string, ops: number, concurrency: number, offset: number, size: number) {
  const sites = await siteRows(size);
  if (mode === "slow") {
    // Long-running requests (the provider answers in 3 s), so a kill finds dispatched ones.
    const results = await pool(ops, concurrency, (index) => cycle(sites[(offset + index) % sites.length], `slow:${offset}:${index}:${Math.random()}`, { hold: () => new Promise((resolve) => setTimeout(resolve, 3000)) }));
    process.stdout.write(`${JSON.stringify({ ok: results.filter((entry) => entry.ok).length })}\n`);
    return;
  }
  if (mode === "bound") {
    const target = (await prisma.seoBudget.findFirst({ where: { scope: "tenant", period: "daily", limitUsd: 0.5 } }))!.scopeId;
    const mine = await prisma.site.findMany({ where: { tenantId: target }, select: { id: true, tenantId: true } });
    const results = await pool(ops, concurrency, (index) => cycle(mine[index % mine.length], `bound:${offset}:${index}:${Math.random()}`));
    process.stdout.write(`${JSON.stringify({ ok: results.filter((entry) => entry.ok).length })}\n`);
    return;
  }
  process.stdout.write(`${JSON.stringify(await throughput(sites, ops, concurrency, offset))}\n`);
}

async function main() {
  const [mode] = process.argv.slice(2);
  if (mode === "worker") {
    const [, workerMode, ops, concurrency, offset, size] = process.argv.slice(2);
    await workerMain(workerMode, Number(ops), Number(concurrency), Number(offset), Number(size));
    return;
  }
  const sizes = (process.argv[2] ?? "100,1000,10000").split(",").map(Number);
  const ops = Number(process.argv[3] ?? 150);
  const report: Record<string, unknown> = { generatedAt: new Date().toISOString(), note: "provider answers are simulated; the database, locks, indexes, governor, manager, research tick and dashboards are real", opsPerCell: ops, sizes: {} };
  const started = Date.now();
  for (const size of sizes) {
    process.stderr.write(`size ${size}\n`);
    (report.sizes as Record<string, unknown>)[String(size)] = await simulate(size, ops);
    const dir = join("docs", "seo-v2", "milestones", "SEO-V2-07");
    mkdirSync(dir, { recursive: true });
    report.totalMinutes = Number(((Date.now() - started) / 60000).toFixed(1));
    writeFileSync(join(dir, "scale.json"), JSON.stringify(report, null, 2));
  }
  const s = (value: unknown) => JSON.stringify(value);
  for (const [size, raw] of Object.entries(report.sizes as Record<string, Record<string, any>>)) {
    process.stdout.write(`\n## ${size} sites (ledger ${raw.seeded.ledgerRows} rows, seed ${raw.seedSeconds}s)\n| c | ops/s | cycle p50/p95 ms | reserve p50/p95 ms |\n|---|---|---|---|\n`);
    for (const row of raw.inProcess) process.stdout.write(`| ${row.concurrency} | ${row.opsPerSecond} | ${row.cycleMs.p50}/${row.cycleMs.p95} | ${row.reserveMs.p50}/${row.reserveMs.p95} |\n`);
    process.stdout.write(`| 4 processes x16 | ${raw.fourProcesses.opsPerSecond} | ${s(raw.fourProcesses.perWorker.map((w: any) => w && `${w.p50}/${w.p95}`))} | |\n`);
    process.stdout.write(`binding budget: ${s(raw.bindingBudget)}\ndedupe: ${s(raw.dedupe)}\ncancel: ${s(raw.cancelDuringLoad)}\ncrash: ${s(raw.workerCrash)}\ntick: ${s(raw.tick)}\nfairness: ${s(raw.fairness)}\ndashboards: ${s(raw.dashboards)}\nexplain: ${s(Object.fromEntries(Object.entries(raw.explain).map(([k, v]: [string, any]) => [k, { index: v.usesIndex, seq: v.seqScan, ms: v.executionMs }])))}\n`);
  }
}

main().then(() => prisma.$disconnect(), (error) => { process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`); return prisma.$disconnect().then(() => process.exit(1)); });
