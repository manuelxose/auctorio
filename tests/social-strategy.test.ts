import test from "node:test";
import assert from "node:assert/strict";
import { getPrismaClient } from "../src/infrastructure/db/prisma";
import { sha256 } from "../src/shared/utils/hash";
import {
  SOCIAL_STRATEGY_DEFAULTS, STRATEGY_TEMPLATES, editorialPatch, cascadeStrategy, createCampaign, deleteCampaign, getCampaign, getStrategyLevel, listActiveCampaigns, listCampaigns,
  listStrategyVersions, resolveSocialStrategy, restoreStrategyVersion, saveStrategyLevel, updateCampaign, validateCampaignMeta, validateStrategyPatch, expectedMetricFor,
} from "../src/studio/social-strategy";
import type { SocialStrategyPatch } from "../src/studio/social-types";

const prisma = getPrismaClient();
test.after(() => prisma.$disconnect());

async function seed(label: string) {
  const name = `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const { id: tenantId } = await prisma.tenant.create({ data: { name, apiKeyHash: sha256(name), status: "active" } });
  const site = await prisma.site.create({ data: { tenantId, key: name, name: "Sitio", type: "generic_rest", locale: "es-ES" } });
  return { tenantId, siteId: site.id };
}
async function cleanup(...tenantIds: string[]) {
  for (const tenantId of tenantIds) {
    await prisma.site.deleteMany({ where: { tenantId } });
    await prisma.tenant.delete({ where: { id: tenantId } });
  }
}

test("defaults and every template pass their own validation", () => {
  assert.deepEqual(validateStrategyPatch(SOCIAL_STRATEGY_DEFAULTS), SOCIAL_STRATEGY_DEFAULTS);
  assert.equal(STRATEGY_TEMPLATES.length, 6);
  for (const template of STRATEGY_TEMPLATES) {
    assert.doesNotThrow(() => validateStrategyPatch(template.patch), template.id);
    assert.ok(template.label && template.description);
  }
  // No niche, no product: nothing in the defaults names a business.
  assert.deepEqual(SOCIAL_STRATEGY_DEFAULTS.pillars, []);
  assert.equal(SOCIAL_STRATEGY_DEFAULTS.intents.length, 10);
  assert.equal(expectedMetricFor(SOCIAL_STRATEGY_DEFAULTS, "traffic"), "clicks");
  const custom = { ...SOCIAL_STRATEGY_DEFAULTS, objectives: { primary: "mine", secondary: [], custom: [{ id: "mine", label: "Mía", metric: "saves" }] } };
  assert.equal(expectedMetricFor(custom, "mine"), "saves");
});

test("a patch with a bad value is refused with the path of the problem", () => {
  const cases: Array<[unknown, string]> = [
    ["texto", "patch"],
    [{ nope: 1 }, "nope"],
    [{ constructor: {} }, "constructor"],
    [{ intents: [{ id: "a", weight: -1 }] }, "intents[0].weight"],
    [{ intents: [{ id: "a", weight: "1" }] }, "intents[0].weight"],
    [{ intents: [{ id: "a", weight: 0 }, { id: "b", weight: 0 }] }, "intents"],
    [{ intents: [{ id: "a", weight: 1 }, { id: "a", weight: 2 }] }, "intents[1].id"],
    [{ intents: [] }, "intents"],
    [{ intents: [{ id: "con espacio", weight: 1 }] }, "intents[0].id"],
    [{ intents: [{ id: "a", weight: 1, extra: true }] }, "intents[0].extra"],
    [{ pillars: [{ id: "p", weight: 1, topics: "no" }] }, "pillars[0].topics"],
    [{ formats: [{ id: "tiktok", weight: 1 }] }, "formats[0].id"],
    [{ origins: [{ id: "article", weight: 1 }, { id: "article", weight: 1 }] }, "origins[1].id"],
    [{ cadence: { times: ["25:00"] } }, "cadence.times[0]"],
    [{ cadence: { times: ["10:00", "10:00"] } }, "cadence.times[1]"],
    [{ cadence: { days: [7] } }, "cadence.days[0]"],
    [{ cadence: { days: [] } }, "cadence.days"],
    [{ cadence: { timezone: "Mars/Base" } }, "cadence.timezone"],
    [{ cadence: { maxPerDay: 0 } }, "cadence.maxPerDay"],
    [{ hashtags: { min: 5, max: 2 } }, "hashtags.min"],
    [{ optimization: { maxShift: 0.6 } }, "optimization.maxShift"],
    [{ optimization: { mode: "yolo" } }, "optimization.mode"],
    [{ voice: { tone: "x".repeat(501) } }, "voice.tone"],
    [{ languages: ["es", "es"] }, "languages[1]"],
    [{ languages: ["español"] }, "languages[0]"],
    [{ regions: Array.from({ length: 21 }, (_, i) => `r${i}`) }, "regions"],
    [{ objectives: { primary: "nope" } }, "objectives.primary"],
    [{ objectives: { primary: "traffic", secondary: ["traffic"] } }, "objectives.secondary[0]"],
    [{ budget: { dailyUsd: -1 } }, "budget.dailyUsd"],
    [{ originality: { maxSimilarity: 2 } }, "originality.maxSimilarity"],
    [{ cta: { policy: "x" } }, "cta.policy"],
  ];
  for (const [patch, path] of cases) {
    assert.throws(() => validateStrategyPatch(patch), new RegExp(`^Error: invalid_strategy: ${path.replace(/[[\].]/g, "\\$&")}$`), path);
  }
});

test("inherited pillars and voice leave out the site analysis notes", () => {
  const base = { primaryAudience: "", languages: [], markets: [], excludedTopics: [], editorialRestrictions: [] };
  const patch = editorialPatch({
    ...base, writingStyle: "Tone: informative; typical length ~800 words",
    pillars: [
      { name: "Cine", description: "15 indexed page(s) in this cluster.", subtopics: ["estrenos"], keywords: [], weight: 1, included: true },
      { name: "Series", description: "Lo que ver esta semana.", subtopics: [], keywords: [], weight: 1, included: true },
    ],
  } as unknown as Parameters<typeof editorialPatch>[0]);
  assert.equal(patch.pillars?.[0].description, undefined);
  assert.equal(patch.pillars?.[1].description, "Lo que ver esta semana.");
  assert.equal(patch.voice, undefined);
});

test("a section is completed from the defaults and users can add their own ids", () => {
  const patch = validateStrategyPatch({
    cadence: { days: [3, 1] },
    objectives: { primary: "mine", custom: [{ id: "mine", label: "Mi objetivo", metric: "comments" }] },
    intents: [{ id: "mi-intencion", weight: 2 }, { id: "otra", label: "Otra", weight: 1 }],
    budget: { dailyUsd: 1.5 },
  });
  assert.deepEqual(patch.cadence, { ...SOCIAL_STRATEGY_DEFAULTS.cadence, days: [1, 3] });
  assert.equal(patch.intents?.[0].label, "mi-intencion");
  assert.deepEqual(patch.budget, { dailyUsd: 1.5, monthlyUsd: null, maxTokensPerPost: 2000 });
  assert.equal(patch.objectives?.primary, "mine");
});

test("the cascade replaces whole sections and says where each one comes from", () => {
  const resolved = cascadeStrategy([
    { level: "editorial", patch: { voice: { personality: "", tone: "serio", style: "técnico" } } },
    { level: "tenant", patch: { cadence: { ...SOCIAL_STRATEGY_DEFAULTS.cadence, maxPerDay: 5 }, hashtags: { min: 1, max: 2, always: ["a"], banned: [] } } },
    { level: "site", patch: { hashtags: { min: 0, max: 4, always: [], banned: [] } }, stored: { scopeKey: "site:x", strategyId: "s", version: 3 } },
    { level: "campaign", patch: { cta: { policy: "always", options: ["Compra"] } } },
  ]);
  assert.equal(resolved.provenance.voice, "editorial");
  assert.equal(resolved.provenance.cadence, "tenant");
  assert.equal(resolved.provenance.hashtags, "site");
  assert.deepEqual(resolved.config.hashtags.always, [], "the site section replaced the tenant one, not merged with it");
  assert.equal(resolved.provenance.cta, "campaign");
  assert.equal(resolved.provenance.intents, "default");
  assert.deepEqual(resolved.versions, [{ scopeKey: "site:x", strategyId: "s", version: 3 }]);
  // The defaults are never mutated by a resolution.
  assert.equal(SOCIAL_STRATEGY_DEFAULTS.cadence.maxPerDay, 2);
  assert.deepEqual(SOCIAL_STRATEGY_DEFAULTS.hashtags.always, []);
});

test("editorial, settings, tenant, site, channel and campaign layers resolve in order; a missing settings row is fine", async () => {
  const { tenantId, siteId } = await seed("strategy-cascade");
  try {
    const bare = await resolveSocialStrategy(tenantId, siteId);
    assert.ok(Object.values(bare.provenance).every((level) => level === "default"));
    assert.deepEqual(bare.versions, []);

    await prisma.siteEditorialStrategy.create({
      data: {
        tenantId, siteId, approvedVersion: 1,
        approved: { primaryAudience: "Familias con niños", languages: ["es"], markets: ["ES"], excludedTopics: ["política"], writingStyle: "Cercano", editorialRestrictions: ["Sin promesas médicas"], pillars: [{ name: "Cocina fácil", description: null, subtopics: ["Recetas rápidas"], keywords: [], weight: 2, included: true, clusterSlug: null }, { name: "Oculto", subtopics: [], keywords: [], weight: 1, included: false }] },
      },
    });
    await prisma.siteSocialSettings.create({ data: { tenantId, siteId, postDays: [2, 4], postTime: "08:30", timezone: "Europe/Madrid", categories: ["philosophical"] } });
    const withLayers = await resolveSocialStrategy(tenantId, siteId, { channel: "x" });
    assert.equal(withLayers.provenance.audiences, "editorial");
    assert.equal(withLayers.config.audiences[0].label, "Familias con niños");
    assert.deepEqual(withLayers.config.pillars.map((p) => [p.id, p.topics]), [["cocina-facil", ["Recetas rápidas"]]]);
    assert.deepEqual(withLayers.config.prohibited.topics, ["política"]);
    assert.equal(withLayers.config.voice.style, "Cercano");
    assert.deepEqual(withLayers.config.brandSafety.rules, ["Sin promesas médicas"]);
    assert.equal(withLayers.provenance.cadence, "settings");
    assert.deepEqual([withLayers.config.cadence.days, withLayers.config.cadence.times, withLayers.config.cadence.timezone], [[2, 4], ["08:30"], "Europe/Madrid"]);
    assert.equal(withLayers.provenance.intents, "settings");
    assert.equal(withLayers.config.intents.find((i) => i.id === "inspirational")?.weight, 3, "the legacy category philosophical maps to inspirational");

    await saveStrategyLevel(tenantId, { level: "tenant" }, { cta: { policy: "never", options: [] }, quality: { minScore: 50, aiReview: false } }, { userId: null });
    await saveStrategyLevel(tenantId, { level: "site", siteId }, { quality: { minScore: 80, aiReview: true } }, { userId: null });
    await saveStrategyLevel(tenantId, { level: "channel", siteId, channel: "x" }, { cadence: { ...SOCIAL_STRATEGY_DEFAULTS.cadence, maxPerDay: 9 } }, { userId: null });
    const x = await resolveSocialStrategy(tenantId, siteId, { channel: "x" });
    assert.equal(x.provenance.cta, "tenant");
    assert.equal(x.provenance.quality, "site");
    assert.equal(x.config.quality.minScore, 80);
    assert.equal(x.provenance.cadence, "channel");
    assert.equal(x.config.cadence.maxPerDay, 9);
    assert.equal(x.versions.length, 3);
    const instagram = await resolveSocialStrategy(tenantId, siteId, { channel: "instagram" });
    assert.equal(instagram.provenance.cadence, "settings", "another channel does not see the x override");
  } finally {
    await prisma.siteEditorialStrategy.deleteMany({ where: { tenantId } });
    await cleanup(tenantId);
  }
});

test("versions are immutable history: an edit and a restore both add one", async () => {
  const { tenantId, siteId } = await seed("strategy-versions");
  try {
    const scope = { level: "site", siteId } as const;
    assert.equal(await getStrategyLevel(tenantId, scope), null);
    assert.deepEqual(await listStrategyVersions(tenantId, scope), []);
    const first: SocialStrategyPatch = { quality: { minScore: 60, aiReview: false } };
    assert.deepEqual(await saveStrategyLevel(tenantId, scope, first, { userId: null, note: "primera" }), { version: 1 });
    assert.deepEqual(await saveStrategyLevel(tenantId, scope, { quality: { minScore: 90, aiReview: true } }, { userId: null }), { version: 2 });
    assert.equal((await getStrategyLevel(tenantId, scope))?.patch.quality?.minScore, 90);
    assert.deepEqual(await restoreStrategyVersion(tenantId, scope, 1, null), { version: 3 });
    const current = await getStrategyLevel(tenantId, scope);
    assert.equal(current?.version, 3);
    assert.equal(current?.patch.quality?.minScore, 60);
    const history = await listStrategyVersions(tenantId, scope);
    assert.deepEqual(history.map((v) => [v.version, v.source, v.active, v.restoredFromVersion]), [[3, "restore", true, 1], [2, "user", false, null], [1, "user", false, null]]);
    assert.equal(history[2].note, "primera");
    // An invalid save leaves the history alone.
    await assert.rejects(() => saveStrategyLevel(tenantId, scope, { optimization: { mode: "recommend", minSamples: 1, cooldownDays: 1, maxShift: 0.9 } }, { userId: null }), /invalid_strategy: optimization.maxShift/);
    assert.equal((await listStrategyVersions(tenantId, scope)).length, 3);
    await assert.rejects(() => restoreStrategyVersion(tenantId, scope, 99, null), /strategy_version_not_found/);
    // The database itself refuses to rewrite a version.
    await assert.rejects(() => prisma.socialStrategyVersion.updateMany({ where: { tenantId }, data: { note: "cambiada" } }));
  } finally {
    await cleanup(tenantId);
  }
});

test("saves at the same time never collide: each gets its own version", async () => {
  const { tenantId, siteId } = await seed("strategy-race");
  try {
    const scope = { level: "site", siteId } as const;
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => saveStrategyLevel(tenantId, scope, { quality: { minScore: 10 + i, aiReview: false } }, { userId: null })));
    assert.deepEqual(results.map((r) => r.version).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.equal((await listStrategyVersions(tenantId, scope)).filter((v) => v.active).length, 1);
    assert.equal((await getStrategyLevel(tenantId, scope))?.version, 8);
    assert.equal(await prisma.socialStrategy.count({ where: { tenantId } }), 1, "one strategy row, however many saves raced to create it");
  } finally {
    await cleanup(tenantId);
  }
});

test("another workspace sees nothing and changes nothing", async () => {
  const a = await seed("strategy-iso-a");
  const b = await seed("strategy-iso-b");
  try {
    const scope = { level: "site", siteId: a.siteId } as const;
    await saveStrategyLevel(a.tenantId, scope, { quality: { minScore: 77, aiReview: false } }, { userId: null });
    const campaign = await createCampaign(a.tenantId, a.siteId, { name: "Campaña", meta: { kind: "campaign" } });
    assert.equal(await getStrategyLevel(b.tenantId, scope), null);
    assert.deepEqual(await listStrategyVersions(b.tenantId, scope), []);
    await assert.rejects(() => saveStrategyLevel(b.tenantId, scope, { quality: { minScore: 1, aiReview: false } }, { userId: null }), /site_not_found/);
    await assert.rejects(() => saveStrategyLevel(b.tenantId, { level: "campaign", siteId: b.siteId, campaignId: campaign.id }, {}, { userId: null }), /campaign_not_found/);
    await assert.rejects(() => restoreStrategyVersion(b.tenantId, scope, 1, null), /strategy_version_not_found/);
    await assert.rejects(() => resolveSocialStrategy(b.tenantId, a.siteId), /site_not_found/);
    await assert.rejects(() => createCampaign(b.tenantId, a.siteId, { name: "x" }), /site_not_found/);
    assert.equal(await getCampaign(b.tenantId, campaign.id), null);
    assert.equal(await updateCampaign(b.tenantId, campaign.id, { name: "robada" }), null);
    assert.equal(await deleteCampaign(b.tenantId, campaign.id), false);
    assert.deepEqual(await listCampaigns(b.tenantId, a.siteId), []);
    assert.equal((await getCampaign(a.tenantId, campaign.id))?.name, "Campaña");
    assert.equal((await getStrategyLevel(a.tenantId, scope))?.patch.quality?.minScore, 77);
  } finally {
    await cleanup(a.tenantId, b.tenantId);
  }
});

test("campaigns: meta is validated, dates decide when they are active and their own strategy only counts then", async () => {
  const { tenantId, siteId } = await seed("strategy-campaigns");
  try {
    for (const [meta, path] of [[{ kind: "x" }, "meta.kind"], [{ priority: 101 }, "meta.priority"], [{ topics: "a" }, "meta.topics"], [{ channels: ["tiktok"] }, "meta.channels[0]"], [{ url: "ftp://x" }, "meta.url"], [{ foo: 1 }, "meta.foo"]] as const) {
      assert.throws(() => validateCampaignMeta(meta), new RegExp(`invalid_campaign: ${path.replace(/[[\].]/g, "\\$&")}$`), path);
    }
    assert.deepEqual(validateCampaignMeta({}), { kind: "campaign", priority: 50, topics: [], channels: [] });
    await assert.rejects(() => createCampaign(tenantId, siteId, { name: "" }), /invalid_campaign: name/);
    await assert.rejects(() => createCampaign(tenantId, siteId, { name: "x", startAt: "2026-02-01", endAt: "2026-01-01" }), /invalid_campaign: endAt/);

    const now = new Date("2026-06-15T12:00:00Z");
    const live = await createCampaign(tenantId, siteId, { name: "Verano", startAt: "2026-06-01T00:00:00Z", endAt: "2026-06-30T00:00:00Z", meta: { kind: "series", priority: 80, topics: ["uno", "dos"], channels: ["x"], url: "https://example.com/verano" } });
    const ended = await createCampaign(tenantId, siteId, { name: "Pasada", startAt: "2026-01-01T00:00:00Z", endAt: "2026-02-01T00:00:00Z" });
    const paused = await createCampaign(tenantId, siteId, { name: "Pausada", status: "paused" });
    assert.deepEqual((await listActiveCampaigns(tenantId, siteId, now)).map((c) => c.name), ["Verano"]);
    assert.deepEqual(await listActiveCampaigns(tenantId, siteId, now, "instagram"), [], "a campaign limited to x is not active for instagram");
    assert.equal((await listCampaigns(tenantId, siteId)).length, 3);
    assert.equal((await updateCampaign(tenantId, paused.id, { status: "active" }))?.status, "active");
    assert.equal((await updateCampaign(tenantId, live.id, { meta: { kind: "series", priority: 10, topics: ["tres"], channels: [] } }))?.meta.priority, 10);

    const strategy: SocialStrategyPatch = { cta: { policy: "always", options: ["Mira"] } };
    await saveStrategyLevel(tenantId, { level: "campaign", siteId, campaignId: live.id }, strategy, { userId: null });
    await saveStrategyLevel(tenantId, { level: "campaign", siteId, campaignId: ended.id }, strategy, { userId: null });
    const applied = await resolveSocialStrategy(tenantId, siteId, { campaignId: live.id, now });
    assert.equal(applied.provenance.cta, "campaign");
    assert.equal((await resolveSocialStrategy(tenantId, siteId, { campaignId: ended.id, now })).provenance.cta, "default", "an ended campaign no longer steers the site");
    assert.equal((await resolveSocialStrategy(tenantId, siteId, { now })).provenance.cta, "default");

    assert.equal(await deleteCampaign(tenantId, live.id), true);
    assert.equal(await prisma.socialStrategy.count({ where: { tenantId, campaignId: live.id } }), 0, "its strategy goes with it");
    assert.equal(await deleteCampaign(tenantId, live.id), false);
  } finally {
    await cleanup(tenantId);
  }
});
