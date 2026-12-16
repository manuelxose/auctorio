import assert from "node:assert/strict";
import test from "node:test";
import { checkSocialPost, extractFigures, textSimilarity, type QualityInput } from "../src/studio/social-quality";
import { SOCIAL_STRATEGY_DEFAULTS } from "../src/studio/social-strategy";

const SOURCE = "La serie estrena el 12 de marzo con 8 episodios. El 45% del público la vio en 2025. Cuesta 9,99 € al mes.";

const base = (over: Partial<QualityInput> = {}): QualityInput => ({
  channel: "x", contentType: "x_post", body: "La serie estrena el 12 de marzo. ¿La verás?", hashtags: [],
  strategy: SOCIAL_STRATEGY_DEFAULTS, sourceText: SOURCE, recentBodies: [], hasMedia: false, linkAvailable: false, ...over,
});
const failed = (input: QualityInput) => checkSocialPost(input).checks.filter((check) => !check.passed).map((check) => check.id);

test("a clean post passes with a full score and every check explains itself in Spanish", () => {
  const report = checkSocialPost(base());
  assert.equal(report.passed, true);
  assert.equal(report.score, 100);
  assert.ok(report.checks.every((check) => check.detail.length > 0));
});

test("length limits per format: X, thread, story, Instagram, Facebook", () => {
  assert.deepEqual(failed(base({ body: "a".repeat(281) })), ["length"]);
  assert.deepEqual(failed(base({ contentType: "x_thread", body: "Uno solo." })), ["length"]);
  assert.deepEqual(failed(base({ contentType: "x_thread", body: "Uno.\n\nDos." })), []);
  assert.deepEqual(failed(base({ channel: "instagram", contentType: "instagram_story", body: "a".repeat(61), hasMedia: true })), ["length"]);
  assert.deepEqual(failed(base({ channel: "instagram", contentType: "instagram_caption", body: "a".repeat(2201), hasMedia: true })), ["length"]);
  assert.deepEqual(failed(base({ channel: "facebook", contentType: "social_post", body: "a".repeat(1501) })), ["length"]);
  assert.deepEqual(failed(base({ body: "  " })), ["length"]);
});

test("an Instagram post or story needs an image whatever the strategy says; a carousel draws its own", () => {
  const waived = { ...SOCIAL_STRATEGY_DEFAULTS, media: { required: false, generateImages: false } };
  for (const contentType of ["instagram_caption", "instagram_story", "social_post"] as const) {
    assert.deepEqual(failed(base({ channel: "instagram", contentType, strategy: waived })), ["media"], contentType);
    assert.deepEqual(failed(base({ channel: "instagram", contentType, strategy: waived, hasMedia: true })), [], contentType);
  }
  const slide = { headline: "Título", body: "Texto" };
  assert.deepEqual(failed(base({ channel: "instagram", contentType: "instagram_carousel", strategy: waived, slides: Array(4).fill(slide) })), []);
  assert.deepEqual(failed(base({ channel: "x", contentType: "x_post", strategy: waived })), []);
});

test("carousel needs 4 to 7 slides within the text limits", () => {
  const slide = { headline: "Título", body: "Texto" };
  const carousel = (slides: typeof slide[]) => base({ channel: "instagram", contentType: "instagram_carousel", body: "Pie", slides });
  assert.deepEqual(failed(carousel(Array(4).fill(slide))), []);
  assert.deepEqual(failed(carousel(Array(3).fill(slide))), ["slides"]);
  assert.deepEqual(failed(carousel(Array(8).fill(slide))), ["slides"]);
  assert.deepEqual(failed(carousel([{ headline: "h".repeat(61), body: "" }, ...Array(3).fill(slide)])), ["slides"]);
  assert.deepEqual(failed(carousel([{ headline: "h", body: "b".repeat(181) }, ...Array(3).fill(slide)])), ["slides"]);
});

test("hashtag count and banned hashtags", () => {
  const strategy = { ...SOCIAL_STRATEGY_DEFAULTS, hashtags: { min: 1, max: 2, always: [], banned: ["spam"] } };
  assert.deepEqual(failed(base({ strategy, hashtags: [] })), ["hashtags"]);
  assert.deepEqual(failed(base({ strategy, hashtags: ["#a", "#b", "#c"] })), ["hashtags"]);
  assert.deepEqual(failed(base({ strategy, hashtags: ["#SPAM"] })), ["banned_hashtags"]);
  assert.deepEqual(failed(base({ strategy, hashtags: ["#a"] })), []);
});

test("prohibited topics and expressions are matched without accents or case", () => {
  const strategy = { ...SOCIAL_STRATEGY_DEFAULTS, prohibited: { topics: ["política"], expressions: ["el mejor del mundo"] } };
  assert.deepEqual(failed(base({ strategy, body: "Hablemos de POLITICA hoy." })), ["prohibited"]);
  assert.deepEqual(failed(base({ strategy, body: "Es El Mejor Del Mundo." })), ["prohibited"]);
  assert.deepEqual(failed(base({ strategy })), []);
  // A prohibited word in a slide counts too.
  assert.deepEqual(failed(base({ strategy, channel: "instagram", contentType: "instagram_carousel", body: "ok", slides: Array(4).fill({ headline: "política", body: "" }) })), ["prohibited"]);
});

test("invented figures are rejected, figures from the source are not", () => {
  assert.deepEqual(failed(base({ body: "El 45% la vio en 2025." })), []);
  assert.deepEqual(failed(base({ body: "Cuesta 9,99 € al mes." })), []);
  assert.deepEqual(failed(base({ body: "El 60% la vio." })), ["figures"]);
  assert.deepEqual(failed(base({ body: "Estrena el 20 de marzo." })), ["figures"]);
  assert.deepEqual(failed(base({ body: "Ya van 1.500 fans." })), ["figures"]);
  assert.equal(checkSocialPost(base({ body: "El 60% la vio." })).passed, false);
  // Small counts, thread numbering and hashtags are not claims.
  assert.deepEqual(extractFigures("5 claves, 1/3 #2026 https://x.com/a/2025"), []);
  assert.deepEqual(failed(base({ contentType: "x_thread", body: "1/2 Hola.\n\n2/2 Adiós." })), []);
});

test("similarity with recent posts uses the strategy limit", () => {
  const recent = "La serie estrena el 12 de marzo. ¿La verás?";
  assert.ok(textSimilarity(recent, recent) === 1);
  assert.equal(textSimilarity("", recent), 0);
  assert.ok(textSimilarity("hoy llueve mucho en madrid", "mañana habrá sol en sevilla") < 0.2);
  assert.deepEqual(failed(base({ recentBodies: [recent] })), ["similarity"]);
  assert.deepEqual(failed(base({ recentBodies: ["Otra cosa muy distinta de nada parecida"] })), []);
});

test("CTA and link policy", () => {
  const cta = (policy: "always" | "sometimes" | "never", options: string[] = []) => ({ ...SOCIAL_STRATEGY_DEFAULTS, cta: { policy, options } });
  assert.deepEqual(failed(base({ strategy: cta("always"), body: "La serie estrena el 12 de marzo." })), ["cta"]);
  assert.deepEqual(failed(base({ strategy: cta("always") })), []);
  assert.deepEqual(failed(base({ strategy: cta("never", ["Léelo completo"]), body: "Estrena el 12 de marzo. Léelo completo." })), ["cta"]);
  const links = (policy: "always" | "when_useful" | "never") => ({ ...SOCIAL_STRATEGY_DEFAULTS, links: { policy, utm: false } });
  assert.deepEqual(failed(base({ strategy: links("never"), body: "Mira https://a.com/x" })), ["links"]);
  assert.deepEqual(failed(base({ strategy: links("always"), linkAvailable: true })), ["links"]);
  assert.deepEqual(failed(base({ strategy: links("always"), linkAvailable: false })), []);
});

test("media and evidence requirements", () => {
  const strategy = { ...SOCIAL_STRATEGY_DEFAULTS, media: { required: true, generateImages: false }, sources: { requireEvidence: true, maxAgeDays: 30 } };
  assert.deepEqual(failed(base({ strategy, sourceText: "", body: "Hola." })), ["media", "evidence"]);
  assert.deepEqual(failed(base({ strategy, hasMedia: true })), []);
});

test("score drops with each failure and minScore decides advisory failures", () => {
  const strategy = { ...SOCIAL_STRATEGY_DEFAULTS, hashtags: { min: 2, max: 3, always: [], banned: [] } };
  const advisory = checkSocialPost(base({ strategy }));
  assert.equal(advisory.score, 90);
  assert.equal(advisory.passed, true, "a missing hashtag alone does not block");
  assert.equal(checkSocialPost(base({ strategy: { ...strategy, quality: { minScore: 95, aiReview: false } } })).passed, false);
  assert.equal(checkSocialPost(base({ body: "a".repeat(300) })).score, 70);
  assert.equal(checkSocialPost(base({ body: "a".repeat(300) })).passed, false, "a blocking failure never passes");
});
