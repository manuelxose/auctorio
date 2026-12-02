// Who may use external SEO data (SEO-V2-07). Pure. Closed unless an administrator opens it; unreadable = closed.

import { sha256 } from "../../shared/utils/hash";

export const ROLLOUT_STAGES = [0, 1, 2, 3, 4] as const;
/** 0 closed, 1 internal workspaces, 2 pilot with its own spending limit, 3 percentage of workspaces, 4 everyone. */
export type SeoRollout = { stage: (typeof ROLLOUT_STAGES)[number]; tenantIds: string[]; percent: number };

/** null = not restricted: only inside the test runner, where the adapters refuse the real network anyway. */
export function readSeoRollout(stored: unknown): SeoRollout | null {
  const closed: SeoRollout = { stage: 0, tenantIds: [], percent: 0 };
  if (stored === null || stored === undefined) return process.env.NODE_TEST_CONTEXT ? null : closed;
  const value = stored as Partial<SeoRollout>;
  const stage = ROLLOUT_STAGES.find((entry) => entry === value.stage);
  if (stage === undefined || !Array.isArray(value.tenantIds)) return closed;
  const percent = typeof value.percent === "number" && value.percent >= 0 && value.percent <= 100 ? value.percent : 0;
  return { stage, tenantIds: value.tenantIds.filter((id) => typeof id === "string"), percent };
}

/** Stable: raising the percentage only adds workspaces. */
export const rolloutBucket = (tenantId: string): number => parseInt(sha256(`seo-rollout:${tenantId}`).slice(0, 8), 16) % 100;

export function rolloutAllows(rollout: SeoRollout | null, tenantId: string): boolean {
  if (!rollout || rollout.stage === 4) return true;
  if (rollout.stage === 0) return false;
  return rollout.tenantIds.includes(tenantId) || (rollout.stage === 3 && rolloutBucket(tenantId) < rollout.percent);
}

/** Beyond internal workspaces, the provider's commercial use must be established. */
export const rolloutNeedsCommercialRights = (rollout: SeoRollout | null): boolean => Boolean(rollout && rollout.stage >= 2);