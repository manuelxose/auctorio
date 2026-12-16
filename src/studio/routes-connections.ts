import type { FastifyInstance } from "fastify";
import {
  badRequest,
  isOneOf,
  isUuid,
  notFound,
  parseBody,
  parseOptionalString,
  requireStudioContext,
  requireStudioPermission,
} from "./http-utils";
import { structuredEvent } from "../shared/utils/logger";
import {
  completeConnectionCallback,
  disconnectSocialConnection,
  listSocialConnections,
  providerAvailability,
  socialCallbackUrl,
  startConnectionSession,
  studioConnectionsUrl,
  verifySocialConnection,
} from "./social-connections";
import { socialOAuthAvailable } from "./connectors/registry";
import { writeAudit } from "./audit";
import { isPlatformAdminUser, requirePlatformAdmin } from "./routes-admin";
import { checkSocialAppKeys } from "./social-provider-direct";
import { saveProviderKey } from "../infrastructure/ai/ai-settings";

const SOCIAL_PLATFORMS = ["x", "instagram", "facebook"] as const;
/** Each network's own app; the Meta one serves both Instagram and Facebook. */
const SOCIAL_APP_KEYS = { x: ["X_CLIENT_ID", "X_CLIENT_SECRET"], instagram: ["META_APP_ID", "META_APP_SECRET"] } as const;

function callbackUrls() {
  return { callbackUrl: socialCallbackUrl(), callbackUrls: { x: socialCallbackUrl("x"), instagram: socialCallbackUrl("instagram"), facebook: socialCallbackUrl("facebook") } };
}

export function registerConnectionRoutes(fastify: FastifyInstance) {
  // ── List connections + provider availability

  fastify.get("/v2/social-connections", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const query = request.query as { platform?: string };
    if (query.platform && !isOneOf(query.platform, SOCIAL_PLATFORMS)) {
      return badRequest(reply, `platform must be one of: ${SOCIAL_PLATFORMS.join(", ")}`);
    }
    const connections = await listSocialConnections(context.tenantId, query.platform);
    return reply.send({
      items: connections,
      provider: providerAvailability(),
      ...callbackUrls(),
    });
  });

  // ── Provider setup requirements (for the connect wizard)

  fastify.get("/v2/social-connections/setup", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) {
      return;
    }
    const instagramReady = socialOAuthAvailable("instagram");
    const xReady = socialOAuthAvailable("x");
    return reply.send({
      provider: providerAvailability(),
      ...callbackUrls(),
      canConfigure: await isPlatformAdminUser(context.userId),
      platforms: {
        instagram: {
          ready: instagramReady,
          requirement: instagramReady
            ? "Click Connect Instagram to authorize your account."
            : "A platform admin must set up the Meta app once, from Studio.",
        },
        x: {
          ready: xReady,
          requirement: xReady
            ? "Click Connect X to authorize your account."
            : "A platform admin must set up the X app once, from Studio.",
        },
      },
    });
  });

  // ── Installer: checks an app's keys with the network and stores them encrypted. They serve every workspace, so platform admins only.

  fastify.put("/v2/social-connections/app", async (request, reply) => {
    const context = await requirePlatformAdmin(request, reply);
    if (!context) {
      return;
    }
    const body = parseBody<{ platform?: string; clientId?: string; clientSecret?: string }>(request);
    const platform = body.platform;
    if (platform !== "x" && platform !== "instagram") {
      return badRequest(reply, "platform must be x or instagram");
    }
    const clientId = String(body.clientId ?? "").trim();
    const clientSecret = String(body.clientSecret ?? "").trim();
    if (![clientId, clientSecret].every((value) => /^\S{5,300}$/.test(value))) {
      return badRequest(reply, "social_app_keys_incomplete");
    }
    const check = await checkSocialAppKeys(platform, clientId, clientSecret);
    if (check !== "ok") {
      return badRequest(reply, check === "rejected" ? "social_app_keys_rejected" : "social_app_unreachable");
    }
    const [idName, secretName] = SOCIAL_APP_KEYS[platform];
    await saveProviderKey(idName, clientId, context.userId);
    await saveProviderKey(secretName, clientSecret, context.userId);
    await writeAudit({
      tenantId: context.tenantId,
      action: "social.app.configured",
      entityType: "ai_provider_key",
      actorType: "user",
      actorUserId: context.userId,
      metadata: { platform },
    });
    return reply.send({ ok: true });
  });

  // ── Start connection session (OAuth / provider link)

  fastify.post("/v2/social-connections/session", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "integrations.manage");
    if (!context) {
      return;
    }
    const body = parseBody<{ platform?: string; redirectUri?: string; siteId?: string }>(request);
    if (!body.platform || !isOneOf(body.platform, SOCIAL_PLATFORMS)) {
      return badRequest(reply, `platform must be one of: ${SOCIAL_PLATFORMS.join(", ")}`);
    }
    try {
      const session = await startConnectionSession({
        tenantId: context.tenantId,
        userId: context.userId,
        siteId: parseOptionalString(body.siteId) ?? null,
        platform: body.platform,
        redirectUri: parseOptionalString(body.redirectUri),
      });
      return reply.code(201).send(session);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      structuredEvent("social.connection.session_failed", { tenantId: context.tenantId, platform: body.platform, error: message }, "warn");
      return reply.code(503).send({ error: { code: "connection_unavailable", message } });
    }
  });

  // ── OAuth callback (public; reached by the platform after authorization)

  fastify.get("/v2/social-connections/callback", async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;
    if (query.error === "access_denied") {
      return reply.redirect(studioConnectionsUrl("cancelled"));
    }
    try {
      await completeConnectionCallback(query);
      return reply.redirect(studioConnectionsUrl("connected"));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      structuredEvent("social.connection.callback_failed", { error: message }, "warn");
      const target = new URL(studioConnectionsUrl("error"));
      target.searchParams.set("reason", message.slice(0, 160));
      return reply.redirect(target.toString());
    }
  });

  // ── Verify a connection

  fastify.post("/v2/social-connections/:id/verify", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "integrations.manage");
    if (!context) {
      return;
    }
    const accountId = (request.params as { id: string }).id;
    if (!isUuid(accountId)) {
      return badRequest(reply, "invalid connection id");
    }
    try {
      const result = await verifySocialConnection(context.tenantId, accountId);
      return reply.send(result);
    } catch (error) {
      if (error instanceof Error && error.message === "connection_not_found") {
        return notFound(reply, "connection not found");
      }
      throw error;
    }
  });

  // ── Reconnect (new authorization session)

  fastify.post("/v2/social-connections/:id/reconnect", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "integrations.manage");
    if (!context) {
      return;
    }
    const accountId = (request.params as { id: string }).id;
    if (!isUuid(accountId)) {
      return badRequest(reply, "invalid connection id");
    }
    const prisma = (await import("../infrastructure/db/prisma")).getPrismaClient();
    const account = await prisma.publishingAccount.findFirst({ where: { id: accountId, tenantId: context.tenantId } });
    if (!account) {
      return notFound(reply, "connection not found");
    }
    try {
      const session = await startConnectionSession({
        tenantId: context.tenantId,
        userId: context.userId,
        siteId: account.siteId,
        platform: account.platform as "x" | "instagram" | "facebook",
      });
      return reply.send(session);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return reply.code(503).send({ error: { code: "connection_unavailable", message } });
    }
  });

  // ── Disconnect

  fastify.delete("/v2/social-connections/:id", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "integrations.manage");
    if (!context) {
      return;
    }
    const accountId = (request.params as { id: string }).id;
    if (!isUuid(accountId)) {
      return badRequest(reply, "invalid connection id");
    }
    try {
      await disconnectSocialConnection(context.tenantId, accountId);
      return reply.send({ ok: true });
    } catch (error) {
      if (error instanceof Error && error.message === "connection_not_found") {
        return notFound(reply, "connection not found");
      }
      throw error;
    }
  });
}
