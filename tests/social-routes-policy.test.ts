import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { getPrismaClient } from "../src/infrastructure/db/prisma";
import { sha256 } from "../src/shared/utils/hash";
import { registerStudioRoutes } from "../src/studio/routes";
import { STUDIO_SYSTEM_ROLES, buildStudioProxySignature } from "../src/studio/security";
import {
  STUDIO_PERMISSIONS_HEADER, STUDIO_SESSION_HEADER, STUDIO_SIGNATURE_HEADER, STUDIO_TENANT_HEADER, STUDIO_TIMESTAMP_HEADER, STUDIO_USER_HEADER,
} from "../src/studio/http-utils";

const prisma = getPrismaClient();

test.after(async () => {
  await prisma.$disconnect();
});

async function createTenant() {
  const seed = `rpol-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const tenant = await prisma.tenant.create({ data: { name: seed, apiKeyHash: sha256(`${seed}-k`), status: "active" } });
  const site = await prisma.site.create({ data: { tenantId: tenant.id, key: seed, name: "Sitio", type: "generic_rest", locale: "es-ES" } });
  const project = await prisma.contentProject.create({ data: { tenantId: tenant.id, siteId: site.id, title: "A", brief: "A" } });
  const version = await prisma.contentVersion.create({ data: { tenantId: tenant.id, projectId: project.id, versionNumber: 1, title: "A", status: "approved" } });
  const social = await prisma.socialContent.create({
    data: { tenantId: tenant.id, projectId: project.id, versionId: version.id, channel: "x", contentType: "x_post", body: "Hola", generationStatus: "done", editorialStatus: "draft" },
  });
  return { tenantId: tenant.id, siteId: site.id, socialId: social.id };
}

async function removeTenant(tenantId: string) {
  await prisma.socialDecision.deleteMany({ where: { tenantId } });
  await prisma.auditLog.deleteMany({ where: { tenantId } });
  await prisma.socialContent.deleteMany({ where: { tenantId } });
  await prisma.contentVersion.deleteMany({ where: { tenantId } });
  await prisma.contentProject.deleteMany({ where: { tenantId } });
  await prisma.automationPolicy.deleteMany({ where: { tenantId } });
  await prisma.siteSocialSettings.deleteMany({ where: { tenantId } });
  await prisma.site.deleteMany({ where: { tenantId } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
}

/** The tenant's own request: full permissions, no user. */
function asTenant(tenantId: string) {
  const server = Fastify();
  server.decorateRequest("tenantId", "");
  server.addHook("preHandler", async (request) => { request.tenantId = tenantId; });
  registerStudioRoutes(server);
  return {
    close: () => server.close(),
    call: (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => server.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) }),
  };
}

/** A signed member without workspace.manage (the reviewer role: there is no "viewer" system role), the way the Studio proxy signs it. */
function asViewer(tenantId: string) {
  const server = Fastify();
  registerStudioRoutes(server);
  const permissions = STUDIO_SYSTEM_ROLES.reviewer.permissions;
  const ids = { tenantId, userId: randomUUID(), sessionId: randomUUID() };
  return {
    close: () => server.close(),
    call: (method: "GET" | "PUT" | "POST", url: string, payload?: unknown) => {
      const timestamp = String(Date.now());
      const signature = buildStudioProxySignature({ ...ids, permissions, timestamp, method, url });
      return server.inject({
        method, url, ...(payload === undefined ? {} : { payload: payload as object }),
        headers: {
          [STUDIO_TENANT_HEADER]: tenantId, [STUDIO_USER_HEADER]: ids.userId, [STUDIO_SESSION_HEADER]: ids.sessionId,
          [STUDIO_PERMISSIONS_HEADER]: permissions.join(","), [STUDIO_TIMESTAMP_HEADER]: timestamp, [STUDIO_SIGNATURE_HEADER]: signature,
        },
      });
    },
  };
}

const stopRows = (tenantId: string) => prisma.automationPolicy.count({ where: { tenantId, emergencyStopAt: { not: null } } });

test("policy: GET and PUT work for the owner; a viewer reads but cannot write; bad bodies get 400", async () => {
  const owner = await createTenant();
  const mine = asTenant(owner.tenantId);
  const viewer = asViewer(owner.tenantId);
  const url = `/v2/sites/${owner.siteId}/social/policy`;
  try {
    const got = await mine.call("GET", url);
    assert.equal(got.statusCode, 200);
    assert.equal((got.json() as { channels: unknown[] }).channels.length, 3);
    assert.equal((await viewer.call("GET", url)).statusCode, 200);

    const put = await mine.call("PUT", url, { modes: { x: "manual" } });
    assert.equal(put.statusCode, 200);
    assert.equal((put.json() as { channels: Array<{ channel: string; configuredMode: string }> }).channels.find((c) => c.channel === "x")?.configuredMode, "manual");

    assert.equal((await viewer.call("PUT", url, { modes: { x: "disabled" } })).statusCode, 403);
    assert.equal((await mine.call("PUT", url, { modes: { x: "turbo" } })).statusCode, 400);
    assert.equal((await mine.call("PUT", url, { modes: { tiktok: "manual" } })).statusCode, 400);
    assert.equal((await mine.call("PUT", url, { modes: [] })).statusCode, 400);
    const after = await prisma.siteSocialSettings.findFirstOrThrow({ where: { tenantId: owner.tenantId, siteId: owner.siteId } });
    assert.deepEqual(after.channelModes, { x: "manual" }, "the viewer and the bad bodies changed nothing");
  } finally {
    await mine.close();
    await viewer.close();
    await removeTenant(owner.tenantId);
  }
});

test("policy: another tenant's site answers 404 and nothing changes", async () => {
  const owner = await createTenant();
  const other = await createTenant();
  const theirs = asTenant(other.tenantId);
  const url = `/v2/sites/${owner.siteId}/social/policy`;
  try {
    assert.equal((await theirs.call("GET", url)).statusCode, 404);
    assert.equal((await theirs.call("PUT", url, { modes: { x: "disabled" } })).statusCode, 404);
    assert.equal((await theirs.call("GET", `${url}/migration`)).statusCode, 404);
    assert.equal((await theirs.call("POST", `${url}/migration`, { modes: {} })).statusCode, 404);
    assert.equal(await prisma.siteSocialSettings.count({ where: { tenantId: { in: [owner.tenantId, other.tenantId] } } }), 0);
  } finally {
    await theirs.close();
    await removeTenant(owner.tenantId);
    await removeTenant(other.tenantId);
  }
});

test("migration: preview and accept clear the review flag; a viewer cannot accept; bad body gets 400", async () => {
  const owner = await createTenant();
  await prisma.siteSocialSettings.create({ data: { tenantId: owner.tenantId, siteId: owner.siteId, policyReviewPending: true } });
  const mine = asTenant(owner.tenantId);
  const viewer = asViewer(owner.tenantId);
  const url = `/v2/sites/${owner.siteId}/social/policy/migration`;
  try {
    const preview = await mine.call("GET", url);
    assert.equal(preview.statusCode, 200);
    assert.deepEqual([(preview.json() as { pending: boolean }).pending, (preview.json() as { channels: unknown[] }).channels.length], [true, 3]);
    assert.equal((await viewer.call("GET", url)).statusCode, 200);

    assert.equal((await viewer.call("POST", url, { modes: { x: "manual" } })).statusCode, 403);
    assert.equal((await mine.call("POST", url, { modes: { x: "turbo" } })).statusCode, 400);
    assert.equal((await prisma.siteSocialSettings.findFirstOrThrow({ where: { siteId: owner.siteId } })).policyReviewPending, true, "still pending");

    const accepted = await mine.call("POST", url, { modes: { x: "manual" } });
    assert.equal(accepted.statusCode, 200);
    assert.equal((accepted.json() as { reviewPending: boolean }).reviewPending, false);
    assert.equal((await mine.call("GET", url)).json<{ pending: boolean }>().pending, false);
  } finally {
    await mine.close();
    await viewer.close();
    await removeTenant(owner.tenantId);
  }
});

test("emergency stop: on and off for the site and for the workspace; viewer 403; bad body 400; foreign site 404", async () => {
  const owner = await createTenant();
  const other = await createTenant();
  const mine = asTenant(owner.tenantId);
  const viewer = asViewer(owner.tenantId);
  const theirs = asTenant(other.tenantId);
  const stop = "/v2/automation/emergency-stop";
  const active = async () => (await mine.call("GET", `/v2/sites/${owner.siteId}/social/policy`)).json<{ emergencyStop: { active: boolean; scope: string | null } }>().emergencyStop;
  try {
    assert.equal((await viewer.call("POST", stop, { active: true, siteId: owner.siteId })).statusCode, 403);
    assert.equal(await stopRows(owner.tenantId), 0);
    assert.equal((await mine.call("POST", stop, { active: "yes" })).statusCode, 400);
    assert.equal((await mine.call("POST", stop, { active: true, siteId: "nope" })).statusCode, 400);

    assert.deepEqual((await mine.call("POST", stop, { active: true, siteId: owner.siteId, reason: "prueba" })).json(), { active: true });
    assert.deepEqual(await active(), { active: true, scope: "site", at: (await active() as { at?: string }).at, reason: "prueba" });
    assert.deepEqual((await mine.call("POST", stop, { active: false, siteId: owner.siteId })).json(), { active: false });
    assert.equal((await active()).active, false);

    assert.deepEqual((await mine.call("POST", stop, { active: true })).json(), { active: true });
    assert.deepEqual([(await active()).active, (await active()).scope], [true, "workspace"]);
    assert.deepEqual((await mine.call("POST", stop, { active: false })).json(), { active: false });
    assert.equal((await active()).active, false);

    assert.equal((await theirs.call("POST", stop, { active: true, siteId: owner.siteId })).statusCode, 404);
    assert.equal(await stopRows(owner.tenantId) + await stopRows(other.tenantId), 0);
  } finally {
    await mine.close();
    await viewer.close();
    await theirs.close();
    await removeTenant(owner.tenantId);
    await removeTenant(other.tenantId);
  }
});

test("blockers: the owner and a viewer read them; another tenant's post is 404; a bad id is 400", async () => {
  const owner = await createTenant();
  const other = await createTenant();
  const mine = asTenant(owner.tenantId);
  const viewer = asViewer(owner.tenantId);
  const theirs = asTenant(other.tenantId);
  const url = `/v2/social/${owner.socialId}/blockers`;
  try {
    const got = await mine.call("GET", url);
    assert.equal(got.statusCode, 200);
    assert.ok((got.json() as { blockers: Array<{ code: string }> }).blockers.some((item) => item.code === "awaiting_approval"));
    assert.equal((await viewer.call("GET", url)).statusCode, 200);
    assert.equal((await theirs.call("GET", url)).statusCode, 404);
    assert.equal((await mine.call("GET", "/v2/social/not-an-id/blockers")).statusCode, 400);
  } finally {
    await mine.close();
    await viewer.close();
    await theirs.close();
    await removeTenant(owner.tenantId);
    await removeTenant(other.tenantId);
  }
});
