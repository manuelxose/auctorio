import type { Prisma, SocialChannel } from "@prisma/client";
import { getPrismaClient } from "../infrastructure/db/prisma";
import { structuredEvent } from "../shared/utils/logger";
import { writeAudit } from "./audit";
import { loadSocialPostRows, scoreRows, groupKeyOf, FIGURES, type SocialPostRow } from "./social-analytics";
import { expectedMetricFor, getStrategyLevel, resolveSocialStrategy, saveStrategyLevel } from "./social-strategy";
import { OPTIMIZABLE_DIMENSIONS, SOCIAL_CHANNELS, type OptimizableDimension, type ResolvedSocialStrategy, type SocialStrategyConfig, type SocialStrategyPatch } from "./social-types";

const prisma = getPrismaClient();

/** A weight is left alone when the option is less than this far from the channel mean. */
export const MIN_RELATIVE_DIFFERENCE = 0.05;
const MAX_SHIFT_CAP = 0.5;
const WINDOW_DAYS = 90;
const DAY_MS = 86_400_000;

export type OptimizationChange = { id: string; from: number; to: number };
export type OptimizationEvidence = {
  metric: string;
  channelMean: number;
  options: Array<{ id: string; samples: number; score: number; shrunk: number; relative: number }>;
  /** The strategy versions the proposal was computed from; the proposal is stale once they differ. */
  versions?: ResolvedSocialStrategy["versions"];
};
export type OptimizationProposal = { changes: OptimizationChange[]; evidence: OptimizationEvidence };

/**
 * Weights of one dimension moved toward what performs better. Pure.
 * Each option with at least `minSamples` posts is compared with the mean of the whole channel (small samples are
 * shrunk toward it). A weight moves at most `maxShift` of its value, stays positive, and the total is kept by
 * scaling the larger side of the moves down. Null when fewer than two options have enough posts or nothing differs.
 */
export function proposeOptimization(input: {
  metric?: string;
  current: Array<{ id: string; weight: number }>;
  performance: Array<{ id: string; samples: number; score: number }>;
  minSamples: number;
  maxShift: number;
}): OptimizationProposal | null {
  const maxShift = Math.min(Math.max(input.maxShift, 0), MAX_SHIFT_CAP);
  const totalSamples = input.performance.reduce((total, option) => total + option.samples, 0);
  if (maxShift === 0 || totalSamples === 0) return null;
  const channelMean = input.performance.reduce((total, option) => total + option.score * option.samples, 0) / totalSamples;
  if (!(channelMean > 0)) return null;
  const weights = new Map(input.current.map((option) => [option.id, option.weight]));
  const eligible = input.performance.filter((option) => option.samples >= Math.max(1, input.minSamples) && (weights.get(option.id) ?? 0) > 0);
  if (eligible.length < 2) return null;

  const options = eligible.map((option) => {
    // Shrink toward the mean with minSamples as the prior: an option that just reached it counts half its own score, half the mean.
    const k = Math.max(1, input.minSamples);
    const shrunk = (option.samples * option.score + k * channelMean) / (option.samples + k);
    return { id: option.id, samples: option.samples, score: option.score, shrunk, relative: shrunk / channelMean - 1 };
  });
  const deltas = new Map<string, number>();
  for (const option of options) {
    if (Math.abs(option.relative) < MIN_RELATIVE_DIFFERENCE) continue;
    const weight = weights.get(option.id)!;
    deltas.set(option.id, weight * Math.min(Math.max(option.relative, -maxShift), maxShift));
  }
  const gain = [...deltas.values()].filter((delta) => delta > 0).reduce((total, delta) => total + delta, 0);
  const loss = -[...deltas.values()].filter((delta) => delta < 0).reduce((total, delta) => total + delta, 0);
  const balanced = Math.min(gain, loss);
  if (balanced <= 0) return null;
  const changes: OptimizationChange[] = [];
  for (const [id, delta] of deltas) {
    const scaled = delta > 0 ? delta * (balanced / gain) : delta * (balanced / loss);
    const from = weights.get(id)!;
    if (Math.abs(scaled) > 1e-9) changes.push({ id, from, to: from + scaled });
  }
  return changes.length ? { changes, evidence: { metric: input.metric ?? "engagement_rate", channelMean, options } } : null;
}

// ────────────────────────────────────────────────────────────── Running it

type Weighted = { id: string; weight: number };

const ROW_DIMENSION: Record<OptimizableDimension, "intent" | "pillar" | "format"> = { intents: "intent", pillars: "pillar", formats: "format" };

/** The figure of the primary objective when it is one the networks report; engagement rate otherwise. */
function objectiveMetric(config: SocialStrategyConfig): string {
  const metric = expectedMetricFor(config, config.objectives.primary);
  return (FIGURES as readonly string[]).includes(metric) ? metric : "engagement_rate";
}

function applyChanges(options: Weighted[], changes: OptimizationChange[]): Weighted[] {
  const to = new Map(changes.map((change) => [change.id, change.to]));
  return options.map((option) => ({ ...option, weight: to.get(option.id) ?? option.weight }));
}

/** The only patch the optimizer can write: one weighted section of the allowed dimensions. */
function patchFor(dimension: OptimizableDimension, config: SocialStrategyConfig, changes: OptimizationChange[]): SocialStrategyPatch {
  if (!(OPTIMIZABLE_DIMENSIONS as readonly string[]).includes(dimension)) throw new Error(`optimization_dimension_not_allowed: ${dimension}`);
  return { [dimension]: applyChanges(config[dimension] as Weighted[], changes) } as SocialStrategyPatch;
}

async function applyToStrategy(tenantId: string, siteId: string, channel: SocialChannel, dimension: OptimizableDimension, changes: OptimizationChange[], userId: string | null, note: string) {
  const scope = { level: "channel", siteId, channel } as const;
  const { config } = await resolveSocialStrategy(tenantId, siteId, { channel });
  const stored = await getStrategyLevel(tenantId, scope);
  return saveStrategyLevel(tenantId, scope, { ...(stored?.patch ?? {}), ...patchFor(dimension, config, changes) }, { userId, note, source: "optimizer" });
}

const sameVersions = (a: ResolvedSocialStrategy["versions"], b: ResolvedSocialStrategy["versions"]) =>
  a.length === b.length && a.every((item) => b.some((other) => other.scopeKey === item.scopeKey && other.version === item.version));

export type OptimizationRunResult = { created: Array<{ id: string; channel: SocialChannel; status: string }> };

export async function runSocialOptimization(tenantId: string, siteId: string, now: Date = new Date()): Promise<OptimizationRunResult> {
  const created: OptimizationRunResult["created"] = [];
  for (const channel of SOCIAL_CHANNELS) {
    const strategy = await resolveSocialStrategy(tenantId, siteId, { channel });
    const { mode, minSamples, cooldownDays, maxShift } = strategy.config.optimization;
    if (mode === "disabled") continue;
    // One at a time: a pending proposal waits for a person, and a recent one (any outcome but stale) starts the cooldown.
    const blocking = await prisma.socialOptimization.findFirst({
      where: {
        tenantId, siteId, channel,
        OR: [{ status: "pending" }, { status: { not: "expired" }, createdAt: { gt: new Date(now.getTime() - cooldownDays * DAY_MS) } }],
      },
      select: { id: true },
    });
    if (blocking) continue;

    const rows = await loadSocialPostRows(tenantId, siteId, { channel, from: new Date(now.getTime() - WINDOW_DAYS * DAY_MS), to: now });
    const metric = objectiveMetric(strategy.config);
    const best = bestProposal(rows, strategy.config, metric, minSamples, maxShift) ?? (metric === "engagement_rate" ? null : bestProposal(rows, strategy.config, "engagement_rate", minSamples, maxShift));
    if (!best) continue;
    const { dimension, proposal } = best;
    const evidence = { ...proposal.evidence, versions: strategy.versions };
    const versionFrom = strategy.versions.reduce((total, item) => total + item.version, 0);
    const base = { tenantId, siteId, channel, dimension, changes: proposal.changes as unknown as Prisma.InputJsonValue, evidence: evidence as unknown as Prisma.InputJsonValue, strategyVersionFrom: versionFrom };
    let record;
    if (mode === "autonomous") {
      const saved = await applyToStrategy(tenantId, siteId, channel, dimension, proposal.changes, null, `Optimización automática de ${dimension}`);
      record = await prisma.socialOptimization.create({ data: { ...base, status: "applied", strategyVersionTo: saved.version, decidedAt: now } });
    } else {
      record = await prisma.socialOptimization.create({ data: { ...base, status: mode === "approval" ? "pending" : "recommended" } });
    }
    created.push({ id: record.id, channel, status: record.status });
  }
  return { created };
}

function bestProposal(rows: SocialPostRow[], config: SocialStrategyConfig, metric: string, minSamples: number, maxShift: number): { dimension: OptimizableDimension; proposal: OptimizationProposal } | null {
  let best: { dimension: OptimizableDimension; proposal: OptimizationProposal; size: number } | null = null;
  for (const dimension of OPTIMIZABLE_DIMENSIONS) {
    const key = ROW_DIMENSION[dimension];
    const current = (config[dimension] as Weighted[]).map(({ id, weight }) => ({ id, weight }));
    const performance = current.flatMap((option) => {
      const score = scoreRows(rows.filter((row) => groupKeyOf(row, key) === option.id), metric);
      return score ? [{ id: option.id, ...score }] : [];
    });
    const proposal = proposeOptimization({ metric, current, performance, minSamples, maxShift });
    const size = proposal?.changes.reduce((total, change) => total + Math.abs(change.to - change.from), 0) ?? 0;
    if (proposal && (!best || size > best.size)) best = { dimension, proposal, size };
  }
  return best && { dimension: best.dimension, proposal: best.proposal };
}

/** A person decides a proposal. Applying one computed from an older strategy marks it "expired" instead. */
export async function decideOptimization(tenantId: string, id: string, decision: "apply" | "reject", userId: string | null): Promise<{ status: "applied" | "rejected" | "expired"; version?: number }> {
  const record = await prisma.socialOptimization.findFirst({ where: { id, tenantId } });
  if (!record) throw new Error("optimization_not_found");
  if (record.status !== "pending" && record.status !== "recommended") throw new Error("optimization_not_decidable");
  const decidable = { id, tenantId, status: { in: ["pending", "recommended"] } };
  const decided = { decidedByUserId: userId, decidedAt: new Date() };
  const audit = (status: string) => writeAudit({ tenantId, actorType: "user", actorUserId: userId, action: `social.optimization.${status}`, entityType: "social_optimization", entityId: id, metadata: { dimension: record.dimension, channel: record.channel } });

  if (decision === "reject") {
    await prisma.socialOptimization.updateMany({ where: decidable, data: { status: "rejected", ...decided } });
    await audit("rejected");
    return { status: "rejected" };
  }
  const channel = record.channel;
  const dimension = record.dimension as OptimizableDimension;
  if (!channel || !(OPTIMIZABLE_DIMENSIONS as readonly string[]).includes(dimension)) throw new Error("optimization_not_decidable");
  const { versions } = await resolveSocialStrategy(tenantId, record.siteId, { channel });
  const from = (record.evidence as { versions?: ResolvedSocialStrategy["versions"] } | null)?.versions;
  if (!from || !sameVersions(from, versions)) {
    await prisma.socialOptimization.updateMany({ where: decidable, data: { status: "expired" } });
    return { status: "expired" };
  }
  const saved = await applyToStrategy(tenantId, record.siteId, channel, dimension, record.changes as unknown as OptimizationChange[], userId, `Optimización de ${dimension} aprobada`);
  await prisma.socialOptimization.updateMany({ where: decidable, data: { status: "applied", strategyVersionTo: saved.version, ...decided } });
  await audit("applied");
  return { status: "applied", version: saved.version };
}

const lastRun = new Map<string, number>();

/** From the metrics sync: every site that published recently gets one optimization pass a day (per process). */
export async function runDailySocialOptimizations(now: Date = new Date()): Promise<void> {
  const recent = await prisma.publication.findMany({
    where: { status: "published", socialContentId: { not: null }, publishedAt: { gte: new Date(now.getTime() - WINDOW_DAYS * DAY_MS) } },
    select: { tenantId: true, socialContent: { select: { project: { select: { siteId: true } } } } },
    distinct: ["tenantId", "projectId"],
    take: 500,
  });
  const sites = new Map(recent.flatMap((item) => (item.socialContent ? [[item.socialContent.project.siteId, item.tenantId] as const] : [])));
  for (const [siteId, tenantId] of sites) {
    if (now.getTime() - (lastRun.get(siteId) ?? 0) < DAY_MS) continue;
    lastRun.set(siteId, now.getTime());
    await runSocialOptimization(tenantId, siteId, now).catch((error) => structuredEvent("social.optimization.failed", { siteId, error: error instanceof Error ? error.message : String(error) }, "warn"));
  }
}
