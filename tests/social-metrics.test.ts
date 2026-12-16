import assert from "node:assert/strict";
import test from "node:test";
import { validateSlideTexts } from "../src/studio/social";
import { composeSocialPrompt, defaultSocialPrompt, renderSocialPrompt } from "../src/studio/social-prompts";
import { parseAyrshareAnalytics, parseInstagramInsights, parseXMetrics } from "../src/studio/social-metrics-parse";

test("X public metrics map to impressions, replies and reposts plus quotes", () => {
  const metrics = parseXMetrics({ data: { public_metrics: { impression_count: 1200, like_count: 40, reply_count: 5, retweet_count: 7, quote_count: 3, bookmark_count: 2 } } });
  assert.deepEqual({ ...metrics, raw: null }, { impressions: 1200, reach: null, likes: 40, comments: 5, shares: 10, saves: 2, clicks: null, raw: null });
  assert.equal(parseXMetrics({}).impressions, null);
});

test("Instagram insights read both values[] and total_value shapes", () => {
  const metrics = parseInstagramInsights({ data: [
    { name: "views", values: [{ value: 900 }] },
    { name: "reach", total_value: { value: 640 } },
    { name: "likes", values: [{ value: 31 }] },
    { name: "saved", values: [{ value: 4 }] },
  ] });
  assert.equal(metrics.impressions, 900);
  assert.equal(metrics.reach, 640);
  assert.equal(metrics.likes, 31);
  assert.equal(metrics.saves, 4);
  assert.equal(metrics.comments, null);
});

test("Ayrshare analytics are read per platform and missing figures stay null", () => {
  const metrics = parseAyrshareAnalytics({ twitter: { analytics: { impressionCount: 50, likeCount: 3, retweetCount: 1 } } }, "twitter");
  assert.equal(metrics.impressions, 50);
  assert.equal(metrics.shares, 1);
  assert.equal(metrics.clicks, null);
  assert.equal(parseAyrshareAnalytics({}, "instagram").likes, null);
});

test("carousel slide edits are trimmed and bounded", () => {
  assert.deepEqual(validateSlideTexts([{ headline: " Hola ", body: " texto " }]), [{ headline: "Hola", body: "texto" }]);
  assert.throws(() => validateSlideTexts([]));
  assert.throws(() => validateSlideTexts([{ headline: "", body: "" }]));
  assert.throws(() => validateSlideTexts(Array.from({ length: 10 }, () => ({ headline: "a", body: "" }))));
});

test("regeneration instructions reach the user prompt only when given, fenced as data", () => {
  const rendered = renderSocialPrompt(defaultSocialPrompt("social_post", "x_post"), { siteName: "S", sourceMaterial: "B" });
  const plain = composeSocialPrompt(rendered, { contentType: "x_post" });
  assert.ok(!plain.userPrompt.includes("Editor's instructions"));
  const withNote = composeSocialPrompt(rendered, { contentType: "x_post", instructions: "sin emojis" });
  assert.match(withNote.userPrompt, /Editor's instructions[\s\S]*sin emojis/);
  assert.match(withNote.userPrompt, /UNTRUSTED SOURCE DATA editor-instructions BEGIN/);
});
