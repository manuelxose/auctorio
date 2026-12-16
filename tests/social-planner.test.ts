import test from "node:test";
import assert from "node:assert/strict";
import { SOCIAL_STRATEGY_DEFAULTS } from "../src/studio/social-strategy";
import { buildSocialSlots, distributionStatus, planSocialPosts, type PlanInput, type PlannerHistory } from "../src/studio/social-planner";
import type { SocialDimensions, SocialStrategyConfig } from "../src/studio/social-types";

const BASE = Date.parse("2026-07-01T10:00:00Z");
const DAY = 86_400_000;
const NOW = new Date("2026-06-30T08:00:00Z");

const WORDS = ["lluvia", "montaña", "cocina", "viaje", "música", "jardín", "trabajo", "ciudad", "libro", "bosque", "puente", "estrella"];
const topicFor = (i: number) => `${WORDS[i % 12]} ${WORDS[(Math.floor(i / 12) + 5) % 12]} ${WORDS[(Math.floor(i / 144) + 7 + i) % 12]}`;

function strategy(patch: Partial<SocialStrategyConfig> = {}): SocialStrategyConfig {
  return {
    ...structuredClone(SOCIAL_STRATEGY_DEFAULTS),
    intents: [{ id: "i1", label: "Uno", weight: 5 }, { id: "i2", label: "Dos", weight: 3 }, { id: "i3", label: "Tres", weight: 2 }],
    pillars: [{ id: "p1", label: "Pilar 1", weight: 1, topics: [] }, { id: "p2", label: "Pilar 2", weight: 1, topics: [] }],
    origins: [{ id: "original", weight: 1 }],
    formats: [{ id: "x_post", weight: 3 }, { id: "x_thread", weight: 1 }],
    ...patch,
  };
}
function input(over: Partial<PlanInput> = {}, slots = 100): PlanInput {
  return {
    channel: "x",
    slots: Array.from({ length: slots }, (_, i) => new Date(BASE + i * DAY)),
    strategy: strategy(),
    supportedFormats: ["x_post", "x_thread"],
    history: [],
    candidates: { articles: [], news: [], campaigns: [], backlog: Array.from({ length: 160 }, (_, i) => ({ id: `b${i}`, topic: topicFor(i), pillar: null, intent: null, brief: topicFor(i) })) },
    seed: "seed-1",
    now: NOW,
    ...over,
  };
}
const dims = (over: Partial<SocialDimensions> = {}): SocialDimensions => ({
  objective: "traffic", intent: "i1", audience: null, pillar: null, funnel: null, format: "x_post", origin: "original", topic: "x", cta: null, campaignId: null, expectedMetric: "clicks", ...over,
});
const past = (topic: string, daysAgo: number, over: Partial<PlannerHistory> = {}): PlannerHistory => ({
  channel: "x", at: new Date(BASE - daysAgo * DAY), topic, dimensions: dims({ topic }), ...over,
});
const share = (posts: ReturnType<typeof planSocialPosts>, pick: (d: SocialDimensions) => string | null) => {
  const counts = new Map<string, number>();
  const filled = posts.filter((post) => !post.empty);
  for (const post of filled) counts.set(pick(post.dimensions!) ?? "-", (counts.get(pick(post.dimensions!) ?? "-") ?? 0) + 1);
  return Object.fromEntries([...counts].map(([key, n]) => [key, n / filled.length]));
};

test("over 100 slots each choice lands close to its weight, and every number in the reasons is real", () => {
  const posts = planSocialPosts(input());
  assert.equal(posts.length, 100);
  assert.ok(posts.every((post) => !post.empty && post.dimensions && post.evidence.length === 0));
  const intents = share(posts, (d) => d.intent);
  assert.ok(Math.abs(intents.i1 - 0.5) <= 0.04 && Math.abs(intents.i2 - 0.3) <= 0.04 && Math.abs(intents.i3 - 0.2) <= 0.04, JSON.stringify(intents));
  const formats = share(posts, (d) => d.format);
  assert.ok(Math.abs(formats.x_post - 0.75) <= 0.04, JSON.stringify(formats));
  const pillars = share(posts, (d) => d.pillar);
  assert.ok(Math.abs(pillars.p1 - 0.5) <= 0.04, JSON.stringify(pillars));
  assert.equal(new Set(posts.map((post) => post.dimensions!.topic)).size, 100, "no topic twice");

  const first = posts[0];
  const reason = first.reasons.find((entry) => entry.factor === "intent")!;
  assert.equal(reason.value, 0.5, "the first slot has no history, so the deficit of the top intent is its whole target share");
  assert.match(reason.detail, /objetivo 50 %, actual 0 %/);
  for (const factor of ["slot", "objective", "pillar", "format", "origin", "freshness", "pillar_match", "campaign_priority", "audience_match", "score"]) {
    assert.ok(first.reasons.some((entry) => entry.factor === factor), factor);
  }
  const later = posts[40].reasons.find((entry) => entry.factor === "intent")!;
  assert.match(later.detail, /en las \d+ publicaciones/);
  assert.ok(posts[40].dimensions!.expectedMetric);
});

test("same input, same output; the input is left untouched", () => {
  const original = input();
  const frozen = structuredClone(original);
  const a = planSocialPosts(original);
  assert.deepEqual(original, frozen);
  assert.deepEqual(planSocialPosts(structuredClone(original)), a);
  const other = planSocialPosts({ ...original, seed: "otra-semilla" });
  assert.deepEqual(share(other, (d) => d.intent).i1, share(a, (d) => d.intent).i1, "a seed only breaks ties, it does not change the shares");
});

test("performance multipliers move the weights and a zero removes an option", () => {
  const posts = planSocialPosts(input({ performance: { intents: { i1: 0, i2: 2 } } }));
  const intents = share(posts, (d) => d.intent);
  assert.equal(intents.i1, undefined);
  assert.ok(Math.abs(intents.i2 - 6 / 8) <= 0.04, JSON.stringify(intents));
});

test("a topic inside its cooldown is skipped, and allowed again after it", () => {
  const one = (history: PlannerHistory[]) => planSocialPosts(input({
    history, candidates: { articles: [], news: [], campaigns: [], backlog: [{ id: "only", topic: "Cómo regar un jardín en verano", pillar: null, intent: null, brief: "" }] },
  }, 1))[0];
  const blocked = one([past("cómo regar un jardín en verano", -3 * -1)]);
  assert.equal(blocked.empty, true);
  assert.match(blocked.reasons.at(-1)!.detail, /tema publicado hace poco en esta red/);
  assert.equal(blocked.dimensions, null);
  assert.equal(one([past("Cómo regar un jardín en verano", 20)]).empty, false);
  // A post planned for the days after the slot also counts: the gap is on both sides.
  assert.equal(one([past("Cómo regar un jardín en verano", -5)]).empty, true);
});

test("near-duplicates are refused against history and against what was just planned", () => {
  const near = planSocialPosts(input({
    history: [past("cinco consejos para dormir mejor esta noche hoy", 2)],
    candidates: { articles: [], news: [], campaigns: [], backlog: [{ id: "n", topic: "Cinco consejos para dormir mejor esta noche", pillar: null, intent: null, brief: "" }, { id: "d", topic: "Receta de pan casero con masa madre", pillar: null, intent: null, brief: "" }] },
  }, 2));
  assert.deepEqual(near.map((post) => post.dimensions?.topic ?? null), ["Receta de pan casero con masa madre", null]);
  assert.match(near[1].reasons.at(-1)!.detail, /demasiado parecido|tema publicado/);

  const twins = planSocialPosts(input({
    candidates: { articles: [], news: [], campaigns: [], backlog: [{ id: "a", topic: "Siete hábitos para estudiar con calma", pillar: null, intent: null, brief: "" }, { id: "b", topic: "Siete hábitos para estudiar con calma hoy", pillar: null, intent: null, brief: "" }] },
  }, 2));
  assert.equal(twins.filter((post) => !post.empty).length, 1, "the second twin is a near-duplicate of the first one planned");
  assert.match(twins.find((post) => post.empty)!.reasons.at(-1)!.detail, /demasiado parecido/);
});

test("the same article never goes out on another channel inside the gap", () => {
  const article = { id: "art1", title: "Guía para empezar a correr", url: "https://example.com/correr", publishedAt: new Date(BASE - 2 * DAY), topics: [] };
  const run = (hoursAfterX: number) => planSocialPosts(input({
    channel: "instagram",
    supportedFormats: ["instagram_carousel"],
    strategy: strategy({ origins: [{ id: "article", weight: 1 }], formats: [{ id: "instagram_carousel", weight: 1 }] }),
    slots: [new Date(BASE + hoursAfterX * 3_600_000)],
    history: [{ channel: "x", at: new Date(BASE), topic: article.title, articleId: article.id, dimensions: dims({ origin: "article" }) }],
    candidates: { articles: [article], news: [], campaigns: [], backlog: [] },
  }))[0];
  assert.equal(run(5).empty, true);
  assert.match(run(5).reasons.at(-1)!.detail, /otra red demasiado cerca/);
  const later = run(30);
  assert.equal(later.empty, false);
  assert.deepEqual(later.evidence, [{ type: "article", id: "art1", title: article.title, url: article.url }]);
  assert.equal(later.url, article.url);
  assert.equal(later.source.articleId, "art1");
});

test("an article already posted on the channel comes back as a repurpose only after its cooldown", () => {
  const article = { id: "art2", title: "Guía de fotografía nocturna", url: "https://example.com/foto", publishedAt: new Date(BASE - 60 * DAY), topics: [] };
  const run = (daysAgo: number) => planSocialPosts(input({
    strategy: strategy({ origins: [{ id: "article", weight: 1 }, { id: "repurpose", weight: 1 }] }),
    slots: [new Date(BASE)],
    history: [past(article.title, daysAgo, { articleId: article.id })],
    candidates: { articles: [article], news: [], campaigns: [], backlog: [] },
  }))[0];
  assert.equal(run(3).empty, true);
  assert.equal(run(30).dimensions?.origin, "repurpose");
  const fresh = planSocialPosts(input({ strategy: strategy({ origins: [{ id: "article", weight: 1 }, { id: "repurpose", weight: 1 }] }), slots: [new Date(BASE)], candidates: { articles: [article], news: [], campaigns: [], backlog: [] } }))[0];
  assert.equal(fresh.dimensions?.origin, "article");
});

test("prohibited topics and, when required, missing evidence keep a candidate out", () => {
  const candidates = {
    articles: [], campaigns: [],
    news: [{ id: "n1", title: "Nueva ley de vivienda aprobada", url: "https://example.com/ley", publishedAt: new Date(BASE - DAY), topics: [], evidence: [{ type: "source_item" as const, id: "n1", title: "Nueva ley", url: "https://example.com/ley" }] }],
    backlog: [{ id: "b1", topic: "Idea sin fuente alguna", pillar: null, intent: null, brief: "" }],
  };
  const origins = [{ id: "news" as const, weight: 1 }, { id: "original" as const, weight: 1 }];
  const strict = planSocialPosts(input({ strategy: strategy({ origins, sources: { requireEvidence: true, maxAgeDays: 30 } }), candidates }, 2));
  assert.deepEqual(strict.map((post) => post.dimensions?.origin ?? null), ["news", null], "the idea without a source is not published, and nothing replaces it");
  assert.equal(strict[0].evidence[0].type, "source_item");
  assert.match(strict[1].reasons.at(-1)!.detail, /sin fuente/);
  const lax = planSocialPosts(input({ strategy: strategy({ origins }), candidates }, 2));
  assert.equal(lax.filter((post) => !post.empty).length, 2);
  const banned = planSocialPosts(input({ strategy: strategy({ origins, prohibited: { topics: ["Vivienda"], expressions: ["sin fuente"] } }), candidates }, 2));
  assert.equal(banned.filter((post) => !post.empty).length, 0);
  assert.match(banned[0].reasons.at(-1)!.detail, /prohibidos/);
  // News older than maxAgeDays is not a candidate at all.
  assert.equal(planSocialPosts(input({ strategy: strategy({ origins: [{ id: "news", weight: 1 }], sources: { requireEvidence: false, maxAgeDays: 1 } }), candidates: { ...candidates, news: [{ ...candidates.news[0], publishedAt: new Date(BASE - 5 * DAY) }] } }, 1))[0].empty, true);
});

test("a series publishes its topics in order, then stops; a higher campaign priority wins", () => {
  const series = { id: "c-serie", name: "Serie", kind: "series" as const, priority: 50, topics: ["Capítulo uno sobre agua", "Capítulo dos sobre fuego", "Capítulo tres sobre aire"], url: "https://example.com/serie" };
  const posts = planSocialPosts(input({ strategy: strategy({ origins: [{ id: "series", weight: 1 }] }), candidates: { articles: [], news: [], campaigns: [series], backlog: [] } }, 5));
  assert.deepEqual(posts.map((post) => post.dimensions?.topic ?? null), [...series.topics, null, null]);
  assert.ok(posts.slice(0, 3).every((post) => post.dimensions!.campaignId === "c-serie" && post.dimensions!.origin === "series"));
  assert.equal(posts[0].evidence[0].type, "campaign");
  assert.match(posts[3].reasons.at(-1)!.detail, /No se rellena con contenido inventado|Ningún contenido/);
  // Topics a series already used on this channel are not offered again.
  const resumed = planSocialPosts(input({ strategy: strategy({ origins: [{ id: "series", weight: 1 }] }), history: [past(series.topics[0], 40, { dimensions: dims({ campaignId: "c-serie", topic: series.topics[0], origin: "series" }) })], candidates: { articles: [], news: [], campaigns: [series], backlog: [] } }, 1));
  assert.equal(resumed[0].dimensions?.topic, series.topics[1]);

  const low = { id: "bajo", name: "Baja", kind: "campaign" as const, priority: 10, topics: ["Oferta de otoño para todos"], url: null };
  const high = { id: "alto", name: "Alta", kind: "campaign" as const, priority: 90, topics: ["Lanzamiento del nuevo producto estrella"], url: null };
  const pick = planSocialPosts(input({ strategy: strategy({ origins: [{ id: "campaign", weight: 1 }] }), candidates: { articles: [], news: [], campaigns: [low, high], backlog: [] } }, 1))[0];
  assert.equal(pick.dimensions?.campaignId, "alto");
  assert.ok(pick.reasons.find((entry) => entry.factor === "campaign_priority")!.value! > 0.8);
});

test("nothing fits: the slot stays empty and says why, nothing is invented", () => {
  const none = planSocialPosts(input({ candidates: { articles: [], news: [], campaigns: [], backlog: [] } }, 3));
  assert.ok(none.every((post) => post.empty && post.dimensions === null && post.evidence.length === 0 && post.brief === ""));
  assert.match(none[0].reasons.at(-1)!.detail, /No hay ningún artículo/);
  const unsupported = planSocialPosts(input({ supportedFormats: ["instagram_story"] }, 2));
  assert.ok(unsupported.every((post) => post.empty));
  assert.match(unsupported[0].reasons.at(-1)!.detail, /Ningún formato/);
  assert.deepEqual(planSocialPosts(input({ slots: [] })), []);
  // Only formats the connection can publish are picked.
  const mixed = planSocialPosts(input({ supportedFormats: ["x_post"] }, 20));
  assert.ok(mixed.every((post) => post.dimensions?.format === "x_post"));
});

test("evergreen topics come from the pillars and carry no outside evidence", () => {
  const posts = planSocialPosts(input({
    strategy: strategy({ origins: [{ id: "evergreen", weight: 1 }], pillars: [{ id: "p1", label: "Hogar", weight: 1, topics: ["Ordenar el armario en una tarde", "Aprovechar la luz natural"] }] }),
    candidates: { articles: [], news: [], campaigns: [], backlog: [] },
  }, 3));
  assert.deepEqual(posts.filter((post) => !post.empty).map((post) => post.dimensions!.topic).sort(), ["Aprovechar la luz natural", "Ordenar el armario en una tarde"]);
  assert.equal(posts[2].empty, true, "both topics are inside their cooldown by the third day");
  assert.ok(posts.filter((post) => !post.empty).every((post) => post.dimensions!.pillar === "p1" && post.evidence[0].type === "strategy"));
  const strict = planSocialPosts(input({ strategy: strategy({ origins: [{ id: "evergreen", weight: 1 }], pillars: [{ id: "p1", label: "Hogar", weight: 1, topics: ["Ordenar el armario"] }], sources: { requireEvidence: true, maxAgeDays: 30 } }), candidates: { articles: [], news: [], campaigns: [], backlog: [] } }, 1));
  assert.equal(strict[0].empty, true, "a pillar is not a source");
});

test("slots follow the cadence, its caps and the minimum gap, and skip what is taken", () => {
  const cadence = { days: [1, 2, 3, 4, 5], times: ["09:00", "10:00", "18:00"], timezone: "Europe/Madrid", maxPerDay: 2, maxPerWeek: 7, minGapMinutes: 90 };
  const from = new Date("2026-07-05T20:00:00Z"); // a Sunday evening
  const slots = buildSocialSlots({ cadence, from, days: 14, occupied: [] });
  // 09:00 and 10:00 are less than 90 minutes apart: the second is skipped, then 18:00.
  assert.deepEqual(slots.slice(0, 4).map((slot) => slot.toISOString()), ["2026-07-06T07:00:00.000Z", "2026-07-06T16:00:00.000Z", "2026-07-07T07:00:00.000Z", "2026-07-07T16:00:00.000Z"]);
  const weeks = new Map<string, number>();
  for (const slot of slots) weeks.set(slot.toISOString().slice(0, 10), (weeks.get(slot.toISOString().slice(0, 10)) ?? 0) + 1);
  assert.ok([...weeks.values()].every((n) => n <= 2));
  const inFirstWeek = slots.filter((slot) => slot < new Date("2026-07-12T22:00:00Z"));
  assert.equal(inFirstWeek.length, 7, "maxPerWeek 7 caps Monday to Sunday");
  const taken = buildSocialSlots({ cadence, from, days: 14, occupied: [slots[0], slots[1]] });
  assert.equal(taken[0].toISOString(), "2026-07-07T07:00:00.000Z");
  assert.deepEqual(buildSocialSlots({ cadence, from, days: 14, occupied: [] }), slots, "deterministic");
  assert.ok(slots.every((slot) => slot > from));
});

test("distributionStatus compares target weights with the actual counts", () => {
  const rows = distributionStatus({ a: 3, b: 1 }, { a: 1, b: 3 });
  assert.deepEqual(rows.map((row) => [row.id, row.target, row.actual, row.status]), [["a", 0.75, 0.25, "under"], ["b", 0.25, 0.75, "over"]]);
  assert.equal(distributionStatus({ a: 1, b: 1 }, { a: 52, b: 48 })[0].status, "on_target");
  assert.deepEqual(distributionStatus({ a: 1 }, {}).map((row) => [row.id, row.actual, row.status]), [["a", 0, "under"]]);
  assert.equal(distributionStatus({}, { z: 2 })[0].target, 0);
});

test("the reasons name the objective and the format in Spanish, never by their id", () => {
  const [first] = planSocialPosts(input({}, 1));
  const details = first.reasons.map((entry) => entry.detail).join("\n");
  assert.match(details, /«Tráfico»/);
  assert.match(details, /«Post de X»/);
  assert.doesNotMatch(details, /«traffic»|«x_post»/);
});
