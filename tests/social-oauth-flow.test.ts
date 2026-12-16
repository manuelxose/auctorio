import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { getPrismaClient } from "../src/infrastructure/db/prisma";
import { encryptSecret } from "../src/shared/utils/crypto";
import { sha256 } from "../src/shared/utils/hash";
import { loadProviderKeys } from "../src/infrastructure/ai/ai-settings";
import { buildStudioProxySignature } from "../src/studio/security";
import { registerStudioRoutes } from "../src/studio/routes";
import { freshAccountCredentials, resolveAccountCredentials, verifySocialConnection } from "../src/studio/social-connections";

const prisma = getPrismaClient();
const ENV = {
  PUBLIC_BASE_URL: "http://localhost:4420",
  SOCIAL_PROVIDER: "direct",
  X_CLIENT_ID: "x-id",
  X_CLIENT_SECRET: "x-secret",
  META_APP_ID: "meta-id",
  META_APP_SECRET: "meta-secret",
  SOCIAL_TOKEN_ENCRYPTION_KEY: "test-key",
  PLATFORM_ADMIN_EMAILS: "",
};
const CALLBACK = "/v2/social-connections/callback";
const realFetch = globalThis.fetch;
const previousEnv = Object.fromEntries(Object.keys(ENV).map((key) => [key, process.env[key]]));

test.beforeEach(() => void Object.assign(process.env, ENV));
test.afterEach(() => { globalThis.fetch = realFetch; });
test.after(async () => {
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  await prisma.$disconnect();
});

/** Answers each network call from `routes` (matched by URL fragment) and records it. */
function stubNetwork(routes: Record<string, { status?: number; body: unknown }>) {
  const calls: Array<{ url: string; body: string }> = [];
  globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
    calls.push({ url: String(url), body: String(init?.body ?? "") });
    const match = Object.entries(routes).find(([fragment]) => String(url).includes(fragment));
    assert.ok(match, `unexpected request ${String(url)}`);
    return new Response(JSON.stringify(match[1].body), { status: match[1].status ?? 200 });
  }) as typeof fetch;
  return calls;
}

async function withTenant(run: (server: ReturnType<typeof Fastify>, tenantId: string) => Promise<void>) {
  const seed = `oauth-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  const tenant = await prisma.tenant.create({ data: { name: seed, apiKeyHash: sha256(seed), status: "active" } });
  const server = Fastify();
  server.decorateRequest("tenantId", "");
  server.addHook("preHandler", async (request) => { request.tenantId = tenant.id; });
  registerStudioRoutes(server);
  try {
    await run(server, tenant.id);
  } finally {
    await prisma.tenant.delete({ where: { id: tenant.id } });
    await server.close();
  }
}

async function authorize(server: ReturnType<typeof Fastify>, platform: string): Promise<URL> {
  const response = await server.inject({ method: "POST", url: "/v2/social-connections/session", payload: { platform } });
  assert.equal(response.statusCode, 201, response.body);
  return new URL((response.json() as { url: string }).url);
}

test("X connects from the bare callback the network returns, on the loopback IP", async () => {
  await withTenant(async (server, tenantId) => {
    const url = await authorize(server, "x");
    assert.equal(url.searchParams.get("redirect_uri"), `http://127.0.0.1:4420${CALLBACK}`);
    const calls = stubNetwork({
      "/oauth2/token": { body: { access_token: "a1", refresh_token: "r1", expires_in: 7200, scope: "tweet.write" } },
      "/users/me": { body: { data: { id: "42", username: "marca", name: "Marca" } } },
    });
    const done = await server.inject({ method: "GET", url: `${CALLBACK}?code=c&state=${url.searchParams.get("state")}` });
    assert.equal(done.headers.location, "http://localhost:4420/studio/connections?social=success");
    assert.equal(new URLSearchParams(calls[0].body).get("redirect_uri"), url.searchParams.get("redirect_uri"));
    const account = await prisma.publishingAccount.findFirstOrThrow({ where: { tenantId, platform: "x" } });
    assert.equal(account.username, "marca");
    assert.ok(!account.credentialsCiphertext!.includes("a1"));

    const reused = await server.inject({ method: "GET", url: `${CALLBACK}?code=c&state=${url.searchParams.get("state")}` });
    assert.match(String(reused.headers.location), /social=error&reason=social_connection_state_already_used/);
  });
});

test("Instagram asks only for its own scopes and needs a linked professional account", async () => {
  await withTenant(async (server, tenantId) => {
    const pages = (business?: object) => ({
      "/oauth/access_token": { body: { access_token: "user-token" } },
      "/me/accounts": { body: { data: [{ id: "p1", name: "Pagina", access_token: "page-token", ...business }] } },
      "/ig1": { body: { id: "ig1", username: "marca" } },
    });
    let url = await authorize(server, "instagram");
    assert.equal(url.searchParams.get("redirect_uri"), `http://localhost:4420${CALLBACK}`);
    assert.ok(!url.searchParams.get("scope")!.includes("pages_manage_posts"));
    stubNetwork(pages());
    const missing = await server.inject({ method: "GET", url: `${CALLBACK}?code=c&state=${url.searchParams.get("state")}` });
    assert.match(String(missing.headers.location), /reason=instagram_professional_account_required/);
    assert.equal(await prisma.publishingAccount.count({ where: { tenantId } }), 0);

    url = await authorize(server, "instagram");
    stubNetwork(pages({ instagram_business_account: { id: "ig1" } }));
    const done = await server.inject({ method: "GET", url: `${CALLBACK}?code=c&state=${url.searchParams.get("state")}` });
    assert.match(String(done.headers.location), /social=success/);
    const account = await prisma.publishingAccount.findFirstOrThrow({ where: { tenantId, platform: "instagram" } });
    assert.equal(account.providerProfileId, "ig1");
    assert.equal(resolveAccountCredentials(account)!.accessToken, "page-token");
  });
});

test("cancelling in the network and one configured app are reported as such", async () => {
  await withTenant(async (server) => {
    const cancelled = await server.inject({ method: "GET", url: `${CALLBACK}?error=access_denied&state=s` });
    assert.match(String(cancelled.headers.location), /social=cancelled/);
    process.env.META_APP_ID = "";
    const setup = (await server.inject({ method: "GET", url: "/v2/social-connections/setup" })).json() as { platforms: Record<string, { ready: boolean }> };
    assert.equal(setup.platforms.x.ready, true);
    assert.equal(setup.platforms.instagram.ready, false);
  });
});

test("an expired X token is renewed once under concurrency; a rejected renewal asks to reconnect", async () => {
  await withTenant(async (_server, tenantId) => {
    const expired = { provider: "direct", platform: "x", accessToken: "old", refreshToken: "r1", expiresAt: Date.now() - 1000 };
    const account = await prisma.publishingAccount.create({
      data: { tenantId, platform: "x", provider: "direct", displayName: "marca", providerProfileId: "42", connectionStatus: "connected", status: "active", credentialsCiphertext: encryptSecret(JSON.stringify(expired)) },
    });
    const calls = stubNetwork({ "/oauth2/token": { body: { access_token: "new", refresh_token: "r2", expires_in: 7200 } } });
    const renewed = await Promise.all([freshAccountCredentials(account), freshAccountCredentials(account)]);
    assert.deepEqual(renewed.map((entry) => entry!.accessToken), ["new", "new"]);
    assert.equal(calls.length, 1);

    await prisma.publishingAccount.update({ where: { id: account.id }, data: { credentialsCiphertext: encryptSecret(JSON.stringify(expired)) } });
    stubNetwork({ "/oauth2/token": { status: 400, body: { error: "invalid_request" } } });
    assert.equal((await verifySocialConnection(tenantId, account.id)).state, "expired");
  });
});

test("the installer checks the app keys, stores them encrypted and enables the network without a restart", async () => {
  await withTenant(async (server, tenantId) => {
    process.env.X_CLIENT_ID = "";
    process.env.X_CLIENT_SECRET = "";
    const email = `${tenantId}@example.test`;
    const account = await prisma.studioAccount.create({ data: { email, displayName: "Admin", status: "active" } });
    const user = await prisma.studioUser.create({ data: { tenantId, accountId: account.id, email, displayName: "Admin", status: "active" } });
    const call = async (method: "GET" | "PUT", url: string, payload?: object) => {
      const ids = { tenantId, userId: user.id, sessionId: tenantId };
      const timestamp = String(Date.now());
      const signature = buildStudioProxySignature({ ...ids, permissions: ["content:read"], timestamp, method, url });
      const headers = { "x-studio-tenant-id": tenantId, "x-studio-user-id": user.id, "x-studio-session-id": tenantId, "x-studio-permissions": "content:read", "x-studio-timestamp": timestamp, "x-studio-signature": signature };
      const response = await server.inject({ method, url, headers, payload });
      return { status: response.statusCode, text: response.body, body: response.json() };
    };
    const url = "/v2/social-connections/app";
    const keys = { platform: "x", clientId: " installed-id ", clientSecret: "installed-secret" };
    const names = { envName: { in: ["X_CLIENT_ID", "X_CLIENT_SECRET"] } };
    const ready = async () => (await call("GET", "/v2/connectors/capabilities")).body.kinds.find((kind: { kind: string }) => kind.kind === "x").connectors[0].ready;
    try {
      assert.equal((await call("PUT", url, keys)).status, 403);
      process.env.PLATFORM_ADMIN_EMAILS = email;
      assert.equal((await call("PUT", url, { ...keys, clientSecret: "" })).body.error.message, "social_app_keys_incomplete");
      stubNetwork({ "/oauth2/token": { status: 400, body: { error: "invalid_client" } } });
      assert.equal((await call("PUT", url, keys)).body.error.message, "social_app_keys_rejected");
      stubNetwork({ "/oauth2/token": { status: 503, body: {} } });
      assert.equal((await call("PUT", url, keys)).body.error.message, "social_app_unreachable");
      assert.equal(await prisma.aiProviderKey.count({ where: names }), 0);
      assert.equal(await ready(), false);

      stubNetwork({ "/oauth2/token": { status: 400, body: { error: "invalid_request" } } });
      assert.equal((await call("PUT", url, keys)).status, 200);
      assert.equal(await ready(), true);
      const rows = await prisma.aiProviderKey.findMany({ where: names });
      assert.ok(rows.length === 2 && rows.every((row) => !row.ciphertext.includes("installed")));
      const setup = await call("GET", "/v2/social-connections/setup");
      assert.ok(setup.body.canConfigure && setup.body.platforms.x.ready && !setup.text.includes("installed"));
      assert.equal((await authorize(server, "x")).searchParams.get("client_id"), "installed-id");
    } finally {
      await prisma.aiProviderKey.deleteMany({ where: names });
      await loadProviderKeys(true);
      await prisma.studioUser.delete({ where: { id: user.id } });
      await prisma.studioAccount.delete({ where: { id: account.id } });
    }
  });
});
