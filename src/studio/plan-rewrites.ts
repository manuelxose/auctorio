// Rewrite slots: the share of a plan (SitePlanningSettings.rewriteShare) filled with fresh crawled source items
// (premieres, releases, news) instead of SEO keywords. The rest of the slots follow the keyword flow.

import type { Prisma } from "@prisma/client";
import { getPrismaClient } from "../infrastructure/db/prisma";
import { enqueueSourceEnrichment } from "../infrastructure/queue/producer";
import { structuredEvent } from "../shared/utils/logger";
import { selectCandidates } from "./planner";
import type { PlanSlot } from "./plan-slots";

const prisma = getPrismaClient();

/** How many of `slots` go to rewrites: never all of them, so every run still plans by search demand. Pure. */
export function rewriteSlotCount(slots: number, share: number): number {
  if (slots < 2 || share <= 0) return 0;
  return Math.min(slots - 1, Math.round((slots * Math.min(100, share)) / 100));
}

export type RewriteFill = { rewritten: number; rest: PlanSlot[] };

/**
 * Creates the plan items for the rewrite slots and returns the slots still to plan by keyword.
 * News ages fast: rewrites take the earliest slots. Too few candidates → those slots go back to the keyword flow.
 */
export async function fillRewriteSlots(input: { tenantId: string; siteId: string; planId: string; slots: PlanSlot[] }): Promise<RewriteFill> {
  const settings = await prisma.sitePlanningSettings.findUnique({ where: { siteId: input.siteId }, select: { rewriteShare: true } });
  const want = rewriteSlotCount(input.slots.length, settings?.rewriteShare ?? 0);
  if (!want) return { rewritten: 0, rest: input.slots };
  const policy = await prisma.automationPolicy.findFirst({ where: { tenantId: input.tenantId, siteId: input.siteId } });
  const ids = policy ? await selectCandidates(policy, input.tenantId, want, { requireAutoGenerate: false }) : [];
  if (!ids.length) {
    structuredEvent("editorial_plan.rewrites.none", { tenantId: input.tenantId, siteId: input.siteId, planId: input.planId, wanted: want, policy: Boolean(policy) });
    return { rewritten: 0, rest: input.slots };
  }
  const items = await prisma.sourceItem.findMany({
    where: { id: { in: ids }, tenantId: input.tenantId },
    select: { id: true, title: true, description: true, canonicalUrl: true, sourceUrl: true, score: true, sourceId: true, categories: true, source: { select: { name: true, trustScore: true } } },
  });
  const byId = new Map(items.map((item) => [item.id, item]));
  const ordered = ids.map((id) => byId.get(id)).filter((item): item is NonNullable<typeof item> => Boolean(item));
  const slots = [...input.slots].sort((a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime());
  const taken = new Set<PlanSlot>();
  await prisma.$transaction(async (tx) => {
    for (const [index, item] of ordered.entries()) {
      const slot = slots[index];
      const url = item.canonicalUrl ?? item.sourceUrl ?? null;
      const sourceName = item.source?.name ?? "fuente";
      // Claim first: another plan or the news lane may have taken it meanwhile.
      const claimed = await tx.sourceItem.updateMany({ where: { id: item.id, tenantId: input.tenantId, processingStatus: "candidate" }, data: { processingStatus: "selected" } });
      if (claimed.count !== 1) continue;
      taken.add(slot);
      await tx.editorialPlanItem.create({
        data: {
          tenantId: input.tenantId,
          planId: input.planId,
          siteId: input.siteId,
          sourceItemId: item.id,
          title: item.title,
          workingTitle: item.title,
          topic: item.title,
          channel: "website",
          scheduledFor: slot.scheduledFor,
          newsOrEvergreen: "news",
          contentType: "news",
          freshnessRequirement: "high",
          primaryKeyword: null,
          opportunityScore: item.score === null ? null : Math.round(item.score * 100),
          confidence: item.source?.trustScore ?? 0.5,
          rationale: `Reescritura de ${sourceName}: noticia reciente de una fuente activa del sitio.${url ? ` Original: ${url}` : ""}`,
          sourceEvidence: url ? ([{ title: item.title, url, sourceId: item.sourceId, itemId: item.id, trustScore: Math.round((item.source?.trustScore ?? 0.5) * 100) }] as Prisma.InputJsonArray) : undefined,
          status: "proposed",
          metadata: { selection: { source: "source", researchId: null, score: item.score === null ? null : Math.round(item.score * 100), rank: index + 1, intent: "informational", parts: null, origin: { kind: "source", value: sourceName }, metrics: "unmeasured", metricsAt: null } } as Prisma.InputJsonObject,
        },
      });
    }
  });
  // Full article text before it is written; production reads it again inline if the worker has not run yet.
  for (const item of ordered) await enqueueSourceEnrichment(input.tenantId, item.id).catch(() => undefined);
  structuredEvent("editorial_plan.rewrites.filled", { tenantId: input.tenantId, siteId: input.siteId, planId: input.planId, wanted: want, filled: taken.size });
  return { rewritten: taken.size, rest: input.slots.filter((slot) => !taken.has(slot)) };
}
