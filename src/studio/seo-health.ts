// Health of external SEO (SEO-V2-07): what an operator must look at, from stored state only. Calls no provider.

import { Prisma } from "@prisma/client";
import { getPrismaClient, readAcrossWorkspaceSites } from "../infrastructure/db/prisma";
import { seoPriceStatus, SEO_PRICES } from "../infrastructure/seo/pricing";
import { SEO_PROVIDERS, findSeoProvider, primarySeoProviderId } from "../infrastructure/seo/registry";
import { rolloutNeedsCommercialRights } from "../infrastructure/seo/rollout";
import { getEnv } from "../shared/utils/env";
import { structuredEvent } from "../shared/utils/logger";
import { notify } from "./notifications";
import { loadSeoControl } from "./seo-control";
import { SEO_SITE_TARGETS_USD, applicableBudgets, budgetUse } from "./seo-governor";
import { effectiveLicences } from "./seo-licensing";
import { listWorkerHeartbeats } from "./worker-health";

const prisma = getPrismaClient();
const sqlTime = (date: Date) => Prisma.sql`${date.toISOString().slice(0, 23)}::timestamp`;

export type SeoHealthCheck = { code: string; level: "ok" | "warning" | "critical"; subject: string | null; value: number | string | null };
export type SeoHealth = { status: "ok" | "warning" | "critical"; stage: number | null; at: string; checks: SeoHealthCheck[] };

export async function seoHealth(now = new Date()): Promise<SeoHealth> {
  const control = await loadSeoControl();
  const checks: SeoHealthCheck[] = [];
  const add = (code: string, level: SeoHealthCheck["level"], subject: string | null, value: SeoHealthCheck["value"]) => checks.push({ code, level, subject, value });

  if (control.emergencyStop) add("emergency_stop", "warning", null, null);
  for (const provider of SEO_PROVIDERS) {
    const circuit = control.circuits[provider.id];
    if (circuit && circuit.until > now) add("circuit_open", circuit.reason === "insufficient_balance" || circuit.reason === "invalid_credentials" ? "critical" : "warning", provider.id, circuit.reason);
  }
  for (const [key, status] of SEO_PRICES.map((price) => [`${price.providerId}:${price.capability}`, seoPriceStatus(price, control.pricing, now)] as const)) {
    if (status === "suspect") add("price_changed", "critical", key, status);
    else if (status === "review_due") add("price_review_due", "warning", key, status);
  }

  // One provider's budgets include the platform's.
  const seen = new Set<string>();
  for (const provider of SEO_PROVIDERS) {
    const budgets = (await applicableBudgets(prisma, { tenantId: "", siteId: null, providerId: provider.id, plan: "", operation: "*", allowance: "recurring" }, now)).filter((budget) => budget.scope === "global" || budget.scope === "provider");
    const use = await budgetUse(prisma, budgets, now);
    budgets.forEach((budget, index) => {
      const key = `${budget.scope}:${budget.scopeId}:${budget.period}`;
      const limit = budget.limitUsd + budget.extraUsd;
      const used = limit > 0 ? (use[index].actualUsd + use[index].heldUsd) / limit : 1;
      if (seen.has(key) || used < 0.8) return;
      seen.add(key);
      add("budget_near_limit", used >= 1 ? "critical" : "warning", key, Math.round(used * 100));
    });
  }

  const [{ uncertain, stuck }] = await prisma.$queryRaw<Array<{ uncertain: number; stuck: number }>>`
    SELECT COUNT(*) FILTER (WHERE state = 'uncertain')::int AS uncertain, COUNT(*) FILTER (WHERE state IN ('reserved', 'dispatched') AND lease_until < ${sqlTime(new Date(now.getTime() - 600_000))})::int AS stuck
    FROM seo_spend_reservations WHERE state IN ('uncertain', 'reserved', 'dispatched')`;
  if (uncertain) add("billing_uncertain", "warning", null, uncertain);
  if (stuck) add("reservations_not_recovered", "critical", null, stuck);

  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth()));
  const over = await prisma.$queryRaw<Array<{ site: string; usd: number }>>`
    SELECT target_site_id::text AS site, SUM(actual_usd)::float8 AS usd FROM seo_spend_reservations
    WHERE state = 'settled' AND allowance = 'recurring' AND target_site_id IS NOT NULL AND created_at >= ${sqlTime(month)}
    GROUP BY 1 HAVING SUM(actual_usd) > ${SEO_SITE_TARGETS_USD.recurring} ORDER BY 2 DESC LIMIT 20`;
  for (const row of over) add("site_over_target", "warning", row.site, Number(row.usd.toFixed(4)));

  const disconnected = await readAcrossWorkspaceSites(() => prisma.searchConsoleConnection.count({ where: { status: { in: ["revoked", "forbidden"] } } }));
  if (disconnected) add("search_console_disconnected", "warning", null, disconnected);
  for (const worker of (await listWorkerHeartbeats()).filter((entry) => entry.stale && entry.name.includes("automation"))) add("worker_stale", "critical", worker.name, worker.lastBeatAt ? String(worker.lastBeatAt) : null);

  const licences = new Map((await effectiveLicences(now)).map((entry) => [entry.id, entry.licensing]));
  if (rolloutNeedsCommercialRights(control.rollout)) {
    const primary = findSeoProvider(primarySeoProviderId("keyword_metrics", control));
    if (primary && licences.get(primary.id)?.commercialUse !== "permitted") add("commercial_rights_unverified", "critical", primary.id, null);
  }
  const status = checks.some((check) => check.level === "critical") ? "critical" : checks.length ? "warning" : "ok";
  return { status, stage: control.rollout?.stage ?? null, at: now.toISOString(), checks };
}

/** Tells the platform administrators, each problem at most once a day. */
export async function alertSeoHealth(now = new Date()): Promise<SeoHealth> {
  const health = await seoHealth(now);
  if (health.status === "ok") return health;
  const emails = getEnv("PLATFORM_ADMIN_EMAILS", "").split(",").map((email) => email.trim().toLowerCase()).filter(Boolean);
  const admins = emails.length ? await prisma.studioUser.findMany({ where: { email: { in: emails }, oidcIssuer: null, status: "active" }, select: { id: true, tenantId: true } }) : [];
  for (const check of health.checks) {
    structuredEvent("seo.alert", check, check.level === "critical" ? "error" : "warn");
    for (const admin of admins) {
      await notify({
        tenantId: admin.tenantId, userId: admin.id, category: "operations", severity: check.level === "critical" ? "error" : "warning", entityType: "seo_health", actionUrl: "/studio/admin/seo",
        title: "Operaciones SEO necesita atención", message: [check.code, check.subject, check.value].filter((part) => part !== null).join(" · "),
        dedupeKey: `seo.alert.${admin.id}.${check.code}.${check.subject ?? ""}`, dedupeWindowMs: 24 * 3_600_000,
      }).catch(() => undefined);
    }
  }
  return health;
}