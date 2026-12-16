import crypto from "node:crypto";
import { fetchWithTimeout } from "../shared/utils/http";
import { getBooleanEnv, getEnv, getNumberEnv, isProductionEnv } from "../shared/utils/env";
import { throwIfRateLimited, validateXPayload, type SocialPublishInput } from "./social-provider";
import { connectionCapabilities, getPlatformCapabilities, unsupportedPublishReason } from "./social-capabilities";

// ────────────────────────────────────────────────────────────── Capabilities

export interface PublisherCapabilities {
  publish: boolean;
  update: boolean;
  delete: boolean;
  unpublish: boolean;
  media: boolean;
  carousel: boolean;
  thread: boolean;
  schedulingNative: boolean;
}

export const WEBSITE_PUBLISHER_CAPABILITIES: PublisherCapabilities = {
  publish: true,
  update: true,
  delete: true,
  unpublish: true,
  media: true,
  carousel: false,
  thread: false,
  schedulingNative: false,
};

export type SocialPublishPayload = {
  text: string;
  imageUrls: string[];
  mediaType: "text" | "photo" | "carousel" | "story";
  thread?: Array<{ body: string }>;
};

export type SocialPublishResult = {
  externalId: string | null;
  externalUrl: string | null;
  responsePayload: Record<string, unknown> | null;
  dryRun: boolean;
};

/** What a legacy adapter can do comes from the capability table; only `update` is the adapter's own (nothing in the product calls it). */
function legacyCapabilities(platform: "x" | "instagram" | "facebook", update: boolean): PublisherCapabilities {
  const caps = connectionCapabilities(platform, "legacy");
  return {
    publish: caps.canPublish,
    update,
    delete: getPlatformCapabilities(platform, "legacy").operations.delete === "supported",
    unpublish: false,
    media: caps.canPostMedia,
    carousel: caps.canPostCarousel,
    thread: caps.canPostThreads,
    schedulingNative: false,
  };
}

function refuseUnsupported(platform: "x" | "instagram" | "facebook", payload: SocialPublishPayload): void {
  const reason = unsupportedPublishReason(platform, "legacy", payload);
  if (reason) throw new Error(reason);
}

export type SocialPublisherAdapter = {
  platform: "x" | "instagram" | "facebook";
  capabilities: PublisherCapabilities;
  validateCredentials(credentials: Record<string, unknown>): Promise<{ ok: boolean; message: string }>;
  publish(payload: SocialPublishPayload, credentials: Record<string, unknown>): Promise<SocialPublishResult>;
  update(externalId: string, payload: SocialPublishPayload, credentials: Record<string, unknown>): Promise<SocialPublishResult>;
  delete(externalId: string, credentials: Record<string, unknown>): Promise<SocialPublishResult>;
};

// ────────────────────────────────────────────────────────────── Credentials

export function readSocialCredentials(credentialsRef: string | null | undefined): Record<string, unknown> | null {
  if (!credentialsRef) {
    return null;
  }
  const raw = getEnv(credentialsRef, "").trim();
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function isDryRunEnabled(hasCredentials: boolean): { enabled: boolean; reason: string | null } {
  const defaultDryRun =
    getEnv("APP_ENV", "local") !== "production" || getEnv("NODE_ENV", "development") !== "production";
  if (getBooleanEnv("PUBLISH_DRY_RUN", defaultDryRun)) {
    return { enabled: true, reason: "env_publish_dry_run" };
  }
  if (!hasCredentials) {
    if (isProductionEnv()) {
      throw new Error("publishing_missing_credentials");
    }
    return { enabled: true, reason: "missing_publishing_credentials" };
  }
  return { enabled: false, reason: null };
}

export function dryRunGate(hasCredentials: boolean): { enabled: boolean; reason: string | null } {
  return isDryRunEnabled(hasCredentials);
}

function dryRunResult(platform: string, seed: string): SocialPublishResult {
  const digest = crypto.createHash("sha1").update(seed).digest("hex").slice(0, 16);
  return {
    externalId: `dryrun-${platform}-${digest}`,
    externalUrl: null,
    responsePayload: {
      mode: "dry_run",
      platform,
      generatedAt: new Date().toISOString(),
    },
    dryRun: true,
  };
}

export function buildDryRunResult(platform: string, seed: string): SocialPublishResult {
  return dryRunResult(platform, seed);
}

// ────────────────────────────────────────────────────────────── X (Twitter) — OAuth 1.0a user context + API v2

type XCredentials = {
  apiKey: string;
  apiSecret: string;
  accessToken: string;
  accessTokenSecret: string;
};

function readXCredentials(credentials: Record<string, unknown>): XCredentials | null {
  const apiKey = String(credentials.apiKey ?? credentials.consumerKey ?? "").trim();
  const apiSecret = String(credentials.apiSecret ?? credentials.consumerSecret ?? "").trim();
  const accessToken = String(credentials.accessToken ?? "").trim();
  const accessTokenSecret = String(credentials.accessTokenSecret ?? "").trim();
  if (!apiKey || !apiSecret || !accessToken || !accessTokenSecret) {
    return null;
  }
  return { apiKey, apiSecret, accessToken, accessTokenSecret };
}

function percentEncode(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function buildOAuthHeader(
  method: string,
  url: string,
  credentials: XCredentials,
  extraParams: Record<string, string> = {},
): string {
  const oauthParams: Record<string, string> = {
    oauth_consumer_key: credentials.apiKey,
    oauth_nonce: crypto.randomBytes(16).toString("base64url"),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_token: credentials.accessToken,
    oauth_version: "1.0",
    ...extraParams,
  };

  const allParams = Object.entries(oauthParams).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const parameterString = allParams
    .map(([key, value]) => `${percentEncode(key)}=${percentEncode(value)}`)
    .join("&");
  const signatureBase = [
    method.toUpperCase(),
    percentEncode(url),
    percentEncode(parameterString),
  ].join("&");
  const signingKey = `${percentEncode(credentials.apiSecret)}&${percentEncode(credentials.accessTokenSecret)}`;
  const signature = crypto.createHmac("sha1", signingKey).update(signatureBase).digest("base64");

  const headerParams = { ...oauthParams, oauth_signature: signature };
  return `OAuth ${Object.entries(headerParams)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${percentEncode(key)}="${percentEncode(value)}"`)
    .join(", ")}`;
}

export const X_POSTS_URL = "https://api.x.com/2/tweets";

export async function publishXPosts(
  payload: SocialPublishInput,
  authorization: (method: "POST" | "DELETE", url: string) => string,
  uploadImage: (url: string) => Promise<string>,
): Promise<SocialPublishResult> {
  const errors = validateXPayload(payload);
  if (errors.length) throw new Error(errors.join(", "));

  const mediaIds = [];
  for (const url of payload.mediaUrls) mediaIds.push(await uploadImage(url));

  const posts = payload.thread?.length ? payload.thread : [{ body: payload.text }];
  const tweetIds: string[] = [];
  try {
    for (const { body } of posts) {
      const previous = tweetIds.at(-1);
      const response = await fetchWithTimeout(X_POSTS_URL, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: authorization("POST", X_POSTS_URL) },
        body: {
          text: body,
          ...(previous ? { reply: { in_reply_to_tweet_id: previous } } : {}),
          ...(!previous && mediaIds.length ? { media: { media_ids: mediaIds } } : {}),
        },
        timeoutMs: getNumberEnv("PUBLISH_TIMEOUT_MS", 30_000),
        retries: 0,
      }).catch((error) => {
        throw new Error("x_post_delivery_uncertain", { cause: error });
      });
      throwIfRateLimited(response, "x");
      if (!response.ok) {
        const code = response.status >= 500 ? "x_post_delivery_uncertain" : "x_publish_failed";
        const responseBody = await response.text().catch(() => "");
        throw new Error(`${code} status=${response.status} body=${responseBody.slice(0, 300)}`);
      }
      const parsed = await response.json().catch(() => null) as { data?: { id?: string } } | null;
      if (!parsed?.data?.id) throw new Error("x_post_delivery_uncertain: missing post ID");
      tweetIds.push(parsed.data.id);
    }
  } catch (error) {
    const remaining = [];
    for (const id of tweetIds.reverse()) {
      const url = `${X_POSTS_URL}/${encodeURIComponent(id)}`;
      const response = await fetchWithTimeout(url, {
        method: "DELETE",
        headers: { authorization: authorization("DELETE", url) },
        timeoutMs: getNumberEnv("PUBLISH_TIMEOUT_MS", 30_000),
        retries: 0,
      }).catch(() => null);
      if (!response?.ok && response?.status !== 404) remaining.push(id);
    }
    if (remaining.length) throw new Error(`x_thread_cleanup_failed ids=${remaining.join(",")} cause=${String(error)}`);
    throw error;
  }

  const tweetId = tweetIds[0];
  return { externalId: tweetId, externalUrl: `https://x.com/i/status/${tweetId}`, responsePayload: { tweetId, tweetIds }, dryRun: false };
}

async function xDeleteTweet(externalId: string, credentials: XCredentials): Promise<void> {
  const url = `${X_POSTS_URL}/${encodeURIComponent(externalId)}`;
  const response = await fetchWithTimeout(url, {
    method: "DELETE",
    headers: {
      authorization: buildOAuthHeader("DELETE", url, credentials),
    },
    timeoutMs: getNumberEnv("PUBLISH_TIMEOUT_MS", 30_000),
    retries: 1,
  });
  if (!response.ok && response.status !== 404) {
    const body = await response.text();
    throw new Error(`x_delete_failed status=${response.status} body=${body.slice(0, 300)}`);
  }
}

async function xUploadMedia(imageUrl: string, credentials: XCredentials): Promise<string> {
  const imageResponse = await fetchWithTimeout(imageUrl, {
    timeoutMs: getNumberEnv("IMAGE_DOWNLOAD_TIMEOUT_MS", 60_000),
    retries: 1,
  });
  if (!imageResponse.ok) {
    throw new Error(`x_media_download_failed status=${imageResponse.status}`);
  }
  const buffer = Buffer.from(await imageResponse.arrayBuffer());
  const baseUrl = "https://upload.twitter.com/1.1/media/upload.json";

  const initForm = new FormData();
  initForm.append("command", "INIT");
  initForm.append("total_bytes", String(buffer.length));
  initForm.append("media_type", "image/png");
  initForm.append("media_category", "tweet_image");
  const initResponse = await fetchWithTimeout(baseUrl, {
    method: "POST",
    headers: { authorization: buildOAuthHeader("POST", baseUrl, credentials) },
    body: initForm,
    timeoutMs: getNumberEnv("PUBLISH_TIMEOUT_MS", 30_000),
    retries: 1,
  });
  const initBody = await initResponse.text();
  if (!initResponse.ok) {
    throw new Error(`x_media_init_failed status=${initResponse.status} body=${initBody.slice(0, 200)}`);
  }
  const init = JSON.parse(initBody) as { media_id_string?: string };
  if (!init.media_id_string) {
    throw new Error("x_media_init_missing_media_id");
  }

  const appendForm = new FormData();
  appendForm.append("command", "APPEND");
  appendForm.append("media_id", init.media_id_string);
  appendForm.append("segment_index", "0");
  appendForm.append("media", new Blob([buffer]));
  const appendResponse = await fetchWithTimeout(baseUrl, {
    method: "POST",
    headers: { authorization: buildOAuthHeader("POST", baseUrl, credentials) },
    body: appendForm,
    timeoutMs: getNumberEnv("PUBLISH_TIMEOUT_MS", 60_000),
    retries: 1,
  });
  if (!appendResponse.ok) {
    throw new Error(`x_media_append_failed status=${appendResponse.status}`);
  }

  const finalizeForm = new FormData();
  finalizeForm.append("command", "FINALIZE");
  finalizeForm.append("media_id", init.media_id_string);
  const finalizeResponse = await fetchWithTimeout(baseUrl, {
    method: "POST",
    headers: { authorization: buildOAuthHeader("POST", baseUrl, credentials) },
    body: finalizeForm,
    timeoutMs: getNumberEnv("PUBLISH_TIMEOUT_MS", 30_000),
    retries: 1,
  });
  if (!finalizeResponse.ok) {
    throw new Error(`x_media_finalize_failed status=${finalizeResponse.status}`);
  }

  return init.media_id_string;
}

class XPublisherAdapterImpl implements SocialPublisherAdapter {
  platform = "x" as const;
  capabilities = legacyCapabilities("x", false);

  async validateCredentials(credentials: Record<string, unknown>) {
    const resolved = readXCredentials(credentials);
    if (!resolved) {
      return { ok: false, message: "x_credentials_incomplete (apiKey, apiSecret, accessToken, accessTokenSecret)" };
    }
    const dryRun = isDryRunEnabled(true);
    if (dryRun.enabled) {
      return { ok: true, message: "x_credentials_valid (dry run)" };
    }
    const url = "https://api.twitter.com/2/users/me";
    try {
      const response = await fetchWithTimeout(url, {
        headers: { authorization: buildOAuthHeader("GET", url, resolved) },
        timeoutMs: 15_000,
        retries: 0,
      });
      if (!response.ok) {
        const body = await response.text();
        return { ok: false, message: `x_verification_failed status=${response.status} body=${body.slice(0, 200)}` };
      }
      const parsed = (await response.json()) as { data?: { id?: string; username?: string } };
      return { ok: true, message: `x_account_verified: @${parsed.data?.username ?? "unknown"}` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  async publish(payload: SocialPublishPayload, credentials: Record<string, unknown>): Promise<SocialPublishResult> {
    refuseUnsupported("x", payload);
    const resolved = readXCredentials(credentials);
    const dryRun = isDryRunEnabled(Boolean(resolved));
    if (dryRun.enabled || !resolved) {
      return dryRunResult("x", `${payload.text}|${payload.imageUrls.join(",")}`);
    }

    return publishXPosts(
      { text: payload.text, mediaUrls: payload.imageUrls, mediaType: payload.mediaType, thread: payload.thread },
      (method, url) => buildOAuthHeader(method, url, resolved),
      (url) => xUploadMedia(url, resolved),
    );
  }

  async update(_externalId: string, _payload: SocialPublishPayload, _credentials: Record<string, unknown>): Promise<SocialPublishResult> {
    throw new Error("x_update_not_supported");
  }

  async delete(externalId: string, credentials: Record<string, unknown>): Promise<SocialPublishResult> {
    const resolved = readXCredentials(credentials);
    const dryRun = isDryRunEnabled(Boolean(resolved));
    if (dryRun.enabled || !resolved) {
      return dryRunResult("x", `delete:${externalId}`);
    }
    await xDeleteTweet(externalId, resolved);
    return { externalId: null, externalUrl: null, responsePayload: { deleted: true }, dryRun: false };
  }
}

// ────────────────────────────────────────────────────────────── Instagram — Graph API

type InstagramCredentials = {
  accessToken: string;
  igUserId: string;
};

function readInstagramCredentials(credentials: Record<string, unknown>): InstagramCredentials | null {
  const accessToken = String(credentials.accessToken ?? "").trim();
  const igUserId = String(credentials.igUserId ?? credentials.userId ?? "").trim();
  if (!accessToken || !igUserId) {
    return null;
  }
  return { accessToken, igUserId };
}

const INSTAGRAM_GRAPH_BASE = "https://graph.facebook.com/v21.0";

function igUrl(path: string, accessToken: string): string {
  const separator = path.includes("?") ? "&" : "?";
  return `${INSTAGRAM_GRAPH_BASE}${path}${separator}access_token=${encodeURIComponent(accessToken)}`;
}

class InstagramPublisherAdapterImpl implements SocialPublisherAdapter {
  platform = "instagram" as const;
  capabilities = legacyCapabilities("instagram", true);

  async validateCredentials(credentials: Record<string, unknown>) {
    const resolved = readInstagramCredentials(credentials);
    if (!resolved) {
      return { ok: false, message: "instagram_credentials_incomplete (accessToken, igUserId)" };
    }
    const dryRun = isDryRunEnabled(true);
    if (dryRun.enabled) {
      return { ok: true, message: "instagram_credentials_valid (dry run)" };
    }
    try {
      const response = await fetchWithTimeout(
        igUrl(`/${resolved.igUserId}`, resolved.accessToken) + "&fields=id,username",
        { timeoutMs: 15_000, retries: 0 },
      );
      if (!response.ok) {
        const body = await response.text();
        return { ok: false, message: `instagram_verification_failed status=${response.status} body=${body.slice(0, 200)}` };
      }
      const parsed = (await response.json()) as { username?: string };
      return { ok: true, message: `instagram_account_verified: @${parsed.username ?? "unknown"}` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  async publish(payload: SocialPublishPayload, credentials: Record<string, unknown>): Promise<SocialPublishResult> {
    refuseUnsupported("instagram", payload);
    const resolved = readInstagramCredentials(credentials);
    const dryRun = isDryRunEnabled(Boolean(resolved));
    if (dryRun.enabled || !resolved) {
      return dryRunResult("instagram", `${payload.mediaType}|${payload.text}|${payload.imageUrls.join(",")}`);
    }

    const mediaType = payload.mediaType === "story" ? "STORIES" : payload.mediaType === "carousel" ? "CAROUSEL" : "IMAGE";

    let creationId: string;
    if (mediaType === "CAROUSEL") {
      const body = buildInstagramCarouselBodies(payload);
      const children: string[] = [];
      for (const child of body.children) {
        const created = await graphPost(`/${resolved.igUserId}/media`, resolved.accessToken, child, "instagram_create_failed");
        await waitForContainer(String(created.id), resolved.accessToken);
        children.push(String(created.id));
      }
      const carousel = await graphPost(
        `/${resolved.igUserId}/media`,
        resolved.accessToken,
        { ...body.carousel, children: children.join(",") },
        "instagram_create_failed",
      );
      creationId = String(carousel.id);
      await waitForContainer(creationId, resolved.accessToken);
    } else {
      if (mediaType !== "STORIES" && payload.imageUrls.length === 0) {
        throw new Error("instagram_requires_image");
      }
      const createResponse = await fetchWithTimeout(
        igUrl(`/${resolved.igUserId}/media`, resolved.accessToken),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: {
            media_type: mediaType,
            image_url: payload.imageUrls[0],
            caption: mediaType === "STORIES" ? undefined : payload.text,
          },
          timeoutMs: getNumberEnv("PUBLISH_TIMEOUT_MS", 30_000),
          retries: 1,
        },
      );
      const createBody = await createResponse.text();
      if (!createResponse.ok) {
        throw new Error(`instagram_create_failed status=${createResponse.status} body=${createBody.slice(0, 300)}`);
      }
      creationId = String((JSON.parse(createBody) as { id: string }).id);
    }

    const publishResponse = await fetchWithTimeout(
      igUrl(`/${resolved.igUserId}/media_publish`, resolved.accessToken),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: { creation_id: creationId },
        timeoutMs: getNumberEnv("PUBLISH_TIMEOUT_MS", 30_000),
        retries: 1,
      },
    );
    const publishBody = await publishResponse.text();
    if (!publishResponse.ok) {
      throw new Error(`instagram_publish_failed status=${publishResponse.status} body=${publishBody.slice(0, 300)}`);
    }
    const mediaId = String((JSON.parse(publishBody) as { id: string }).id);

    return {
      externalId: mediaId,
      externalUrl: `https://www.instagram.com/p/${mediaId}`,
      responsePayload: { mediaId, creationId },
      dryRun: false,
    };
  }

  async update(externalId: string, payload: SocialPublishPayload, credentials: Record<string, unknown>): Promise<SocialPublishResult> {
    const resolved = readInstagramCredentials(credentials);
    const dryRun = isDryRunEnabled(Boolean(resolved));
    if (dryRun.enabled || !resolved) {
      return dryRunResult("instagram", `update:${externalId}`);
    }
    const response = await fetchWithTimeout(
      igUrl(`/${externalId}`, resolved.accessToken),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: { caption: payload.text },
        timeoutMs: getNumberEnv("PUBLISH_TIMEOUT_MS", 30_000),
        retries: 1,
      },
    );
    const body = await response.text();
    if (!response.ok) {
      throw new Error(`instagram_update_failed status=${response.status} body=${body.slice(0, 300)}`);
    }
    return { externalId, externalUrl: `https://www.instagram.com/p/${externalId}`, responsePayload: { updated: true }, dryRun: false };
  }

  async delete(externalId: string, credentials: Record<string, unknown>): Promise<SocialPublishResult> {
    const resolved = readInstagramCredentials(credentials);
    const dryRun = isDryRunEnabled(Boolean(resolved));
    if (dryRun.enabled || !resolved) {
      return dryRunResult("instagram", `delete:${externalId}`);
    }
    const response = await fetchWithTimeout(
      igUrl(`/${externalId}`, resolved.accessToken),
      { method: "DELETE", timeoutMs: getNumberEnv("PUBLISH_TIMEOUT_MS", 30_000), retries: 1 },
    );
    if (!response.ok) {
      const body = await response.text();
      throw new Error(`instagram_delete_failed status=${response.status} body=${body.slice(0, 300)}`);
    }
    return { externalId: null, externalUrl: null, responsePayload: { deleted: true }, dryRun: false };
  }
}

/** Graph API carousel: one `is_carousel_item` container per image, then a CAROUSEL container (2–10 images). */
export function buildInstagramCarouselBodies(payload: SocialPublishPayload): {
  children: Array<Record<string, unknown>>;
  carousel: Record<string, unknown>;
} {
  if (payload.imageUrls.length < 2 || payload.imageUrls.length > 10) {
    throw new Error("instagram_carousel_requires_2_to_10_images");
  }
  return {
    children: payload.imageUrls.map((url) => ({ image_url: url, is_carousel_item: true })),
    carousel: { media_type: "CAROUSEL", caption: payload.text.slice(0, 2200) },
  };
}

async function graphPost(path: string, accessToken: string, body: Record<string, unknown>, errorCode: string): Promise<Record<string, unknown>> {
  const response = await fetchWithTimeout(igUrl(path, accessToken), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    timeoutMs: getNumberEnv("PUBLISH_TIMEOUT_MS", 30_000),
    retries: 1,
  });
  throwIfRateLimited(response, "meta");
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${errorCode} status=${response.status} body=${text.slice(0, 300)}`);
  }
  return JSON.parse(text) as Record<string, unknown>;
}

async function waitForContainer(containerId: string, accessToken: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const response = await fetchWithTimeout(igUrl(`/${containerId}?fields=status_code`, accessToken), { timeoutMs: 15_000, retries: 1 });
    const parsed = (await response.json()) as { status_code?: string };
    if (parsed.status_code === "FINISHED") return;
    if (parsed.status_code === "ERROR" || parsed.status_code === "EXPIRED") {
      throw new Error(`instagram_container_${parsed.status_code.toLowerCase()} ${containerId}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  throw new Error(`instagram_container_timeout ${containerId}`);
}

// ────────────────────────────────────────────────────────────── Facebook Page — Graph API

function readFacebookCredentials(credentials: Record<string, unknown>): { accessToken: string; pageId: string } | null {
  const accessToken = String(credentials.accessToken ?? "").trim();
  const pageId = String(credentials.pageId ?? "").trim();
  return accessToken && pageId ? { accessToken, pageId } : null;
}

class FacebookPublisherAdapterImpl implements SocialPublisherAdapter {
  platform = "facebook" as const;
  capabilities = legacyCapabilities("facebook", true);

  async validateCredentials(credentials: Record<string, unknown>) {
    const resolved = readFacebookCredentials(credentials);
    if (!resolved) return { ok: false, message: "facebook_credentials_incomplete (accessToken, pageId)" };
    if (isDryRunEnabled(true).enabled) return { ok: true, message: "facebook_credentials_valid (dry run)" };
    const response = await fetchWithTimeout(igUrl(`/${resolved.pageId}?fields=id,name`, resolved.accessToken), { timeoutMs: 15_000, retries: 0 });
    if (!response.ok) return { ok: false, message: `facebook_verification_failed status=${response.status}` };
    const parsed = (await response.json()) as { name?: string };
    return { ok: true, message: `facebook_page_verified: ${parsed.name ?? "unknown"}` };
  }

  async publish(payload: SocialPublishPayload, credentials: Record<string, unknown>): Promise<SocialPublishResult> {
    refuseUnsupported("facebook", payload);
    const resolved = readFacebookCredentials(credentials);
    if (isDryRunEnabled(Boolean(resolved)).enabled || !resolved) {
      return dryRunResult("facebook", `${payload.mediaType}|${payload.text}|${payload.imageUrls.join(",")}`);
    }
    const { accessToken, pageId } = resolved;
    let postId: string;
    if (payload.imageUrls.length === 0) {
      postId = String((await graphPost(`/${pageId}/feed`, accessToken, { message: payload.text }, "facebook_publish_failed")).id);
    } else if (payload.imageUrls.length === 1) {
      const photo = await graphPost(`/${pageId}/photos`, accessToken, { url: payload.imageUrls[0], caption: payload.text }, "facebook_publish_failed");
      postId = String(photo.post_id ?? photo.id);
    } else {
      // Multi-photo post: upload unpublished photos, then attach them to one feed post.
      const media: Array<{ media_fbid: string }> = [];
      for (const url of payload.imageUrls) {
        const photo = await graphPost(`/${pageId}/photos`, accessToken, { url, published: false }, "facebook_photo_failed");
        media.push({ media_fbid: String(photo.id) });
      }
      postId = String((await graphPost(`/${pageId}/feed`, accessToken, { message: payload.text, attached_media: media }, "facebook_publish_failed")).id);
    }
    return { externalId: postId, externalUrl: `https://www.facebook.com/${postId}`, responsePayload: { postId }, dryRun: false };
  }

  async update(externalId: string, payload: SocialPublishPayload, credentials: Record<string, unknown>): Promise<SocialPublishResult> {
    const resolved = readFacebookCredentials(credentials);
    if (isDryRunEnabled(Boolean(resolved)).enabled || !resolved) return dryRunResult("facebook", `update:${externalId}`);
    await graphPost(`/${externalId}`, resolved.accessToken, { message: payload.text }, "facebook_update_failed");
    return { externalId, externalUrl: `https://www.facebook.com/${externalId}`, responsePayload: { updated: true }, dryRun: false };
  }

  async delete(externalId: string, credentials: Record<string, unknown>): Promise<SocialPublishResult> {
    const resolved = readFacebookCredentials(credentials);
    if (isDryRunEnabled(Boolean(resolved)).enabled || !resolved) return dryRunResult("facebook", `delete:${externalId}`);
    const response = await fetchWithTimeout(igUrl(`/${externalId}`, resolved.accessToken), { method: "DELETE", timeoutMs: 30_000, retries: 1 });
    if (!response.ok) throw new Error(`facebook_delete_failed status=${response.status}`);
    return { externalId: null, externalUrl: null, responsePayload: { deleted: true }, dryRun: false };
  }
}

export function getSocialPublisher(platform: "x" | "instagram" | "facebook"): SocialPublisherAdapter {
  switch (platform) {
    case "x":
      return new XPublisherAdapterImpl();
    case "instagram":
      return new InstagramPublisherAdapterImpl();
    case "facebook":
      return new FacebookPublisherAdapterImpl();
    default:
      throw new Error(`unsupported_social_platform ${platform}`);
  }
}
