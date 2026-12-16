import { Prisma } from "@prisma/client";
import type { Campaign, SocialChannel, SocialContentType } from "@prisma/client";
import { getPrismaClient } from "../infrastructure/db/prisma";
import { getApprovedStrategy, type StrategyConfig } from "./site-intelligence/strategy";
import {
  CAMPAIGN_KINDS,
  OPTIMIZATION_MODES,
  SOCIAL_CHANNELS,
  SOCIAL_ORIGINS,
  strategyScopeKey,
  type ResolvedSocialStrategy,
  type SocialCampaignMeta,
  type SocialPillar,
  type SocialStrategyConfig,
  type SocialStrategyPatch,
  type StrategyLevel,
  type StrategyScope,
  type WeightedOption,
} from "./social-types";

const prisma = getPrismaClient();

// ---------------------------------------------------------------- catalogs (no niche, no product)

/** Spanish labels; `metric` is what an objective is judged by unless the user says otherwise. */
export const OBJECTIVE_CATALOG = [
  { id: "traffic", label: "Tráfico", metric: "clicks" },
  { id: "authority", label: "Autoridad", metric: "saves" },
  { id: "awareness", label: "Notoriedad", metric: "reach" },
  { id: "engagement", label: "Interacción", metric: "engagement_rate" },
  { id: "growth", label: "Crecimiento", metric: "shares" },
  { id: "community", label: "Comunidad", metric: "comments" },
  { id: "leads", label: "Captación", metric: "clicks" },
  { id: "conversion", label: "Conversión", metric: "clicks" },
  { id: "retention", label: "Fidelización", metric: "comments" },
] as const;

export const INTENT_CATALOG = [
  { id: "educational", label: "Educativa" },
  { id: "informational", label: "Informativa" },
  { id: "entertaining", label: "Entretenida" },
  { id: "persuasive", label: "Persuasiva" },
  { id: "commercial", label: "Comercial" },
  { id: "conversational", label: "Conversacional" },
  { id: "inspirational", label: "Inspiracional" },
  { id: "news", label: "Noticia" },
  { id: "comparative", label: "Comparativa" },
  { id: "storytelling", label: "Narrativa" },
] as const;

const FORMAT_IDS = ["x_post", "x_thread", "instagram_caption", "instagram_story", "social_post", "instagram_carousel", "facebook_post"] as const satisfies readonly SocialContentType[];
const MODES = ["always", "sometimes", "never"] as const;
const LINK_MODES = ["always", "when_useful", "never"] as const;

const intents = (weights: Partial<Record<(typeof INTENT_CATALOG)[number]["id"], number>>): WeightedOption[] =>
  INTENT_CATALOG.map(({ id, label }) => ({ id, label, weight: weights[id] ?? 1 }));
const formats = (weights: Partial<Record<SocialContentType, number>>) => FORMAT_IDS.map((id) => ({ id, weight: weights[id] ?? 0 }));
const origins = (weights: Partial<Record<(typeof SOCIAL_ORIGINS)[number], number>>) => SOCIAL_ORIGINS.map((id) => ({ id, weight: weights[id] ?? 0 }));

export const SOCIAL_STRATEGY_DEFAULTS: SocialStrategyConfig = {
  objectives: { primary: "traffic", secondary: [], custom: [] },
  audiences: [{ id: "general", label: "Público general", weight: 1 }],
  funnel: [
    { id: "awareness", label: "Descubrimiento", weight: 3 },
    { id: "consideration", label: "Consideración", weight: 2 },
    { id: "decision", label: "Decisión", weight: 1 },
  ],
  intents: intents({ educational: 3, informational: 3 }),
  pillars: [],
  formats: formats({ x_post: 4, x_thread: 1, instagram_carousel: 3, instagram_story: 1, instagram_caption: 1, facebook_post: 3, social_post: 1 }),
  origins: origins({ article: 4, original: 2, evergreen: 2, news: 1, campaign: 2, series: 2, promotion: 1, repurpose: 1 }),
  languages: [],
  regions: [],
  voice: { personality: "", tone: "claro y cercano", style: "directo" },
  cta: { policy: "sometimes", options: [] },
  links: { policy: "when_useful", utm: true },
  hashtags: { min: 0, max: 3, always: [], banned: [] },
  mentions: { allowed: [] },
  cadence: { days: [1, 2, 3, 4, 5], times: ["10:00"], timezone: "UTC", maxPerDay: 2, maxPerWeek: 10, minGapMinutes: 120 },
  originality: { maxSimilarity: 0.8, topicCooldownDays: 14, crossPostGapHours: 24 },
  media: { required: false, generateImages: true },
  sources: { requireEvidence: false, maxAgeDays: 30 },
  prohibited: { topics: [], expressions: [] },
  quality: { minScore: 70, aiReview: false },
  brandSafety: { rules: [] },
  budget: { dailyUsd: null, monthlyUsd: null, maxTokensPerPost: 2000 },
  optimization: { mode: "recommend", minSamples: 10, cooldownDays: 14, maxShift: 0.2 },
};

export type StrategyTemplate = { id: string; label: string; description: string; patch: SocialStrategyPatch };

/** Business models. They only move weights, objectives, CTA and cadence; the rest stays the user's. */
export const STRATEGY_TEMPLATES: StrategyTemplate[] = [
  {
    id: "publisher",
    label: "Medio o publicación",
    description: "Prioriza artículos y noticias para llevar tráfico al sitio.",
    patch: {
      objectives: { primary: "traffic", secondary: ["authority"], custom: [] },
      intents: intents({ news: 4, informational: 4, educational: 2, entertaining: 1, commercial: 0.5, persuasive: 0.5 }),
      origins: origins({ article: 6, news: 3, repurpose: 2, evergreen: 1, campaign: 1, series: 1 }),
      cta: { policy: "sometimes", options: ["Lee el artículo completo", "Sigue leyendo en la web"] },
      cadence: { days: [1, 2, 3, 4, 5, 6], times: ["09:00", "13:00", "19:00"], timezone: "UTC", maxPerDay: 4, maxPerWeek: 20, minGapMinutes: 90 },
    },
  },
  {
    id: "ecommerce",
    label: "Tienda online",
    description: "Más peso comercial y promociones, con llamadas a la acción frecuentes.",
    patch: {
      objectives: { primary: "conversion", secondary: ["awareness"], custom: [] },
      intents: intents({ commercial: 4, persuasive: 3, comparative: 2, educational: 2, entertaining: 1.5, inspirational: 1 }),
      origins: origins({ promotion: 4, article: 2, original: 3, evergreen: 2, campaign: 3, series: 1 }),
      cta: { policy: "always", options: ["Míralo en la tienda", "Aprovecha la oferta", "Descubre la colección"] },
      cadence: { days: [1, 2, 3, 4, 5, 6], times: ["11:00", "18:00"], timezone: "UTC", maxPerDay: 3, maxPerWeek: 14, minGapMinutes: 180 },
    },
  },
  {
    id: "saas",
    label: "Software como servicio",
    description: "Educa y compara para captar usuarios de prueba.",
    patch: {
      objectives: { primary: "leads", secondary: ["authority", "engagement"], custom: [] },
      intents: intents({ educational: 4, comparative: 2.5, informational: 3, persuasive: 2, commercial: 1.5, storytelling: 1 }),
      origins: origins({ article: 4, original: 3, evergreen: 3, repurpose: 2, promotion: 1, campaign: 1, series: 2 }),
      cta: { policy: "sometimes", options: ["Prueba gratis", "Pide una demo", "Lee la guía"] },
      cadence: { days: [1, 2, 3, 4, 5], times: ["09:30", "16:00"], timezone: "UTC", maxPerDay: 2, maxPerWeek: 10, minGapMinutes: 240 },
    },
  },
  {
    id: "local_business",
    label: "Negocio local",
    description: "Cercanía y comunidad: novedades del negocio y respuestas a clientes.",
    patch: {
      objectives: { primary: "community", secondary: ["awareness", "conversion"], custom: [] },
      intents: intents({ conversational: 3, informational: 3, inspirational: 2, entertaining: 2, commercial: 2, storytelling: 2 }),
      origins: origins({ original: 4, promotion: 3, evergreen: 2, campaign: 2, article: 1, series: 1 }),
      cta: { policy: "sometimes", options: ["Ven a vernos", "Reserva tu cita", "Llámanos"] },
      cadence: { days: [2, 4, 6], times: ["12:00"], timezone: "UTC", maxPerDay: 1, maxPerWeek: 4, minGapMinutes: 720 },
    },
  },
  {
    id: "personal_brand",
    label: "Marca personal",
    description: "Historias y opinión para crecer una audiencia propia.",
    patch: {
      objectives: { primary: "growth", secondary: ["engagement", "authority"], custom: [] },
      intents: intents({ storytelling: 4, inspirational: 3, conversational: 3, educational: 2.5, entertaining: 2, persuasive: 1 }),
      origins: origins({ original: 5, evergreen: 3, article: 2, repurpose: 2, series: 3, campaign: 1 }),
      cta: { policy: "sometimes", options: ["Cuéntame qué opinas", "Sígueme para más"] },
      cadence: { days: [1, 2, 3, 4, 5], times: ["08:30", "20:00"], timezone: "UTC", maxPerDay: 2, maxPerWeek: 10, minGapMinutes: 240 },
    },
  },
  {
    id: "services",
    label: "Servicios profesionales",
    description: "Autoridad y confianza para generar consultas.",
    patch: {
      objectives: { primary: "authority", secondary: ["leads"], custom: [] },
      intents: intents({ educational: 4, informational: 3, comparative: 2, storytelling: 2, persuasive: 1.5, commercial: 1.5 }),
      origins: origins({ article: 4, evergreen: 3, original: 3, repurpose: 2, series: 2, campaign: 1, promotion: 1 }),
      cta: { policy: "sometimes", options: ["Solicita una consulta", "Escríbenos", "Descarga la guía"] },
      cadence: { days: [2, 3, 4], times: ["10:00"], timezone: "UTC", maxPerDay: 1, maxPerWeek: 5, minGapMinutes: 720 },
    },
  },
];

/** Metric an objective is judged by; a user-defined objective carries its own. */
export function expectedMetricFor(config: SocialStrategyConfig, objectiveId: string): string {
  return config.objectives.custom.find((entry) => entry.id === objectiveId)?.metric
    ?? OBJECTIVE_CATALOG.find((entry) => entry.id === objectiveId)?.metric
    ?? "engagement_rate";
}

// ---------------------------------------------------------------- validation

const fail = (path: string): never => {
  throw new Error(`invalid_strategy: ${path}`);
};

type Check = (value: unknown, path: string) => unknown;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const own = (record: object, key: string) => Object.prototype.hasOwnProperty.call(record, key);

const text = (max: number, min = 0): Check => (value, path) =>
  typeof value === "string" && value.length >= min && value.length <= max ? value : fail(path);
const bool: Check = (value, path) => (typeof value === "boolean" ? value : fail(path));
const int = (min: number, max: number): Check => (value, path) =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : fail(path);
const num = (min: number, max: number): Check => (value, path) =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : fail(path);
const oneOf = <T extends string>(allowed: readonly T[]): Check => (value, path) =>
  typeof value === "string" && (allowed as readonly string[]).includes(value) ? value : fail(path);
const list = (item: Check, maxItems: number, unique = false): Check => (value, path) => {
  if (!Array.isArray(value) || value.length > maxItems) return fail(path);
  const out = value.map((entry, index) => item(entry, `${path}[${index}]`));
  if (unique) out.forEach((entry, index) => out.indexOf(entry) !== index && fail(`${path}[${index}]`));
  return out;
};

const ID_PATTERN = /^[\p{L}\p{N}_-]{1,60}$/u;
const id: Check = (value, path) => (typeof value === "string" && ID_PATTERN.test(value) ? value : fail(path));
const timeOfDay: Check = (value, path) => (typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fail(path));
const timezone: Check = (value, path) => {
  try {
    if (typeof value === "string" && value) {
      new Intl.DateTimeFormat("en-US", { timeZone: value });
      return value;
    }
  } catch { /* falls through to the failure */ }
  return fail(path);
};
const language: Check = (value, path) => (typeof value === "string" && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(value) ? value : fail(path));
const money = (value: unknown, path: string) => (value === null ? null : num(0, 1_000_000)(value, path));

/** Fills the keys the caller left out from `defaults`; a key that is not in `schema` is refused. */
function section(schema: Record<string, Check>, defaults: object, after?: (out: Record<string, unknown>, path: string) => void): Check {
  return (value, path) => {
    if (!isRecord(value)) return fail(path);
    for (const key of Object.keys(value)) if (!own(schema, key)) fail(`${path}.${key}`);
    const out: Record<string, unknown> = {};
    for (const [key, check] of Object.entries(schema)) {
      out[key] = value[key] === undefined ? structuredClone((defaults as Record<string, unknown>)[key]) : check(value[key], `${path}.${key}`);
    }
    after?.(out, path);
    return out;
  };
}

/** A list of options with a weight: ids unique, weights finite and not negative, never all zero. */
function weighted(extra: Record<string, Check>, opts: { min?: number; max?: number; enumIds?: readonly string[]; label?: boolean } = {}): Check {
  const { min = 0, max = 50, enumIds, label = true } = opts;
  return (value, path) => {
    if (!Array.isArray(value) || value.length < min || value.length > max) return fail(path);
    const seen = new Set<string>();
    const out = value.map((entry, index) => {
      const at = `${path}[${index}]`;
      if (!isRecord(entry)) return fail(at);
      const allowed = new Set(["id", "weight", ...(label ? ["label", "description"] : []), ...Object.keys(extra)]);
      for (const key of Object.keys(entry)) if (!allowed.has(key)) fail(`${at}.${key}`);
      const entryId = (enumIds ? oneOf(enumIds) : id)(entry.id, `${at}.id`) as string;
      if (seen.has(entryId)) fail(`${at}.id`);
      seen.add(entryId);
      const item: Record<string, unknown> = { id: entryId };
      if (label) {
        item.label = entry.label === undefined ? entryId : text(120, 1)(entry.label, `${at}.label`);
        if (entry.description !== undefined) item.description = text(500)(entry.description, `${at}.description`);
      }
      item.weight = num(0, 1_000_000)(entry.weight, `${at}.weight`);
      for (const [key, check] of Object.entries(extra)) {
        if (entry[key] !== undefined) item[key] = check(entry[key], `${at}.${key}`);
        else if (key === "topics") item[key] = [];
      }
      return item;
    });
    if (out.length && out.every((entry) => entry.weight === 0)) fail(path);
    return out;
  };
}

const topicList = list(text(200, 1), 50);
const shortList = (maxItems: number, maxLength: number) => list(text(maxLength, 1), maxItems);

const objectiveId: Check = id;
const SECTION_CHECKS: Record<keyof SocialStrategyConfig, Check> = {
  objectives: section(
    {
      primary: objectiveId,
      secondary: list(objectiveId, 8, true),
      custom: (value, path) => {
        if (!Array.isArray(value) || value.length > 20) return fail(path);
        const seen = new Set<string>();
        return value.map((entry, index) => {
          const at = `${path}[${index}]`;
          if (!isRecord(entry)) return fail(at);
          for (const key of Object.keys(entry)) if (!["id", "label", "metric"].includes(key)) fail(`${at}.${key}`);
          const entryId = id(entry.id, `${at}.id`) as string;
          if (seen.has(entryId)) fail(`${at}.id`);
          seen.add(entryId);
          return { id: entryId, label: text(120, 1)(entry.label, `${at}.label`), metric: text(60, 1)(entry.metric, `${at}.metric`) };
        });
      },
    },
    SOCIAL_STRATEGY_DEFAULTS.objectives,
    (out, path) => {
      const known = new Set<string>([...OBJECTIVE_CATALOG.map((entry) => entry.id), ...(out.custom as Array<{ id: string }>).map((entry) => entry.id)]);
      if (!known.has(out.primary as string)) fail(`${path}.primary`);
      (out.secondary as string[]).forEach((entry, index) => known.has(entry) && entry !== out.primary || fail(`${path}.secondary[${index}]`));
    },
  ),
  audiences: weighted({ awareness: text(200) }),
  funnel: weighted({}),
  intents: weighted({}, { min: 1 }),
  pillars: weighted({ topics: topicList }),
  formats: weighted({}, { min: 1, enumIds: FORMAT_IDS, label: false }),
  origins: weighted({}, { min: 1, enumIds: SOCIAL_ORIGINS, label: false }),
  languages: list(language, 10, true),
  regions: list(text(60, 1), 20, true),
  voice: section({ personality: text(500), tone: text(500), style: text(500) }, SOCIAL_STRATEGY_DEFAULTS.voice),
  cta: section({ policy: oneOf(MODES), options: shortList(10, 200) }, SOCIAL_STRATEGY_DEFAULTS.cta),
  links: section({ policy: oneOf(LINK_MODES), utm: bool }, SOCIAL_STRATEGY_DEFAULTS.links),
  hashtags: section(
    { min: int(0, 30), max: int(0, 30), always: shortList(30, 60), banned: shortList(30, 60) },
    SOCIAL_STRATEGY_DEFAULTS.hashtags,
    (out, path) => (out.min as number) > (out.max as number) && fail(`${path}.min`),
  ),
  mentions: section({ allowed: shortList(30, 60) }, SOCIAL_STRATEGY_DEFAULTS.mentions),
  cadence: section(
    { days: list(int(0, 6), 7, true), times: list(timeOfDay, 12, true), timezone, maxPerDay: int(1, 50), maxPerWeek: int(1, 350), minGapMinutes: int(0, 1440) },
    SOCIAL_STRATEGY_DEFAULTS.cadence,
    (out, path) => {
      if (!(out.days as number[]).length) fail(`${path}.days`);
      if (!(out.times as string[]).length) fail(`${path}.times`);
      (out.days as number[]).sort((a, b) => a - b);
      (out.times as string[]).sort();
    },
  ),
  originality: section({ maxSimilarity: num(0, 1), topicCooldownDays: int(0, 365), crossPostGapHours: int(0, 720) }, SOCIAL_STRATEGY_DEFAULTS.originality),
  media: section({ required: bool, generateImages: bool }, SOCIAL_STRATEGY_DEFAULTS.media),
  sources: section({ requireEvidence: bool, maxAgeDays: int(1, 3650) }, SOCIAL_STRATEGY_DEFAULTS.sources),
  prohibited: section({ topics: shortList(100, 200), expressions: shortList(100, 200) }, SOCIAL_STRATEGY_DEFAULTS.prohibited),
  quality: section({ minScore: int(0, 100), aiReview: bool }, SOCIAL_STRATEGY_DEFAULTS.quality),
  brandSafety: section({ rules: shortList(30, 500) }, SOCIAL_STRATEGY_DEFAULTS.brandSafety),
  budget: section({ dailyUsd: money, monthlyUsd: money, maxTokensPerPost: int(100, 32_000) }, SOCIAL_STRATEGY_DEFAULTS.budget),
  optimization: section(
    { mode: oneOf(OPTIMIZATION_MODES), minSamples: int(1, 10_000), cooldownDays: int(0, 365), maxShift: num(0, 0.5) },
    SOCIAL_STRATEGY_DEFAULTS.optimization,
  ),
};

/**
 * Pure. Returns the patch with every present section completed from the defaults, or throws
 * `invalid_strategy: <path>` for the first problem (unknown section, wrong type, negative or all-zero weights,
 * duplicate ids, bad time, day or timezone, min above max, maxShift above 0.5, over-long text or list).
 */
export function validateStrategyPatch(value: unknown): SocialStrategyPatch {
  if (!isRecord(value)) return fail("patch");
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (!own(SECTION_CHECKS, key)) fail(key);
    if (value[key] !== undefined) out[key] = SECTION_CHECKS[key as keyof SocialStrategyConfig](value[key], key);
  }
  return out as SocialStrategyPatch;
}

// ---------------------------------------------------------------- cascade

export type StrategyLayer = { level: StrategyLevel; patch: SocialStrategyPatch; stored?: ResolvedSocialStrategy["versions"][number] };

/** Pure: default, then each layer in order; a section present in a patch replaces that section whole. */
export function cascadeStrategy(layers: StrategyLayer[]): ResolvedSocialStrategy {
  const config = structuredClone(SOCIAL_STRATEGY_DEFAULTS);
  const provenance = Object.fromEntries(Object.keys(config).map((key) => [key, "default"])) as ResolvedSocialStrategy["provenance"];
  const versions: ResolvedSocialStrategy["versions"] = [];
  for (const layer of layers) {
    for (const [key, section] of Object.entries(layer.patch)) {
      if (section === undefined || !own(config, key)) continue;
      (config as Record<string, unknown>)[key] = structuredClone(section);
      provenance[key as keyof SocialStrategyConfig] = layer.level;
    }
    if (layer.stored) versions.push(layer.stored);
  }
  return { config, provenance, versions };
}

const slug = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/** Notes the site analysis writes in English for itself ("15 indexed page(s)...", "Tone: ..."); a person should not inherit them as text. */
const INTERNAL_NOTE = /^tone:|typical length ~|indexed page\(s\)/i;

/** The site's approved editorial strategy, as the sections of social strategy it answers. */
export function editorialPatch(approved: StrategyConfig | null): SocialStrategyPatch {
  if (!approved) return {};
  const patch: SocialStrategyPatch = {};
  const clip = (value: string, max: number) => value.trim().slice(0, max);
  if (approved.primaryAudience?.trim()) patch.audiences = [{ id: "principal", label: clip(approved.primaryAudience, 120), weight: 1 }];
  const used = new Set<string>();
  const pillars: SocialPillar[] = [];
  for (const pillar of approved.pillars) {
    if (!pillar.included || !pillar.name.trim() || pillars.length >= 50) continue;
    let pillarId = slug(pillar.name) || `pillar-${pillars.length + 1}`;
    for (let n = 2; used.has(pillarId); n += 1) pillarId = `${slug(pillar.name).slice(0, 55)}-${n}`;
    used.add(pillarId);
    pillars.push({
      id: pillarId,
      label: clip(pillar.name, 120),
      ...(pillar.description?.trim() && !INTERNAL_NOTE.test(pillar.description.trim()) ? { description: clip(pillar.description, 500) } : {}),
      weight: Number.isFinite(pillar.weight) && pillar.weight > 0 ? pillar.weight : 1,
      topics: pillar.subtopics.map((topic) => clip(topic, 200)).filter(Boolean).slice(0, 50),
    });
  }
  if (pillars.length) patch.pillars = pillars;
  const languages = approved.languages.filter((entry) => /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(entry));
  if (languages.length) patch.languages = [...new Set(languages)].slice(0, 10);
  if (approved.markets.length) patch.regions = [...new Set(approved.markets.map((entry) => clip(entry, 60)).filter(Boolean))].slice(0, 20);
  if (approved.excludedTopics.length) patch.prohibited = { topics: approved.excludedTopics.map((entry) => clip(entry, 200)).filter(Boolean).slice(0, 100), expressions: [] };
  if (approved.writingStyle?.trim() && !INTERNAL_NOTE.test(approved.writingStyle.trim())) patch.voice = { ...SOCIAL_STRATEGY_DEFAULTS.voice, style: clip(approved.writingStyle, 500) };
  if (approved.editorialRestrictions.length) patch.brandSafety = { rules: approved.editorialRestrictions.map((entry) => clip(entry, 500)).filter(Boolean).slice(0, 30) };
  return patch;
}

const LEGACY_CATEGORY_INTENT: Record<string, string> = { educational: "educational", philosophical: "inspirational", myths: "informational", storytelling: "storytelling" };

/** Legacy per-site settings: posting days, time and timezone, and the old categories as intents. */
export function settingsPatch(row: { postDays: number[]; postTime: string; timezone: string; categories: string[] } | null): SocialStrategyPatch {
  if (!row) return {};
  const patch: SocialStrategyPatch = {
    cadence: { ...SOCIAL_STRATEGY_DEFAULTS.cadence, days: [...new Set(row.postDays)].sort((a, b) => a - b), times: [row.postTime], timezone: row.timezone },
  };
  const chosen = new Set(row.categories.map((category) => LEGACY_CATEGORY_INTENT[category]).filter(Boolean));
  if (chosen.size) patch.intents = INTENT_CATALOG.map(({ id: intentId, label }) => ({ id: intentId, label, weight: chosen.has(intentId) ? 3 : 1 }));
  return patch;
}

// ---------------------------------------------------------------- stored levels

async function assertScope(tenantId: string, scope: StrategyScope) {
  if (scope.level === "tenant") return;
  if (!(await prisma.site.findFirst({ where: { id: scope.siteId, tenantId }, select: { id: true } }))) throw new Error("site_not_found");
  if (scope.level === "campaign" && !(await prisma.campaign.findFirst({ where: { id: scope.campaignId, tenantId, siteId: scope.siteId }, select: { id: true } }))) {
    throw new Error("campaign_not_found");
  }
}

export async function getStrategyLevel(tenantId: string, scope: StrategyScope): Promise<{ patch: SocialStrategyPatch; version: number } | null> {
  const row = await prisma.socialStrategy.findFirst({ where: { tenantId, scopeKey: strategyScopeKey(scope) } });
  if (!row) return null;
  const active = await prisma.socialStrategyVersion.findFirst({ where: { tenantId, strategyId: row.id, version: row.activeVersion } });
  return active ? { patch: active.config as SocialStrategyPatch, version: active.version } : null;
}

type SaveMeta = { userId: string | null; note?: string; source?: "user" | "optimizer" | "restore"; restoredFromVersion?: number };
const SAVE_ATTEMPTS = 8;

/** Appends a version. Two saves at once race on the unique (strategy, version) key; the loser retries on the next number. */
async function appendVersion(tenantId: string, scope: StrategyScope, config: SocialStrategyPatch, meta: SaveMeta): Promise<{ version: number }> {
  const scopeKey = strategyScopeKey(scope);
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        const existing = await tx.socialStrategy.findFirst({ where: { tenantId, scopeKey } });
        const strategy = existing ?? await tx.socialStrategy.create({
          data: {
            tenantId,
            scopeKey,
            siteId: scope.level === "tenant" ? null : scope.siteId,
            channel: scope.level === "channel" ? scope.channel : null,
            campaignId: scope.level === "campaign" ? scope.campaignId : null,
            activeVersion: 0,
          },
        });
        const last = await tx.socialStrategyVersion.aggregate({ where: { strategyId: strategy.id }, _max: { version: true } });
        const version = (last._max.version ?? 0) + 1;
        await tx.socialStrategyVersion.create({
          data: {
            tenantId,
            strategyId: strategy.id,
            version,
            config: config as unknown as Prisma.InputJsonValue,
            note: meta.note?.slice(0, 500) ?? null,
            source: meta.source ?? "user",
            restoredFromVersion: meta.restoredFromVersion ?? null,
            createdByUserId: meta.userId,
          },
        });
        await tx.socialStrategy.update({ where: { id: strategy.id }, data: { activeVersion: version } });
        return { version };
      });
    } catch (error) {
      const conflict = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
      if (!conflict || attempt >= SAVE_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 20 * attempt));
    }
  }
}

export async function saveStrategyLevel(tenantId: string, scope: StrategyScope, patch: SocialStrategyPatch, meta: SaveMeta): Promise<{ version: number }> {
  const clean = validateStrategyPatch(patch);
  await assertScope(tenantId, scope);
  return appendVersion(tenantId, scope, clean, meta);
}

export async function listStrategyVersions(tenantId: string, scope: StrategyScope) {
  const row = await prisma.socialStrategy.findFirst({ where: { tenantId, scopeKey: strategyScopeKey(scope) } });
  if (!row) return [];
  const versions = await prisma.socialStrategyVersion.findMany({ where: { tenantId, strategyId: row.id }, orderBy: { version: "desc" }, take: 200 });
  return versions.map((entry) => ({
    version: entry.version,
    note: entry.note,
    source: entry.source,
    restoredFromVersion: entry.restoredFromVersion,
    createdAt: entry.createdAt,
    active: entry.version === row.activeVersion,
  }));
}

/** Restoring never rewrites history: the old configuration becomes a new version. */
export async function restoreStrategyVersion(tenantId: string, scope: StrategyScope, version: number, userId: string | null): Promise<{ version: number }> {
  const row = await prisma.socialStrategy.findFirst({ where: { tenantId, scopeKey: strategyScopeKey(scope) } });
  const old = row ? await prisma.socialStrategyVersion.findFirst({ where: { tenantId, strategyId: row.id, version } }) : null;
  if (!old) throw new Error("strategy_version_not_found");
  return appendVersion(tenantId, scope, old.config as SocialStrategyPatch, { userId, source: "restore", note: `Restaurada la versión ${version}`, restoredFromVersion: version });
}

// ---------------------------------------------------------------- campaigns

export const CAMPAIGN_STATUSES = ["draft", "active", "paused", "completed"] as const;

const failCampaign = (path: string): never => {
  throw new Error(`invalid_campaign: ${path}`);
};

/** Pure. The campaign's own settings: kind, priority 0-100, ordered topics, optional url and the channels it covers (none = all). */
export function validateCampaignMeta(value: unknown): SocialCampaignMeta {
  if (!isRecord(value)) return failCampaign("meta");
  for (const key of Object.keys(value)) if (!["kind", "priority", "topics", "url", "channels"].includes(key)) failCampaign(`meta.${key}`);
  const inPath = <T>(check: Check, key: string, fallback: T): T => (value[key] === undefined ? fallback : check(value[key], `meta.${key}`) as T);
  const guard = (check: Check) => (v: unknown, path: string) => {
    try { return check(v, path); } catch (error) { return failCampaign(error instanceof Error ? error.message.replace(/^invalid_strategy: /, "") : path); }
  };
  const kind = inPath<SocialCampaignMeta["kind"]>(guard(oneOf(CAMPAIGN_KINDS)), "kind", "campaign");
  const priority = inPath<number>(guard(int(0, 100)), "priority", 50);
  const topics = inPath<string[]>(guard(list(text(200, 1), 50)), "topics", []);
  const channels = inPath<SocialChannel[]>(guard(list(oneOf(SOCIAL_CHANNELS), 3, true)), "channels", []);
  let url: string | undefined;
  if (value.url !== undefined && value.url !== null && value.url !== "") {
    try {
      const parsed = new URL(String(value.url));
      if (!["http:", "https:"].includes(parsed.protocol) || String(value.url).length > 2000) throw new Error("bad");
      url = parsed.toString();
    } catch {
      failCampaign("meta.url");
    }
  }
  return { kind, priority, topics, channels, ...(url ? { url } : {}) };
}

export type CampaignInput = { name?: unknown; description?: unknown; startAt?: unknown; endAt?: unknown; status?: unknown; meta?: unknown };
export type CampaignView = { id: string; siteId: string | null; name: string; description: string | null; startAt: Date | null; endAt: Date | null; status: string; meta: SocialCampaignMeta; createdAt: Date; updatedAt: Date };

/** Lenient read of stored metadata: a row written by hand or by an older version still loads. */
export function readCampaignMeta(metadata: unknown): SocialCampaignMeta {
  try {
    return validateCampaignMeta(metadata ?? {});
  } catch {
    return { kind: "campaign", priority: 50, topics: [], channels: [] };
  }
}

const toCampaignView = (row: Campaign): CampaignView => ({
  id: row.id, siteId: row.siteId, name: row.name, description: row.description, startAt: row.startAt, endAt: row.endAt, status: row.status,
  meta: readCampaignMeta(row.metadata), createdAt: row.createdAt, updatedAt: row.updatedAt,
});

function campaignFields(input: CampaignInput, partial: boolean) {
  const data: { name?: string; description?: string | null; startAt?: Date | null; endAt?: Date | null; status?: string; metadata?: Prisma.InputJsonValue } = {};
  if (!partial || input.name !== undefined) data.name = typeof input.name === "string" && input.name.trim() && input.name.length <= 120 ? input.name.trim() : failCampaign("name");
  if (input.description !== undefined) data.description = input.description === null ? null : typeof input.description === "string" && input.description.length <= 1000 ? input.description : failCampaign("description");
  for (const key of ["startAt", "endAt"] as const) {
    if (input[key] === undefined) continue;
    const date = input[key] === null ? null : new Date(String(input[key]));
    if (date && Number.isNaN(date.getTime())) failCampaign(key);
    data[key] = date;
  }
  if (input.status !== undefined) data.status = (CAMPAIGN_STATUSES as readonly unknown[]).includes(input.status) ? String(input.status) : failCampaign("status");
  if (input.meta !== undefined || !partial) data.metadata = validateCampaignMeta(input.meta ?? {}) as unknown as Prisma.InputJsonValue;
  return data;
}

const orderedDates = (from: Date | null | undefined, to: Date | null | undefined) => (from && to && to < from ? failCampaign("endAt") : undefined);

export async function assertSite(tenantId: string, siteId: string) {
  if (!(await prisma.site.findFirst({ where: { id: siteId, tenantId }, select: { id: true } }))) throw new Error("site_not_found");
}

export async function createCampaign(tenantId: string, siteId: string, input: CampaignInput): Promise<CampaignView> {
  const data = campaignFields(input, false);
  orderedDates(data.startAt, data.endAt);
  await assertSite(tenantId, siteId);
  return toCampaignView(await prisma.campaign.create({ data: { ...data, name: data.name!, tenantId, siteId, status: data.status ?? "active" } }));
}

export async function listCampaigns(tenantId: string, siteId: string, filter: { status?: string } = {}): Promise<CampaignView[]> {
  const rows = await prisma.campaign.findMany({ where: { tenantId, siteId, ...(filter.status ? { status: filter.status } : {}) }, orderBy: { createdAt: "desc" }, take: 200 });
  return rows.map(toCampaignView);
}

/** Only campaigns of a site: older campaigns without one belong to articles and are not touched here. */
export async function getCampaign(tenantId: string, campaignId: string): Promise<CampaignView | null> {
  const row = await prisma.campaign.findFirst({ where: { id: campaignId, tenantId, siteId: { not: null } } });
  return row ? toCampaignView(row) : null;
}

export async function updateCampaign(tenantId: string, campaignId: string, input: CampaignInput): Promise<CampaignView | null> {
  const current = await prisma.campaign.findFirst({ where: { id: campaignId, tenantId, siteId: { not: null } } });
  if (!current) return null;
  const data = campaignFields(input, true);
  orderedDates(data.startAt === undefined ? current.startAt : data.startAt, data.endAt === undefined ? current.endAt : data.endAt);
  return toCampaignView(await prisma.campaign.update({ where: { id: current.id }, data }));
}

export async function deleteCampaign(tenantId: string, campaignId: string): Promise<boolean> {
  return (await prisma.campaign.deleteMany({ where: { id: campaignId, tenantId, siteId: { not: null } } })).count > 0;
}

/** Active = status "active" and today inside its dates. Its topics, priority and own strategy only count while it is. */
export function isCampaignActive(campaign: { status: string; startAt: Date | null; endAt: Date | null }, now: Date): boolean {
  return campaign.status === "active" && (!campaign.startAt || campaign.startAt <= now) && (!campaign.endAt || campaign.endAt >= now);
}

export async function listActiveCampaigns(tenantId: string, siteId: string, now: Date, channel?: SocialChannel): Promise<CampaignView[]> {
  return (await listCampaigns(tenantId, siteId, { status: "active" }))
    .filter((campaign) => isCampaignActive(campaign, now) && (!channel || !campaign.meta.channels.length || campaign.meta.channels.includes(channel)));
}

// ---------------------------------------------------------------- resolution

/**
 * default ► editorial ► settings ► tenant ► site ► channel ► campaign. A campaign level only counts while the campaign
 * is active, so an ended campaign stops steering the site by itself.
 */
export async function resolveSocialStrategy(
  tenantId: string,
  siteId: string,
  opts: { channel?: SocialChannel; campaignId?: string | null; now?: Date } = {},
): Promise<ResolvedSocialStrategy> {
  await assertSite(tenantId, siteId);
  const now = opts.now ?? new Date();
  const [approved, settings] = await Promise.all([
    getApprovedStrategy(tenantId, siteId),
    prisma.siteSocialSettings.findFirst({ where: { tenantId, siteId } }),
  ]);
  const layers: StrategyLayer[] = [
    { level: "editorial", patch: editorialPatch(approved?.config ?? null) },
    { level: "settings", patch: settingsPatch(settings) },
  ];
  const scopes: StrategyScope[] = [{ level: "tenant" }, { level: "site", siteId }];
  if (opts.channel) scopes.push({ level: "channel", siteId, channel: opts.channel });
  if (opts.campaignId) {
    const campaign = await prisma.campaign.findFirst({ where: { id: opts.campaignId, tenantId, siteId } });
    if (campaign && isCampaignActive(campaign, now)) scopes.push({ level: "campaign", siteId, campaignId: campaign.id });
  }
  for (const scope of scopes) {
    const row = await prisma.socialStrategy.findFirst({ where: { tenantId, scopeKey: strategyScopeKey(scope) } });
    const version = row ? await prisma.socialStrategyVersion.findFirst({ where: { tenantId, strategyId: row.id, version: row.activeVersion } }) : null;
    if (row && version) layers.push({ level: scope.level, patch: version.config as SocialStrategyPatch, stored: { scopeKey: row.scopeKey, strategyId: row.id, version: version.version } });
  }
  return cascadeStrategy(layers);
}
