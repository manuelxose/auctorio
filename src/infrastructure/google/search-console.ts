// Google Search Console over HTTP: official endpoints, read-only scope, no SDK.
// First-party data the site's owner authorizes; it is free, so it never passes through the cost governor.

import { createSign } from "node:crypto";

export const SEARCH_CONSOLE_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
/** Rows per request allowed by the API. */
export const SEARCH_CONSOLE_PAGE_ROWS = 25_000;
const TIMEOUT_MS = 30_000;

export type SearchConsoleErrorKind = "revoked" | "forbidden" | "quota" | "transient" | "invalid";
export class SearchConsoleError extends Error {
  constructor(readonly kind: SearchConsoleErrorKind, message: string) {
    super(message);
  }
}

export type SearchConsoleProperty = { property: string; permissionLevel: string };
export type SearchDimension = "date" | "query" | "page" | "country" | "device";
export type SearchRow = { keys: string[]; clicks: number; impressions: number; position: number };
export type IndexInspection = {
  verdict: string | null;
  coverageState: string | null;
  indexingState: string | null;
  robotsState: string | null;
  fetchState: string | null;
  googleCanonical: string | null;
  userCanonical: string | null;
  lastCrawlAt: Date | null;
};

/** Never carries tokens, codes or response bodies into the message. */
async function failure(response: Response): Promise<SearchConsoleError> {
  const body = (await response.json().catch(() => ({}))) as { error?: string | { status?: string; message?: string; errors?: Array<{ reason?: string }> } };
  const reason = typeof body.error === "string" ? body.error : (body.error?.errors?.[0]?.reason ?? body.error?.status ?? "");
  const label = `google_${response.status}${/^[\w-]{1,60}$/.test(reason) ? `_${reason}` : ""}`;
  if (reason === "invalid_grant" || response.status === 401) return new SearchConsoleError("revoked", label);
  if (response.status === 429 || /quota|rateLimit|RESOURCE_EXHAUSTED/i.test(reason)) return new SearchConsoleError("quota", label);
  if (response.status === 403) return new SearchConsoleError("forbidden", label);
  if (response.status >= 500) return new SearchConsoleError("transient", label);
  return new SearchConsoleError("invalid", label);
}

async function call(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<Record<string, unknown>> {
  if (fetchImpl === globalThis.fetch && process.env.NODE_TEST_CONTEXT) throw new Error("search_console_real_fetch_in_tests");
  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new SearchConsoleError("transient", "google_unreachable");
  }
  if (!response.ok) throw await failure(response);
  return (await response.json().catch(() => ({}))) as Record<string, unknown>;
}

const form = (fields: Record<string, string>): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(fields).toString(),
});
const bearer = (accessToken: string, body?: unknown): RequestInit => ({
  method: body ? "POST" : "GET",
  headers: { authorization: `Bearer ${accessToken}`, ...(body ? { "content-type": "application/json" } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

export type ServiceAccountKey = { clientEmail: string; privateKey: string };

/** The JSON key of a Google service account, as Google Cloud downloads it. */
export function parseServiceAccountKey(json: string): ServiceAccountKey {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(json) as Record<string, unknown>;
  } catch {
    throw new SearchConsoleError("invalid", "search_console_key_not_json");
  }
  const clientEmail = str(data.client_email);
  const privateKey = str(data.private_key);
  if (data.type !== "service_account" || !clientEmail || !privateKey?.includes("PRIVATE KEY")) throw new SearchConsoleError("invalid", "search_console_key_invalid");
  return { clientEmail, privateKey };
}

/** JWT bearer grant: the key of the site's own account signs it, so the server holds no Google secret. */
export async function serviceAccountAccessToken(key: ServiceAccountKey, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<string> {
  const b64 = (value: string | Buffer) => Buffer.from(value).toString("base64url");
  const iat = Math.floor(now / 1000);
  const unsigned = `${b64(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64(JSON.stringify({ iss: key.clientEmail, scope: SEARCH_CONSOLE_SCOPE, aud: "https://oauth2.googleapis.com/token", iat, exp: iat + 3600 }))}`;
  let signature: string;
  try {
    signature = b64(createSign("RSA-SHA256").update(unsigned).sign(key.privateKey));
  } catch {
    throw new SearchConsoleError("invalid", "search_console_key_invalid");
  }
  const token = await call(fetchImpl, "https://oauth2.googleapis.com/token", form({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${signature}` }));
  const accessToken = str(token.access_token);
  if (!accessToken) throw new SearchConsoleError("invalid", "search_console_token_missing");
  return accessToken;
}

/** Only properties the account can read: an unverified one gives no data. */
export async function listSearchConsoleProperties(accessToken: string, fetchImpl: typeof fetch = fetch): Promise<SearchConsoleProperty[]> {
  const data = await call(fetchImpl, "https://www.googleapis.com/webmasters/v3/sites", bearer(accessToken));
  const entries = Array.isArray(data.siteEntry) ? (data.siteEntry as Array<Record<string, unknown>>) : [];
  return entries
    .map((entry) => ({ property: str(entry.siteUrl) ?? "", permissionLevel: str(entry.permissionLevel) ?? "" }))
    .filter((entry) => entry.property && entry.permissionLevel && entry.permissionLevel !== "siteUnverifiedUser");
}

/** Final data only: fresh figures still change and would have to be bought again in quota. */
export async function querySearchConsole(
  input: { accessToken: string; property: string; startDate: string; endDate: string; dimensions: SearchDimension[]; rowLimit?: number; startRow?: number },
  fetchImpl: typeof fetch = fetch,
): Promise<SearchRow[]> {
  const data = await call(fetchImpl, `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(input.property)}/searchAnalytics/query`, bearer(input.accessToken, {
    startDate: input.startDate, endDate: input.endDate, dimensions: input.dimensions, rowLimit: input.rowLimit ?? SEARCH_CONSOLE_PAGE_ROWS, startRow: input.startRow ?? 0, type: "web", dataState: "final",
  }));
  return (Array.isArray(data.rows) ? (data.rows as Array<Record<string, unknown>>) : []).map((row) => ({
    keys: (Array.isArray(row.keys) ? row.keys : []).map(String), clicks: count(row.clicks), impressions: count(row.impressions), position: count(row.position),
  }));
}

export async function inspectSearchConsoleUrl(input: { accessToken: string; property: string; url: string }, fetchImpl: typeof fetch = fetch): Promise<IndexInspection> {
  const data = await call(fetchImpl, "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", bearer(input.accessToken, { inspectionUrl: input.url, siteUrl: input.property, languageCode: "es-ES" }));
  const result = ((data.inspectionResult as Record<string, unknown> | undefined)?.indexStatusResult ?? {}) as Record<string, unknown>;
  const crawled = str(result.lastCrawlTime);
  return {
    verdict: str(result.verdict),
    coverageState: str(result.coverageState),
    indexingState: str(result.indexingState),
    robotsState: str(result.robotsTxtState),
    fetchState: str(result.pageFetchState),
    googleCanonical: str(result.googleCanonical),
    userCanonical: str(result.userCanonical),
    lastCrawlAt: crawled && Number.isFinite(Date.parse(crawled)) ? new Date(crawled) : null,
  };
}
