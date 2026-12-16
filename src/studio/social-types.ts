import type { SocialChannel, SocialContentType } from "@prisma/client";

/** Shared contracts of the social engine. Types and constants only: no database, no AI. */

export const SOCIAL_CHANNELS = ["x", "instagram", "facebook"] as const satisfies readonly SocialChannel[];

// ---------------------------------------------------------------- automation policy

export const CHANNEL_MODES = ["inherit", "disabled", "manual", "assisted", "autopilot"] as const;
export type ChannelMode = (typeof CHANNEL_MODES)[number];
export type EffectiveMode = Exclude<ChannelMode, "inherit">;

/** Stops nothing but people's attention ("info"), automatic work ("automation") or everything ("all"). */
export type BlockerSeverity = "info" | "automation" | "all";

/** Spanish text, the source language of the Studio dictionary. */
export const SOCIAL_BLOCKERS = {
  emergency_stop: { severity: "all", message: "La parada de emergencia está activada: no se genera ni se publica nada." },
  global_paused: { severity: "automation", message: "La automatización está en pausa. Puedes publicar a mano." },
  channel_disabled: { severity: "all", message: "Esta red está desactivada. Cambia su modo para volver a usarla." },
  channel_manual: { severity: "automation", message: "Esta red está en modo manual: tú escribes, apruebas y publicas." },
  policy_review_pending: { severity: "automation", message: "Revisa cómo quedan tus redes con la automatización unificada antes de que planifique por su cuenta." },
  awaiting_approval: { severity: "automation", message: "La publicación necesita que una persona la apruebe." },
  account_missing: { severity: "all", message: "No hay ninguna cuenta conectada para esta red." },
  account_disabled: { severity: "all", message: "La cuenta conectada está desactivada." },
  account_expired: { severity: "all", message: "El permiso de la cuenta ha caducado. Vuelve a conectarla." },
  account_permissions: { severity: "all", message: "A la cuenta le faltan permisos para publicar." },
  account_error: { severity: "all", message: "La red devolvió un error al comprobar la cuenta." },
  credentials_missing: { severity: "all", message: "La cuenta no tiene credenciales guardadas." },
  capability_unsupported: { severity: "all", message: "La conexión actual no puede publicar este formato en esta red." },
  circuit_open: { severity: "automation", message: "Han fallado varias publicaciones seguidas. Se reintentará tras la pausa de seguridad." },
  daily_quota_reached: { severity: "automation", message: "Ya se ha publicado el máximo diario en esta red." },
  hourly_quota_reached: { severity: "automation", message: "Ya se ha publicado el máximo por hora." },
  budget_exhausted: { severity: "automation", message: "El presupuesto de IA para redes está agotado." },
  worker_unhealthy: { severity: "automation", message: "El proceso que publica en redes no responde." },
  dry_run_active: { severity: "info", message: "Modo de prueba: no se envía nada a la red." },
  content_generating: { severity: "all", message: "El texto se está generando o reescribiendo. Se publicará cuando termine." },
  delivery_uncertain: { severity: "all", message: "No se sabe si la red recibió la publicación. Compruébalo antes de reintentar." },
} as const satisfies Record<string, { severity: BlockerSeverity; message: string }>;
export type BlockerCode = keyof typeof SOCIAL_BLOCKERS;

export type SocialBlocker = { code: BlockerCode; severity: BlockerSeverity; message: string };
export const blocker = (code: BlockerCode): SocialBlocker => ({ code, ...SOCIAL_BLOCKERS[code] });

export type EffectiveChannelPolicy = {
  siteId: string;
  channel: SocialChannel;
  globalMode: "manual" | "assisted" | "autopilot";
  configuredMode: ChannelMode;
  effectiveMode: EffectiveMode;
  source: "global" | "channel";
  /** The channel plans and writes by itself (assisted or autopilot), whether or not something blocks it now. */
  automationEnabled: boolean;
  /** Automatic planning and writing may run now. */
  generationAuthorized: boolean;
  /** Automatic approval and publication may run now. On "assisted" only posts a person approved go out. */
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

// ---------------------------------------------------------------- strategy

/** A choice the planner makes by weight. Ids are free text, so any business can add its own. */
export type WeightedOption = { id: string; label: string; description?: string; weight: number };

export type SocialAudience = WeightedOption & { awareness?: string };
export type SocialPillar = WeightedOption & { topics: string[] };

/** Where a post comes from. */
export const SOCIAL_ORIGINS = ["article", "original", "evergreen", "news", "campaign", "series", "promotion", "repurpose"] as const;
export type SocialOrigin = (typeof SOCIAL_ORIGINS)[number];

export const OPTIMIZATION_MODES = ["disabled", "recommend", "approval", "autonomous"] as const;
export type OptimizationMode = (typeof OPTIMIZATION_MODES)[number];

/** Dimensions the optimizer may move. Objectives, audiences, permissions and limits are out of its reach. */
export const OPTIMIZABLE_DIMENSIONS = ["intents", "pillars", "formats"] as const;
export type OptimizableDimension = (typeof OPTIMIZABLE_DIMENSIONS)[number];

/** The full configuration. Each level stores a partial one (SocialStrategyPatch) and the resolver fills the rest. */
export type SocialStrategyConfig = {
  objectives: { primary: string; secondary: string[]; custom: Array<{ id: string; label: string; metric: string }> };
  audiences: SocialAudience[];
  funnel: WeightedOption[];
  intents: WeightedOption[];
  pillars: SocialPillar[];
  /** Only the formats the channel can publish are ever picked. */
  formats: Array<{ id: SocialContentType; weight: number }>;
  origins: Array<{ id: SocialOrigin; weight: number }>;
  languages: string[];
  regions: string[];
  voice: { personality: string; tone: string; style: string };
  cta: { policy: "always" | "sometimes" | "never"; options: string[] };
  links: { policy: "always" | "when_useful" | "never"; utm: boolean };
  hashtags: { min: number; max: number; always: string[]; banned: string[] };
  mentions: { allowed: string[] };
  cadence: { days: number[]; times: string[]; timezone: string; maxPerDay: number; maxPerWeek: number; minGapMinutes: number };
  originality: { maxSimilarity: number; topicCooldownDays: number; crossPostGapHours: number };
  media: { required: boolean; generateImages: boolean };
  sources: { requireEvidence: boolean; maxAgeDays: number };
  prohibited: { topics: string[]; expressions: string[] };
  quality: { minScore: number; aiReview: boolean };
  brandSafety: { rules: string[] };
  /** Null = no limit of its own. The tenant's cost budgets always apply on top. */
  budget: { dailyUsd: number | null; monthlyUsd: number | null; maxTokensPerPost: number };
  optimization: { mode: OptimizationMode; minSamples: number; cooldownDays: number; maxShift: number };
};

/** Sections are replaced whole, never merged field by field: a list the user shortened must stay short. */
export type SocialStrategyPatch = Partial<SocialStrategyConfig>;

export type StrategyScope =
  | { level: "tenant" }
  | { level: "site"; siteId: string }
  | { level: "channel"; siteId: string; channel: SocialChannel }
  | { level: "campaign"; siteId: string; campaignId: string };

export function strategyScopeKey(scope: StrategyScope): string {
  if (scope.level === "tenant") return "tenant";
  if (scope.level === "campaign") return `campaign:${scope.campaignId}`;
  return scope.level === "site" ? `site:${scope.siteId}` : `site:${scope.siteId}:${scope.channel}`;
}

export type StrategyLevel = "default" | "editorial" | "settings" | StrategyScope["level"];

export type ResolvedSocialStrategy = {
  config: SocialStrategyConfig;
  /** Which level each section comes from. */
  provenance: Record<keyof SocialStrategyConfig, StrategyLevel>;
  /** The stored versions that took part, lowest level first. */
  versions: Array<{ scopeKey: string; strategyId: string; version: number }>;
};

export const CAMPAIGN_KINDS = ["campaign", "seasonal", "series", "promotion"] as const;
/** Campaign.metadata */
export type SocialCampaignMeta = { kind: (typeof CAMPAIGN_KINDS)[number]; priority: number; topics: string[]; url?: string; channels: SocialChannel[] };

// ---------------------------------------------------------------- posts and decisions

/** SocialContent.dimensions. Ids of the strategy, so analytics can group and the optimizer can compare. */
export type SocialDimensions = {
  objective: string;
  intent: string;
  audience: string | null;
  pillar: string | null;
  funnel: string | null;
  format: SocialContentType;
  origin: SocialOrigin;
  topic: string;
  cta: string | null;
  campaignId: string | null;
  expectedMetric: string;
};

/** SocialContent.overrides. Wins over every level of the strategy, for one post. */
export type SocialPostOverrides = Partial<Pick<SocialDimensions, "objective" | "intent" | "audience" | "pillar" | "funnel" | "cta">> & {
  promptVersionId?: string | null;
  instructions?: string;
};

export type QualityCheck = { id: string; passed: boolean; detail: string };
export type QualityReport = { passed: boolean; score: number; checks: QualityCheck[]; reviewedByAi: boolean };

/** One measurable reason. The planner writes these; nothing here is model reasoning. */
export type DecisionReason = { factor: string; detail: string; value?: number };

export type EvidenceRef = { type: "article" | "source_item" | "campaign" | "strategy"; id: string; title: string; url?: string | null };

export const DECISION_KINDS = ["planned", "generated", "edited", "regenerated", "approved", "rejected", "scheduled", "blocked", "published", "failed"] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];

/** SocialDecision.snapshot. What is unknown for a kind of decision is absent, never guessed. */
export type SocialDecisionSnapshot = {
  strategy?: ResolvedSocialStrategy["versions"];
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

/** EditorialPlanItem.metadata.social, for items of a social channel. */
export type SocialPlanMeta = { dimensions: SocialDimensions; evidence: EvidenceRef[]; reasons: DecisionReason[]; overrides?: SocialPostOverrides };

// ---------------------------------------------------------------- platform capabilities

/** "manual": Auctorio prepares it and a person posts it. "unsupported": neither. */
export type CapabilitySupport = "supported" | "manual" | "unsupported";
export const PLATFORM_OPERATIONS = ["connect", "text", "image", "carousel", "thread", "story", "schedule", "edit", "delete", "metrics"] as const;
export type PlatformOperation = (typeof PLATFORM_OPERATIONS)[number];
export type PlatformCapabilities = {
  platform: SocialChannel | "reddit" | "quora";
  provider: string | null;
  operations: Record<PlatformOperation, CapabilitySupport>;
  metrics: string[];
  limits: { maxCharacters: number | null; maxImages: number | null; postsPerDay: number | null };
  notes: string[];
};
