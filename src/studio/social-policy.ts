import { Prisma } from "@prisma/client";
import type { AutomationPolicy, PublishingAccount, SocialChannel, SocialContentType } from "@prisma/client";
import { getPrismaClient } from "../infrastructure/db/prisma";
import { getBooleanEnv, getEnv, isProductionEnv } from "../shared/utils/env";
import { writeAudit } from "./audit";
import { recordDecision } from "./social-decisions";
import { normalizeAutomationMode } from "./automation-mode";
import { localDateInZone, nextLocalDate, zonedTimeToUtc } from "./plan-slots";
import { checkSocialBudget } from "./social-budget";
import { supportsFormat, supportsFormatWithAnyProvider } from "./social-capabilities";
import { computeConnectionState } from "./social-connections";
import type { SocialConnectionState } from "./social-provider";
import { assertSite, resolveSocialStrategy } from "./social-strategy";
import {
  blocker, CHANNEL_MODES, SOCIAL_CHANNELS,
  type BlockerCode, type ChannelMode, type EffectiveChannelPolicy, type EffectiveMode, type SocialBlocker,
} from "./social-types";
import { listWorkerHeartbeats } from "./worker-health";

const prisma = getPrismaClient();

export type PolicyRow = Pick<AutomationPolicy,
  "enabled" | "state" | "mode" | "autoGenerate" | "autoApprove" | "autoSchedule" | "autoPublish" | "timezone"
  | "xPostsPerDay" | "instagramPostsPerDay" | "socialPostsPerHour" | "maximumDailySocial"
  | "emergencyStopAt" | "emergencyStopReason">;

export type PolicyAccount = { id: string; displayName: string; provider: string; state: SocialConnectionState; hasCredentials: boolean };
export type ChannelModes = Partial<Record<SocialChannel, ChannelMode>>;

export type ResolveChannelPolicyInput = {
  siteId: string;
  channel: SocialChannel;
  sitePolicy: PolicyRow | null;
  /** The workspace-wide row (siteId null). */
  workspacePolicy: PolicyRow | null;
  channelModes: ChannelModes;
  reviewPending: boolean;
  account: PolicyAccount | null;
  capabilityAvailable: boolean;
  workerHealthy: boolean;
  /** Real published posts: this channel today, every social channel today, every social channel in the last hour. */
  counts: { channelToday: number; allToday: number; allLastHour: number };
  /** Strategy cadence.maxPerDay for the channel. */
  strategyMaxPerDay: number | null;
  /** Finished attempts of the account, newest first. */
  recentAttempts: Array<{ status: "succeeded" | "failed"; finishedAt: Date }>;
  budgetAllowed: boolean;
  dryRun: boolean;
  now: Date;
};

const CIRCUIT_ATTEMPTS = 3;
const CIRCUIT_WINDOW_MS = 60 * 60_000;
/** Codes that only matter to what the engine writes, never to sending a post that already exists. */
const GENERATION_ONLY: BlockerCode[] = ["policy_review_pending", "budget_exhausted"];
const SCHEDULING_CODES: BlockerCode[] = [
  "emergency_stop", "global_paused", "channel_disabled", "account_missing", "account_disabled", "account_expired",
  "account_permissions", "account_error", "credentials_missing", "capability_unsupported",
];
const GENERATION_CODES: BlockerCode[] = ["emergency_stop", "global_paused", "channel_disabled", "policy_review_pending", "budget_exhausted"];
const ACCOUNT_CODES: BlockerCode[] = ["account_missing", "account_disabled", "account_expired", "account_permissions", "account_error", "credentials_missing"];

const ACCOUNT_STATE_CODE: Record<Exclude<SocialConnectionState, "connected">, BlockerCode> = {
  not_connected: "account_missing",
  connecting: "account_missing",
  disabled: "account_disabled",
  expired: "account_expired",
  permissions_required: "account_permissions",
  provider_error: "account_error",
};

/** A site without a policy row, or with a disabled one, is manual. The site row wins over the workspace one. */
export function siteModeOf(sitePolicy: PolicyRow | null, workspacePolicy: PolicyRow | null): "manual" | "assisted" | "autopilot" {
  const row = sitePolicy ?? workspacePolicy;
  return !row || !row.enabled ? "manual" : normalizeAutomationMode(row.mode, row);
}

function limitOf(...values: Array<number | null | undefined>): number | null {
  const set = values.filter((value): value is number => typeof value === "number");
  return set.length ? Math.min(...set) : null;
}

/** Pure: every input is data. Does not read the database, the clock or the environment. */
export function resolveChannelPolicy(input: ResolveChannelPolicyInput): EffectiveChannelPolicy {
  const { sitePolicy, workspacePolicy, channel, account, counts, now } = input;
  const globalMode = siteModeOf(sitePolicy, workspacePolicy);
  const configuredMode = input.channelModes[channel] ?? "inherit";
  const effectiveMode: EffectiveMode = configuredMode === "inherit" ? globalMode : configuredMode;
  const automationEnabled = effectiveMode === "assisted" || effectiveMode === "autopilot";
  const quotaRow = sitePolicy ?? workspacePolicy;

  const codes: BlockerCode[] = [];
  if (sitePolicy?.emergencyStopAt || workspacePolicy?.emergencyStopAt) codes.push("emergency_stop");
  if (effectiveMode === "disabled") codes.push("channel_disabled");
  if (sitePolicy?.state === "paused" || workspacePolicy?.state === "paused") codes.push("global_paused");
  if (effectiveMode === "manual") codes.push("channel_manual");
  if (automationEnabled && input.reviewPending) codes.push("policy_review_pending");

  const accountOperational = Boolean(account && account.state === "connected" && account.hasCredentials);
  if (effectiveMode !== "disabled") {
    if (!account) codes.push("account_missing");
    else if (account.state !== "connected") codes.push(ACCOUNT_STATE_CODE[account.state]);
    else if (!account.hasCredentials) codes.push("credentials_missing");
    if (!input.capabilityAvailable) codes.push("capability_unsupported");
  }

  // Derived, no stored flag: three failures in a row on this account, the last one recent.
  const last = input.recentAttempts.slice(0, CIRCUIT_ATTEMPTS);
  if (last.length === CIRCUIT_ATTEMPTS && last.every((attempt) => attempt.status === "failed")
    && now.getTime() - last[0].finishedAt.getTime() < CIRCUIT_WINDOW_MS) codes.push("circuit_open");

  const channelQuota = channel === "x" ? quotaRow?.xPostsPerDay : channel === "instagram" ? quotaRow?.instagramPostsPerDay : null;
  const dailyLimit = limitOf(channelQuota, input.strategyMaxPerDay);
  if ((dailyLimit !== null && counts.channelToday >= dailyLimit)
    || (quotaRow && counts.allToday >= quotaRow.maximumDailySocial)) codes.push("daily_quota_reached");
  if (quotaRow && counts.allLastHour >= quotaRow.socialPostsPerHour) codes.push("hourly_quota_reached");

  if (!input.budgetAllowed) codes.push("budget_exhausted");
  if (!input.workerHealthy) codes.push("worker_unhealthy");
  if (input.dryRun) codes.push("dry_run_active");

  const blockers = codes.map(blocker);
  const hit = (list: BlockerCode[]) => codes.some((code) => list.includes(code));
  const stops = (list: BlockerCode[]) => codes.some((code) => list.includes(code) && blocker(code).severity !== "info");
  // Rule 4: only a channel told by hand to stay "assisted" writes without somewhere to publish.
  const needsAccount = configuredMode !== "assisted" && hit(ACCOUNT_CODES);

  return {
    siteId: input.siteId,
    channel,
    globalMode,
    configuredMode,
    effectiveMode,
    source: configuredMode === "inherit" ? "global" : "channel",
    automationEnabled,
    generationAuthorized: automationEnabled && !stops(GENERATION_CODES) && !needsAccount,
    publicationAuthorized: automationEnabled && !blockers.some((item) => item.severity !== "info" && !GENERATION_ONLY.includes(item.code)),
    autoApprove: effectiveMode === "autopilot",
    accountConnected: account !== null,
    accountOperational,
    capabilityAvailable: input.capabilityAvailable,
    schedulingEligible: automationEnabled && !stops(SCHEDULING_CODES),
    workerHealthy: input.workerHealthy,
    publicationBlocked: blockers.some((item) => item.severity === "all"),
    account: account ? { id: account.id, displayName: account.displayName, provider: account.provider } : null,
    blockers,
  };
}

// ---------------------------------------------------------------- loading

function parseChannelModes(value: unknown): ChannelModes {
  const out: ChannelModes = {};
  if (!value || typeof value !== "object") return out;
  for (const channel of SOCIAL_CHANNELS) {
    const mode = (value as Record<string, unknown>)[channel];
    if (typeof mode === "string" && (CHANNEL_MODES as readonly string[]).includes(mode)) out[channel] = mode as ChannelMode;
  }
  return out;
}

export function toPolicyAccount(account: PublishingAccount): PolicyAccount {
  const managed = account.provider === "ayrshare" && Boolean(account.providerProfileId);
  const direct = Boolean(account.credentialsCiphertext) || Boolean(account.credentialsRef && getEnv(account.credentialsRef, "").trim());
  return { id: account.id, displayName: account.displayName, provider: account.provider, state: computeConnectionState(account), hasCredentials: managed || direct };
}

/** The account a channel of a site would publish with: the site's own first, an operational one before a broken one. */
export async function pickSocialAccount(tenantId: string, siteId: string, channel: SocialChannel, accountId?: string) {
  const rows = await prisma.publishingAccount.findMany({
    where: { tenantId, platform: channel, enabled: true, OR: [{ siteId }, { siteId: null }], ...(accountId ? { id: accountId } : {}) },
    orderBy: [{ siteId: { sort: "desc", nulls: "last" } }, { createdAt: "asc" }],
  });
  return rows.find((row) => computeConnectionState(row) === "connected") ?? rows[0] ?? null;
}

const REAL_POST = { OR: [{ externalId: null }, { NOT: { externalId: { startsWith: "dryrun-" } } }] };

function dayStartOf(row: PolicyRow | null, now: Date): Date {
  const timezone = row?.timezone || "UTC";
  try {
    return zonedTimeToUtc(localDateInZone(now, timezone), "00:00", timezone);
  } catch {
    return zonedTimeToUtc(localDateInZone(now, "UTC"), "00:00", "UTC");
  }
}

async function workerIsHealthy(): Promise<boolean> {
  if (!isProductionEnv()) return true;
  return (await listWorkerHeartbeats()).some((row) => row.name === "social" && row.status === "running" && !row.stale);
}

/** Everything the pure resolver needs, read with the tenant on every query. */
async function loadAndResolve(
  tenantId: string,
  siteId: string,
  channel: SocialChannel,
  opts: { contentType?: SocialContentType; now?: Date; account?: PublishingAccount | null } = {},
): Promise<EffectiveChannelPolicy> {
  const now = opts.now ?? new Date();
  const [rows, settings, picked, strategy] = await Promise.all([
    prisma.automationPolicy.findMany({ where: { tenantId, OR: [{ siteId }, { siteId: null }] } }),
    prisma.siteSocialSettings.findFirst({ where: { tenantId, siteId }, select: { channelModes: true, policyReviewPending: true } }),
    opts.account === undefined ? pickSocialAccount(tenantId, siteId, channel) : Promise.resolve(opts.account),
    resolveSocialStrategy(tenantId, siteId, { channel }),
  ]);
  const sitePolicy = rows.find((row) => row.siteId === siteId) ?? null;
  const workspacePolicy = rows.find((row) => row.siteId === null) ?? null;
  const quotaRow = sitePolicy ?? workspacePolicy;
  const dayStart = dayStartOf(quotaRow, now);
  const published = { tenantId, siteId, status: "published" as const, ...REAL_POST };
  const [channelToday, allToday, allLastHour, attempts, budget] = await Promise.all([
    prisma.publication.count({ where: { ...published, channel, publishedAt: { gte: dayStart } } }),
    prisma.publication.count({ where: { ...published, channel: { in: [...SOCIAL_CHANNELS] }, publishedAt: { gte: dayStart } } }),
    prisma.publication.count({ where: { ...published, channel: { in: [...SOCIAL_CHANNELS] }, publishedAt: { gte: new Date(now.getTime() - 3_600_000) } } }),
    picked
      ? prisma.publicationAttempt.findMany({
        // A post stopped by the gate never reached the network: it says nothing about the account's health.
        where: { tenantId, publication: { accountId: picked.id }, status: { in: ["succeeded", "failed"] }, finishedAt: { not: null }, OR: [{ errorClass: null }, { errorClass: { not: "release_blocked" } }] },
        orderBy: { finishedAt: "desc" },
        take: CIRCUIT_ATTEMPTS,
        select: { status: true, finishedAt: true },
      })
      : Promise.resolve([]),
    checkSocialBudget(tenantId, siteId, strategy.config.budget, 0),
  ]);
  const provider = picked?.provider ?? null;
  return resolveChannelPolicy({
    siteId,
    channel,
    sitePolicy,
    workspacePolicy,
    channelModes: parseChannelModes(settings?.channelModes),
    reviewPending: settings?.policyReviewPending ?? false,
    account: picked ? toPolicyAccount(picked) : null,
    capabilityAvailable: opts.contentType ? (picked ? supportsFormat(channel, provider, opts.contentType) : supportsFormatWithAnyProvider(channel, opts.contentType)) : true,
    workerHealthy: await workerIsHealthy(),
    counts: { channelToday, allToday, allLastHour },
    strategyMaxPerDay: strategy.config.cadence.maxPerDay,
    recentAttempts: attempts.flatMap((row) => (row.finishedAt && (row.status === "succeeded" || row.status === "failed") ? [{ status: row.status, finishedAt: row.finishedAt }] : [])),
    budgetAllowed: budget.allowed,
    dryRun: getBooleanEnv("PUBLISH_DRY_RUN", !isProductionEnv()),
    now,
  });
}

export function getChannelPolicy(
  tenantId: string,
  siteId: string,
  channel: SocialChannel,
  opts: { contentType?: SocialContentType; now?: Date } = {},
): Promise<EffectiveChannelPolicy> {
  return loadAndResolve(tenantId, siteId, channel, opts);
}

export type EmergencyStopView = { active: boolean; scope: "site" | "workspace" | null; reason: string | null; at: string | null };
export type SitePolicyView = {
  siteMode: "manual" | "assisted" | "autopilot";
  paused: boolean;
  emergencyStop: EmergencyStopView;
  reviewPending: boolean;
  channels: EffectiveChannelPolicy[];
};

export async function getSitePolicies(tenantId: string, siteId: string): Promise<SitePolicyView> {
  await assertSite(tenantId, siteId);
  const [rows, settings, channels] = await Promise.all([
    prisma.automationPolicy.findMany({ where: { tenantId, OR: [{ siteId }, { siteId: null }] } }),
    prisma.siteSocialSettings.findFirst({ where: { tenantId, siteId }, select: { policyReviewPending: true } }),
    Promise.all(SOCIAL_CHANNELS.map((channel) => loadAndResolve(tenantId, siteId, channel))),
  ]);
  const sitePolicy = rows.find((row) => row.siteId === siteId) ?? null;
  const workspacePolicy = rows.find((row) => row.siteId === null) ?? null;
  const stopped = sitePolicy?.emergencyStopAt ? { row: sitePolicy, scope: "site" as const } : workspacePolicy?.emergencyStopAt ? { row: workspacePolicy, scope: "workspace" as const } : null;
  return {
    siteMode: siteModeOf(sitePolicy, workspacePolicy),
    paused: sitePolicy?.state === "paused" || workspacePolicy?.state === "paused",
    emergencyStop: stopped
      ? { active: true, scope: stopped.scope, reason: stopped.row.emergencyStopReason, at: stopped.row.emergencyStopAt!.toISOString() }
      : { active: false, scope: null, reason: null, at: null },
    reviewPending: settings?.policyReviewPending ?? false,
    channels,
  };
}

/**
 * What stops one publication right now, with the same rules for the scheduler and for the worker.
 * Automatic releases respect "automation" and "all"; a person's release (manualOverride) only "all".
 */
export async function getPostBlockers(publicationId: string, now: Date = new Date(), opts: { manual?: boolean } = {}): Promise<SocialBlocker[]> {
  const publication = await prisma.publication.findUnique({
    where: { id: publicationId },
    include: { account: true, socialContent: { select: { editorialStatus: true, approvalSource: true, contentType: true, generationStatus: true } } },
  });
  if (!publication) throw new Error("publication_not_found");
  if (publication.channel === "website") return [];
  const channel = publication.channel;
  const manual = opts.manual ?? publication.manualOverride;
  // The publication carries its own site; an old row without one falls back to the account's.
  const siteId = publication.siteId ?? publication.account?.siteId;
  if (!siteId) return [blocker("account_missing")];
  const policy = await loadAndResolve(publication.tenantId, siteId, channel, { contentType: publication.socialContent?.contentType, now, account: publication.account });
  const blockers = policy.blockers.filter((item) => item.severity === "all" || (!manual && item.severity === "automation" && !GENERATION_ONLY.includes(item.code)));
  const social = publication.socialContent;
  if (social && (social.generationStatus === "queued" || social.generationStatus === "processing")) blockers.push(blocker("content_generating"));
  if (!manual && social && (social.editorialStatus !== "approved" || (social.approvalSource === "auto" && policy.effectiveMode !== "autopilot"))) {
    blockers.push(blocker("awaiting_approval"));
  }
  return blockers;
}

/**
 * A person's verdict on a post: "approved" is stamped as theirs, so it keeps counting if the channel later
 * leaves autopilot (an automatic approval does not). Returns where the post lives, or null when it is not this tenant's.
 */
export async function recordSocialReview(tenantId: string, socialContentId: string, status: "draft" | "approved" | "rejected", userId: string | null) {
  const social = await prisma.socialContent.findFirst({ where: { id: socialContentId, tenantId }, select: { id: true, channel: true, project: { select: { siteId: true } } } });
  if (!social) return null;
  const siteId = social.project.siteId;
  const approved = status === "approved";
  await prisma.socialContent.updateMany({
    where: { id: social.id, tenantId },
    data: { approvalSource: approved ? "user" : null, approvedByUserId: approved ? userId : null },
  });
  if (status !== "draft") {
    await recordDecision({
      tenantId, siteId, channel: social.channel, kind: approved ? "approved" : "rejected", socialContentId: social.id, actorUserId: userId,
      summary: approved ? "Aprobado por una persona." : "Rechazado por una persona.",
      snapshot: { reasons: [{ factor: approved ? "approved_by_user" : "rejected_by_user", detail: approved ? "Una persona aprobó el texto." : "Una persona rechazó el texto." }] },
    });
  }
  return { siteId };
}

export async function isEmergencyStopped(tenantId: string, siteId: string | null): Promise<boolean> {
  const row = await prisma.automationPolicy.findFirst({
    where: { tenantId, emergencyStopAt: { not: null }, ...(siteId ? { OR: [{ siteId }, { siteId: null }] } : { siteId: null }) },
    select: { id: true },
  });
  return row !== null;
}

// ---------------------------------------------------------------- writes

function assertModes(modes: unknown): ChannelModes {
  if (!modes || typeof modes !== "object" || Array.isArray(modes)) throw new Error("invalid_modes");
  const out: ChannelModes = {};
  for (const [key, value] of Object.entries(modes)) {
    if (!(SOCIAL_CHANNELS as readonly string[]).includes(key) || !(CHANNEL_MODES as readonly string[]).includes(value as string)) throw new Error(`invalid_modes: ${key}`);
    out[key as SocialChannel] = value as ChannelMode;
  }
  return out;
}

async function writeModes(tenantId: string, siteId: string, modes: ChannelModes, userId: string | null, action: string, extra: { policyReviewPending?: boolean } = {}) {
  await assertSite(tenantId, siteId);
  const previous = parseChannelModes((await prisma.siteSocialSettings.findFirst({ where: { tenantId, siteId }, select: { channelModes: true } }))?.channelModes);
  const next: ChannelModes = { ...previous };
  for (const [channel, mode] of Object.entries(modes) as Array<[SocialChannel, ChannelMode]>) {
    if (mode === "inherit") delete next[channel];
    else next[channel] = mode;
  }
  await prisma.siteSocialSettings.upsert({
    where: { siteId },
    create: { tenantId, siteId, channelModes: next as Prisma.InputJsonObject, ...extra },
    update: { channelModes: next as Prisma.InputJsonObject, ...extra },
  });
  await writeAudit({ tenantId, action, entityType: "site", entityId: siteId, actorType: userId ? "user" : "system", actorUserId: userId, metadata: { previous, next } });
  return next;
}

/** `inherit` removes the override. Channels not named keep what they had. */
export async function setChannelModes(tenantId: string, siteId: string, modes: unknown, userId: string | null) {
  return writeModes(tenantId, siteId, assertModes(modes), userId, "social.channel_modes_updated");
}

const LEGACY_PROPOSAL = { auto: "inherit", approve: "assisted", manual: "manual" } as const;

export type MigrationPreview = {
  pending: boolean;
  channels: Array<{ channel: SocialChannel; before: { workflow: string; mode: ChannelMode }; proposed: ChannelMode; effect: string }>;
};

function effectOf(proposed: ChannelMode, siteMode: "manual" | "assisted" | "autopilot"): string {
  const effective = proposed === "inherit" ? siteMode : proposed;
  if (effective === "disabled") return "La red queda desactivada.";
  if (effective === "manual") return "No se hará nada automático: tú escribes, apruebas y publicas.";
  if (effective === "assisted") return "Planificará y escribirá borradores; tú los apruebas y salen a su hora.";
  return "Planificará, escribirá, aprobará lo que pase el control de calidad y publicará por su cuenta.";
}

export async function previewPolicyMigration(tenantId: string, siteId: string): Promise<MigrationPreview> {
  await assertSite(tenantId, siteId);
  const [settings, rows] = await Promise.all([
    prisma.siteSocialSettings.findFirst({ where: { tenantId, siteId } }),
    prisma.automationPolicy.findMany({ where: { tenantId, OR: [{ siteId }, { siteId: null }] } }),
  ]);
  const siteMode = siteModeOf(rows.find((row) => row.siteId === siteId) ?? null, rows.find((row) => row.siteId === null) ?? null);
  const workflow = (settings?.workflow ?? "approve") as keyof typeof LEGACY_PROPOSAL;
  const current = parseChannelModes(settings?.channelModes);
  return {
    pending: settings?.policyReviewPending ?? false,
    channels: SOCIAL_CHANNELS.map((channel) => {
      const proposed: ChannelMode = LEGACY_PROPOSAL[workflow] ?? "assisted";
      return { channel, before: { workflow, mode: current[channel] ?? "inherit" }, proposed, effect: effectOf(proposed, siteMode) };
    }),
  };
}

/** The person saw the preview and chose the modes: from now on the engine may plan and write for the site. */
export async function acceptPolicyMigration(tenantId: string, siteId: string, modes: unknown, userId: string | null) {
  const chosen = assertModes(modes ?? {});
  const preview = await previewPolicyMigration(tenantId, siteId);
  const merged: ChannelModes = {};
  for (const item of preview.channels) merged[item.channel] = chosen[item.channel] ?? item.proposed;
  return writeModes(tenantId, siteId, merged, userId, "social.policy_migration_accepted", { policyReviewPending: false });
}

/** Site null = the whole workspace. The row is created disabled when missing, so lifting the stop changes nothing else. */
export async function setEmergencyStop(
  tenantId: string,
  siteId: string | null,
  input: { active: boolean; reason?: string | null },
  userId: string | null,
) {
  if (siteId) await assertSite(tenantId, siteId);
  const data = input.active
    ? { emergencyStopAt: new Date(), emergencyStopReason: input.reason?.trim().slice(0, 500) || null, emergencyStopByUserId: userId }
    : { emergencyStopAt: null, emergencyStopReason: null, emergencyStopByUserId: userId };
  const row = await prisma.$transaction(async (tx) => {
    // The workspace row has a null site: its unique index cannot serialize creation, so lock the tenant like getOrCreatePolicy.
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE`;
    const existing = await tx.automationPolicy.findFirst({ where: { tenantId, siteId } });
    if (existing) return tx.automationPolicy.update({ where: { id: existing.id }, data });
    if (!input.active) return null;
    return tx.automationPolicy.create({ data: { tenantId, siteId, enabled: false, mode: "manual", ...data } });
  });
  await writeAudit({
    tenantId,
    action: input.active ? "automation.emergency_stop_activated" : "automation.emergency_stop_lifted",
    entityType: "automation_policy",
    entityId: row?.id ?? null,
    actorType: userId ? "user" : "system",
    actorUserId: userId,
    metadata: { siteId, reason: data.emergencyStopReason },
  });
  return { active: input.active };
}

// ---------------------------------------------------------------- slots

export type SlotCadence = { days: number[]; times: string[]; timezone: string; maxPerDay: number; minGapMinutes: number };

async function takenSlots(tenantId: string, siteId: string, channel: SocialChannel, from: Date, excludePublicationId?: string): Promise<number[]> {
  const rows = await prisma.publication.findMany({
    where: {
      tenantId, siteId, channel, ...(excludePublicationId ? { id: { not: excludePublicationId } } : {}),
      status: { notIn: ["canceled", "failed", "deleted", "unpublished", "draft"] },
      scheduledFor: { gte: new Date(from.getTime() - 86_400_000), lte: new Date(from.getTime() + 16 * 86_400_000) },
    },
    select: { scheduledFor: true },
  });
  return rows.flatMap((row) => (row.scheduledFor ? [row.scheduledFor.getTime()] : []));
}

const gapOf = (minGapMinutes: number) => Math.max(1, minGapMinutes) * 60_000;

/** Two posts of a channel never share a slot and sit at least minGapMinutes apart. */
export async function isSocialSlotFree(tenantId: string, siteId: string, channel: SocialChannel, at: Date, minGapMinutes: number, excludePublicationId?: string) {
  return (await takenSlots(tenantId, siteId, channel, at, excludePublicationId)).every((time) => Math.abs(time - at.getTime()) >= gapOf(minGapMinutes));
}

/** The first slot of the cadence after `from` that is free and under maxPerDay for its local day. Null when two weeks are full. */
export async function nextFreeSocialSlot(
  tenantId: string,
  siteId: string,
  channel: SocialChannel,
  cadence: SlotCadence,
  from: Date,
  excludePublicationId?: string,
): Promise<Date | null> {
  const taken = await takenSlots(tenantId, siteId, channel, from, excludePublicationId);
  const dayOf = (at: Date) => localDateInZone(at, cadence.timezone);
  const times = [...cadence.times].sort();
  let date = dayOf(from);
  for (let offset = 0; offset < 15; offset += 1, date = nextLocalDate(date)) {
    if (!cadence.days.includes(new Date(`${date}T00:00:00Z`).getUTCDay())) continue;
    for (const time of times) {
      const at = zonedTimeToUtc(date, time, cadence.timezone);
      if (at.getTime() <= from.getTime()) continue;
      const free = taken.every((other) => Math.abs(other - at.getTime()) >= gapOf(cadence.minGapMinutes));
      if (free && taken.filter((other) => dayOf(new Date(other)) === date).length < cadence.maxPerDay) return at;
    }
  }
  return null;
}
