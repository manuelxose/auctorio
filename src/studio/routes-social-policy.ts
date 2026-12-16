import type { FastifyInstance, FastifyReply } from "fastify";
import { getPrismaClient } from "../infrastructure/db/prisma";
import { badRequest, isUuid, notFound, parseBody, requireStudioContext, requireStudioPermission } from "./http-utils";
import {
  acceptPolicyMigration, getChannelPolicy, getPostBlockers, getSitePolicies, previewPolicyMigration, setChannelModes, setEmergencyStop,
} from "./social-policy";
import { blocker } from "./social-types";

const prisma = getPrismaClient();

/** A thrown validation or missing-site error becomes the matching reply; anything else is a real failure. */
function failure(reply: FastifyReply, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (message === "site_not_found") return notFound(reply, "site not found");
  if (message.startsWith("invalid_modes")) return badRequest(reply, message);
  throw error;
}

export function registerSocialPolicyRoutes(fastify: FastifyInstance) {
  fastify.get("/v2/sites/:id/social/policy", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    try {
      return reply.send(await getSitePolicies(context.tenantId, siteId));
    } catch (error) {
      return failure(reply, error);
    }
  });

  fastify.put("/v2/sites/:id/social/policy", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "workspace.manage");
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    try {
      await setChannelModes(context.tenantId, siteId, parseBody<{ modes?: unknown }>(request).modes, context.userId);
      return reply.send(await getSitePolicies(context.tenantId, siteId));
    } catch (error) {
      return failure(reply, error);
    }
  });

  fastify.get("/v2/sites/:id/social/policy/migration", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    try {
      return reply.send(await previewPolicyMigration(context.tenantId, siteId));
    } catch (error) {
      return failure(reply, error);
    }
  });

  fastify.post("/v2/sites/:id/social/policy/migration", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "workspace.manage");
    if (!context) return;
    const siteId = (request.params as { id: string }).id;
    if (!isUuid(siteId)) return badRequest(reply, "invalid site id");
    try {
      await acceptPolicyMigration(context.tenantId, siteId, parseBody<{ modes?: unknown }>(request).modes, context.userId);
      return reply.send(await getSitePolicies(context.tenantId, siteId));
    } catch (error) {
      return failure(reply, error);
    }
  });

  fastify.post("/v2/automation/emergency-stop", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "workspace.manage");
    if (!context) return;
    const body = parseBody<{ active?: unknown; siteId?: unknown; reason?: unknown }>(request);
    if (typeof body.active !== "boolean") return badRequest(reply, "active must be a boolean");
    if (body.siteId !== undefined && body.siteId !== null && (typeof body.siteId !== "string" || !isUuid(body.siteId))) return badRequest(reply, "invalid site id");
    if (body.reason !== undefined && body.reason !== null && typeof body.reason !== "string") return badRequest(reply, "invalid reason");
    try {
      return reply.send(await setEmergencyStop(context.tenantId, (body.siteId as string | null | undefined) ?? null, { active: body.active, reason: body.reason as string | null | undefined }, context.userId));
    } catch (error) {
      return failure(reply, error);
    }
  });

  // What stops this post now: its delivery when it has one, else what its channel would stop.
  fastify.get("/v2/social/:id/blockers", async (request, reply) => {
    const context = await requireStudioContext(request, reply);
    if (!context) return;
    const id = (request.params as { id: string }).id;
    if (!isUuid(id)) return badRequest(reply, "invalid social content id");
    const social = await prisma.socialContent.findFirst({
      where: { id, tenantId: context.tenantId },
      select: { channel: true, contentType: true, editorialStatus: true, project: { select: { siteId: true } }, publications: { orderBy: { createdAt: "desc" }, take: 1, select: { id: true } } },
    });
    if (!social) return notFound(reply, "social content not found");
    if (social.publications[0]) return reply.send({ blockers: await getPostBlockers(social.publications[0].id) });
    const policy = await getChannelPolicy(context.tenantId, social.project.siteId, social.channel, { contentType: social.contentType });
    const blockers = policy.blockers.filter((item) => item.severity !== "info");
    if (social.editorialStatus !== "approved") blockers.push(blocker("awaiting_approval"));
    return reply.send({ blockers });
  });
}
