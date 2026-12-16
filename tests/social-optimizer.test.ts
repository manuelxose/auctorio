import test from "node:test";
import assert from "node:assert/strict";
import { getPrismaClient } from "../src/infrastructure/db/prisma";
import { decideOptimization, proposeOptimization, runSocialOptimization } from "../src/studio/social-optimizer";
import { getStrategyLevel, resolveSocialStrategy, saveStrategyLevel } from "../src/studio/social-strategy";
import type { OptimizationMode } from "../src/studio/social-types";
import { addPost, withSite, type Fixture } from "./social-insights-fixture";

const prisma = getPrismaClient();
test.after(() => prisma.$disconnect());

const totalOf = (items: Array<{ weight: number }>) => items.reduce((total, item) => total + item.weight, 0);

// ────────────────────────────────────────────────────────────── proposeOptimization (pure)

const current = [{ id: "a", weight: 3 }, { id: "b", weight: 1 }, { id: "c", weight: 2 }];

function check(proposal: NonNullable<ReturnType<typeof proposeOptimization>>, maxShift: number) {
  const weights = new Map(current.map((option) => [option.id, option.weight]));
  const next = current.map((option) => ({ ...option, weight: proposal.changes.find((change) => change.id === option.id)?.to ?? option.weight }));
  for (const change of proposal.changes) {
    assert.equal(change.from, weights.get(change.id));
    assert.ok(change.to > 0, "weights stay positive");
    assert.ok(Math.abs(change.to - change.from) <= change.from * maxShift + 1e-9, "a weight moves at most maxShift of its value");
  }
  assert.ok(Math.abs(totalOf(next) - totalOf(current)) < 1e-9, "the total is kept");
}

test("better options gain weight and worse ones lose it, within maxShift and keeping the total", () => {
  const proposal = proposeOptimization({ current, minSamples: 5, maxShift: 0.2, performance: [{ id: "a", samples: 20, score: 0.2 }, { id: "b", samples: 20, score: 0.05 }, { id: "c", samples: 20, score: 0.1 }] })!;
  check(proposal, 0.2);
  assert.ok(proposal.changes.find((change) => change.id === "a")!.to > 3);
  assert.ok(proposal.changes.find((change) => change.id === "b")!.to < 1);
  assert.equal(proposal.evidence.metric, "engagement_rate");
});

test("random scenarios always respect the bounds and the total", () => {
  let seed = 7;
  const next = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let round = 0; round < 300; round += 1) {
    const maxShift = 0.05 + next() * 0.45;
    const performance = current.map((option) => ({ id: option.id, samples: 1 + Math.floor(next() * 40), score: next() * 0.3 }));
    const proposal = proposeOptimization({ current, minSamples: 1 + Math.floor(next() * 10), maxShift, performance });
    if (proposal) check(proposal, maxShift);
  }
});

test("a shift above the 50% cap is clamped", () => {
  const proposal = proposeOptimization({ current, minSamples: 5, maxShift: 5, performance: [{ id: "a", samples: 500, score: 0.5 }, { id: "b", samples: 500, score: 0.001 }, { id: "c", samples: 500, score: 0.001 }] })!;
  check(proposal, 0.5);
});

test("fewer than two options with enough posts means no proposal", () => {
  assert.equal(proposeOptimization({ current, minSamples: 10, maxShift: 0.2, performance: [{ id: "a", samples: 30, score: 0.3 }, { id: "b", samples: 4, score: 0.01 }] }), null);
  assert.equal(proposeOptimization({ current, minSamples: 10, maxShift: 0.2, performance: [{ id: "a", samples: 30, score: 0.3 }] }), null);
  assert.equal(proposeOptimization({ current, minSamples: 10, maxShift: 0.2, performance: [] }), null);
});

test("options under 5% from the channel mean are left alone", () => {
  assert.equal(proposeOptimization({ current, minSamples: 5, maxShift: 0.2, performance: [{ id: "a", samples: 50, score: 0.101 }, { id: "b", samples: 50, score: 0.1 }] }), null);
});

test("small samples are shrunk toward the mean", () => {
  const options = (samples: number) => proposeOptimization({ current, minSamples: 5, maxShift: 0.4, performance: [{ id: "a", samples, score: 0.3 }, { id: "b", samples: 100, score: 0.05 }, { id: "c", samples: 100, score: 0.1 }] })!.evidence.options.find((option) => option.id === "a")!;
  assert.ok(options(5).shrunk < options(60).shrunk, "five posts weigh less than sixty at the same score");
  assert.ok(options(5).shrunk < 0.3);
});

test("options the strategy does not have, or with no weight, are ignored", () => {
  assert.equal(proposeOptimization({ current: [{ id: "a", weight: 1 }, { id: "z", weight: 0 }], minSamples: 5, maxShift: 0.2, performance: [{ id: "a", samples: 30, score: 0.3 }, { id: "z", samples: 30, score: 0.01 }, { id: "ghost", samples: 30, score: 0.01 }] }), null);
});

// ────────────────────────────────────────────────────────────── runSocialOptimization / decideOptimization

const OPTIMIZATION = (mode: OptimizationMode) => ({ optimization: { mode, minSamples: 3, cooldownDays: 7, maxShift: 0.2 } });

/** Educational posts do well, news posts badly: 4 of each, enough for minSamples 3. */
async function setup(fixture: Fixture, mode: OptimizationMode) {
  await saveStrategyLevel(fixture.tenantId, { level: "site", siteId: fixture.siteId }, OPTIMIZATION(mode), { userId: null });
  for (let index = 0; index < 4; index += 1) {
    await addPost(fixture, { dimensions: { intent: "educational" }, reads: [{ impressions: 100, likes: 20, comments: 0, shares: 0, saves: 0 }] });
    await addPost(fixture, { dimensions: { intent: "news" }, reads: [{ impressions: 100, likes: 2, comments: 0, shares: 0, saves: 0 }] });
  }
}

const channelIntents = async (fixture: Fixture) => ((await getStrategyLevel(fixture.tenantId, { level: "channel", siteId: fixture.siteId, channel: "x" }))?.patch ?? null);

test("disabled mode proposes nothing", async () => {
  await withSite(async (fixture) => {
    await setup(fixture, "disabled");
    assert.deepEqual((await runSocialOptimization(fixture.tenantId, fixture.siteId)).created, []);
    assert.equal(await prisma.socialOptimization.count({ where: { tenantId: fixture.tenantId } }), 0);
  });
});

test("recommend mode stores a recommendation and leaves the strategy alone", async () => {
  await withSite(async (fixture) => {
    await setup(fixture, "recommend");
    const { created } = await runSocialOptimization(fixture.tenantId, fixture.siteId);
    assert.deepEqual(created.map((item) => [item.channel, item.status]), [["x", "recommended"]]);
    assert.equal(await channelIntents(fixture), null);
    const record = await prisma.socialOptimization.findFirstOrThrow({ where: { tenantId: fixture.tenantId } });
    assert.equal(record.dimension, "intents");
    assert.ok(Array.isArray(record.changes) && record.changes.length === 2);
  });
});

test("approval mode waits, never proposes twice while pending, and applies on approval", async () => {
  await withSite(async (fixture) => {
    await setup(fixture, "approval");
    const first = (await runSocialOptimization(fixture.tenantId, fixture.siteId)).created;
    assert.deepEqual(first.map((item) => item.status), ["pending"]);
    assert.equal(await channelIntents(fixture), null);
    // Long after the cooldown, a pending proposal still blocks a new one.
    assert.deepEqual((await runSocialOptimization(fixture.tenantId, fixture.siteId, new Date(Date.now() + 30 * 86_400_000))).created, []);

    const before = (await resolveSocialStrategy(fixture.tenantId, fixture.siteId, { channel: "x" })).config;
    const decided = await decideOptimization(fixture.tenantId, first[0].id, "apply", null);
    assert.equal(decided.status, "applied");
    const patch = (await channelIntents(fixture))!;
    assert.deepEqual(Object.keys(patch), ["intents"], "only the weighted dimension is written");
    const after = (await resolveSocialStrategy(fixture.tenantId, fixture.siteId, { channel: "x" })).config;
    assert.ok(after.intents.find((intent) => intent.id === "educational")!.weight > before.intents.find((intent) => intent.id === "educational")!.weight);
    assert.ok(Math.abs(totalOf(after.intents) - totalOf(before.intents)) < 1e-9);
    assert.deepEqual(after.optimization, before.optimization);
    assert.deepEqual(after.objectives, before.objectives);
    assert.deepEqual(after.cadence, before.cadence);
    assert.deepEqual(after.budget, before.budget);
    const record = await prisma.socialOptimization.findUniqueOrThrow({ where: { id: first[0].id } });
    assert.equal(record.status, "applied");
    assert.equal(record.strategyVersionTo, decided.version);
    await assert.rejects(decideOptimization(fixture.tenantId, first[0].id, "apply", null), /optimization_not_decidable/);
  });
});

test("rejecting a proposal changes nothing; it counts for the cooldown", async () => {
  await withSite(async (fixture) => {
    await setup(fixture, "approval");
    const [proposal] = (await runSocialOptimization(fixture.tenantId, fixture.siteId)).created;
    assert.equal((await decideOptimization(fixture.tenantId, proposal.id, "reject", null)).status, "rejected");
    assert.equal(await channelIntents(fixture), null);
    assert.deepEqual((await runSocialOptimization(fixture.tenantId, fixture.siteId, new Date(Date.now() + 86_400_000))).created, []);
  });
});

test("autonomous mode applies at channel level with source optimizer, and the cooldown holds", async () => {
  await withSite(async (fixture) => {
    await setup(fixture, "autonomous");
    const { created } = await runSocialOptimization(fixture.tenantId, fixture.siteId);
    assert.deepEqual(created.map((item) => item.status), ["applied"]);
    assert.deepEqual(Object.keys((await channelIntents(fixture))!), ["intents"]);
    const strategy = await prisma.socialStrategy.findFirstOrThrow({ where: { tenantId: fixture.tenantId, scopeKey: `site:${fixture.siteId}:x` } });
    const version = await prisma.socialStrategyVersion.findFirstOrThrow({ where: { strategyId: strategy.id, version: strategy.activeVersion } });
    assert.equal(version.source, "optimizer");

    assert.deepEqual((await runSocialOptimization(fixture.tenantId, fixture.siteId, new Date(Date.now() + 3 * 86_400_000))).created, [], "inside the cooldown");
    const later = await runSocialOptimization(fixture.tenantId, fixture.siteId, new Date(Date.now() + 8 * 86_400_000));
    assert.equal(later.created.length, 1, "after the cooldown it may propose again");
  });
});

test("a proposal computed from an older strategy expires instead of applying", async () => {
  await withSite(async (fixture) => {
    await setup(fixture, "approval");
    const [proposal] = (await runSocialOptimization(fixture.tenantId, fixture.siteId)).created;
    await saveStrategyLevel(fixture.tenantId, { level: "site", siteId: fixture.siteId }, { ...OPTIMIZATION("approval"), voice: { personality: "", tone: "otro", style: "otro" } }, { userId: null });
    assert.equal((await decideOptimization(fixture.tenantId, proposal.id, "apply", null)).status, "expired");
    assert.equal(await channelIntents(fixture), null);
    assert.equal((await prisma.socialOptimization.findUniqueOrThrow({ where: { id: proposal.id } })).status, "expired");
    // An expired proposal does not hold the cooldown: a fresh one can be computed.
    assert.equal((await runSocialOptimization(fixture.tenantId, fixture.siteId)).created.length, 1);
  });
});

test("too few posts per option produces no proposal", async () => {
  await withSite(async (fixture) => {
    await saveStrategyLevel(fixture.tenantId, { level: "site", siteId: fixture.siteId }, OPTIMIZATION("approval"), { userId: null });
    await addPost(fixture, { dimensions: { intent: "educational" }, reads: [{ impressions: 100, likes: 20 }] });
    await addPost(fixture, { dimensions: { intent: "news" }, reads: [{ impressions: 100, likes: 1 }] });
    assert.deepEqual((await runSocialOptimization(fixture.tenantId, fixture.siteId)).created, []);
  });
});

test("another tenant can neither see nor decide a proposal", async () => {
  await withSite(async (one) => {
    await withSite(async (two) => {
      await setup(one, "approval");
      const [proposal] = (await runSocialOptimization(one.tenantId, one.siteId)).created;
      await assert.rejects(decideOptimization(two.tenantId, proposal.id, "apply", null), /optimization_not_found/);
      await assert.rejects(runSocialOptimization(two.tenantId, one.siteId), /site_not_found/);
      assert.equal((await prisma.socialOptimization.findUniqueOrThrow({ where: { id: proposal.id } })).status, "pending");
    });
  });
});
