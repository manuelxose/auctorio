import { getNumberEnv } from "../shared/utils/env";
import { fetchWithTimeout } from "../shared/utils/http";
import { pkceChallenge } from "../shared/utils/crypto";
import { secretOf } from "../infrastructure/ai/ai-settings";
import type {
  SocialExchangeInput,
  SocialExchangeResult,
  SocialIntegrationProvider,
  SocialPlatform,
  SocialPostMetrics,
  SocialProfile,
  SocialPublishInput,
  SocialPublishResult,
  SocialSessionRequest,
  SocialSessionResult,
} from "./social-provider";
import { throwIfRateLimited, validateFacebookPayload, validateInstagramPayload, validateXPayload } from "./social-provider";
import { connectionCapabilities, unsupportedPublishReason } from "./social-capabilities";
import { getSocialPublisher, publishXPosts } from "./social-publishers";
import { parseInstagramInsights, parseXMetrics } from "./social-metrics-parse";

// Direct OAuth integration (Bring Your Own App).
// - X: OAuth 2.0 Authorization Code with PKCE against api.x.com (scopes
//   tweet.read tweet.write media.write users.read offline.access). Requires an X
//   developer app (X_CLIENT_ID / X_CLIENT_SECRET). Tokens are refreshed
//   with the offline.access refresh token and encrypted at rest.
// - Instagram: Meta Graph OAuth (META_APP_ID / META_APP_SECRET) with
//   instagram_basic + instagram_content_publish + pages scopes. Long-lived
//   page tokens are exchanged and encrypted at rest.

const X_AUTHORIZE_URL = "https://x.com/i/oauth2/authorize";
const X_TOKEN_URL = "https://api.x.com/2/oauth2/token";
const X_API_BASE = "https://api.x.com/2";
const X_SCOPES = ["tweet.read", "tweet.write", "media.write", "users.read", "offline.access"].join(" ");

const META_GRAPH_BASE = "https://graph.facebook.com/v21.0";
const META_DIALOG_URL = "https://www.facebook.com/v21.0/dialog/oauth";
// Meta rejects the whole dialog when one scope is missing from the app, so each network asks only for its own.
const META_SCOPES = {
  instagram: "instagram_basic,instagram_content_publish,instagram_manage_insights,pages_show_list,pages_read_engagement,business_management",
  facebook: "instagram_basic,pages_show_list,pages_read_engagement,pages_manage_posts,business_management",
};

type XTokenSet = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
  scope: string[];
};

type MetaTokenSet = {
  accessToken: string;
  userId: string;
  expiresAt: number | null;
  pageId: string | null;
  igUserId: string | null;
  igUsername: string | null;
};

function basicAuth(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
}

/** Asks the network whether an app's keys are valid, without any account: "rejected" only when the network itself says so. */
export async function checkSocialAppKeys(platform: "x" | "instagram", clientId: string, clientSecret: string): Promise<"ok" | "rejected" | "unreachable"> {
  try {
    if (platform === "x") {
      // X has no key check: a made-up refresh token fails as invalid_client with wrong keys and as invalid_request with good ones.
      const response = await fetchWithTimeout(X_TOKEN_URL, {
        method: "POST",
        headers: { authorization: basicAuth(clientId, clientSecret), "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: "key-check", client_id: clientId }),
        timeoutMs: 15_000,
      });
      const payload = await response.text();
      if (response.status === 401 || /invalid_client|unauthorized_client/.test(payload)) return "rejected";
      return response.status >= 500 || response.status === 429 ? "unreachable" : "ok";
    }
    const query = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "client_credentials" });
    const response = await fetchWithTimeout(`${META_GRAPH_BASE}/oauth/access_token?${query}`, { timeoutMs: 15_000 });
    if (response.ok) return "ok";
    return response.status >= 500 || response.status === 429 ? "unreachable" : "rejected";
  } catch {
    return "unreachable";
  }
}

export class DirectSocialProvider implements SocialIntegrationProvider {
  readonly name = "direct";

  isConfigured(): boolean {
    return this.xConfigured() || this.metaConfigured();
  }

  private xConfigured(): boolean {
    return Boolean(secretOf("X_CLIENT_ID") && secretOf("X_CLIENT_SECRET"));
  }

  private metaConfigured(): boolean {
    return Boolean(secretOf("META_APP_ID") && secretOf("META_APP_SECRET"));
  }

  // ── Sessions

  async createSession(request: SocialSessionRequest): Promise<SocialSessionResult> {
    if (request.platform === "x") {
      if (!this.xConfigured()) {
        throw new Error("x_oauth_not_configured (X_CLIENT_ID and X_CLIENT_SECRET are required)");
      }
      const url = new URL(X_AUTHORIZE_URL);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", secretOf("X_CLIENT_ID"));
      url.searchParams.set("redirect_uri", request.redirectUri);
      url.searchParams.set("scope", X_SCOPES);
      url.searchParams.set("state", request.state);
      url.searchParams.set("code_challenge", pkceChallenge(request.pkceVerifier));
      url.searchParams.set("code_challenge_method", "S256");
      return { providerUrl: url.toString(), providerLinkToken: null };
    }
    if (!this.metaConfigured()) {
      throw new Error("meta_oauth_not_configured (META_APP_ID and META_APP_SECRET are required)");
    }
    const url = new URL(META_DIALOG_URL);
    url.searchParams.set("client_id", secretOf("META_APP_ID"));
    url.searchParams.set("redirect_uri", request.redirectUri);
    url.searchParams.set("scope", META_SCOPES[request.platform]);
    url.searchParams.set("state", request.state);
    url.searchParams.set("response_type", "code");
    return { providerUrl: url.toString(), providerLinkToken: null };
  }

  // ── Exchange

  async exchangeConnection(input: SocialExchangeInput): Promise<SocialExchangeResult> {
    if (input.platform === "x") {
      return this.exchangeX(input);
    }
    return this.exchangeMeta(input, input.platform === "facebook" ? "facebook" : "instagram");
  }

  private async exchangeX(input: SocialExchangeInput): Promise<SocialExchangeResult> {
    const code = input.query.code?.trim();
    if (!code) {
      throw new Error("x_oauth_missing_code");
    }
    const body = new URLSearchParams({
      code,
      grant_type: "authorization_code",
      redirect_uri: input.context.redirectUri,
      code_verifier: input.context.pkceVerifier ?? "",
    });
    const response = await fetchWithTimeout(X_TOKEN_URL, {
      method: "POST",
      headers: {
        authorization: basicAuth(secretOf("X_CLIENT_ID"), secretOf("X_CLIENT_SECRET")),
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
      timeoutMs: getNumberEnv("SOCIAL_PROVIDER_TIMEOUT_MS", 30_000),
      retries: 1,
    });
    const payload = await response.text();
    if (!response.ok) {
      throw new Error(`x_token_exchange_failed status=${response.status} body=${payload.slice(0, 200)}`);
    }
    const parsed = JSON.parse(payload) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string };
    if (!parsed.access_token) {
      throw new Error("x_token_exchange_missing_access_token");
    }
    const tokens: XTokenSet = {
      accessToken: parsed.access_token,
      refreshToken: parsed.refresh_token ?? null,
      expiresAt: parsed.expires_in ? Date.now() + parsed.expires_in * 1000 : null,
      scope: (parsed.scope ?? "").split(" ").filter(Boolean),
    };
    const me = await this.xGetMe(tokens.accessToken);
    return {
      profile: {
        providerProfileId: me.id,
        providerAccountId: me.id,
        platform: "x",
        username: me.username,
        displayName: me.name,
        avatarUrl: me.profile_image_url ?? null,
        capabilities: connectionCapabilities("x", "direct"),
        metadata: { provider: "direct", scope: tokens.scope },
      },
      credentials: { provider: "direct", platform: "x", accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresAt: tokens.expiresAt },
      metadata: { provider: "direct", oauth: "x_oauth2_pkce", connectedAt: new Date().toISOString() },
    };
  }

  private async xGetMe(accessToken: string): Promise<{ id: string; username: string | null; name: string | null; profile_image_url?: string }> {
    const response = await fetchWithTimeout(`${X_API_BASE}/users/me?user.fields=profile_image_url,username,name`, {
      headers: { authorization: `Bearer ${accessToken}` },
      timeoutMs: 15_000,
      retries: 1,
    });
    const payload = await response.text();
    if (!response.ok) {
      throw new Error(`x_users_me_failed status=${response.status} body=${payload.slice(0, 200)}`);
    }
    const parsed = JSON.parse(payload) as { data?: { id?: string; username?: string; name?: string; profile_image_url?: string } };
    if (!parsed.data?.id) {
      throw new Error("x_users_me_missing_id");
    }
    return {
      id: parsed.data.id,
      username: parsed.data.username ?? null,
      name: parsed.data.name ?? null,
      profile_image_url: parsed.data.profile_image_url,
    };
  }

  private async exchangeMeta(input: SocialExchangeInput, platform: "instagram" | "facebook"): Promise<SocialExchangeResult> {
    const code = input.query.code?.trim();
    if (!code) {
      throw new Error(`${platform}_oauth_missing_code`);
    }
    const appId = secretOf("META_APP_ID");
    const appSecret = secretOf("META_APP_SECRET");
    const tokenUrl = `${META_GRAPH_BASE}/oauth/access_token?client_id=${encodeURIComponent(appId)}&client_secret=${encodeURIComponent(appSecret)}&redirect_uri=${encodeURIComponent(input.context.redirectUri)}&code=${encodeURIComponent(code)}`;
    const response = await fetchWithTimeout(tokenUrl, { timeoutMs: getNumberEnv("SOCIAL_PROVIDER_TIMEOUT_MS", 30_000), retries: 1 });
    const payload = await response.text();
    if (!response.ok) {
      throw new Error(`${platform}_token_exchange_failed status=${response.status} body=${payload.slice(0, 200)}`);
    }
    const parsed = JSON.parse(payload) as { access_token?: string; user_id?: string; expires_in?: number };
    if (!parsed.access_token) {
      throw new Error(`${platform}_token_exchange_missing_access_token`);
    }

    // Long-lived user token.
    let userToken = parsed.access_token;
    let expiresAt = parsed.expires_in ? Date.now() + parsed.expires_in * 1000 : null;
    try {
      const exchangeUrl = `${META_GRAPH_BASE}/oauth/access_token?grant_type=fb_exchange_token&client_id=${encodeURIComponent(appId)}&client_secret=${encodeURIComponent(appSecret)}&fb_exchange_token=${encodeURIComponent(userToken)}`;
      const exchangeResponse = await fetchWithTimeout(exchangeUrl, { timeoutMs: 20_000, retries: 1 });
      const exchangePayload = await exchangeResponse.text();
      if (exchangeResponse.ok) {
        const exchanged = JSON.parse(exchangePayload) as { access_token?: string; expires_in?: number };
        if (exchanged.access_token) {
          userToken = exchanged.access_token;
          expiresAt = exchanged.expires_in ? Date.now() + exchanged.expires_in * 1000 : null;
        }
      }
    } catch {
      // Short-lived token remains usable for this session.
    }

    // Find the linked Instagram business account through the user's pages.
    const pages = await this.metaPages(userToken, platform);
    const business = pages.find((page) => page.instagramBusinessAccountId);
    const igUserId = business?.instagramBusinessAccountId ?? null;
    let igUsername: string | null = null;
    if (business && igUserId) {
      igUsername = await this.metaIgUsername(igUserId, business.accessToken);
    }

    if (platform === "facebook") {
      // Prefer the Page linked to IG so both channels point at the same brand.
      const page = business ?? pages[0];
      if (!page) throw new Error("facebook_no_pages");
      const fbCapabilities = connectionCapabilities("facebook", "direct");
      return {
        profile: {
          providerProfileId: page.id,
          providerAccountId: parsed.user_id ?? null,
          platform: "facebook",
          username: null,
          displayName: page.name,
          avatarUrl: null,
          capabilities: fbCapabilities,
          metadata: { provider: "direct", pageId: page.id, igUserId: page.instagramBusinessAccountId },
        },
        credentials: { provider: "direct", platform: "facebook", accessToken: page.accessToken, userToken, pageId: page.id, expiresAt },
        metadata: { provider: "direct", oauth: "meta_graph", canPublish: true, connectedAt: new Date().toISOString() },
      };
    }

    // Without a professional account linked to a Page nothing can be published, so it must not look connected.
    if (!business || !igUserId) throw new Error("instagram_professional_account_required");
    const capabilities = connectionCapabilities("instagram", "direct");

    return {
      profile: {
        providerProfileId: igUserId,
        providerAccountId: parsed.user_id ?? null,
        platform: "instagram",
        username: igUsername,
        displayName: business.name,
        avatarUrl: null,
        capabilities,
        metadata: { provider: "direct", pageId: business.id },
      },
      credentials: {
        provider: "direct",
        platform: "instagram",
        accessToken: business.accessToken,
        userToken,
        igUserId,
        pageId: business.id,
        expiresAt,
      },
      metadata: {
        provider: "direct",
        oauth: "meta_graph",
        canPublish: capabilities.canPublish,
        connectedAt: new Date().toISOString(),
      },
    };
  }

  private async metaPages(userToken: string, platform: "instagram" | "facebook"): Promise<Array<{ id: string; name: string | null; accessToken: string; instagramBusinessAccountId: string | null }>> {
    const url = `${META_GRAPH_BASE}/me/accounts?fields=id,name,access_token,instagram_business_account&limit=100`;
    const response = await fetchWithTimeout(url, {
      headers: { authorization: `Bearer ${userToken}` },
      timeoutMs: 20_000,
      retries: 1,
    });
    const payload = await response.text();
    if (!response.ok) {
      throw new Error(`${platform}_pages_failed status=${response.status} body=${payload.slice(0, 200)}`);
    }
    const parsed = JSON.parse(payload) as { data?: Array<{ id?: string; name?: string; access_token?: string; instagram_business_account?: { id?: string } }> };
    return (parsed.data ?? []).map((page) => ({
      id: page.id ?? "",
      name: page.name ?? null,
      accessToken: page.access_token ?? "",
      instagramBusinessAccountId: page.instagram_business_account?.id ?? null,
    }));
  }

  private async metaIgUsername(igUserId: string, pageToken: string): Promise<string | null> {
    const url = `${META_GRAPH_BASE}/${encodeURIComponent(igUserId)}?fields=id,username&access_token=${encodeURIComponent(pageToken)}`;
    const response = await fetchWithTimeout(url, { timeoutMs: 15_000, retries: 1 });
    const payload = await response.text();
    if (!response.ok) {
      return null;
    }
    const parsed = JSON.parse(payload) as { username?: string };
    return parsed.username ?? null;
  }

  // ── Status

  async getConnectionStatus(
    credentials: Record<string, unknown>,
    account: { providerProfileId: string | null; providerAccountId: string | null; platform: string },
  ): Promise<{ state: "connected" | "expired" | "permissions_required" | "provider_error"; message: string; profile: SocialProfile | null }> {
    const token = String(credentials.accessToken ?? "");
    if (!token) {
      return { state: "expired", message: "The connection token is missing.", profile: null };
    }
    try {
      if (account.platform === "x") {
        const me = await this.xGetMe(token);
        return {
          state: "connected",
          message: `X account verified: @${me.username ?? me.id}`,
          profile: {
            providerProfileId: me.id,
            providerAccountId: me.id,
            platform: "x",
            username: me.username,
            displayName: me.name,
            avatarUrl: me.profile_image_url ?? null,
            capabilities: connectionCapabilities("x", "direct"),
            metadata: { provider: "direct" },
          },
        };
      }
      if (account.platform === "facebook") {
        const pageId = String(credentials.pageId ?? account.providerProfileId ?? "");
        if (!pageId) {
          return { state: "permissions_required", message: "The Facebook connection has no Page. Reconnect and pick a Page.", profile: null };
        }
        const pageUrl = `${META_GRAPH_BASE}/${encodeURIComponent(pageId)}?fields=id,name&access_token=${encodeURIComponent(token)}`;
        const pageResponse = await fetchWithTimeout(pageUrl, { timeoutMs: 15_000, retries: 1 });
        const pagePayload = await pageResponse.text();
        if (!pageResponse.ok) {
          return { state: "expired", message: "Facebook permissions expired. Reconnect to refresh them.", profile: null };
        }
        const page = JSON.parse(pagePayload) as { name?: string };
        return {
          state: "connected",
          message: `Facebook Page verified: ${page.name ?? pageId}`,
          profile: {
            providerProfileId: pageId,
            providerAccountId: account.providerAccountId,
            platform: "facebook",
            username: null,
            displayName: page.name ?? null,
            avatarUrl: null,
            capabilities: connectionCapabilities("facebook", "direct"),
            metadata: { provider: "direct", pageId },
          },
        };
      }
      const igUserId = account.providerProfileId ?? String(credentials.igUserId ?? "");
      if (!igUserId) {
        return { state: "permissions_required", message: "The Instagram account is connected but no Instagram business account is linked. Link a Facebook Page with an Instagram business account.", profile: null };
      }
      const url = `${META_GRAPH_BASE}/${encodeURIComponent(igUserId)}?fields=id,username&access_token=${encodeURIComponent(token)}`;
      const response = await fetchWithTimeout(url, { timeoutMs: 15_000, retries: 1 });
      const payload = await response.text();
      if (!response.ok) {
        return { state: "expired", message: "Instagram permissions expired. Reconnect to refresh them.", profile: null };
      }
      const parsed = JSON.parse(payload) as { username?: string };
      return {
        state: "connected",
        message: `Instagram account verified: @${parsed.username ?? igUserId}`,
        profile: {
          providerProfileId: igUserId,
          providerAccountId: String(credentials.userId ?? null),
          platform: "instagram",
          username: parsed.username ?? null,
          displayName: null,
          avatarUrl: null,
          capabilities: connectionCapabilities("instagram", "direct"),
          metadata: { provider: "direct" },
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("status=401") || message.includes("status=403") || message.includes("190")) {
        return { state: "expired", message: "The connection needs to be re-authorized.", profile: null };
      }
      return { state: "provider_error", message: "The platform could not be reached.", profile: null };
    }
  }

  async refreshConnection(credentials: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const platform = String(credentials.platform ?? "");
    const refreshToken = String(credentials.refreshToken ?? "");
    if (platform !== "x" || !refreshToken) {
      return null;
    }
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: secretOf("X_CLIENT_ID"),
    });
    const response = await fetchWithTimeout(X_TOKEN_URL, {
      method: "POST",
      headers: {
        authorization: basicAuth(secretOf("X_CLIENT_ID"), secretOf("X_CLIENT_SECRET")),
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
      timeoutMs: getNumberEnv("SOCIAL_PROVIDER_TIMEOUT_MS", 30_000),
      retries: 0, // the refresh token may already be spent
    });
    const payload = await response.text();
    if (!response.ok) {
      throw new Error(`x_refresh_failed status=${response.status}`);
    }
    const parsed = JSON.parse(payload) as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!parsed.access_token) {
      throw new Error("x_refresh_missing_access_token");
    }
    return {
      ...credentials,
      accessToken: parsed.access_token,
      refreshToken: parsed.refresh_token ?? refreshToken,
      expiresAt: parsed.expires_in ? Date.now() + parsed.expires_in * 1000 : null,
    };
  }

  async disconnect(credentials: Record<string, unknown>, account: { providerProfileId: string | null; providerAccountId: string | null }): Promise<void> {
    const platform = String(credentials.platform ?? account.providerProfileId ?? "");
    if (platform !== "x") {
      return;
    }
    const clientId = secretOf("X_CLIENT_ID");
    const token = String(credentials.accessToken ?? "");
    if (!clientId || !token) {
      return;
    }
    // Revoke the token best-effort; failure is not fatal for disconnecting.
    await fetchWithTimeout("https://api.x.com/2/oauth2/revoke", {
      method: "POST",
      headers: {
        authorization: basicAuth(clientId, secretOf("X_CLIENT_SECRET")),
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ token, token_type_hint: "access_token" }),
      timeoutMs: 15_000,
      retries: 0,
    }).catch(() => undefined);
  }

  // ── Publishing

  validateContent(payload: SocialPublishInput, platform: SocialPlatform): { valid: boolean; errors: string[] } {
    const unsupported = unsupportedPublishReason(platform, "direct", payload);
    const errors = unsupported ? [unsupported] : platform === "x" ? validateXPayload(payload) : platform === "facebook" ? validateFacebookPayload(payload) : validateInstagramPayload(payload);
    return { valid: errors.length === 0, errors };
  }

  async publish(payload: SocialPublishInput, credentials: Record<string, unknown>, account: { providerProfileId: string | null; providerAccountId: string | null; platform: string }): Promise<SocialPublishResult> {
    const unsupported = unsupportedPublishReason(account.platform as SocialPlatform, "direct", payload);
    if (unsupported) throw new Error(unsupported);
    if (account.platform === "x") {
      return this.publishX(payload, credentials);
    }
    return this.publishMeta(account.platform === "facebook" ? "facebook" : "instagram", payload, credentials, account);
  }

  private async publishX(payload: SocialPublishInput, credentials: Record<string, unknown>): Promise<SocialPublishResult> {
    const token = String(credentials.accessToken ?? "");
    if (!token) {
      throw new Error("x_oauth_missing_access_token");
    }
    const result = await publishXPosts(payload, () => `Bearer ${token}`, (url) => this.xUploadMedia(url, token));
    return { ...result, responsePayload: { provider: "direct", ...result.responsePayload } };
  }

  private async xUploadMedia(imageUrl: string, token: string): Promise<string> {
    const imageResponse = await fetchWithTimeout(imageUrl, {
      timeoutMs: getNumberEnv("IMAGE_DOWNLOAD_TIMEOUT_MS", 60_000),
      retries: 1,
    });
    if (!imageResponse.ok) {
      throw new Error(`x_media_download_failed status=${imageResponse.status}`);
    }
    const buffer = Buffer.from(await imageResponse.arrayBuffer());
    if (buffer.length > 5 * 1024 * 1024) throw new Error("x_media_image_exceeds_5mb");
    const response = await fetchWithTimeout(`${X_API_BASE}/media/upload`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: { media: buffer.toString("base64"), media_category: "tweet_image" },
      timeoutMs: getNumberEnv("PUBLISH_TIMEOUT_MS", 30_000),
      retries: 0,
    });
    throwIfRateLimited(response, "x");
    const responseBody = await response.text();
    if (!response.ok) {
      throw new Error(`x_media_upload_failed status=${response.status} body=${responseBody.slice(0, 200)}`);
    }
    const parsed = JSON.parse(responseBody) as { data?: { id?: string } };
    if (!parsed.data?.id) throw new Error("x_media_upload_missing_id");
    return parsed.data.id;
  }

  // Meta publishing lives in the shared adapters (carousel containers, FB multi-photo); the worker already gated dry-run.
  private async publishMeta(platform: "instagram" | "facebook", payload: SocialPublishInput, credentials: Record<string, unknown>, account: { providerProfileId: string | null; providerAccountId: string | null }): Promise<SocialPublishResult> {
    const accessToken = String(credentials.accessToken ?? "");
    const igUserId = platform === "instagram" ? account.providerProfileId ?? String(credentials.igUserId ?? "") : "";
    const pageId = String(credentials.pageId ?? (platform === "facebook" ? account.providerProfileId ?? "" : ""));
    if (!accessToken || (platform === "instagram" ? !igUserId : !pageId)) {
      throw new Error(`${platform}_oauth_missing_token_or_account`);
    }
    const result = await getSocialPublisher(platform).publish(
      { text: payload.text, imageUrls: payload.mediaUrls, mediaType: payload.mediaType, thread: payload.thread },
      { accessToken, igUserId, pageId },
    );
    return { ...result, responsePayload: { provider: "direct", ...(result.responsePayload ?? {}) } };
  }
  async deletePublication(externalId: string, credentials: Record<string, unknown>, account: { providerProfileId: string | null; providerAccountId: string | null; platform: string }): Promise<SocialPublishResult> {
    if (account.platform === "x") {
      const token = String(credentials.accessToken ?? "");
      const response = await fetchWithTimeout(`${X_API_BASE}/tweets/${encodeURIComponent(externalId)}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
        timeoutMs: getNumberEnv("PUBLISH_TIMEOUT_MS", 30_000),
        retries: 1,
      });
      throwIfRateLimited(response, "x");
      if (!response.ok && response.status !== 404) {
        const body = await response.text();
        throw new Error(`x_delete_failed status=${response.status} body=${body.slice(0, 300)}`);
      }
      return { externalId: null, externalUrl: null, responsePayload: { provider: "direct", deleted: true }, dryRun: false };
    }
    const accessToken = String(credentials.accessToken ?? "");
    const response = await fetchWithTimeout(
      `${META_GRAPH_BASE}/${encodeURIComponent(externalId)}?access_token=${encodeURIComponent(accessToken)}`,
      { method: "DELETE", timeoutMs: getNumberEnv("PUBLISH_TIMEOUT_MS", 30_000), retries: 1 },
    );
    throwIfRateLimited(response, "meta");
    if (!response.ok) {
      const body = await response.text();
      throw new Error(`${account.platform}_delete_failed status=${response.status} body=${body.slice(0, 300)}`);
    }
    return { externalId: null, externalUrl: null, responsePayload: { provider: "direct", deleted: true }, dryRun: false };
  }

  async fetchMetrics(externalId: string, credentials: Record<string, unknown>, account: { platform: string }): Promise<SocialPostMetrics> {
    const token = String(credentials.accessToken ?? "");
    if (!token) throw new Error("social_metrics_missing_access_token");
    const request: { url: string; headers: Record<string, string> } | null = account.platform === "x"
      ? { url: `${X_API_BASE}/tweets/${encodeURIComponent(externalId)}?tweet.fields=public_metrics`, headers: { authorization: `Bearer ${token}` } }
      : account.platform === "instagram"
        ? { url: `${META_GRAPH_BASE}/${encodeURIComponent(externalId)}/insights?metric=views,reach,likes,comments,shares,saved&access_token=${encodeURIComponent(token)}`, headers: {} }
        : null;
    if (!request) throw new Error(`social_metrics_unsupported_platform ${account.platform}`);
    const response = await fetchWithTimeout(request.url, { headers: request.headers, timeoutMs: getNumberEnv("PUBLISH_TIMEOUT_MS", 30_000), retries: 1 });
    throwIfRateLimited(response, account.platform);
    const body = await response.text();
    if (!response.ok) throw new Error(`${account.platform}_metrics_failed status=${response.status} body=${body.slice(0, 200)}`);
    return account.platform === "x" ? parseXMetrics(JSON.parse(body)) : parseInstagramInsights(JSON.parse(body));
  }
}
