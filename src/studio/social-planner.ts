import type { SocialChannel, SocialContentType } from "@prisma/client";
import { localDateInZone, nextLocalDate, zonedTimeToUtc } from "./plan-slots";
import { requiresImage, textSimilarity } from "./social-quality";
import { expectedMetricFor } from "./social-strategy";
import type { DecisionReason, EvidenceRef, SocialCampaignMeta, SocialDimensions, SocialOrigin, SocialStrategyConfig, WeightedOption } from "./social-types";
import { utcMinute } from "../shared/utils/text";

/** Pure planner of the social engine: no database, no clock, no randomness. Same input, same output. */

const DAY_MS = 86_400_000;
/** Posts this far from a slot, in either direction, make up the "actual share" its choices are balanced against. */
const WINDOW_DAYS = 28;
const SCORE_WEIGHTS = { freshness: 0.35, pillar: 0.35, campaign: 0.2, audience: 0.1 } as const;

export type PlannerHistory = {
  channel: SocialChannel;
  at: Date;
  topic: string;
  /** The text of the post when there is one; near-duplicates are measured against it too. */
  text?: string | null;
  articleId?: string | null;
  dimensions: Partial<SocialDimensions>;
};
export type PlannerArticle = { id: string; title: string; url: string | null; publishedAt: Date; topics: string[]; pillar?: string | null; audience?: string | null; projectId?: string | null; versionId?: string | null; /** The article has a cover image the post can use. */ hasImage?: boolean };
export type PlannerNews = { id: string; title: string; url: string | null; publishedAt: Date; topics: string[]; evidence: EvidenceRef[]; pillar?: string | null };
export type PlannerCampaign = { id: string; name: string; kind: SocialCampaignMeta["kind"]; priority: number; topics: string[]; url?: string | null; description?: string | null };
export type PlannerBacklogItem = { id: string; topic: string; pillar: string | null; intent: string | null; brief: string; evidence?: EvidenceRef[] };
export type PerformanceMultipliers = Partial<Record<"objectives" | "intents" | "audiences" | "pillars" | "funnel" | "formats" | "origins", Record<string, number>>>;

export type PlanInput = {
  channel: SocialChannel;
  slots: Date[];
  strategy: SocialStrategyConfig;
  supportedFormats: SocialContentType[];
  history: PlannerHistory[];
  candidates: { articles: PlannerArticle[]; news: PlannerNews[]; campaigns: PlannerCampaign[]; backlog: PlannerBacklogItem[] };
  /** Measured multipliers on the weights; a missing id counts as 1. */
  performance?: PerformanceMultipliers;
  seed: string;
  now: Date;
};

export type PlannedPost = {
  slot: Date;
  /** True when nothing fit the slot. `reasons` says why, and nothing was invented to fill it. */
  empty: boolean;
  dimensions: SocialDimensions | null;
  evidence: EvidenceRef[];
  reasons: DecisionReason[];
  brief: string;
  url: string | null;
  source: { articleId: string | null; projectId: string | null; versionId: string | null; sourceItemId: string | null; backlogItemId: string | null; campaignId: string | null };
};

// ---------------------------------------------------------------- helpers

const round = (value: number, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits;
const pct = (value: number) => `${Math.round(value * 100)} %`;

export function normalizeTopic(value: string): string {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const wordSet = (value: string) => new Set(normalizeTopic(value).split(" ").filter((word) => word.length > 2));

/** Seeded, stable 0..1 hash (FNV-1a). Only used to break ties and to pick among equal options. */
export function seededUnit(...parts: string[]): number {
  let hash = 0x811c9dc5;
  for (const char of parts.join("|")) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash / 0x1_0000_0000;
}

type Option = { id: string; weight: number; label: string };
type Choice = { id: string; label: string; target: number; actual: number; deficit: number; posts: number };

/** The option furthest below its target share in the window; equal deficits are settled by the seeded hash. */
function choose(options: Option[], counts: Map<string, number>, posts: number, multipliers: Record<string, number> | undefined, salt: string[]): Choice | null {
  const eligible = options
    .map((option) => ({ ...option, weight: option.weight * (multipliers?.[option.id] ?? 1) }))
    .filter((option) => option.weight > 0 && Number.isFinite(option.weight));
  const total = eligible.reduce((sum, option) => sum + option.weight, 0);
  if (!total) return null;
  const rows = eligible.map((option) => {
    const target = option.weight / total;
    const actual = posts ? (counts.get(option.id) ?? 0) / posts : 0;
    return { id: option.id, label: option.label, target, actual, deficit: target - actual, posts, tie: seededUnit(...salt, option.id) };
  });
  rows.sort((a, b) => b.deficit - a.deficit || b.tie - a.tie || a.id.localeCompare(b.id));
  const { tie: _tie, ...best } = rows[0];
  return best;
}

const labelled = (items: WeightedOption[]): Option[] => items.map((item) => ({ id: item.id, label: item.label, weight: item.weight }));

function countBy(posts: PlannerHistory[], pick: (post: PlannerHistory) => string | null | undefined) {
  const counts = new Map<string, number>();
  let total = 0;
  for (const post of posts) {
    const value = pick(post);
    if (value === null || value === undefined) continue;
    total += 1;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return { counts, total };
}

// ---------------------------------------------------------------- distribution

export type DistributionRow = { id: string; target: number; actual: number; delta: number; status: "on_target" | "under" | "over" };

/** Pure. `target` are weights, `actual` are counts; both are normalized. Within `tolerance` of the target is on target. */
export function distributionStatus(target: Record<string, number>, actual: Record<string, number>, tolerance = 0.1): DistributionRow[] {
  const sum = (record: Record<string, number>) => Object.values(record).reduce((total, value) => total + Math.max(0, value), 0);
  const targetTotal = sum(target);
  const actualTotal = sum(actual);
  return [...new Set([...Object.keys(target), ...Object.keys(actual)])].sort().map((id) => {
    const t = targetTotal ? Math.max(0, target[id] ?? 0) / targetTotal : 0;
    const a = actualTotal ? Math.max(0, actual[id] ?? 0) / actualTotal : 0;
    const delta = a - t;
    return { id, target: round(t), actual: round(a), delta: round(delta), status: Math.abs(delta) <= tolerance ? "on_target" : delta < 0 ? "under" : "over" };
  });
}

// ---------------------------------------------------------------- slots

const MIN_MS = 60_000;

/**
 * Pure. The cadence's slots in the next `days` days, minus the ones already taken, honouring maxPerDay, maxPerWeek
 * (Monday to Sunday, local) and the minimum gap. `occupied` includes rejected and canceled items on purpose:
 * their slot is not given to someone else.
 */
export function buildSocialSlots(input: { cadence: SocialStrategyConfig["cadence"]; from: Date; days: number; occupied: Date[] }): Date[] {
  const { cadence, from, days } = input;
  const until = from.getTime() + days * DAY_MS;
  const taken = input.occupied.map((at) => at.getTime());
  const chosen: Date[] = [];
  const dayOf = (at: number) => localDateInZone(new Date(at), cadence.timezone);
  const weekOf = (date: string) => {
    const midnight = Date.parse(`${date}T00:00:00Z`);
    return new Date(midnight - ((new Date(midnight).getUTCDay() + 6) % 7) * DAY_MS).toISOString().slice(0, 10);
  };
  const times = [...cadence.times].sort();
  let date = dayOf(from.getTime());
  for (let offset = 0; offset <= days + 1; offset += 1, date = nextLocalDate(date)) {
    if (!cadence.days.includes(new Date(`${date}T00:00:00Z`).getUTCDay())) continue;
    for (const time of times) {
      const at = zonedTimeToUtc(date, time, cadence.timezone).getTime();
      if (at <= from.getTime() || at > until) continue;
      const gap = cadence.minGapMinutes * MIN_MS;
      if (taken.some((other) => (gap ? Math.abs(other - at) < gap : other === at))) continue;
      if (taken.filter((other) => dayOf(other) === date).length >= cadence.maxPerDay) continue;
      if (taken.filter((other) => weekOf(dayOf(other)) === weekOf(date)).length >= cadence.maxPerWeek) continue;
      taken.push(at);
      chosen.push(new Date(at));
    }
  }
  return chosen.sort((a, b) => a.getTime() - b.getTime());
}

// ---------------------------------------------------------------- candidates

type Candidate = {
  key: string;
  origin: SocialOrigin;
  topic: string;
  brief: string;
  url: string | null;
  evidence: EvidenceRef[];
  publishedAt: Date | null;
  freshnessDays: number | null;
  pillar: string | null;
  hints: Set<string>;
  audience: string | null;
  priority: number;
  articleId: string | null;
  seriesOf: string | null;
  hasImage: boolean;
  source: PlannedPost["source"];
};

const NO_SOURCE: PlannedPost["source"] = { articleId: null, projectId: null, versionId: null, sourceItemId: null, backlogItemId: null, campaignId: null };
const hasEvidence = (refs: EvidenceRef[]) => refs.some((ref) => ref.type !== "strategy");
const ARTICLE_FRESH_DAYS = 90;

/** Everything that could be posted, before any slot. Articles are classified (new or repurposed) per slot. */
function buildCandidates(input: PlanInput): Candidate[] {
  const { strategy, candidates } = input;
  const out: Candidate[] = [];
  for (const article of candidates.articles) {
    out.push({
      key: `article:${article.id}`, origin: "article", topic: article.title, brief: article.title, url: article.url,
      evidence: [{ type: "article", id: article.id, title: article.title, url: article.url }],
      publishedAt: article.publishedAt, freshnessDays: ARTICLE_FRESH_DAYS, pillar: article.pillar ?? null,
      hints: wordSet([article.title, ...article.topics].join(" ")), audience: article.audience ?? null, priority: 0, articleId: article.id, seriesOf: null, hasImage: article.hasImage ?? false,
      source: { ...NO_SOURCE, articleId: article.id, projectId: article.projectId ?? null, versionId: article.versionId ?? null },
    });
  }
  for (const item of candidates.news) {
    const age = (input.now.getTime() - item.publishedAt.getTime()) / DAY_MS;
    if (age > strategy.sources.maxAgeDays) continue;
    out.push({
      key: `news:${item.id}`, origin: "news", topic: item.title, brief: item.title, url: item.url,
      evidence: item.evidence.length ? item.evidence : [{ type: "source_item", id: item.id, title: item.title, url: item.url }],
      publishedAt: item.publishedAt, freshnessDays: strategy.sources.maxAgeDays, pillar: item.pillar ?? null,
      hints: wordSet([item.title, ...item.topics].join(" ")), audience: null, priority: 0, articleId: null, seriesOf: null, hasImage: false,
      source: { ...NO_SOURCE, sourceItemId: item.id },
    });
  }
  for (const pillar of strategy.pillars) {
    for (const topic of pillar.topics) {
      out.push({
        key: `evergreen:${pillar.id}:${normalizeTopic(topic)}`, origin: "evergreen", topic, brief: `Tema del pilar «${pillar.label}»: ${topic}`, url: null,
        evidence: [{ type: "strategy", id: pillar.id, title: pillar.label }],
        publishedAt: null, freshnessDays: null, pillar: pillar.id, hints: wordSet(topic), audience: null, priority: 0, articleId: null, seriesOf: null, hasImage: false, source: NO_SOURCE,
      });
    }
  }
  for (const item of candidates.backlog) {
    out.push({
      key: `backlog:${item.id}`, origin: "original", topic: item.topic, brief: item.brief || item.topic, url: null, evidence: item.evidence ?? [],
      publishedAt: null, freshnessDays: null, pillar: item.pillar, hints: wordSet(`${item.topic} ${item.brief}`), audience: null, priority: 0, articleId: null, seriesOf: null, hasImage: false,
      source: { ...NO_SOURCE, backlogItemId: item.id },
    });
  }
  for (const campaign of candidates.campaigns) {
    const origin: SocialOrigin = campaign.kind === "series" ? "series" : campaign.kind === "promotion" ? "promotion" : "campaign";
    const topics = campaign.topics.length ? campaign.topics : [campaign.name];
    topics.forEach((topic, index) => {
      out.push({
        key: `campaign:${campaign.id}:${index}`, origin, topic, brief: campaign.description?.trim() || `${campaign.name}: ${topic}`, url: campaign.url ?? null,
        evidence: [{ type: "campaign", id: campaign.id, title: campaign.name, url: campaign.url ?? null }],
        publishedAt: null, freshnessDays: null, pillar: null, hints: wordSet(`${campaign.name} ${topic}`), audience: null, priority: campaign.priority,
        articleId: null, seriesOf: origin === "series" ? campaign.id : null, hasImage: false, source: { ...NO_SOURCE, campaignId: campaign.id },
      });
    });
  }
  return out;
}

function pillarMatch(candidate: Candidate, pillar: { id: string; label: string; topics: string[] } | null): number {
  if (!pillar) return 0.5;
  if (candidate.pillar === pillar.id) return 1;
  const own = wordSet(`${pillar.label} ${pillar.topics.join(" ")}`);
  if (!own.size || !candidate.hints.size) return 0;
  let shared = 0;
  for (const word of candidate.hints) if (own.has(word)) shared += 1;
  return Math.min(0.9, shared / Math.min(own.size, candidate.hints.size));
}

type ExclusionReason = "prohibited" | "no_evidence" | "series_used" | "cooldown" | "cross_post" | "duplicate";
const EXCLUSION_LABELS: Record<ExclusionReason, string> = {
  prohibited: "tema o expresión prohibidos",
  no_evidence: "sin fuente que lo respalde",
  series_used: "tema de la serie ya publicado",
  cooldown: "tema publicado hace poco en esta red",
  cross_post: "el mismo contenido sale en otra red demasiado cerca",
  duplicate: "demasiado parecido a una publicación reciente",
};
const OBJECTIVE_NAMES: Record<string, string> = {
  traffic: "Tráfico", authority: "Autoridad", awareness: "Notoriedad", engagement: "Interacción", growth: "Crecimiento",
  community: "Comunidad", leads: "Captación", conversion: "Conversión", retention: "Fidelización",
};
const FORMAT_NAMES: Record<string, string> = {
  x_post: "Post de X", x_thread: "Hilo de X", instagram_caption: "Pie de foto de Instagram", instagram_story: "Historia de Instagram",
  instagram_carousel: "Carrusel de Instagram", facebook_post: "Post de Facebook", social_post: "Post genérico",
};
const ORIGIN_LABELS: Record<SocialOrigin, string> = {
  article: "artículo", original: "idea original", evergreen: "tema permanente", news: "noticia", campaign: "campaña", series: "serie", promotion: "promoción", repurpose: "artículo ya publicado",
};

// ---------------------------------------------------------------- planner

/**
 * For each slot, in time order: pick intent, pillar, audience, funnel stage, format and origin by weighted deficit (the
 * option furthest below its target share among the posts around the slot), then the best-scoring candidate that survives
 * the cooldown, near-duplicate, cross-post, prohibited-topic and evidence rules. A slot nothing fits stays empty.
 */
export function planSocialPosts(input: PlanInput): PlannedPost[] {
  const { strategy, channel, seed } = input;
  const supported = new Set(input.supportedFormats);
  const perf = input.performance ?? {};
  const base = buildCandidates(input);
  const planned: PlannerHistory[] = [];
  // An idea from the backlog is used once; articles and pillar topics may come back after their cooldown.
  const usedBacklog = new Set<string>();
  const similarityCache = new Map<string, number>();
  const similarity = (a: string, b: string) => {
    const key = `${a}\u0000${b}`;
    let value = similarityCache.get(key);
    if (value === undefined) similarityCache.set(key, value = textSimilarity(a, b));
    return value;
  };
  const prohibitedTopics = strategy.prohibited.topics.map(normalizeTopic).filter(Boolean);
  const prohibitedExpressions = strategy.prohibited.expressions.map((entry) => entry.toLowerCase()).filter(Boolean);
  const { maxSimilarity, topicCooldownDays, crossPostGapHours } = strategy.originality;

  const slots = [...new Map(input.slots.map((slot) => [slot.getTime(), slot])).values()].sort((a, b) => a.getTime() - b.getTime());
  return slots.map((slot): PlannedPost => {
    const at = slot.getTime();
    const slotId = slot.toISOString();
    const slotReason: DecisionReason = { factor: "slot", detail: `Hueco del calendario: ${utcMinute(slot)}.` };
    const all = [...input.history, ...planned];
    const window = all.filter((post) => post.channel === channel && Math.abs(post.at.getTime() - at) <= WINDOW_DAYS * DAY_MS);
    const empty = (...why: DecisionReason[]): PlannedPost => ({ slot, empty: true, dimensions: null, evidence: [], reasons: [slotReason, ...why], brief: "", url: null, source: NO_SOURCE });

    // Which candidates can be posted in this slot, and why the others cannot.
    const sameChannel = all.filter((post) => post.channel === channel);
    const otherChannels = all.filter((post) => post.channel !== channel);
    const dupScopeMs = Math.max(topicCooldownDays, 7) * DAY_MS;
    const excluded = new Map<SocialOrigin, Map<ExclusionReason, number>>();
    const exclude = (origin: SocialOrigin, reason: ExclusionReason) => {
      const tally = excluded.get(origin) ?? new Map<ExclusionReason, number>();
      tally.set(reason, (tally.get(reason) ?? 0) + 1);
      excluded.set(origin, tally);
    };
    const usable = new Map<SocialOrigin, Candidate[]>();
    const seriesDone = (candidate: Candidate) => sameChannel.some((post) => post.dimensions.campaignId === candidate.seriesOf && normalizeTopic(post.topic) === normalizeTopic(candidate.topic));
    const seriesNext = new Map<string, string>();
    for (const candidate of base) {
      if (candidate.seriesOf && !seriesNext.has(candidate.seriesOf) && !seriesDone(candidate)) seriesNext.set(candidate.seriesOf, candidate.key);
    }
    for (const candidate of base) {
      if (candidate.source.backlogItemId && usedBacklog.has(candidate.source.backlogItemId)) continue;
      const origin: SocialOrigin = candidate.origin === "article" && sameChannel.some((post) => post.articleId === candidate.articleId) ? "repurpose" : candidate.origin;
      if (candidate.seriesOf) {
        if (seriesDone(candidate)) continue;
        // A series only offers its next topic; the later ones wait their turn.
        if (seriesNext.get(candidate.seriesOf) !== candidate.key) continue;
      }
      const topic = normalizeTopic(candidate.topic);
      const text = `${topic} ${normalizeTopic(candidate.brief)}`;
      let reason: ExclusionReason | null = null;
      if (prohibitedTopics.some((entry) => text.includes(entry)) || prohibitedExpressions.some((entry) => `${candidate.topic} ${candidate.brief}`.toLowerCase().includes(entry))) reason = "prohibited";
      else if (strategy.sources.requireEvidence && !hasEvidence(candidate.evidence)) reason = "no_evidence";
      else if (sameChannel.some((post) => Math.abs(post.at.getTime() - at) < topicCooldownDays * DAY_MS && (normalizeTopic(post.topic) === topic || (candidate.articleId && post.articleId === candidate.articleId)))) reason = "cooldown";
      else if (otherChannels.some((post) => Math.abs(post.at.getTime() - at) < crossPostGapHours * 3_600_000 && ((candidate.articleId && post.articleId === candidate.articleId) || normalizeTopic(post.topic) === topic))) reason = "cross_post";
      else if (sameChannel.some((post) => Math.abs(post.at.getTime() - at) < dupScopeMs && Math.max(similarity(candidate.topic, post.topic), post.text ? similarity(candidate.topic, post.text) : 0) >= maxSimilarity)) reason = "duplicate";
      if (reason) {
        exclude(origin, reason);
        continue;
      }
      usable.set(origin, [...(usable.get(origin) ?? []), candidate]);
    }

    const formatOptions = labelled(strategy.formats.map((entry) => ({ id: entry.id, label: FORMAT_NAMES[entry.id] ?? entry.id, weight: entry.weight }))).filter((option) => supported.has(option.id as SocialContentType));
    if (!formatOptions.some((option) => option.weight > 0)) {
      return empty({ factor: "format", detail: "Ningún formato de la estrategia se puede publicar con la conexión actual de esta red." });
    }
    const originOptions = strategy.origins.map((entry) => ({ id: entry.id, label: ORIGIN_LABELS[entry.id], weight: entry.weight })).filter((option) => (usable.get(option.id as SocialOrigin)?.length ?? 0) > 0);
    const origin = choose(originOptions, countBy(window, (post) => post.dimensions.origin).counts, countBy(window, (post) => post.dimensions.origin).total, perf.origins, [seed, slotId, "origin"]);
    if (!origin) {
      const parts = [...excluded].map(([key, tally]) => `${ORIGIN_LABELS[key]}: ${[...tally].map(([why, n]) => `${n} ${EXCLUSION_LABELS[why]}`).join(", ")}`);
      return empty({
        factor: "no_candidate",
        detail: parts.length
          ? `Ningún contenido cumple las reglas para este hueco (${parts.join("; ")}). No se rellena con contenido inventado.`
          : "No hay ningún artículo, noticia, campaña ni tema pendiente con peso en la estrategia. No se rellena con contenido inventado.",
        value: parts.length,
      });
    }

    const pick = (items: WeightedOption[], pickId: (post: PlannerHistory) => string | null | undefined, multipliers: Record<string, number> | undefined, name: string) => {
      const { counts, total } = countBy(window, pickId);
      return choose(labelled(items), counts, total, multipliers, [seed, slotId, name]);
    };
    const objectiveItems: WeightedOption[] = [strategy.objectives.primary, ...strategy.objectives.secondary].map((id, index) => ({
      id,
      label: strategy.objectives.custom.find((entry) => entry.id === id)?.label ?? OBJECTIVE_NAMES[id] ?? id,
      weight: index === 0 ? 3 : 1,
    }));
    const objective = pick(objectiveItems, (post) => post.dimensions.objective, perf.objectives, "objective");
    const intent = pick(strategy.intents, (post) => post.dimensions.intent, perf.intents, "intent");
    const pillar = pick(strategy.pillars, (post) => post.dimensions.pillar, perf.pillars, "pillar");
    const audience = pick(strategy.audiences, (post) => post.dimensions.audience, perf.audiences, "audience");
    const funnel = pick(strategy.funnel, (post) => post.dimensions.funnel, perf.funnel, "funnel");
    const format = choose(formatOptions, countBy(window, (post) => post.dimensions.format).counts, countBy(window, (post) => post.dimensions.format).total, perf.formats, [seed, slotId, "format"]);
    if (!objective || !intent || !format) return empty({ factor: "strategy", detail: "La estrategia no tiene ninguna intención o formato con peso mayor que cero." });

    const chosenPillar = pillar ? strategy.pillars.find((entry) => entry.id === pillar.id) ?? null : null;
    const scored = (usable.get(origin.id as SocialOrigin) ?? []).map((candidate) => {
      const age = candidate.publishedAt && candidate.freshnessDays ? Math.max(0, (at - candidate.publishedAt.getTime()) / DAY_MS) : null;
      const freshness = age === null || !candidate.freshnessDays ? 0.5 : Math.max(0, 1 - age / candidate.freshnessDays);
      const pillarScore = pillarMatch(candidate, chosenPillar);
      const campaign = candidate.priority / 100;
      const audienceScore = !audience || !candidate.audience ? 0.5 : candidate.audience === audience.id ? 1 : 0;
      const total = SCORE_WEIGHTS.freshness * freshness + SCORE_WEIGHTS.pillar * pillarScore + SCORE_WEIGHTS.campaign * campaign + SCORE_WEIGHTS.audience * audienceScore;
      return { candidate, freshness, pillarScore, campaign, audienceScore, total, tie: seededUnit(seed, slotId, candidate.key) };
    }).sort((a, b) => b.total - a.total || b.tie - a.tie || a.candidate.key.localeCompare(b.candidate.key));
    const best = scored[0];
    const { candidate } = best;
    // Instagram cannot publish a single post or story with no picture: without one, the carousel draws its own slides.
    let formatId = format.id as SocialContentType;
    const formatSwitched = requiresImage(channel, formatId) && !candidate.hasImage;
    if (formatSwitched) {
      if (!supported.has("instagram_carousel")) return empty({ factor: "format", detail: "Este contenido no tiene imagen y la conexión de Instagram no puede publicar carruseles: no se planifica un formato que no se podría publicar." });
      formatId = "instagram_carousel";
    }

    const ctaOptions = strategy.cta.options;
    const wantsCta = strategy.cta.policy === "always" || (strategy.cta.policy === "sometimes" && seededUnit(seed, slotId, "cta") < 0.5);
    const cta = wantsCta && ctaOptions.length ? ctaOptions[Math.floor(seededUnit(seed, slotId, "cta-option") * ctaOptions.length)] : null;

    const share = (label: string, choice: Choice) => ({
      factor: label,
      detail: `«${choice.label}»: objetivo ${pct(choice.target)}, actual ${pct(choice.actual)} en las ${choice.posts} publicaciones del entorno de este hueco.`,
      value: round(choice.deficit),
    });
    const dimensions: SocialDimensions = {
      objective: objective.id,
      intent: intent.id,
      audience: audience?.id ?? null,
      pillar: pillar?.id ?? null,
      funnel: funnel?.id ?? null,
      format: formatId,
      origin: origin.id as SocialOrigin,
      topic: candidate.topic,
      cta,
      campaignId: candidate.source.campaignId,
      expectedMetric: expectedMetricFor(strategy, objective.id),
    };
    const dropped = [...excluded.values()].reduce((sum, tally) => sum + [...tally.values()].reduce((a, b) => a + b, 0), 0);
    const reasons: DecisionReason[] = [
      slotReason,
      share("objective", objective),
      share("intent", intent),
      ...(pillar ? [share("pillar", pillar)] : []),
      ...(audience ? [share("audience", audience)] : []),
      ...(funnel ? [share("funnel", funnel)] : []),
      share("format", format),
      ...(formatSwitched ? [{ factor: "format_image", detail: "El contenido no tiene imagen y Instagram no publica este formato sin ella: se usa un carrusel." }] : []),
      share("origin", origin),
      { factor: "freshness", detail: `Frescura ${round(best.freshness, 2)} (peso ${SCORE_WEIGHTS.freshness}).`, value: round(best.freshness) },
      { factor: "pillar_match", detail: `Encaje con el pilar elegido ${round(best.pillarScore, 2)} (peso ${SCORE_WEIGHTS.pillar}).`, value: round(best.pillarScore) },
      { factor: "campaign_priority", detail: `Prioridad de campaña ${round(best.campaign, 2)} (peso ${SCORE_WEIGHTS.campaign}).`, value: round(best.campaign) },
      { factor: "audience_match", detail: `Encaje con la audiencia ${round(best.audienceScore, 2)} (peso ${SCORE_WEIGHTS.audience}).`, value: round(best.audienceScore) },
      { factor: "score", detail: `Puntuación total ${round(best.total, 3)} entre ${scored.length} candidatos de ${ORIGIN_LABELS[origin.id as SocialOrigin]}.`, value: round(best.total) },
      ...(dropped ? [{ factor: "excluded", detail: `${dropped} candidatos descartados por las reglas de originalidad, fuentes o temas prohibidos.`, value: dropped }] : []),
    ];
    if (candidate.source.backlogItemId) usedBacklog.add(candidate.source.backlogItemId);
    planned.push({ channel, at: slot, topic: candidate.topic, text: candidate.brief, articleId: candidate.articleId, dimensions });
    return { slot, empty: false, dimensions, evidence: candidate.evidence, reasons, brief: candidate.brief, url: candidate.url, source: candidate.source };
  });
}
