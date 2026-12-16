import type { SocialChannel, SocialContentType } from "@prisma/client";
import type { QualityCheck, QualityReport, SocialStrategyConfig } from "./social-types";
import { formatXThread, X_POST_LIMIT, xWeightedLength } from "./social-x";

/** Pure: no database, no AI. The generator feeds it the text and what the model was allowed to use. */

export const INSTAGRAM_CAPTION_MAX = 2200;
export const FACEBOOK_POST_MAX = 1500;
export const STORY_OVERLAY_MAX = 60;
export const SLIDE_HEADLINE_MAX = 60;
export const SLIDE_BODY_MAX = 180;
export const SLIDES_MIN = 4;
export const SLIDES_MAX = 7;

export type QualityInput = {
  channel: SocialChannel;
  contentType: SocialContentType;
  /** The final text, article link included. */
  body: string;
  hashtags: string[];
  /** Content slides only (the closing brand slide is added later). */
  slides?: Array<{ headline: string; body: string }>;
  strategy: Pick<SocialStrategyConfig, "hashtags" | "prohibited" | "cta" | "links" | "media" | "originality" | "quality" | "sources" | "brandSafety">;
  /** Everything the model was allowed to take facts from: article, brief, source items, what an editor typed. */
  sourceText: string;
  recentBodies: string[];
  hasMedia: boolean;
  /** False when the post has no link to offer (a post without an article). */
  linkAvailable: boolean;
};

const WEIGHTS: Record<string, number> = {
  length: 30, slides: 20, hashtags: 10, banned_hashtags: 15, prohibited: 50, figures: 40, similarity: 30,
  cta: 10, links: 10, media: 20, evidence: 30,
};
/** Failing one of these only lowers the score; the post can still pass if the score holds. */
const ADVISORY = new Set(["hashtags", "cta"]);
/** The repair call can fix these by rewriting; media and evidence need a person. */
export const FIXABLE_CHECKS = new Set(["length", "slides", "hashtags", "banned_hashtags", "prohibited", "figures", "similarity", "cta", "links"]);

/** Instagram refuses a single post or story with no picture; only carousels draw their own slides. */
export const requiresImage = (channel: SocialChannel, contentType: SocialContentType) => channel === "instagram" && contentType !== "instagram_carousel";

const URL_PATTERN = /https?:\/\/\S+/gi;

export function normalizeText(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function tokens(text: string): string[] {
  return normalizeText(text).replace(URL_PATTERN, " ").replace(/#\S+/g, " ").split(/[^a-z0-9]+/).filter(Boolean);
}

/** 0..1. Jaccard over word pairs, so reordered or lightly edited copies still score high. */
export function textSimilarity(a: string, b: string): number {
  const shingles = (text: string) => {
    const words = tokens(text);
    if (words.length === 0) return new Set<string>();
    if (words.length === 1) return new Set(words);
    return new Set(words.slice(1).map((word, index) => `${words[index]} ${word}`));
  };
  const left = shingles(a);
  const right = shingles(b);
  if (left.size === 0 || right.size === 0) return 0;
  let common = 0;
  for (const item of left) if (right.has(item)) common += 1;
  return common / (left.size + right.size - common);
}

const MONTHS = "enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|january|february|march|april|may|june|july|august|september|october|november|december";

/** Figures a reader would take as fact: percentages, money, years, dates, decimals and any number from 100 up. */
export function extractFigures(text: string): string[] {
  const clean = normalizeText(text)
    .replace(URL_PATTERN, " ")
    .replace(/#\S+/g, " ")
    // "1/5" is thread numbering, not a figure.
    .replace(/\b\d{1,2}\/\d{1,2}\b(?!\/)/g, " ");
  const found = new Set<string>();
  const pattern = new RegExp(`(\\d[\\d.,]*)\\s*(%|€|\\$|£|euros?|dolares?|usd|eur|por ciento|(?:de )?(?:${MONTHS})\\b)?`, "g");
  for (const match of clean.matchAll(pattern)) {
    const raw = match[1].replace(/[.,]+$/, "");
    const unit = match[2];
    const digits = raw.replace(/[.,]/g, "");
    if (!digits) continue;
    const decimal = /[.,]\d{1,2}$/.test(raw) && !/^\d{1,3}([.,]\d{3})+$/.test(raw);
    if (unit || decimal || digits.length >= 3) found.add(decimal ? raw.replace(",", ".") : digits);
  }
  return Array.from(found);
}

function sourceFigures(source: string): Set<string> {
  const all = new Set<string>();
  // Bare numbers of the source count too: "dos 50" in the source covers "50" in the post.
  for (const match of normalizeText(source).matchAll(/\d[\d.,]*/g)) {
    const raw = match[0].replace(/[.,]+$/, "");
    all.add(raw.replace(/[.,]/g, ""));
    all.add(raw.replace(",", "."));
  }
  return all;
}

function containsAny(text: string, phrases: string[]): string | null {
  const haystack = normalizeText(text);
  for (const phrase of phrases) {
    const needle = normalizeText(phrase.trim());
    if (needle && haystack.includes(needle)) return phrase;
  }
  return null;
}

const CTA_PATTERN = /\?|\b(lee|leelo|descubre|entra|visita|comparte|comenta|sigue|suscribete|guarda|cuentanos|haz clic|read|learn|click|share|comment|follow|save|subscribe|discover|visit)\b/i;

export function checkSocialPost(input: QualityInput): QualityReport {
  const { strategy, contentType, channel } = input;
  const checks: QualityCheck[] = [];
  const add = (id: string, passed: boolean, ok: string, bad: string) => checks.push({ id, passed, detail: passed ? ok : bad });
  const slides = input.slides ?? [];
  const everything = [input.body, ...slides.flatMap((slide) => [slide.headline, slide.body])].join("\n");

  // ── length
  if (!input.body.trim()) {
    add("length", false, "", "El texto está vacío.");
  } else if (contentType === "x_post") {
    const length = xWeightedLength(input.body);
    add("length", length <= X_POST_LIMIT, `${length} de ${X_POST_LIMIT} caracteres en X.`, `El post de X mide ${length} caracteres y el límite es ${X_POST_LIMIT}.`);
  } else if (contentType === "x_thread") {
    let parts = 0;
    let problem = "";
    try {
      parts = formatXThread(input.body).length;
      if (parts < 2) problem = "El hilo necesita al menos dos posts.";
      else if (parts > 10) problem = `El hilo tiene ${parts} posts y el máximo es 10.`;
    } catch {
      problem = "Hay un texto del hilo que no se puede partir en posts de 280 caracteres.";
    }
    add("length", !problem, `Hilo de ${parts} posts.`, problem);
  } else if (contentType === "instagram_story") {
    const length = input.body.trim().length;
    add("length", length <= STORY_OVERLAY_MAX, `${length} de ${STORY_OVERLAY_MAX} caracteres en la historia.`, `El texto de la historia mide ${length} caracteres y el máximo es ${STORY_OVERLAY_MAX}.`);
  } else {
    const max = channel === "facebook" ? FACEBOOK_POST_MAX : INSTAGRAM_CAPTION_MAX;
    add("length", input.body.length <= max, `${input.body.length} de ${max} caracteres.`, `El texto mide ${input.body.length} caracteres y el máximo en esta red es ${max}.`);
  }

  // ── slides
  if (contentType === "instagram_carousel" || contentType === "facebook_post") {
    const problems: string[] = [];
    if (slides.length < SLIDES_MIN || slides.length > SLIDES_MAX) problems.push(`hay ${slides.length} diapositivas y deben ser entre ${SLIDES_MIN} y ${SLIDES_MAX}`);
    slides.forEach((slide, index) => {
      if (slide.headline.trim().length > SLIDE_HEADLINE_MAX) problems.push(`el título de la diapositiva ${index + 1} supera ${SLIDE_HEADLINE_MAX} caracteres`);
      if (slide.body.trim().length > SLIDE_BODY_MAX) problems.push(`el texto de la diapositiva ${index + 1} supera ${SLIDE_BODY_MAX} caracteres`);
    });
    add("slides", problems.length === 0, `${slides.length} diapositivas dentro de los límites.`, `Diapositivas: ${problems.join("; ")}.`);
  }

  // ── hashtags
  const tags = input.hashtags.map((tag) => normalizeText(tag).replace(/^#/, ""));
  const { min, max, banned } = strategy.hashtags;
  const bannedHit = banned.find((tag) => tags.includes(normalizeText(tag).replace(/^#/, "")));
  add("banned_hashtags", !bannedHit, "Sin hashtags vetados.", `Usa el hashtag vetado #${(bannedHit ?? "").replace(/^#/, "")}.`);
  add("hashtags", tags.length >= min && tags.length <= max, `${tags.length} hashtags (entre ${min} y ${max}).`, `Hay ${tags.length} hashtags y deben ser entre ${min} y ${max}.`);

  // ── prohibited topics and expressions
  const hit = containsAny(everything, [...strategy.prohibited.topics, ...strategy.prohibited.expressions]);
  add("prohibited", !hit, "Sin temas ni expresiones prohibidos.", `Contiene lo prohibido: "${hit}".`);

  // ── figures that the source does not contain
  const known = sourceFigures(input.sourceText);
  const invented = extractFigures(everything).filter((figure) => !known.has(figure));
  add("figures", invented.length === 0, "Todas las cifras y fechas salen de la fuente.", `Cifras o fechas que no están en la fuente: ${invented.slice(0, 5).join(", ")}.`);

  // ── originality
  let worst = 0;
  for (const recent of input.recentBodies) worst = Math.max(worst, textSimilarity(input.body, recent));
  add("similarity", worst <= strategy.originality.maxSimilarity, `Parecido máximo con publicaciones recientes: ${Math.round(worst * 100)}%.`,
    `Se parece un ${Math.round(worst * 100)}% a una publicación reciente y el máximo es ${Math.round(strategy.originality.maxSimilarity * 100)}%.`);

  // ── CTA and link policy
  const hasLink = /https?:\/\//i.test(input.body);
  if (strategy.cta.policy === "always") {
    const present = CTA_PATTERN.test(normalizeText(everything)) || hasLink || containsAny(everything, strategy.cta.options) !== null;
    add("cta", present, "Incluye una llamada a la acción.", "Falta una llamada a la acción.");
  } else if (strategy.cta.policy === "never") {
    const used = containsAny(everything, strategy.cta.options);
    add("cta", !used, "Sin llamada a la acción, como pide la estrategia.", `La estrategia no admite llamadas a la acción y el texto usa "${used}".`);
  }
  if (strategy.links.policy === "never") add("links", !hasLink, "Sin enlaces, como pide la estrategia.", "La estrategia no admite enlaces en el texto.");
  else if (strategy.links.policy === "always" && input.linkAvailable) add("links", hasLink, "Incluye el enlace.", "Falta el enlace al artículo.");

  // ── media and evidence
  // The strategy cannot waive what the network demands.
  if (requiresImage(channel, contentType)) add("media", input.hasMedia, "Tiene imagen.", "Instagram no publica este formato sin imagen y este post no la tiene.");
  else if (strategy.media.required) add("media", input.hasMedia || slides.length > 0, "Tiene imagen.", "La estrategia exige imagen y este post no la tiene.");
  if (strategy.sources.requireEvidence) add("evidence", input.sourceText.trim().length > 0, "Tiene fuente.", "La estrategia exige una fuente y este post no tiene ninguna.");

  const penalty = checks.filter((check) => !check.passed).reduce((sum, check) => sum + (WEIGHTS[check.id] ?? 10), 0);
  const score = Math.max(0, 100 - penalty);
  const blocking = checks.some((check) => !check.passed && !ADVISORY.has(check.id));
  return { passed: !blocking && score >= strategy.quality.minScore, score, checks, reviewedByAi: false };
}
