import { getPrismaClient } from "../infrastructure/db/prisma";
import { computeTextCost, evaluateAiSpend, recordStructuredSpend } from "./cost-budgets";
import type { SocialStrategyConfig } from "./social-types";

const prisma = getPrismaClient();

/** Spend of this site on social AI is recorded with this content type, so the limits below can add it up. */
export const SOCIAL_SPEND_KIND = "social";

export type SocialBudgetDecision = { allowed: boolean; reason: string | null; modelOverride?: string; todayUsd: number; monthUsd: number };

async function socialSpendSince(tenantId: string, siteId: string, since: Date): Promise<number> {
  const aggregate = await prisma.aiSpendEvent.aggregate({
    where: { tenantId, siteId, contentType: SOCIAL_SPEND_KIND, createdAt: { gte: since } },
    _sum: { costUsd: true },
  });
  return aggregate._sum.costUsd ?? 0;
}

/**
 * The strategy's own limits first (this site's social spend), then the workspace budgets that apply to every
 * AI call. Nothing is called here; the caller stops before the model when `allowed` is false.
 */
export async function checkSocialBudget(
  tenantId: string,
  siteId: string,
  budget: SocialStrategyConfig["budget"],
  estimateUsd: number,
): Promise<SocialBudgetDecision> {
  const now = new Date();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [todayUsd, monthUsd] = await Promise.all([socialSpendSince(tenantId, siteId, dayStart), socialSpendSince(tenantId, siteId, monthStart)]);
  const money = (value: number) => value.toFixed(4);

  if (budget.dailyUsd !== null && todayUsd + estimateUsd > budget.dailyUsd) {
    return { allowed: false, todayUsd, monthUsd, reason: `Se alcanzó el límite diario de IA para redes en este sitio (${money(todayUsd)} de ${money(budget.dailyUsd)} USD).` };
  }
  if (budget.monthlyUsd !== null && monthUsd + estimateUsd > budget.monthlyUsd) {
    return { allowed: false, todayUsd, monthUsd, reason: `Se alcanzó el límite mensual de IA para redes en este sitio (${money(monthUsd)} de ${money(budget.monthlyUsd)} USD).` };
  }
  const workspace = await evaluateAiSpend({ tenantId, siteId, contentType: SOCIAL_SPEND_KIND, kind: SOCIAL_SPEND_KIND, estimatedCostUsd: estimateUsd });
  if (!workspace.allowed) {
    return { allowed: false, todayUsd, monthUsd, reason: `El presupuesto de IA del workspace no permite esta llamada. ${workspace.reason}`.trim() };
  }
  return { allowed: true, reason: null, todayUsd, monthUsd, ...(workspace.modelOverride ? { modelOverride: workspace.modelOverride } : {}) };
}

type Attempt = { provider: string; model: string; usage?: { promptTokens?: number; completionTokens?: number } };

/** Every attempt of a call was billed, valid or not. Returns what it cost, for the post's decision. */
export async function recordSocialSpend(tenantId: string, siteId: string, attempts: Attempt[]): Promise<{ costUsd: number; tokensInput: number; tokensOutput: number }> {
  await recordStructuredSpend({ tenantId, siteId, kind: SOCIAL_SPEND_KIND }, attempts);
  return attempts.reduce(
    (total, { usage, model }) => ({
      costUsd: total.costUsd + (usage ? computeTextCost(usage, model) : 0),
      tokensInput: total.tokensInput + (usage?.promptTokens ?? 0),
      tokensOutput: total.tokensOutput + (usage?.completionTokens ?? 0),
    }),
    { costUsd: 0, tokensInput: 0, tokensOutput: 0 },
  );
}
