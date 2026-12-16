import type { FastifyInstance, FastifyReply } from "fastify";
import { getPrismaClient } from "../infrastructure/db/prisma";
import { badRequest, errorBody, isUuid, notFound, parseBody, requireStudioPermission } from "./http-utils";
import { duplicateStudioPromptPreset, getStudioPromptPresetDetail, restoreStudioPromptVersion } from "./prompts";
import { assignSocialPrompt, describeAssignmentKey, isSocialSurface, PromptRuleError, SOCIAL_SURFACE_IDS, SOCIAL_SURFACES, unassignSocialPrompt, type SocialAssignmentTarget } from "./social-prompts";
import { previewSocialPrompt } from "./social-generation";
import { SOCIAL_CHANNELS } from "./social-types";

const prisma = getPrismaClient();
const CODES = { 400: "bad_request", 404: "not_found", 409: "conflict" } as const;

/** A rule the person broke is answered as it is; anything else is a real failure and keeps going up. */
export function replyPromptError(reply: FastifyReply, error: unknown) {
  if (error instanceof PromptRuleError) return reply.code(error.status).send(errorBody(reply, CODES[error.status], error.message));
  throw error;
}

type TargetBody = { surface?: string; versionId?: string; siteId?: string; channel?: string; campaignId?: string; format?: string; intent?: string; audience?: string };

function readTarget(body: TargetBody): SocialAssignmentTarget | string {
  for (const key of ["siteId", "campaignId"] as const) {
    if (body[key] !== undefined && (typeof body[key] !== "string" || !isUuid(body[key]))) return `${key} no es válido.`;
  }
  if (body.channel !== undefined && !(SOCIAL_CHANNELS as readonly string[]).includes(body.channel)) return "channel no es válido.";
  for (const key of ["format", "intent", "audience"] as const) if (body[key] !== undefined && typeof body[key] !== "string") return `${key} no es válido.`;
  return { siteId: body.siteId, channel: body.channel as SocialAssignmentTarget["channel"], campaignId: body.campaignId, format: body.format, intent: body.intent, audience: body.audience };
}

export function registerSocialPromptRoutes(fastify: FastifyInstance) {
  fastify.get("/v2/social/prompts/surfaces", async (request, reply) => {
    if (!(await requireStudioPermission(request, reply, "prompts.manage"))) return;
    return reply.send({ items: SOCIAL_SURFACES });
  });

  // The generic list shows one assignment per preset and no templates; a screen of social prompts needs all of it.
  fastify.get("/v2/social/prompts", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "prompts.manage");
    if (!context) return;
    const presets = await prisma.studioPromptPreset.findMany({
      where: { tenantId: context.tenantId, surface: { in: SOCIAL_SURFACE_IDS } },
      include: { versions: { orderBy: { versionNumber: "desc" } }, assignments: true },
      orderBy: [{ surface: "asc" }, { name: "asc" }],
    });
    return reply.send({
      items: presets.map((preset) => ({
        id: preset.id, key: preset.key, name: preset.name, surface: preset.surface, scope: preset.scope, siteId: preset.siteId,
        versions: preset.versions.map(({ id, versionNumber, status, notes, systemTemplate, userTemplate, approvedAt, createdAt }) => ({ id, versionNumber, status, notes, systemTemplate, userTemplate, approvedAt, createdAt })),
        assignments: preset.assignments.map((assignment) => ({ id: assignment.id, surface: assignment.surface, versionId: assignment.versionId, assignmentKey: assignment.assignmentKey, ...describeAssignmentKey(assignment.assignmentKey) })),
      })),
    });
  });

  fastify.post("/v2/social/prompts/preview", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "prompts.manage");
    if (!context) return;
    const body = parseBody<{ siteId?: string; surface?: string; systemTemplate?: string | null; userTemplate?: string; postId?: string; run?: boolean }>(request);
    if (!body.siteId || !isUuid(body.siteId)) return badRequest(reply, "siteId es obligatorio.");
    if (!body.surface || !isSocialSurface(body.surface)) return badRequest(reply, "surface no es una superficie social.");
    if (typeof body.userTemplate !== "string") return badRequest(reply, "userTemplate es obligatorio.");
    if (body.systemTemplate !== undefined && body.systemTemplate !== null && typeof body.systemTemplate !== "string") return badRequest(reply, "systemTemplate no es válido.");
    if (body.postId !== undefined && (typeof body.postId !== "string" || !isUuid(body.postId))) return badRequest(reply, "postId no es válido.");
    try {
      return reply.send(await previewSocialPrompt(context.tenantId, { siteId: body.siteId, surface: body.surface, systemTemplate: body.systemTemplate, userTemplate: body.userTemplate, postId: body.postId, run: body.run === true }));
    } catch (error) {
      return replyPromptError(reply, error);
    }
  });

  fastify.post("/v2/social/prompts/assignments", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "prompts.manage");
    if (!context) return;
    const body = parseBody<TargetBody>(request);
    if (!body.surface || !isSocialSurface(body.surface)) return badRequest(reply, "surface no es una superficie social.");
    if (!body.versionId || !isUuid(body.versionId)) return badRequest(reply, "versionId es obligatorio.");
    const target = readTarget(body);
    if (typeof target === "string") return badRequest(reply, target);
    try {
      return reply.send(await assignSocialPrompt(context.tenantId, context.userId, { ...target, surface: body.surface, versionId: body.versionId }));
    } catch (error) {
      return replyPromptError(reply, error);
    }
  });

  fastify.delete("/v2/social/prompts/assignments", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "prompts.manage");
    if (!context) return;
    const body = parseBody<TargetBody>(request);
    if (!body.surface || !isSocialSurface(body.surface)) return badRequest(reply, "surface no es una superficie social.");
    const target = readTarget(body);
    if (typeof target === "string") return badRequest(reply, target);
    try {
      return (await unassignSocialPrompt(context.tenantId, { ...target, surface: body.surface })) ? reply.code(204).send() : notFound(reply, "No hay ninguna asignación así.");
    } catch (error) {
      return replyPromptError(reply, error);
    }
  });

  fastify.post("/v2/prompts/:id/duplicate", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "prompts.manage");
    if (!context) return;
    const presetId = (request.params as { id: string }).id;
    if (!isUuid(presetId)) return badRequest(reply, "invalid prompt id");
    try {
      const copy = await duplicateStudioPromptPreset(prisma, context.tenantId, context.userId, presetId);
      return copy ? reply.code(201).send(copy) : notFound(reply, "prompt not found");
    } catch (error) {
      return replyPromptError(reply, error);
    }
  });

  fastify.post("/v2/prompts/:id/versions/:versionId/restore", async (request, reply) => {
    const context = await requireStudioPermission(request, reply, "prompts.manage");
    if (!context) return;
    const { id: presetId, versionId } = request.params as { id: string; versionId: string };
    if (!isUuid(presetId) || !isUuid(versionId)) return badRequest(reply, "invalid prompt or version id");
    try {
      const version = await restoreStudioPromptVersion(prisma, context.tenantId, presetId, versionId, context.userId);
      return version ? reply.code(201).send(await getStudioPromptPresetDetail(prisma, context.tenantId, presetId)) : notFound(reply, "prompt version not found");
    } catch (error) {
      return replyPromptError(reply, error);
    }
  });
}
