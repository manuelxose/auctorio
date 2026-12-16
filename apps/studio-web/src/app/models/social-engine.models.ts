import type { SocialChannel } from './studio.models';

/**
 * Types of the social engine endpoints (src/studio/routes-social-*.ts, social-types.ts). Dates arrive as ISO
 * strings. Where the real route differs from docs/social-autopilot/architecture.md, the route wins.
 */

export type { SocialChannel };
export type SocialContentType = 'x_post' | 'x_thread' | 'instagram_caption' | 'instagram_story' | 'social_post' | 'instagram_carousel' | 'facebook_post';

// ─── Policy, modes and blockers ─────────────────────────────────────────

export type ChannelMode = 'inherit' | 'disabled' | 'manual' | 'assisted' | 'autopilot';
export type EffectiveMode = Exclude<ChannelMode, 'inherit'>;
/** "info" stops nothing, "automation" stops automatic work, "all" stops people too. */
export type BlockerSeverity = 'info' | 'automation' | 'all';
export type BlockerCode =
  | 'emergency_stop' | 'global_paused' | 'channel_disabled' | 'channel_manual' | 'policy_review_pending' | 'awaiting_approval'
  | 'account_missing' | 'account_disabled' | 'account_expired' | 'account_permissions' | 'account_error' | 'credentials_missing'
  | 'capability_unsupported' | 'circuit_open' | 'daily_quota_reached' | 'hourly_quota_reached' | 'budget_exhausted' | 'worker_unhealthy'
  | 'dry_run_active' | 'content_generating' | 'delivery_uncertain';
/** `message` is Spanish text from the server: show it, never the code. */
export type SocialBlocker = { code: BlockerCode; severity: BlockerSeverity; message: string };

export type EffectiveChannelPolicy = {
  siteId: string;
  channel: SocialChannel;
  globalMode: 'manual' | 'assisted' | 'autopilot';
  configuredMode: ChannelMode;
  effectiveMode: EffectiveMode;
  source: 'global' | 'channel';
  automationEnabled: boolean;
  generationAuthorized: boolean;
  publicationAuthorized: boolean;
  autoApprove: boolean;
  accountConnected: boolean;
  accountOperational: boolean;
  capabilityAvailable: boolean;
  schedulingEligible: boolean;
  workerHealthy: boolean;
  publicationBlocked: boolean;
  account: { id: string; displayName: string; provider: string } | null;
  blockers: SocialBlocker[];
};

export type EmergencyStopView = { active: boolean; scope: 'site' | 'workspace' | null; reason: string | null; at: string | null };

/** GET and PUT /sites/:id/social/policy, POST .../policy/migration */
export type SitePolicy = {
  siteMode: 'manual' | 'assisted' | 'autopilot';
  paused: boolean;
  emergencyStop: EmergencyStopView;
  reviewPending: boolean;
  channels: EffectiveChannelPolicy[];
};

/** PUT body: a channel left out keeps its mode. */
export type ChannelModesPatch = Partial<Record<SocialChannel, ChannelMode>>;

/** GET /sites/:id/social/policy/migration. `effect` is Spanish text. */
export type PolicyMigration = {
  pending: boolean;
  channels: Array<{ channel: SocialChannel; before: { workflow: string; mode: ChannelMode }; proposed: ChannelMode; effect: string }>;
};

// ─── Strategy ─────────────────────────────────────────────────────────────

export type WeightedOption = { id: string; label: string; description?: string; weight: number };
export type SocialAudience = WeightedOption & { awareness?: string };
export type SocialPillar = WeightedOption & { topics: string[] };
export type SocialOrigin = 'article' | 'original' | 'evergreen' | 'news' | 'campaign' | 'series' | 'promotion' | 'repurpose';
export type OptimizationMode = 'disabled' | 'recommend' | 'approval' | 'autonomous';

export type SocialStrategyConfig = {
  objectives: { primary: string; secondary: string[]; custom: Array<{ id: string; label: string; metric: string }> };
  audiences: SocialAudience[];
  funnel: WeightedOption[];
  intents: WeightedOption[];
  pillars: SocialPillar[];
  formats: Array<{ id: SocialContentType; weight: number }>;
  origins: Array<{ id: SocialOrigin; weight: number }>;
  languages: string[];
  regions: string[];
  voice: { personality: string; tone: string; style: string };
  cta: { policy: 'always' | 'sometimes' | 'never'; options: string[] };
  links: { policy: 'always' | 'when_useful' | 'never'; utm: boolean };
  hashtags: { min: number; max: number; always: string[]; banned: string[] };
  mentions: { allowed: string[] };
  cadence: { days: number[]; times: string[]; timezone: string; maxPerDay: number; maxPerWeek: number; minGapMinutes: number };
  originality: { maxSimilarity: number; topicCooldownDays: number; crossPostGapHours: number };
  media: { required: boolean; generateImages: boolean };
  sources: { requireEvidence: boolean; maxAgeDays: number };
  prohibited: { topics: string[]; expressions: string[] };
  quality: { minScore: number; aiReview: boolean };
  brandSafety: { rules: string[] };
  /** null = no limit of its own; the workspace budgets always apply on top. */
  budget: { dailyUsd: number | null; monthlyUsd: number | null; maxTokensPerPost: number };
  optimization: { mode: OptimizationMode; minSamples: number; cooldownDays: number; maxShift: number };
};
/** Sections are replaced whole, never merged field by field. */
export type SocialStrategyPatch = Partial<SocialStrategyConfig>;

export type StrategyLevelName = 'tenant' | 'site' | 'channel' | 'campaign';
export type StrategyProvenance = 'default' | 'editorial' | 'settings' | StrategyLevelName;

export type ResolvedSocialStrategy = {
  config: SocialStrategyConfig;
  provenance: Record<keyof SocialStrategyConfig, StrategyProvenance>;
  versions: Array<{ scopeKey: string; strategyId: string; version: number }>;
};

export type StrategyTemplate = { id: string; label: string; description: string; patch: SocialStrategyPatch };

/** GET and PUT /sites/:id/social/strategy and POST .../strategy/restore. `level` is null when that level stores nothing. */
export type StrategyView = {
  effective: ResolvedSocialStrategy;
  level: { patch: SocialStrategyPatch; version: number } | null;
  templates: StrategyTemplate[];
};

/** Query of GET .../strategy and GET .../strategy/versions: the most specific level named wins. */
export type StrategyScopeQuery = { level?: StrategyLevelName; channel?: SocialChannel; campaignId?: string };
/** Body of PUT .../strategy. `level: 'tenant'` needs workspace.manage. */
export type SaveStrategyInput = StrategyScopeQuery & { level: StrategyLevelName; patch: SocialStrategyPatch; note?: string };
export type RestoreStrategyInput = StrategyScopeQuery & { level: StrategyLevelName; version: number };

export type StrategyVersion = { version: number; note: string | null; source: string; restoredFromVersion: number | null; createdAt: string; active: boolean };

export type CampaignKind = 'campaign' | 'seasonal' | 'series' | 'promotion';
export type SocialCampaignMeta = { kind: CampaignKind; priority: number; topics: string[]; url?: string; channels: SocialChannel[] };
export type SocialCampaign = {
  id: string; siteId: string | null; name: string; description: string | null; startAt: string | null; endAt: string | null;
  status: string; meta: SocialCampaignMeta; createdAt: string; updatedAt: string;
};
export type CampaignInput = { name?: string; description?: string | null; startAt?: string | null; endAt?: string | null; status?: string; meta?: SocialCampaignMeta };

// ─── Dimensions, plan, calendar ──────────────────────────────────────────

export type SocialDimensions = {
  objective: string; intent: string; audience: string | null; pillar: string | null; funnel: string | null;
  format: SocialContentType; origin: SocialOrigin; topic: string; cta: string | null; campaignId: string | null; expectedMetric: string;
};
export type DecisionReason = { factor: string; detail: string; value?: number };
export type EvidenceRef = { type: 'article' | 'source_item' | 'campaign' | 'strategy'; id: string; title: string; url?: string | null };
export type SocialPostOverrides = Partial<Pick<SocialDimensions, 'objective' | 'intent' | 'audience' | 'pillar' | 'funnel' | 'cta'>> & {
  promptVersionId?: string | null;
  instructions?: string;
};

export type PlannedPost = {
  slot: string;
  /** True when nothing fit the slot; `reasons` says why. */
  empty: boolean;
  dimensions: SocialDimensions | null;
  evidence: EvidenceRef[];
  reasons: DecisionReason[];
  brief: string;
  url: string | null;
  source: { articleId: string | null; projectId: string | null; versionId: string | null; sourceItemId: string | null; backlogItemId: string | null; campaignId: string | null };
};
export type DistributionRow = { id: string; target: number; actual: number; delta: number; status: 'on_target' | 'under' | 'over' };
/** GET .../strategy/preview. Keys of `distribution`: objective, intent, audience, pillar, funnel, format, origin. */
export type StrategyPreview = { posts: PlannedPost[]; distribution: Record<string, DistributionRow[]> };

/** GET /sites/:id/social/calendar. `status` is a raw state (proposed, draft, scheduled, published...). */
export type SocialCalendarItem = {
  kind: 'plan_item' | 'post';
  id: string;
  channel: SocialChannel;
  scheduledFor: string | null;
  title: string;
  status: string;
  dimensions: SocialDimensions | null;
  postId: string | null;
  reasons: DecisionReason[];
  /** What a person fixed for this entry only; null when nothing. */
  overrides: SocialPostOverrides | null;
  /** The published post went out as a dry run: nothing reached the network. */
  simulated: boolean;
};
export type SocialCalendarQuery = { from?: string; to?: string; channel?: SocialChannel };

/** POST /sites/:id/social/posts */
export type StandalonePostInput = {
  channel: SocialChannel;
  topic: string;
  brief?: string;
  url?: string;
  format?: SocialContentType;
  scheduledFor?: string | null;
  overrides?: SocialPostOverrides;
};
/** PATCH /social/plan-items/:id */
export type PlanItemPatch = { topic?: string; scheduledFor?: string | null; status?: 'proposed' | 'approved' | 'rejected' | 'canceled'; overrides?: SocialPostOverrides };

// ─── Decisions, revisions, regenerate ────────────────────────────────────

export type DecisionKind = 'planned' | 'generated' | 'edited' | 'regenerated' | 'approved' | 'rejected' | 'scheduled' | 'blocked' | 'published' | 'failed';
export type QualityCheck = { id: string; passed: boolean; detail: string };
export type QualityReport = { passed: boolean; score: number; checks: QualityCheck[]; reviewedByAi: boolean };

export type SocialDecisionSnapshot = {
  strategy?: ResolvedSocialStrategy['versions'];
  dimensions?: SocialDimensions;
  evidence?: EvidenceRef[];
  scheduledFor?: string | null;
  reasons: DecisionReason[];
  prompt?: { surface: string; source: string; presetId: string | null; versionId: string | null; label: string; systemPrompt: string; userPrompt: string };
  model?: { provider: string; model: string };
  automationMode?: EffectiveMode;
  cost?: { estimatedUsd: number; actualUsd: number; tokensInput: number; tokensOutput: number; calls: number };
  quality?: QualityReport;
  blockers?: SocialBlocker[];
  overrides?: SocialPostOverrides;
  revision?: number;
};
/** GET /social/:id/decisions (items). `kind` is a DecisionKind, kept as string so a new kind still renders. */
export type SocialDecision = { kind: DecisionKind | string; summary: string; snapshot: SocialDecisionSnapshot | null; createdAt: string; actorUserId: string | null };

export type SocialRevision = {
  id: string; socialContentId: string; revision: number; body: string; title: string | null; hashtags: string[] | null;
  metadata: Record<string, unknown> | null; reason: string; promptVersionId: string | null; actorUserId: string | null; createdAt: string;
};
/** GET /social/:id/revisions */
export type SocialRevisions = { current: number; items: SocialRevision[] };

/** The parts of a post that a regenerate may rewrite; leaving `parts` out rewrites everything. */
export type RegeneratePart = 'text' | 'hashtags' | 'slides';
export type RegenerateInput = { instructions?: string; parts?: RegeneratePart[] };
/** POST /social/:id/regenerate answers 202 */
export type RegenerateResult = { job_id: string; status: 'queued' };

// ─── Prompts: social surfaces ────────────────────────────────────────────

export type SocialSurfaceId =
  | 'social_topic_discovery' | 'social_editorial_planning' | 'social_content_selection' | 'social_intent_selection'
  | 'social_post' | 'social_adaptation' | 'social_thread' | 'social_carousel' | 'social_image' | 'social_cta'
  | 'social_quality_review' | 'social_repair' | 'social_scheduling' | 'social_performance_analysis' | 'social_strategy_optimization';

export type SocialSurfaceVariable = { name: string; description: string; example: string; required?: boolean; untrusted?: boolean };
/** GET /social/prompts/surfaces (items). A "fragment" adds its text to the call that contains it. */
export type SocialSurface = {
  id: SocialSurfaceId;
  label: string;
  description: string;
  kind: 'call' | 'fragment';
  parent: SocialSurfaceId | null;
  fragments: SocialSurfaceId[];
  variables: SocialSurfaceVariable[];
  systemTemplate: string;
  userTemplate: string;
  variants?: Partial<Record<SocialContentType, { systemTemplate: string; userTemplate: string }>>;
  available: boolean;
  unavailableReason?: string;
};

/** POST /social/prompts/preview. `run: true` makes one paid AI call and saves nothing. */
export type PromptPreviewInput = { siteId: string; surface: SocialSurfaceId; systemTemplate?: string | null; userTemplate: string; postId?: string; run?: boolean };
export type PromptPreview = { systemPrompt: string; userPrompt: string; problems: string[]; output?: unknown };

/** Where a version applies. Most specific wins: campaign > site+channel > site > workspace > built-in. `channel` needs `siteId`. */
export type PromptAssignmentTarget = { siteId?: string; channel?: SocialChannel; campaignId?: string; format?: string; intent?: string; audience?: string };
export type AssignSocialPromptInput = PromptAssignmentTarget & { surface: SocialSurfaceId; versionId: string };
export type UnassignSocialPromptInput = PromptAssignmentTarget & { surface: SocialSurfaceId };

// ─── Prompts: library (/v2/prompts) ──────────────────────────────────────

export type PromptSurface = 'text_seo' | 'text_instagram' | 'image_contextual' | 'image_independent' | SocialSurfaceId;
export type PromptVersionStatus = 'draft' | 'approved' | 'deprecated';
export type PromptPerson = { id: string; displayName: string; email: string };

export type PromptVersionSummary = {
  id: string;
  versionNumber: number;
  status: PromptVersionStatus;
  notes: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: PromptPerson | null;
  approvedBy: PromptPerson | null;
};
export type PromptVersionDetail = PromptVersionSummary & { systemTemplate: string | null; userTemplate: string; variablesJson: Record<string, unknown> | null };

export type PromptAssignment = {
  id: string;
  surface: PromptSurface;
  /** campaign:<id> | site:<siteId>:<channel> | <siteId> | global, optionally followed by |format=..|intent=..|audience=.. */
  assignmentKey: string;
  siteId: string | null;
  createdAt: string;
  updatedAt: string;
  site: { id: string; name: string; key: string } | null;
  version: { id: string; versionNumber: number; status: PromptVersionStatus };
};

/** GET /v2/prompts items. */
export type PromptPresetSummary = {
  id: string;
  key: string;
  name: string;
  surface: PromptSurface;
  scope: 'global' | 'site';
  description: string | null;
  siteId: string | null;
  createdAt: string;
  updatedAt: string;
  site: { id: string; name: string; key: string } | null;
  latestVersion: PromptVersionSummary | null;
  activeAssignment: PromptAssignment | null;
};

/** GET /v2/prompts/:id, POST /prompts/:id/duplicate and .../versions/:versionId/restore */
export type PromptPresetDetail = PromptPresetSummary & {
  versions: PromptVersionDetail[];
  assignments: PromptAssignment[];
  preview: { systemPrompt: string; userPrompt: string; variables: Record<string, string>; source: 'manual' | 'site' | 'global' | 'fallback' } | null;
};

export type CreatePromptInput = {
  name: string;
  surface: PromptSurface;
  userTemplate: string;
  key?: string;
  scope?: 'global' | 'site';
  siteId?: string | null;
  description?: string | null;
  systemTemplate?: string | null;
  variablesJson?: Record<string, unknown>;
  notes?: string | null;
};
export type CreatePromptVersionInput = { userTemplate: string; systemTemplate?: string | null; variablesJson?: Record<string, unknown>; notes?: string | null };
export type UpdatePromptVersionInput = Partial<CreatePromptVersionInput> & { status?: PromptVersionStatus };

// ─── Analytics and optimizations ─────────────────────────────────────────

export type AnalyticsGroupBy = 'channel' | 'campaign' | 'intent' | 'format' | 'pillar' | 'prompt_version' | 'audience' | 'hour' | 'weekday' | 'cta' | 'objective';
/** "unavailable": the network does not report it. "insufficient_data": fewer posts than `minSamples`. */
export type MetricStatus = 'measured' | 'estimated' | 'unavailable' | 'insufficient_data';
export type MetricCell = { value: number | null; status: MetricStatus; samples: number };
export type AnalyticsGroup = { key: string; label: string; posts: number; measured: number; metrics: Record<string, MetricCell> };
/** GET /sites/:id/social/analytics. Metric names: impressions, reach, likes, comments, shares, saves, clicks, engagement_rate. */
export type SocialAnalytics = { groups: AnalyticsGroup[]; minSamples: number };
export type AnalyticsQuery = { channel?: SocialChannel; from?: string; to?: string; groupBy?: AnalyticsGroupBy };
/** POST .../analytics/analyze. One paid AI call; `analysis` is whatever analyzeSocialPerformance returns. */
export type AnalyticsAnalysis = { analytics: SocialAnalytics; analysis: unknown };

export type OptimizationStatus = 'recommended' | 'pending' | 'applied' | 'rejected' | 'expired';
export type OptimizationChange = { id: string; from: number; to: number };
/** GET /sites/:id/social/optimizations (items). `dimension` is intents, pillars or formats; `evidence` is free JSON. */
export type SocialOptimization = {
  id: string; tenantId: string; siteId: string; channel: SocialChannel | null; dimension: string; status: OptimizationStatus | string;
  changes: OptimizationChange[]; evidence: Record<string, unknown>; strategyVersionFrom: number | null; strategyVersionTo: number | null;
  decidedByUserId: string | null; decidedAt: string | null; createdAt: string;
};
/** POST /social/optimizations/:id/:decision. 409 when it was already decided. */
export type OptimizationDecisionResult = { status: 'applied' | 'rejected' | 'expired'; version?: number };

// ─── Capabilities and overview ───────────────────────────────────────────

export type CapabilitySupport = 'supported' | 'manual' | 'unsupported';
export type PlatformOperation = 'connect' | 'text' | 'image' | 'carousel' | 'thread' | 'story' | 'schedule' | 'edit' | 'delete' | 'metrics';
export type PlatformCapabilities = {
  platform: SocialChannel | 'reddit' | 'quora';
  provider: string | null;
  operations: Record<PlatformOperation, CapabilitySupport>;
  metrics: string[];
  limits: { maxCharacters: number | null; maxImages: number | null; postsPerDay: number | null };
  notes: string[];
};

export type OverviewNext = {
  kind: 'post' | 'plan_item'; id: string; socialContentId: string | null; channel: SocialChannel;
  scheduledFor: string | null; title: string; status: string;
};
/** `reason` is a raw code (failure reason, "ready", "review_required", "draft_review", "generation_failed"): map it, do not print it. */
export type OverviewAttention = {
  kind: 'publication' | 'post' | 'plan_item'; id: string; socialContentId: string | null; channel: SocialChannel;
  reason: string; detail?: string | null; /** Title or first words of the post (empty for none). */ title?: string; at: string | null;
};
/** GET /sites/:id/social/overview. A null limit means no limit of its own. */
export type SocialOverview = {
  policy: SitePolicy;
  next: OverviewNext[];
  attention: OverviewAttention[];
  /** True totals of the posts waiting for a person (`attention` is cut at 20 of each). */
  pendingPosts: { drafts: number; failed: number };
  spend: { todayUsd: number; monthUsd: number; dailyLimitUsd: number | null; monthlyLimitUsd: number | null };
};
