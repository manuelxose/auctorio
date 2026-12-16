import test from "node:test";
import assert from "node:assert/strict";
import type { SocialChannel, SocialContentType } from "@prisma/client";
import { getPrismaClient } from "../src/infrastructure/db/prisma";
import { encryptSecret } from "../src/shared/utils/crypto";
import { classifyPublicationError } from "../src/studio/publication";
import { connectionCapabilities, getPlatformCapabilities, supportsFormat, unsupportedPublishReason } from "../src/studio/social-capabilities";
import { runConnectionHealthCheck, startConnectionSession, upsertConnectionAccount } from "../src/studio/social-connections";
import { parseRetryAfter, SocialRateLimitError, type SocialPublishInput } from "../src/studio/social-provider";
import { AyrshareSocialProvider } from "../src/studio/social-provider-ayrshare";
import { DirectSocialProvider } from "../src/studio/social-provider-direct";
import { getSocialPublisher } from "../src/studio/social-publishers";
import { PLATFORM_OPERATIONS } from "../src/studio/social-types";
import { addAccount, withSite } from "./social-insights-fixture";

const prisma = getPrismaClient();
const realFetch = globalThis.fetch;
const ENV = { AYRSHARE_API_KEY: "ayr-key", SOCIAL_TOKEN_ENCRYPTION_KEY: "test-key" };
const previous = Object.fromEntries(Object.keys(ENV).map((key) => [key, process.env[key]]));

test.beforeEach(() => void Object.assign(process.env, ENV));
test.afterEach(() => { globalThis.fetch = realFetch; });
test.after(async () => {
  for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  await prisma.$disconnect();
});

function stubFetch(answer: (url: string, init?: { body?: unknown; method?: string }) => Response) {
  const calls: Array<{ url: string; body: string; method: string }> = [];
  globalThis.fetch = (async (url: unknown, init?: { body?: unknown; method?: string }) => {
    calls.push({ url: String(url), body: String(init?.body ?? ""), method: init?.method ?? "GET" });
    return answer(String(url), init);
  }) as typeof fetch;
  return calls;
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });

// ────────────────────────────────────────────────────────────── the table against the adapters

const FORMATS: Array<{ contentType: SocialContentType; platform: SocialChannel; payload: SocialPublishInput }> = [
  { contentType: "x_post", platform: "x", payload: { text: "hola", mediaUrls: [], mediaType: "text" } },
  { contentType: "x_thread", platform: "x", payload: { text: "hola", mediaUrls: [], mediaType: "text", thread: [{ body: "uno" }, { body: "dos" }] } },
  { contentType: "instagram_caption", platform: "instagram", payload: { text: "hola", mediaUrls: ["https://i.test/1.png"], mediaType: "photo" } },
  { contentType: "instagram_story", platform: "instagram", payload: { text: "", mediaUrls: ["https://i.test/1.png"], mediaType: "story" } },
  { contentType: "instagram_carousel", platform: "instagram", payload: { text: "hola", mediaUrls: ["https://i.test/1.png", "https://i.test/2.png", "https://i.test/3.png"], mediaType: "carousel" } },
  { contentType: "facebook_post", platform: "facebook", payload: { text: "hola", mediaUrls: [], mediaType: "text" } },
  { contentType: "social_post", platform: "x", payload: { text: "hola", mediaUrls: [], mediaType: "text" } },
  { contentType: "social_post", platform: "instagram", payload: { text: "hola", mediaUrls: ["https://i.test/1.png"], mediaType: "photo" } },
  { contentType: "social_post", platform: "facebook", payload: { text: "hola", mediaUrls: [], mediaType: "text" } },
];

test("the direct and Ayrshare adapters accept exactly what the table says", () => {
  for (const provider of [new DirectSocialProvider(), new AyrshareSocialProvider()]) {
    for (const { contentType, platform, payload } of FORMATS) {
      assert.equal(provider.validateContent(payload, platform).valid, supportsFormat(platform, provider.name, contentType), `${provider.name} ${platform} ${contentType}`);
    }
  }
});

test("the legacy adapters refuse what the table does not support and publish the rest", async () => {
  for (const { contentType, platform, payload } of FORMATS) {
    const { text, mediaUrls, mediaType, thread } = payload;
    const run = getSocialPublisher(platform).publish({ text, imageUrls: mediaUrls, mediaType, thread }, {});
    if (supportsFormat(platform, "legacy", contentType)) assert.equal((await run).dryRun, true, `legacy ${platform} ${contentType}`);
    else await assert.rejects(run, /capability_unsupported/, `legacy ${platform} ${contentType}`);
  }
  // Instagram text only, X story and X carousel are the visible gaps.
  await assert.rejects(getSocialPublisher("x").publish({ text: "a", imageUrls: ["https://i.test/1.png"], mediaType: "story" }, {}), /capability_unsupported/);
  await assert.rejects(getSocialPublisher("instagram").publish({ text: "a", imageUrls: [], mediaType: "text" }, {}), /capability_unsupported/);
});

test("a refused format reads as permanent to the publication ladder", () => {
  const reason = unsupportedPublishReason("x", "direct", { mediaType: "story", mediaUrls: ["u"] })!;
  assert.match(reason, /capability_unsupported/);
  assert.equal(classifyPublicationError(`platform_content_invalid: ${reason}`), "permanent");
});

test("the table says only what the code does", () => {
  const ops = (platform: SocialChannel, provider: string | null) => getPlatformCapabilities(platform, provider).operations;
  for (const provider of ["direct", "ayrshare", "legacy"]) {
    assert.equal(ops("x", provider).story, "unsupported");
    assert.equal(ops("x", provider).carousel, "unsupported");
    assert.equal(ops("facebook", provider).story, "unsupported");
    assert.equal(ops("facebook", provider).metrics, "unsupported");
    for (const channel of ["x", "instagram", "facebook"] as const) {
      assert.equal(ops(channel, provider).edit, "unsupported", "nobody can edit a published post");
      assert.equal(getPlatformCapabilities(channel, provider).operations.schedule, "supported");
      assert.ok(getPlatformCapabilities(channel, provider).notes.some((note) => /Auctorio/.test(note)), "scheduling is Auctorio's own");
    }
  }
  assert.equal(ops("instagram", "direct").story, "supported");
  assert.equal(ops("instagram", "ayrshare").story, "unsupported");
  assert.equal(ops("instagram", "ayrshare").carousel, "unsupported");
  assert.equal(ops("instagram", "direct").text, "unsupported", "Instagram needs an image");
  assert.equal(ops("x", "direct").thread, "supported");
  assert.equal(ops("x", "direct").metrics, "supported");
  assert.equal(ops("x", "legacy").metrics, "unsupported");
  assert.equal(ops("x", "direct").connect, "supported");
  assert.equal(ops("x", "legacy").connect, "unsupported");
});

test("an operation with metrics lists them, one without lists none", () => {
  for (const platform of ["x", "instagram", "facebook"] as const) {
    for (const provider of ["direct", "ayrshare", "legacy", null]) {
      const capabilities = getPlatformCapabilities(platform, provider);
      assert.equal(capabilities.operations.metrics === "supported", capabilities.metrics.length > 0, `${platform} ${provider}`);
      assert.deepEqual(Object.keys(capabilities.operations).sort(), [...PLATFORM_OPERATIONS].sort());
    }
  }
});

test("Reddit and Quora are manual text only, and no connection can do nothing but connect", () => {
  for (const platform of ["reddit", "quora"] as const) {
    const { operations, notes } = getPlatformCapabilities(platform, null);
    assert.deepEqual(Object.entries(operations).filter(([, support]) => support !== "unsupported"), [["text", "manual"]]);
    assert.ok(notes.some((note) => /interacciones/.test(note)));
  }
  const none = getPlatformCapabilities("x", null);
  assert.equal(none.provider, null);
  assert.deepEqual(Object.entries(none.operations).filter(([, support]) => support !== "unsupported"), [["connect", "supported"]]);
  assert.equal(supportsFormat("x", null, "x_post"), false);
  assert.equal(supportsFormat("x", "direct", "instagram_caption"), false, "a format of another network");
});

test("the connection views take their flags from the table", () => {
  assert.deepEqual(connectionCapabilities("x", "direct"), { canPublish: true, canPostMedia: true, canPostStories: false, canPostCarousel: false, canPostThreads: true });
  assert.deepEqual(connectionCapabilities("instagram", "direct"), { canPublish: true, canPostMedia: true, canPostStories: true, canPostCarousel: true, canPostThreads: false });
  assert.equal(connectionCapabilities("instagram", "ayrshare").canPostStories, false);
  assert.equal(getSocialPublisher("instagram").capabilities.carousel, true);
  assert.equal(getSocialPublisher("x").capabilities.carousel, false);
  assert.equal(getSocialPublisher("x").capabilities.thread, true);
});

// ────────────────────────────────────────────────────────────── verified defects

test("Ayrshare posts a Facebook post to Facebook, an Instagram post to Instagram, and refuses stories", async () => {
  const calls = stubFetch(() => json({ id: "post-1" }));
  const provider = new AyrshareSocialProvider();
  const send = (platform: string, payload: SocialPublishInput) => provider.publish(payload, { profileKey: "p" }, { providerProfileId: "p", providerAccountId: null, platform });
  await send("facebook", { text: "hola", mediaUrls: [], mediaType: "text" });
  await send("instagram", { text: "hola", mediaUrls: ["https://i.test/1.png"], mediaType: "photo" });
  assert.deepEqual(calls.map((call) => JSON.parse(call.body).platforms), [["facebook"], ["instagram"]]);
  await assert.rejects(send("instagram", { text: "", mediaUrls: ["https://i.test/1.png"], mediaType: "story" }), /capability_unsupported/);
  assert.equal(calls.length, 2, "the refused post never reached the network");
  assert.equal(provider.validateContent({ text: "solo texto", mediaUrls: [], mediaType: "text" }, "facebook").valid, true);
});

test("direct status of a Facebook account checks the Page, not an Instagram profile", async () => {
  const calls = stubFetch(() => json({ id: "PAGE1", name: "Mi Página" }));
  const status = await new DirectSocialProvider().getConnectionStatus({ accessToken: "tok", pageId: "PAGE1" }, { providerProfileId: "PAGE1", providerAccountId: "u1", platform: "facebook" });
  assert.equal(status.state, "connected");
  assert.match(calls[0].url, /\/PAGE1\?fields=id,name&/);
  assert.doesNotMatch(calls[0].url, /username/);
  assert.equal(status.profile?.platform, "facebook");
  assert.equal(status.profile?.displayName, "Mi Página");
  assert.equal(status.profile?.capabilities.canPostStories, false);
  assert.match(status.message, /Facebook/);
});

test("delete failures name the network that failed", async () => {
  stubFetch(() => json({ error: "no" }, 400));
  const provider = new DirectSocialProvider();
  const remove = (platform: string) => provider.deletePublication("123", { accessToken: "t" }, { providerProfileId: "p", providerAccountId: null, platform });
  await assert.rejects(remove("facebook"), /^Error: facebook_delete_failed/);
  await assert.rejects(remove("instagram"), /^Error: instagram_delete_failed/);
  await assert.rejects(remove("x"), /^Error: x_delete_failed/);
});

test("Facebook metrics are refused as unsupported, with the right network in the error", async () => {
  await assert.rejects(new DirectSocialProvider().fetchMetrics("1", { accessToken: "t" }, { platform: "facebook" }), /social_metrics_unsupported_platform facebook/);
});

test("a 429 keeps Retry-After and stays transient", async () => {
  stubFetch(() => json({ error: "slow down" }, 429, { "retry-after": "90" }));
  const direct = new DirectSocialProvider();
  const error = await direct.fetchMetrics("1", { accessToken: "t" }, { platform: "x" }).catch((caught) => caught);
  assert.ok(error instanceof SocialRateLimitError);
  assert.equal(error.retryAfterMs, 90_000);
  assert.equal(classifyPublicationError(error.message), "transient");

  const meta = await direct.deletePublication("1", { accessToken: "t" }, { providerProfileId: "p", providerAccountId: null, platform: "facebook" }).catch((caught) => caught);
  assert.equal(meta.retryAfterMs, 90_000);
  const ayrshare = await new AyrshareSocialProvider().publish({ text: "a", mediaUrls: [], mediaType: "text" }, {}, { providerProfileId: "p", providerAccountId: null, platform: "x" }).catch((caught) => caught);
  assert.ok(ayrshare instanceof SocialRateLimitError);

  stubFetch(() => json({}, 429));
  const noHeader = await direct.fetchMetrics("1", { accessToken: "t" }, { platform: "instagram" }).catch((caught) => caught);
  assert.equal(noHeader.retryAfterMs, null);
});

test("Retry-After reads seconds and dates, and caps absurd waits", () => {
  assert.equal(parseRetryAfter("30"), 30_000);
  assert.equal(parseRetryAfter("Wed, 21 Oct 2026 07:28:30 GMT", Date.parse("2026-10-21T07:28:00Z")), 30_000);
  assert.equal(parseRetryAfter("99999999"), 86_400_000);
  assert.equal(parseRetryAfter(null), null);
  assert.equal(parseRetryAfter("soon"), null);
});

test("starting a connection that is not configured names the right network", async () => {
  const saved = { SOCIAL_PROVIDER: process.env.SOCIAL_PROVIDER, AYRSHARE_API_KEY: process.env.AYRSHARE_API_KEY, META_APP_ID: process.env.META_APP_ID, META_APP_SECRET: process.env.META_APP_SECRET };
  Object.assign(process.env, { SOCIAL_PROVIDER: "direct", AYRSHARE_API_KEY: "", META_APP_ID: "", META_APP_SECRET: "" });
  try {
    for (const platform of ["facebook", "instagram"] as const) {
      await assert.rejects(startConnectionSession({ tenantId: "00000000-0000-4000-8000-000000000000", userId: null, siteId: null, platform }), new RegExp(`^Error: ${platform}_connection_unavailable`));
    }
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

test("the health check also verifies Facebook accounts", async () => {
  await withSite(async (fixture) => {
    stubFetch(() => json({ id: "PAGE1", name: "Mi Página" }));
    const account = await addAccount(fixture, "facebook", "direct", {
      providerProfileId: "PAGE1", credentialsCiphertext: encryptSecret(JSON.stringify({ accessToken: "t", pageId: "PAGE1" })), connectionStatus: "expired", status: "error",
    });
    const report = await runConnectionHealthCheck();
    assert.ok(report.details.some((detail) => detail.accountId === account.id && detail.state === "connected"));
    assert.equal((await prisma.publishingAccount.findUniqueOrThrow({ where: { id: account.id } })).status, "active");
  });
});

test("two callbacks for the same profile create one account", async () => {
  await withSite(async (fixture) => {
    const connect = () => upsertConnectionAccount({
      tenantId: fixture.tenantId, siteId: fixture.siteId, platform: "x", provider: "direct",
      profile: { providerProfileId: "same-profile", providerAccountId: "same-profile", username: "marca", displayName: "Marca", avatarUrl: null, capabilities: {}, metadata: {} },
      credentials: { accessToken: "t" }, metadata: {},
    });
    const accounts = await Promise.all(Array.from({ length: 6 }, connect));
    assert.equal(new Set(accounts.map((account) => account.id)).size, 1);
    assert.equal(await prisma.publishingAccount.count({ where: { tenantId: fixture.tenantId, providerProfileId: "same-profile" } }), 1);
  });
});
