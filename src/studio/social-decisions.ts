import type { Prisma, SocialChannel } from "@prisma/client";
import { getPrismaClient } from "../infrastructure/db/prisma";
import type { DecisionKind, SocialDecisionSnapshot } from "./social-types";

const prisma = getPrismaClient();

export type RecordDecisionInput = {
  tenantId: string;
  siteId: string;
  channel: SocialChannel;
  kind: DecisionKind;
  /** One Spanish sentence a person can read without opening the snapshot. */
  summary: string;
  snapshot: SocialDecisionSnapshot;
  socialContentId?: string | null;
  planItemId?: string | null;
  publicationId?: string | null;
  actorUserId?: string | null;
};

/** Append-only: the database refuses updates. Pass the transaction client when the change it explains has one. */
export async function recordDecision(input: RecordDecisionInput, tx: Prisma.TransactionClient = prisma) {
  const { snapshot, ...row } = input;
  return tx.socialDecision.create({ data: { ...row, snapshot: snapshot as unknown as Prisma.InputJsonValue } });
}

/** Newest first. A post also shows the decisions taken on its plan item before the post existed. */
export async function listDecisions(tenantId: string, filter: { socialContentId?: string; planItemId?: string; siteId?: string; limit?: number }) {
  const { socialContentId, siteId, limit = 100 } = filter;
  const planItemId = filter.planItemId
    ?? (socialContentId ? (await prisma.socialContent.findFirst({ where: { id: socialContentId, tenantId }, select: { planItemId: true } }))?.planItemId : null);
  const subject = [...(socialContentId ? [{ socialContentId }] : []), ...(planItemId ? [{ planItemId }] : [])];
  return prisma.socialDecision.findMany({
    where: { tenantId, ...(siteId ? { siteId } : {}), ...(subject.length ? { OR: subject } : {}) },
    orderBy: { createdAt: "desc" },
    take: Math.min(limit, 200),
  });
}
