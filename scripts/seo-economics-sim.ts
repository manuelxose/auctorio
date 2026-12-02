// SEO-V2-07 economics simulation: the REAL research engine over a deterministic synthetic keyword universe, with DataForSEO
// billing at list price simulated by the stubbed fetch. Six scenarios, many sites each, onboarding then three simulated
// months (the database is aged back 30 days per month, so the real clock acts as "later"). Never reaches a network.
// Run (isolated database only):  node node_modules/.cache/seo-v2-07/scripts/seo-economics-sim.js [sitesPerScenario] [sitesPerOtherIntensity]
process.env.NODE_TEST_CONTEXT = process.env.NODE_TEST_CONTEXT || "economics-sim"; // adapters refuse the real network
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const url = process.env.DATABASE_URL ?? "";
if (!/seo_v2_07/.test(url.split("?")[0].split("/").pop() ?? "")) {
  process.stderr.write("refused: DATABASE_URL must be a database whose name contains 'seo_v2_07'\n");
  process.exit(2);
}
process.env.DATAFORSEO_LOGIN = "sim";
process.env.DATAFORSEO_PASSWORD = "sim";

/* eslint-disable @typescript-eslint/no-var-requires */
const { getPrismaClient } = require("../src/infrastructure/db/prisma") as typeof import("../src/infrastructure/db/prisma");
const { sha256 } = require("../src/shared/utils/hash") as typeof import("../src/shared/utils/hash");
const runs = require("../src/studio/seo-research/runs") as typeof import("../src/studio/seo-research/runs");
const reservoir = require("../src/studio/seo-research/reservoir") as typeof import("../src/studio/seo-research/reservoir");
const profileModule = require("../src/studio/seo-research/profile") as typeof import("../src/studio/seo-research/profile");
const policyModule = require("../src/studio/seo-research/policy") as typeof import("../src/studio/seo-research/policy");

const prisma = getPrismaClient();
const { DEFAULT_RESEARCH_POLICY, RESEARCH_INTENSITIES } = policyModule;

// ---- deterministic universe ----

const fnv = (text: string) => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  return h >>> 0;
};
const unit = (text: string) => (fnv(text) % 100000) / 100000;
const WORDS = ["precio", "mejor", "como", "guia", "opiniones", "comparativa", "barato", "cerca", "tutorial", "online", "gratis", "2026", "ideas", "tipos", "ejemplos", "resumen", "horario", "oferta", "reparar", "instalar", "alquiler", "comprar", "marcas", "consejos", "errores", "alternativas", "normativa", "coste", "diferencias", "para que sirve"];
/** Rows a seed or a domain returns: rich topics give the full page of 100, poor niches a handful. */
const richnessOf = (subject: string): number => {
  const u = unit(`rich:${subject}`);
  return u < 0.2 ? 2 + Math.floor(unit(`n:${subject}`) * 10) : u < 0.45 ? 15 + Math.floor(unit(`n:${subject}`) * 40) : 60 + Math.floor(unit(`n:${subject}`) * 41);
};
const volumeOf = (keyword: string) => Math.max(10, Math.round(10 ** (1 + unit(`v:${keyword}`) * 3.6) / 10) * 10);
const difficultyOf = (keyword: string) => Math.round(unit(`d:${keyword}`) * 90) + 5;
const rowsFor = (subject: string): string[] => Array.from({ length: richnessOf(subject) }, (_, i) => `${subject} ${WORDS[(fnv(`${subject}:${i}`) + i) % WORDS.length]}${i >= WORDS.length ? ` ${i}` : ""}`);
const LIST = { base: 0.012, perRow: 0.00012, searchVolume: 0.09 };

type Tally = { requests: number; rows: number; usd: number };
const tally = new Map<string, Tally>();
let currentSite = "";
const bump = (rows: number, usd: number) => {
  const t = tally.get(currentSite) ?? { requests: 0, rows: 0, usd: 0 };
  t.requests += 1;
  t.rows += rows;
  t.usd += usd;
  tally.set(currentSite, t);
};
const labsItem = (keyword: string, extra: object = {}) => ({ keyword, keyword_info: { search_volume: volumeOf(keyword), cpc: 0.4, competition: 0.3, competition_level: "LOW" }, keyword_properties: { keyword_difficulty: difficultyOf(keyword) }, search_intent_info: { main_intent: "informational" }, ...extra });
const simulatedFetch = (async (input: string, init: RequestInit) => {
  const [task] = JSON.parse(String(init.body));
  const where = String(input);
  let items: unknown[];
  let cost: number;
  if (where.includes("keyword_ideas")) {
    const rows = rowsFor(String(task.keywords[0])).slice(0, task.limit ?? 100);
    items = rows.map((keyword) => labsItem(keyword));
    cost = LIST.base + LIST.perRow * rows.length;
  } else if (where.includes("ranked_keywords")) {
    const rows = rowsFor(`peliculas ${String(task.target).split(".")[0]}`).slice(0, task.limit ?? 100);
    items = rows.map((keyword, i) => ({ keyword_data: labsItem(keyword), ranked_serp_element: { serp_item: { rank_absolute: 1 + (i % 30), url: `https://${task.target}/p${i}`, etv: 10 } } }));
    cost = LIST.base + LIST.perRow * rows.length;
  } else if (where.includes("keyword_overview")) {
    const keywords: string[] = task.keywords;
    items = keywords.map((keyword) => labsItem(keyword));
    cost = LIST.base + LIST.perRow * keywords.length;
  } else if (where.includes("search_volume")) {
    const keywords: string[] = task.keywords;
    return (bump(keywords.length, LIST.searchVolume), new Response(JSON.stringify({ status_code: 20000, cost: LIST.searchVolume, tasks: [{ status_code: 20000, result: keywords.map((keyword) => ({ keyword, search_volume: volumeOf(keyword) })) }] })));
  } else {
    return new Response(JSON.stringify({ status_code: 40400 }), { status: 404 });
  }
  bump(items.length, cost);
  return new Response(JSON.stringify({ status_code: 20000, cost: Number(cost.toFixed(6)), tasks: [{ status_code: 20000, result: [{ items }] }] }));
}) as unknown as typeof fetch;

// ---- scenarios ----

type Scenario = { id: string; label: string; publishPerMonth: number; gsc: boolean; locales: string[]; topics: [number, number]; competitors: [number, number]; poorShare: number; pagesPerTopic: [number, number] };
const SCENARIOS: Scenario[] = [
  { id: "A", label: "new site, no Search Console", publishPerMonth: 4, gsc: false, locales: ["es-ES"], topics: [2, 4], competitors: [0, 2], poorShare: 0.25, pagesPerTopic: [0, 3] },
  { id: "B", label: "established, substantial Search Console", publishPerMonth: 8, gsc: true, locales: ["es-ES"], topics: [5, 8], competitors: [1, 4], poorShare: 0.15, pagesPerTopic: [10, 60] },
  { id: "C", label: "editorial, 30 plan items a month", publishPerMonth: 30, gsc: false, locales: ["es-ES"], topics: [4, 6], competitors: [2, 3], poorShare: 0.1, pagesPerTopic: [5, 30] },
  { id: "D", label: "local service, poor niches", publishPerMonth: 4, gsc: false, locales: ["es-ES"], topics: [3, 4], competitors: [0, 2], poorShare: 0.7, pagesPerTopic: [1, 8] },
  { id: "E", label: "e-commerce", publishPerMonth: 12, gsc: false, locales: ["es-ES"], topics: [6, 10], competitors: [2, 4], poorShare: 0.1, pagesPerTopic: [10, 80] },
  { id: "F", label: "multi-country and language", publishPerMonth: 8, gsc: false, locales: ["es-ES", "en-US", "fr-FR", "de-DE"], topics: [3, 5], competitors: [1, 3], poorShare: 0.2, pagesPerTopic: [3, 20] },
];
const INTENSITIES = ["light", "balanced", "intensive"] as const;
type Intensity = (typeof INTENSITIES)[number];
const pick = (seed: string, [low, high]: [number, number]) => low + Math.floor(unit(seed) * (high - low + 1));
const TOPIC_POOL = ["series", "futbol", "cocina", "viajes", "jardin", "fontaneria", "dentista", "zapatillas", "portatiles", "seguros", "yoga", "bicicletas", "cafe", "hipotecas", "mascotas", "moda", "coches", "reformas", "fotografia", "vinos"];

type SiteRef = { scenario: Scenario; index: number; tenantId: string; siteId: string; locale: string; minScore: number; minOpportunities: number };
async function createSite(scenario: Scenario, index: number, intensity: Intensity): Promise<SiteRef> {
  const seed = `sim-${scenario.id}-${intensity}-${index}-${randomUUID().slice(0, 6)}`;
  const locale = scenario.locales[index % scenario.locales.length];
  const tenant = await prisma.tenant.create({ data: { name: seed, apiKeyHash: sha256(seed), status: "active" } });
  const site = await prisma.site.create({ data: { tenantId: tenant.id, key: seed, name: seed, type: "guiatv", locale, baseUrl: `https://${seed}.example.test` } });
  const topics = pick(`${scenario.id}:${index}:topics`, scenario.topics);
  for (let t = 0; t < topics; t += 1) {
    const base = TOPIC_POOL[(fnv(`${scenario.id}:${index}:${t}`) + t) % TOPIC_POOL.length];
    const name = unit(`poor:${scenario.id}:${index}:${t}`) < scenario.poorShare ? `${base} ${["en mi barrio", "a domicilio", "urgente local"][t % 3]} ${index}` : `${base} ${index}-${t}`;
    await prisma.siteTopicCluster.create({ data: { tenantId: tenant.id, siteId: site.id, name, slug: `${name.replace(/\s+/g, "-")}-${t}`, pagesCount: pick(`${scenario.id}:${index}:${t}:pages`, scenario.pagesPerTopic) } });
  }
  const competitors = pick(`${scenario.id}:${index}:competitors`, scenario.competitors);
  for (let c = 0; c < competitors; c += 1) await prisma.competitor.create({ data: { tenantId: tenant.id, siteId: site.id, domain: `rival${index}x${c}.test`, origin: "manual", name: `Rival ${c}`, status: "accepted", verification: "verified", overlapScore: 90 - c * 10 } as never });
  if (scenario.gsc) {
    await prisma.searchConsoleConnection.create({ data: { tenantId: tenant.id, siteId: site.id, status: "active", property: `sc-domain:${seed}.example.test`, lastSuccessAt: new Date() } });
    const rows = Array.from({ length: 60 }, (_, i) => ({ tenantId: tenant.id, siteId: site.id, dataset: "query", date: new Date(Date.now() - (i % 30) * 86_400_000), query: `${TOPIC_POOL[i % 6]} ${WORDS[i % WORDS.length]}`, page: `https://${seed}.example.test/p${i % 20}`, country: "esp", device: "DESKTOP", clicks: 2 + (i % 9), impressions: 120 + i * 7, positionSum: (4 + (i % 15)) * (120 + i * 7) }));
    await prisma.searchPerformance.createMany({ data: rows });
  }
  const limits = RESEARCH_INTENSITIES[intensity];
  const policy = { ...limits, minOpportunities: DEFAULT_RESEARCH_POLICY.minOpportunities };
  await prisma.siteResearchProfile.create({ data: { tenantId: tenant.id, siteId: site.id, policy } });
  await prisma.editorialPlan.create({ data: { tenantId: tenant.id, siteId: site.id, name: "sim", dateFrom: new Date(Date.now() - 400 * 86_400_000), dateTo: new Date(Date.now() + 400 * 86_400_000), status: "ready" } });
  return { scenario, index, tenantId: tenant.id, siteId: site.id, locale, minScore: DEFAULT_RESEARCH_POLICY.minScore, minOpportunities: DEFAULT_RESEARCH_POLICY.minOpportunities };
}

// ---- engine driving ----

const TERMINAL = new Set(["succeeded", "partial", "failed", "cancelled"]);
async function finishRun(runId: string) {
  for (let i = 0; i < 12; i += 1) {
    await runs.advanceResearchRun(runId, { fetchImpl: simulatedFetch, deadlineMs: 120_000 });
    const run = await prisma.seoResearchRun.findUnique({ where: { id: runId }, select: { status: true, nextAt: true } });
    if (!run || TERMINAL.has(run.status)) return run?.status ?? "gone";
    if (run.nextAt) await prisma.seoResearchRun.update({ where: { id: runId }, data: { nextAt: null } });
  }
  return "unfinished";
}

async function ageDatabase(days: number) {
  const columns = await prisma.$queryRaw<Array<{ table_name: string; column_name: string }>>`
    SELECT c.table_name, c.column_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema AND t.table_type = 'BASE TABLE'
    WHERE c.table_schema = 'public' AND c.data_type IN ('timestamp without time zone', 'date') AND c.column_name <> 'updated_at' AND c.table_name IN ('seo_spend_reservations', 'seo_acquisition_leases', 'ai_spend_events', 'provider_cache_entries', 'seo_snapshots', 'seo_keyword_metrics', 'site_keywords', 'site_keyword_discoveries', 'site_research_profiles', 'seo_research_runs', 'seo_research_tasks', 'content_opportunities', 'sites', 'editorial_plan_items', 'editorial_plans', 'search_performance', 'search_console_connections', 'competitors', 'site_topic_clusters', 'site_seo_profiles', 'audit_logs')`;
  const byTable = new Map<string, string[]>();
  for (const { table_name, column_name } of columns) byTable.set(table_name, [...(byTable.get(table_name) ?? []), column_name]);
  for (const [table, cols] of byTable) await prisma.$executeRawUnsafe(`UPDATE "${table}" SET ${cols.map((c) => `"${c}" = "${c}" - interval '${days} days'`).join(", ")}`);
}

async function publish(ref: SiteRef, count: number, month: number) {
  const plan = await prisma.editorialPlan.findFirstOrThrow({ where: { siteId: ref.siteId } });
  const coverage = await reservoir.reservoirCoverage(ref.tenantId, ref.siteId, { ...DEFAULT_RESEARCH_POLICY }, []);
  void coverage;
  const rows = await prisma.contentOpportunity.findMany({ where: { tenantId: ref.tenantId, siteId: ref.siteId, status: "open", action: { in: [...reservoir.PLANNABLE] }, score: { gte: ref.minScore }, planItemId: null }, orderBy: { score: "desc" }, take: count, select: { query: true } });
  const claims: Array<{ keyword: string; planItemId: string }> = [];
  for (const [i, row] of rows.entries()) {
    if (!row.query) continue;
    const item = await prisma.editorialPlanItem.create({ data: { tenantId: ref.tenantId, planId: plan.id, siteId: ref.siteId, title: row.query, channel: "website", primaryKeyword: row.query, status: "published", scheduledFor: new Date(Date.now() - (count - i) * 86_400_000 * (30 / Math.max(count, 1))) } });
    claims.push({ keyword: row.query, planItemId: item.id });
  }
  if (claims.length) await reservoir.claimKeywords(ref.tenantId, ref.siteId, claims);
  void month;
  return claims.length;
}

type Snapshot = { usd: number; onboardingUsd: number; recurringUsd: number; requests: number; rows: number; reused: number; bought: number; exhausted: number };
async function snapshot(ref: SiteRef): Promise<Snapshot> {
  const [ledger] = await prisma.$queryRaw<Array<{ usd: number; onboarding: number; recurring: number; requests: number }>>`
    SELECT COALESCE(SUM(actual_usd) FILTER (WHERE state = 'settled'), 0)::float8 AS usd, COALESCE(SUM(actual_usd) FILTER (WHERE state = 'settled' AND allowance = 'onboarding'), 0)::float8 AS onboarding,
      COALESCE(SUM(actual_usd) FILTER (WHERE state = 'settled' AND allowance = 'recurring'), 0)::float8 AS recurring, COUNT(*) FILTER (WHERE dispatched_at IS NOT NULL)::int AS requests
    FROM seo_spend_reservations WHERE target_site_id = ${ref.siteId}::uuid`;
  const usage = await prisma.$queryRaw<Array<{ metric: string; count: number }>>`SELECT metric, SUM(count)::int AS count FROM seo_usage_daily WHERE tenant_id = ${ref.tenantId}::uuid GROUP BY metric`;
  const sum = (test: (metric: string) => boolean) => usage.filter((row) => test(row.metric)).reduce((total, row) => total + row.count, 0);
  return { usd: ledger.usd, onboardingUsd: ledger.onboarding, recurringUsd: ledger.recurring, requests: ledger.requests, rows: tally.get(ref.siteId)?.rows ?? 0, reused: sum((m) => m === "reused"), bought: sum((m) => m === "bought"), exhausted: sum((m) => m.startsWith("exhausted:")) };
}

type Phase = { name: string; usd: number; requests: number; rows: number; reused: number; qualified: number; coverageDays: number | null; usefulKeywords: number; costPerQualified: number | null; published: number; budgetHit: boolean };
type SiteResult = { diagnosis: Record<string, number>; scenario: string; intensity: Intensity; index: number; locale: string; phases: Phase[]; belowQuality: boolean; hitSiteLimit: boolean; totalUsd: number };

async function measure(ref: SiteRef, name: string, before: Snapshot, published: number): Promise<Phase> {
  const after = await snapshot(ref);
  const profile = await profileModule.getResearchProfile(ref.tenantId, ref.siteId);
  const coverage = await reservoir.reservoirCoverage(ref.tenantId, ref.siteId, profile.policy, profileModule.researchTopics(profile));
  const useful = await prisma.seoKeywordMetric.count({ where: { tenantId: ref.tenantId, volume: { gt: 0 } } });
  const usd = after.usd - before.usd;
  return { name, usd, requests: after.requests - before.requests, rows: after.rows - before.rows, reused: after.reused - before.reused, qualified: coverage.available, coverageDays: coverage.days, usefulKeywords: useful, costPerQualified: coverage.available ? usd / coverage.available : null, published, budgetHit: after.exhausted > before.exhausted };
}

async function simulateSite(ref: SiteRef, intensity: Intensity): Promise<SiteResult> {
  currentSite = ref.siteId;
  const phases: Phase[] = [];
  let before = await snapshot(ref);
  const first = await runs.startOnboardingResearch(ref.tenantId, ref.siteId, null, { fetchImpl: simulatedFetch, deadlineMs: 120_000 });
  if (!TERMINAL.has(first.status)) await finishRun(first.id);
  if (ref.scenario.id === "F") {
    for (const locale of ref.scenario.locales.filter((entry) => entry !== ref.locale)) {
      const { runId } = await runs.requestResearch({ tenantId: ref.tenantId, siteId: ref.siteId, trigger: "new_market", triggerKey: `market-${locale}`, detail: locale, focus: { market: locale } });
      await finishRun(runId);
    }
  }
  phases.push(await measure(ref, "onboarding", before, 0));
  const tasks = await prisma.seoResearchTask.findMany({ where: { siteId: ref.siteId }, select: { status: true, reason: true } });
  const diagnosis: Record<string, number> = {};
  for (const task of tasks) diagnosis[`${task.status}${task.reason ? `:${String(task.reason).slice(0, 40)}` : ""}`] = (diagnosis[`${task.status}${task.reason ? `:${String(task.reason).slice(0, 40)}` : ""}`] ?? 0) + 1;
  for (let month = 1; month <= 3; month += 1) {
    await ageDatabase(30);
    before = await snapshot(ref);
    const published = await publish(ref, ref.scenario.publishPerMonth, month);
    const started = await runs.checkSiteResearch(ref.tenantId, ref.siteId).catch(() => null);
    if (started?.created) await finishRun(started.runId);
    phases.push(await measure(ref, `month ${month}`, before, published));
  }
  const last = phases.at(-1)!;
  const total = phases.reduce((sum, phase) => sum + phase.usd, 0);
  return { diagnosis, scenario: ref.scenario.id, intensity, index: ref.index, locale: ref.locale, phases, belowQuality: last.qualified < ref.minOpportunities, hitSiteLimit: phases.some((phase) => phase.budgetHit), totalUsd: total };
}

// ---- the previous flow, modelled ----

/**
 * The flow before SEO-V2-05, same universe. Assumptions: every plan generation (one at onboarding, one a month) buys
 * ideas for every topic seed and ranked keywords for every competitor (and the own domain without Search Console), at list
 * price, with no reuse between plans (the old cache keyed single keywords only), plus one keyword_overview of the plan's
 * keywords. No budget enforcement, no quality floor. Content generation cost is not modelled here.
 */
async function previousFlow(ref: SiteRef): Promise<{ onboardingUsd: number; monthUsd: number; requestsPerPlan: number }> {
  const clusters = await prisma.siteTopicCluster.findMany({ where: { siteId: ref.siteId }, select: { name: true } });
  const competitors = await prisma.competitor.findMany({ where: { siteId: ref.siteId }, select: { domain: true } });
  const cost = (rows: number) => LIST.base + LIST.perRow * rows;
  let usd = clusters.reduce((sum, cluster) => sum + cost(richnessOf(cluster.name)), 0);
  let requests = clusters.length;
  const domains = competitors.map((competitor) => competitor.domain).concat(ref.scenario.gsc ? [] : [`${ref.index}.own`]);
  for (const domain of domains) {
    usd += cost(richnessOf(`peliculas ${domain.split(".")[0]}`));
    requests += 1;
  }
  usd += cost(ref.scenario.publishPerMonth); // the overview of the plan's keywords
  requests += 1;
  return { onboardingUsd: usd, monthUsd: usd, requestsPerPlan: requests };
}

// ---- reporting ----

const quantile = (values: number[], q: number) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
};
const dist = (values: number[]) => ({ median: quantile(values, 0.5), p90: quantile(values, 0.9), p95: quantile(values, 0.95), max: values.length ? Math.max(...values) : null, mean: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null });
const round = (value: number | null, digits = 4) => (value === null ? null : Number(value.toFixed(digits)));
const roundDist = (d: ReturnType<typeof dist>) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, round(v as number | null)]));

async function main() {
  const perScenario = Number(process.argv[2] ?? 20);
  const perOther = Number(process.argv[3] ?? 10);
  const started = Date.now();
  // Platform limits must not bind: only the site's own limits are under test.
  for (const [scope, period] of [["global", "monthly"], ["global", "daily"], ["provider", "monthly"], ["plan", "monthly"], ["tenant", "monthly"], ["tenant", "daily"]] as const) {
    await prisma.seoBudget.upsert({ where: { scope_scopeId_operation_allowance_period: { scope, scopeId: scope === "global" ? "platform" : "*", operation: "*", allowance: "any", period } }, create: { scope, scopeId: scope === "global" ? "platform" : "*", period, limitUsd: 100_000 }, update: { limitUsd: 100_000 } });
  }
  await prisma.seoControlSetting.upsert({ where: { id: "global" }, create: { id: "global", mode: "dataforseo_only", policy: { automaticResearch: true, maxRequestsPerMinute: 10_000_000 } }, update: { mode: "dataforseo_only", policy: { automaticResearch: true, maxRequestsPerMinute: 10_000_000 } } });

  const results: SiteResult[] = [];
  const previous: Record<string, { onboarding: number[]; month: number[]; requests: number[] }> = {};
  for (const intensity of INTENSITIES) {
    const count = intensity === "balanced" ? perScenario : perOther;
    for (const scenario of SCENARIOS) {
      for (let index = 0; index < count; index += 1) {
        const ref = await createSite(scenario, index, intensity);
        if (intensity === "balanced") {
          const old = await previousFlow(ref);
          const bucket = (previous[scenario.id] ??= { onboarding: [], month: [], requests: [] });
          bucket.onboarding.push(old.onboardingUsd);
          bucket.month.push(old.monthUsd);
          bucket.requests.push(old.requestsPerPlan);
        }
        results.push(await simulateSite(ref, intensity));
      }
      process.stderr.write(`${intensity} ${scenario.id} done (${((Date.now() - started) / 60000).toFixed(1)} min)\n`);
    }
  }

  const summary = INTENSITIES.flatMap((intensity) => SCENARIOS.map((scenario) => {
    const sites = results.filter((result) => result.scenario === scenario.id && result.intensity === intensity);
    const phase = (name: string) => sites.map((site) => site.phases.find((entry) => entry.name === name)!);
    const recurring = [1, 2, 3].map((month) => phase(`month ${month}`));
    const recurringUsd = sites.map((site) => (site.phases.slice(1).reduce((sum, entry) => sum + entry.usd, 0)) / 3);
    const onboarding = phase("onboarding");
    const published = sites.map((site) => site.phases.reduce((sum, entry) => sum + entry.published, 0));
    const totals = sites.map((site) => site.totalUsd);
    return {
      scenario: scenario.id, label: scenario.label, intensity, sites: sites.length,
      initialCostUsd: roundDist(dist(onboarding.map((entry) => entry.usd))),
      recurringCostPerMonthUsd: roundDist(dist(recurringUsd)),
      totalCost3MonthsUsd: roundDist(dist(totals)),
      requestsOnboarding: roundDist(dist(onboarding.map((entry) => entry.requests))),
      requestsPerMonth: roundDist(dist(sites.map((site) => site.phases.slice(1).reduce((sum, entry) => sum + entry.requests, 0) / 3))),
      billedRowsOnboarding: roundDist(dist(onboarding.map((entry) => entry.rows))),
      usefulKeywords: roundDist(dist(onboarding.map((entry) => entry.usefulKeywords))),
      qualifiedOpportunitiesAfterOnboarding: roundDist(dist(onboarding.map((entry) => entry.qualified))),
      qualifiedOpportunitiesAfterMonth3: roundDist(dist(phase("month 3").map((entry) => entry.qualified))),
      coverageDaysAfterOnboarding: roundDist(dist(onboarding.flatMap((entry) => (entry.coverageDays === null ? [] : [entry.coverageDays])))),
      coverageDaysAfterMonth3: roundDist(dist(phase("month 3").flatMap((entry) => (entry.coverageDays === null ? [] : [entry.coverageDays])))),
      cacheReuseCountsPerSite: roundDist(dist(sites.map((site) => site.phases.reduce((sum, entry) => sum + entry.reused, 0)))),
      costPerQualifiedOpportunityUsd: roundDist(dist(onboarding.flatMap((entry) => (entry.costPerQualified === null ? [] : [entry.costPerQualified])))),
      costPerPublishedArticleUsd: roundDist(dist(sites.flatMap((site, i) => (published[i] ? [site.phases.slice(1).reduce((sum, entry) => sum + entry.usd, 0) / Math.max(1, published[i])] : [])))),
      publishedArticles3Months: roundDist(dist(published)),
      sitesHittingALimit: sites.filter((site) => site.hitSiteLimit).length,
      sitesBelowUsefulQualityAtEnd: sites.filter((site) => site.belowQuality).length,
      sitesWithNoSpend: sites.filter((site) => site.totalUsd === 0).length,
      onboardingTaskOutcomes: sites.reduce<Record<string, number>>((acc, site) => { for (const [k, v] of Object.entries(site.diagnosis)) acc[k] = (acc[k] ?? 0) + v; return acc; }, {}),
      sitesOverTarget: { onboardingOver0_5: onboarding.filter((entry) => entry.usd > 0.5).length, monthlyOver0_25: recurringUsd.filter((usd) => usd > 0.25).length },
      previousFlow: intensity === "balanced" && previous[scenario.id] ? { onboardingUsd: roundDist(dist(previous[scenario.id].onboarding)), perMonthUsd: roundDist(dist(previous[scenario.id].month)), requestsPerPlan: roundDist(dist(previous[scenario.id].requests)), threeMonthsUsd: roundDist(dist(previous[scenario.id].onboarding.map((value, i) => value + 3 * previous[scenario.id].month[i]))) } : null,
    };
  }));
  void recurringPlaceholder;

  const out = {
    generatedAt: new Date().toISOString(),
    method: {
      engine: "real research engine (startOnboardingResearch, checkSiteResearch, advanceResearchRun, reservoirCoverage) and the real Cost Governor; only the provider fetch is simulated",
      billing: "DataForSEO list price: 0.012 + 0.00012 per returned row (ideas, ranked, overview); search_volume 0.09; billed cost is returned in the envelope",
      universe: "deterministic hash universe: 20% poor niches (2-11 rows per call), 25% medium (15-54), 55% rich (60-100); volumes 10-~4000 log-scaled, difficulty 5-95",
      time: "each simulated month the whole database is aged back 30 days (so created dates, leases, caches, ledger and onboarding window move); the real clock is 'later'",
      consumption: "each month the best qualified opportunities are published (plan items) and claimed, so the inventory is drained",
      limits: "platform budgets raised to 100000 so they do not bind; per-site default limits (recurring 0.75 / month, onboarding 1.5, daily 1) and the policy intensity limits are in force",
      multiMarket: "scenario F: the primary market through onboarding; the other three locales through requestResearch(trigger new_market, focus.market)",
      notSimulated: "content generation cost (unknown here), real DataForSEO answer quality, real keyword overlap between sites, competitor quality, seasonality",
      previousFlowAssumptions: "each plan generation (onboarding and monthly) buys ideas for every topic and ranked keywords for every competitor (and the own domain without Search Console) over the same universe, plus one overview of the plan keywords; no reuse across plans, no budget, no quality floor",
      sitesPerScenario: { balanced: perScenario, lightAndIntensive: perOther },
      elapsedMinutes: Number(((Date.now() - started) / 60000).toFixed(1)),
    },
    summary,
  };
  const dir = join("docs", "seo-v2", "milestones", "SEO-V2-07");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "economics.json"), JSON.stringify(out, null, 2));

  const f = (value: unknown) => (typeof value === "number" ? value.toFixed(3) : String(value ?? "-"));
  const d = (value: unknown, key: string) => f((value as Record<string, unknown> | null)?.[key]);
  process.stdout.write("\n| sc | intensity | sites | init med/p95 | recurring/mo med/p95/max | req init | qualified init | qualified m3 | cost/qualified med | cost/article med | limit hit | below quality |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n");
  for (const row of summary) {
    process.stdout.write(`| ${row.scenario} | ${row.intensity} | ${row.sites} | ${d(row.initialCostUsd, "median")}/${d(row.initialCostUsd, "p95")} | ${d(row.recurringCostPerMonthUsd, "median")}/${d(row.recurringCostPerMonthUsd, "p95")}/${d(row.recurringCostPerMonthUsd, "max")} | ${d(row.requestsOnboarding, "median")} | ${d(row.qualifiedOpportunitiesAfterOnboarding, "median")} | ${d(row.qualifiedOpportunitiesAfterMonth3, "median")} | ${d(row.costPerQualifiedOpportunityUsd, "median")} | ${d(row.costPerPublishedArticleUsd, "median")} | ${row.sitesHittingALimit} | ${row.sitesBelowUsefulQualityAtEnd} |\n`);
  }
  process.stdout.write("\n| sc | previous onboarding med | previous /month med | previous 3 months med | V2 3 months med (balanced) |\n|---|---|---|---|---|\n");
  for (const row of summary.filter((entry) => entry.intensity === "balanced")) process.stdout.write(`| ${row.scenario} | ${d(row.previousFlow?.onboardingUsd, "median")} | ${d(row.previousFlow?.perMonthUsd, "median")} | ${d(row.previousFlow?.threeMonthsUsd, "median")} | ${d(row.totalCost3MonthsUsd, "median")} |\n`);
}
const recurringPlaceholder = 0;

main().then(() => prisma.$disconnect(), (error) => { process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`); return prisma.$disconnect().then(() => process.exit(1)); });
