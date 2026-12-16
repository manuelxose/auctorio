import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import type { SocialChannel, SocialContent, SocialContentType, SocialEditorialStatus } from "@prisma/client";
import { getPrismaClient } from "../infrastructure/db/prisma";
import { writeAudit } from "./audit";
import { recordDecision } from "./social-decisions";
import { buildAssetPublicUrl } from "./orchestration";
import { getChannelPolicy, isSocialSlotFree, nextFreeSocialSlot, pickSocialAccount } from "./social-policy";
import { getSiteSocialSettings } from "./social-settings";
import { resolveSocialStrategy } from "./social-strategy";
import { SOCIAL_BLOCKERS, type DecisionReason, type SocialDimensions, type SocialOrigin, type SocialPostOverrides, type SocialStrategyConfig } from "./social-types";
import { renderSlideImages, type SlideText } from "./social-slides";
import type { GenerateSocialOptions } from "./social-generation";
import { formatXThread, X_POST_LIMIT, xArticleText, xWeightedLength } from "./social-x";
import { utcMinute } from "../shared/utils/text";

const prisma = getPrismaClient();

export { X_POST_LIMIT } from "./social-x";
export const X_THREAD_POST_LIMIT = 280;
export const INSTAGRAM_CAPTION_LIMIT = 2200;
const INSTAGRAM_CAROUSEL_MAX = 10;

export type SocialGenerateRequest = {
  projectId: string;
  versionId: string;
  channels: SocialChannel[];
  threadLength?: number;
  regenerate?: boolean;
  instagramFormat?: "instagram_carousel" | "instagram_story";
};

export type GeneratedSocialPiece = {
  channel: SocialChannel;
  contentType: SocialContentType;
  body: string;
  title: string | null;
  hashtags: string[];
  mentions: string[];
  slides?: SlideText[];
};

// ────────────────────────────────────────────────────────────── Validation

export function extractHashtags(value: string): string[] {
  const matches = value.match(/#[\p{L}\p{N}_]{2,}/gu) ?? [];
  return Array.from(new Set(matches.map((tag) => tag.replace(/[.,!?;:()[\]]+$/, ""))));
}

export function validateSocialPiece(piece: GeneratedSocialPiece): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!piece.body.trim()) {
    errors.push("empty body");
  }
  if (piece.contentType === "x_post" && xWeightedLength(piece.body) > X_POST_LIMIT) {
    errors.push(`x post exceeds ${X_POST_LIMIT} characters (${xWeightedLength(piece.body)})`);
  }
  if (piece.channel === "instagram" && piece.body.length > INSTAGRAM_CAPTION_LIMIT) {
    errors.push(`instagram caption exceeds ${INSTAGRAM_CAPTION_LIMIT} characters`);
  }
  return { valid: errors.length === 0, errors };
}

// ────────────────────────────────────────────────────────────── Prompt helpers
// The prompt text lives in social-prompts.ts (SOCIAL_SURFACES); generation in social-generation.ts.

export function toPlainText(html: string | null | undefined): string {
  if (!html) {
    return "";
  }
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The angle each planned intent asks for; the planner picks the intent, never the writer. */
export const INTENT_HINTS: Record<string, string> = {
  educational: "Educational: teach one clear, practical idea from the article step by step.",
  inspirational: "Philosophical: a reflective angle that makes the reader rethink the topic.",
  informational: "Myths vs facts: bust common misconceptions the article clears up.",
  storytelling: "Storytelling: tell it as a short story with a beginning, tension and payoff.",
};

/** A person's edit or a regeneration may not touch a post that is already on its way to the network. */
export const TEXT_LOCKED_PUBLICATION_STATUSES = ["queued", "publishing", "published"] as const;

export function assertSocialTextEditable(post: { threadPosition: number | null; publications: Array<{ status: string }> }): void {
  if (post.threadPosition !== null && post.threadPosition > 0) {
    throw new Error("Las respuestas de un hilo antiguo se editan desde la primera publicación del hilo.");
  }
  if (post.publications.some((publication) => (TEXT_LOCKED_PUBLICATION_STATUSES as readonly string[]).includes(publication.status))) {
    throw new Error("La publicación ya está en cola, enviándose o publicada: no se puede cambiar su texto.");
  }
}

/** Where a post sits in the strategy, when whoever created it did not say. The planner sets these itself. */
export function deriveDimensions(
  strategy: SocialStrategyConfig,
  input: { contentType: SocialContentType; topic: string; origin?: SocialOrigin; campaignId?: string | null; overrides?: SocialPostOverrides | null },
): SocialDimensions {
  const top = <T extends { id: string; weight: number }>(items: T[]) => [...items].sort((a, b) => b.weight - a.weight)[0]?.id ?? null;
  const overrides = input.overrides ?? {};
  const objective = overrides.objective ?? strategy.objectives.primary;
  return {
    objective,
    intent: overrides.intent ?? top(strategy.intents) ?? "inform",
    audience: overrides.audience ?? top(strategy.audiences),
    pillar: overrides.pillar ?? top(strategy.pillars),
    funnel: overrides.funnel ?? top(strategy.funnel),
    format: input.contentType,
    origin: input.origin ?? "article",
    topic: input.topic.slice(0, 200),
    cta: overrides.cta ?? null,
    campaignId: input.campaignId ?? null,
    expectedMetric: strategy.objectives.custom.find((item) => item.id === objective)?.metric ?? "engagement",
  };
}

// ────────────────────────────────────────────────────────────── JSON parsing

export function extractJsonObject(output: string): Record<string, unknown> | null {
  const trimmed = output.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    } catch {
      // fall through to substring extraction
    }
  }
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function parseGeneratedSocial(
  channel: SocialChannel,
  contentType: SocialContentType,
  output: string,
): GeneratedSocialPiece[] {
  const parsed = extractJsonObject(output);
  if (channel === "x") {
    if (contentType === "x_thread") {
      const posts = Array.isArray(parsed?.posts) ? parsed.posts : [];
      const hashtags = Array.isArray(parsed?.hashtags) ? parsed.hashtags.map(String) : [];
      return posts
        .map((raw, index): GeneratedSocialPiece | null => {
          const value = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>).body : raw;
          const body = typeof value === "string" ? value.trim() : "";
          return body
            ? {
                channel: "x",
                contentType: "x_thread",
                body,
                title: null,
                hashtags: index === posts.length - 1 ? hashtags : [],
                mentions: [],
              }
            : null;
        })
        .filter((piece): piece is GeneratedSocialPiece => piece !== null);
    }
    const post = typeof parsed?.post === "string" ? parsed.post.trim() : "";
    return post
      ? [
          {
            channel,
            contentType,
            body: post,
            title: null,
            hashtags: Array.isArray(parsed?.hashtags) ? parsed.hashtags.map(String) : [],
            mentions: [],
          },
        ]
      : [];
  }

  if (contentType === "instagram_story") {
    const overlay = typeof parsed?.overlay === "string" ? parsed.overlay.trim() : "";
    return overlay
      ? [{ channel, contentType, body: overlay, title: null, hashtags: [], mentions: [] }]
      : [];
  }

  const caption = typeof parsed?.caption === "string" ? parsed.caption.trim() : "";
  const slides =
    contentType === "instagram_carousel" || contentType === "facebook_post"
      ? (Array.isArray(parsed?.slides) ? parsed.slides : [])
          .map((raw) => {
            const slide = (raw ?? {}) as Record<string, unknown>;
            return { headline: String(slide.headline ?? "").trim(), body: String(slide.body ?? "").trim() };
          })
          .filter((slide) => slide.headline)
          .slice(0, 9)
      : undefined;
  return caption
    ? [
        {
          channel,
          contentType,
          body: caption,
          title: null,
          hashtags: Array.isArray(parsed?.hashtags) ? parsed.hashtags.map(String) : extractHashtags(caption),
          mentions: [],
          ...(slides ? { slides } : {}),
        },
      ]
    : [];
}

// ────────────────────────────────────────────────────────────── Generation flow

/** A post claimed by a job that never finished (a crash) can be claimed again after this long. */
export const STALE_CLAIM_MS = 10 * 60_000;
const IN_FLIGHT_WINDOW_MS = 30 * 60_000;

export async function createSocialGenerationJobs(tenantId: string, input: SocialGenerateRequest): Promise<{ jobId: string; socialContentIds: string[] }> {
  const version = await prisma.contentVersion.findFirst({
    where: { id: input.versionId, tenantId },
    include: { project: { include: { site: true } } },
  });
  if (!version || version.projectId !== input.projectId) {
    throw new Error("version_not_found");
  }

  const threadLength = input.threadLength ?? 1;
  if (!Number.isInteger(threadLength) || threadLength < 1 || threadLength > 10) {
    throw new Error("invalid_x_thread_length");
  }
  const requested: Array<{ channel: SocialChannel; contentType: SocialContentType }> = [];
  for (const channel of new Set(input.channels)) {
    if (channel === "x") {
      requested.push({ channel, contentType: threadLength === 1 ? "x_post" : "x_thread" });
    }
    if (channel === "instagram") {
      const formats = input.instagramFormat ? [input.instagramFormat] : ["instagram_carousel", "instagram_story"] as const;
      for (const contentType of formats) requested.push({ channel, contentType });
    }
    if (channel === "facebook") {
      requested.push({ channel: "facebook", contentType: "facebook_post" });
    }
  }

  if (requested.length === 0) {
    throw new Error("no_channels_requested");
  }

  // A double click while the same article, channel and format is being written returns the job that is running.
  const running = await prisma.socialContent.findMany({
    where: {
      tenantId, versionId: version.id, generationStatus: { in: ["queued", "processing"] }, updatedAt: { gte: new Date(Date.now() - IN_FLIGHT_WINDOW_MS) },
      OR: requested.map(({ channel, contentType }) => ({ channel, contentType })),
    },
    select: { id: true, channel: true, contentType: true, metadata: true },
  });
  const fresh = requested.filter((piece) => !running.some((row) => row.channel === piece.channel && row.contentType === piece.contentType));
  if (fresh.length === 0) {
    const jobId = running.map((row) => (row.metadata as { jobId?: string } | null)?.jobId).find(Boolean);
    return { jobId: jobId ?? running[0].id, socialContentIds: running.map((row) => row.id) };
  }

  const jobId = crypto.randomUUID();
  const strategies = new Map<SocialChannel, SocialStrategyConfig>();
  for (const { channel } of fresh) {
    if (!strategies.has(channel)) strategies.set(channel, (await resolveSocialStrategy(tenantId, version.project.siteId, { channel })).config);
  }
  const topic = version.title || version.project.title;
  const socialContentIds = fresh.map(() => crypto.randomUUID());
  const created = await prisma.socialContent.createMany({
    data: fresh.map((piece, index) => ({
      id: socialContentIds[index],
      tenantId,
      projectId: version.projectId,
      versionId: version.id,
      channel: piece.channel,
      contentType: piece.contentType,
      body: "",
      hashtags: Prisma.JsonNull,
      mentions: Prisma.JsonNull,
      mediaAssetIds: Prisma.JsonNull,
      generationStatus: "queued",
      editorialStatus: "draft",
      metadata: { jobId, ...(piece.contentType === "x_thread" ? { threadLength } : {}) },
      dimensions: deriveDimensions(strategies.get(piece.channel)!, { contentType: piece.contentType, topic, origin: version.project.origin === "social" ? "original" : "article" }) as unknown as Prisma.InputJsonObject,
    })),
  });

  if (created.count === 0) {
    throw new Error("social_creation_failed");
  }

  const { enqueueSocialJob } = await import("../infrastructure/queue/producer");
  const { createOperation } = await import("./operations");
  const operation = await createOperation({
    tenantId,
    siteId: version.project.siteId,
    type: "social_generation",
    initiatorUserId: null,
    entityType: "content_version",
    entityId: version.id,
    queueName: "queue_social",
    jobKey: jobId,
  });
  await enqueueSocialJob(jobId, {
    kind: "generate",
    jobId,
    tenantId,
    operationId: operation.id,
    projectId: version.projectId,
    versionId: version.id,
    threadLength,
    socialContentIds,
  });

  return { jobId, socialContentIds: [...socialContentIds, ...running.map((row) => row.id)] };
}

/** Queues the rewrite. The row flips to queued atomically, so two clicks make one job; the old text stays until the new one is saved. */
/** What a partial regeneration may change; the rest of the previous version is kept. */
export const REGENERATE_PARTS = ["text", "hashtags", "slides"] as const;
export type RegeneratePart = (typeof REGENERATE_PARTS)[number];

export async function regenerateSocial(tenantId: string, socialContentId: string, instructions?: string, parts?: RegeneratePart[]): Promise<{ jobId: string } | null> {
  const social = await prisma.socialContent.findFirst({
    where: { id: socialContentId, tenantId },
    include: { project: { select: { siteId: true } }, publications: { select: { status: true } } },
  });
  if (!social) {
    return null;
  }
  assertSocialTextEditable(social);
  const policy = await getChannelPolicy(tenantId, social.project.siteId, social.channel);
  if (policy.blockers.some((entry) => entry.code === "emergency_stop")) throw new Error("La parada de emergencia está activada. Desactívala para escribir publicaciones.");
  const flipped = await prisma.socialContent.updateMany({
    where: {
      id: social.id, tenantId,
      OR: [{ generationStatus: { in: ["done", "failed"] } }, { generationStatus: { in: ["queued", "processing"] }, updatedAt: { lt: new Date(Date.now() - STALE_CLAIM_MS) } }],
    },
    // The parts ride in the metadata: the queue payload belongs to the worker, and the generator clears them when it finishes.
    data: { generationStatus: "queued", metadata: (({ regenerateParts: _old, ...rest }) => (parts?.length ? { ...rest, regenerateParts: parts } : rest))((social.metadata ?? {}) as Record<string, unknown>) as Prisma.InputJsonObject },
  });
  if (!flipped.count) {
    throw new Error("Esta publicación ya se está generando.");
  }
  const jobId = crypto.randomUUID();
  const { enqueueSocialJob } = await import("../infrastructure/queue/producer");
  const { createOperation } = await import("./operations");
  const operation = await createOperation({
    tenantId,
    siteId: social.project.siteId,
    type: "social_generation",
    initiatorUserId: null,
    entityType: "social_content",
    entityId: social.id,
    queueName: "queue_social",
    jobKey: jobId,
  });
  await enqueueSocialJob(jobId, {
    kind: "generate",
    jobId,
    tenantId,
    operationId: operation.id,
    projectId: social.projectId,
    versionId: social.versionId,
    regenerateIds: [social.id],
    ...(instructions ? { instructions } : {}),
  });
  return { jobId };
}

type RevisionSource = Pick<SocialContent, "id" | "tenantId" | "revision" | "body" | "title" | "hashtags" | "metadata" | "promptPresetVersionId">;

/** Keeps the text a change is about to replace. Nothing is kept for a post that never had text. */
export async function saveRevision(tx: Prisma.TransactionClient, post: RevisionSource, reason: string, actorUserId: string | null = null) {
  if (!post.body.trim()) return;
  await tx.socialContentRevision.create({
    data: {
      tenantId: post.tenantId, socialContentId: post.id, revision: post.revision, body: post.body, title: post.title,
      hashtags: post.hashtags ?? Prisma.JsonNull, metadata: post.metadata ?? Prisma.JsonNull, reason, promptVersionId: post.promptPresetVersionId, actorUserId,
    },
  });
}

export async function updateSocialContent(
  tenantId: string,
  socialContentId: string,
  input: {
    body?: string;
    title?: string;
    hashtags?: string[];
    editorialStatus?: SocialEditorialStatus;
    mediaAssetIds?: string[];
    /** Who edits, for the revision and the approval. */
    userId?: string | null;
  },
) {
  const social = await prisma.socialContent.findFirst({
    where: { id: socialContentId, tenantId },
    include: { project: { select: { siteId: true } }, publications: { select: { status: true } } },
  });
  if (!social) {
    return null;
  }

  if (input.title !== undefined && (!input.title.trim() || input.title.trim().length > 200)) {
    throw new Error("El título debe tener entre 1 y 200 caracteres.");
  }
  if (input.body !== undefined && social.channel === "instagram" && input.body.trim().length > INSTAGRAM_CAPTION_LIMIT) {
    throw new Error("El texto supera el límite de 2200 caracteres.");
  }
  if (social.channel === "x" && (input.body !== undefined || input.editorialStatus === "approved")) {
    const body = (input.body ?? social.body).trim();
    if (input.editorialStatus === "approved" && social.generationStatus !== "done") {
      throw new Error("Espera a que termine la generación para aprobar el post.");
    }
    if (!body) throw new Error("El texto de X no puede estar vacío.");
    if (social.contentType === "x_thread" && social.threadPosition === null) {
      if (formatXThread(body).length < 2) throw new Error("Separa al menos dos posts con una línea en blanco.");
    } else if (xWeightedLength(body) > X_POST_LIMIT) {
      throw new Error("El texto del post de X supera el límite de 280 caracteres.");
    }
  }

  const textChanged =
    (input.body !== undefined && input.body.trim() !== social.body) ||
    (input.title !== undefined && input.title.trim() !== (social.title ?? "")) ||
    (input.hashtags !== undefined && JSON.stringify(input.hashtags) !== JSON.stringify(social.hashtags ?? []));
  if (textChanged) assertSocialTextEditable(social);
  // New text needs a new approval, unless the same request approves it.
  const editorialStatus = input.editorialStatus ?? (textChanged && social.editorialStatus === "approved" ? "draft" : undefined);

  const updated = await prisma.$transaction(async (tx) => {
    if (textChanged) await saveRevision(tx, social, "edited", input.userId ?? null);
    if (textChanged && editorialStatus !== "approved") {
      await tx.publication.updateMany({ where: { tenantId, socialContentId: social.id, status: { in: ["ready", "scheduled", "failed", "canceled"] } }, data: { status: "draft" } });
    }
    const row = await tx.socialContent.update({
      where: { id: social.id },
      data: {
        body: input.body?.trim() ?? undefined,
        title: input.title?.trim(),
        hashtags: input.hashtags === undefined ? undefined : input.hashtags.length ? (input.hashtags as Prisma.InputJsonValue) : Prisma.JsonNull,
        editorialStatus,
        ...(editorialStatus === "approved" ? { approvalSource: "user", approvedByUserId: input.userId ?? null } : editorialStatus ? { approvalSource: null, approvedByUserId: null } : {}),
        mediaAssetIds: input.mediaAssetIds === undefined ? undefined : input.mediaAssetIds.length ? (input.mediaAssetIds as Prisma.InputJsonValue) : Prisma.JsonNull,
        characterCount: input.body === undefined ? undefined : social.channel === "x" ? xWeightedLength(input.body.trim()) : input.body.trim().length,
        ...(textChanged ? { revision: { increment: 1 } } : {}),
      },
    });
    if (textChanged) {
      await recordDecision({
        tenantId, siteId: social.project.siteId, channel: social.channel, kind: "edited", socialContentId: social.id, actorUserId: input.userId ?? null,
        summary: "Una persona editó el texto.", snapshot: { reasons: [{ factor: "edit", detail: "Texto editado a mano." }], revision: row.revision },
      }, tx);
    }
    return row;
  });

  await writeAudit({
    tenantId,
    action: "social.updated",
    entityType: "social_content",
    entityId: social.id,
    actorType: "user",
  });

  return updated;
}

export async function duplicateSocialContent(tenantId: string, id: string) {
  const source = await prisma.socialContent.findFirst({ where: { id, tenantId }, include: { project: { select: { title: true } } } });
  if (!source) return null;
  if (source.generationStatus !== "done" || source.threadPosition !== null) {
    throw new Error("Solo se pueden duplicar publicaciones completas.");
  }
  const { projectId, versionId, channel, contentType, body, title, hashtags, mentions, mediaAssetIds,
    characterCount, metadata, promptPresetVersionId } = source;
  return prisma.socialContent.create({ data: {
    tenantId, projectId, versionId, channel, contentType, body, characterCount, promptPresetVersionId,
    title: `${(title || source.project.title).slice(0, 192)} (copia)`,
    hashtags: hashtags ?? Prisma.JsonNull, mentions: mentions ?? Prisma.JsonNull,
    mediaAssetIds: mediaAssetIds ?? Prisma.JsonNull, metadata: metadata ?? Prisma.JsonNull,
    generationStatus: "done", editorialStatus: "draft",
  } });
}

export async function deleteSocialDraft(tenantId: string, id: string) {
  return prisma.$transaction(async (tx) => {
    const result = await tx.socialContent.deleteMany({ where: {
      id, tenantId, threadPosition: null, editorialStatus: { in: ["draft", "rejected"] },
      generationStatus: { in: ["done", "failed"] }, publications: { none: {} },
    } });
    if (result.count) {
      await writeAudit({ tenantId, action: "social.deleted", entityType: "social_content", entityId: id, actorType: "user" }, tx);
    }
    return result.count > 0;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function appendSocialSlide(tenantId: string, id: string, slide: SlideText) {
  const post = await prisma.socialContent.findFirst({ where: { id, tenantId, contentType: "instagram_carousel" }, select: { metadata: true } });
  if (!post) return null;
  const slides = (post.metadata as { slides?: SlideText[] } | null)?.slides;
  // The last slide is the brand closing slide; new slides go right before it.
  return updateSocialMedia(tenantId, id, { slides: [...(Array.isArray(slides) ? slides.slice(0, -1) : []), slide] });
}

/** Content slides of a carousel exclude the automatic closing slide. */
export function validateSlideTexts(slides: unknown): SlideText[] {
  if (!Array.isArray(slides) || slides.length < 1 || slides.length > INSTAGRAM_CAROUSEL_MAX - 1) {
    throw new Error(`El carrusel admite entre 1 y ${INSTAGRAM_CAROUSEL_MAX - 1} diapositivas además del cierre.`);
  }
  return slides.map((slide) => {
    const { headline, body } = (slide ?? {}) as { headline?: unknown; body?: unknown };
    if (typeof headline !== "string" || !headline.trim() || headline.trim().length > 60 || typeof body !== "string" || body.trim().length > 180) {
      throw new Error("Cada diapositiva necesita un título de hasta 60 caracteres y un texto de hasta 180.");
    }
    return { headline: headline.trim(), body: body.trim() };
  });
}

/**
 * Draft media edits: pick a library image for the post and, for a carousel,
 * rewrite, reorder or remove its slides. Carousel slides are re-rendered so the
 * published images match the text; the closing brand slide is kept as it is.
 */
export async function updateSocialMedia(tenantId: string, id: string, input: { slides?: SlideText[]; imageAssetId?: string | null }) {
  const post = await prisma.socialContent.findFirst({
    where: { id, tenantId, generationStatus: "done", editorialStatus: "draft", publications: { none: {} } },
    include: { project: { include: { site: true } }, version: { select: { contentImage: { select: { storagePath: true } } } } },
  });
  if (!post) return null;
  const metadata = { ...((post.metadata ?? {}) as Record<string, unknown>) };
  const carousel = post.contentType === "instagram_carousel";
  if (input.slides && !carousel) throw new Error("Solo los carruseles tienen diapositivas.");
  if (input.imageAssetId) {
    const asset = await prisma.contentImage.findFirst({
      where: { id: input.imageAssetId, tenantId, storagePath: { not: null } },
      include: { assetVariants: true },
    });
    if (!asset?.storagePath) throw new Error("La imagen elegida no está en la biblioteca.");
    Object.assign(metadata, { imageAssetId: asset.id, customImageStoragePath: asset.storagePath, customImageUrl: await contentImageSocialUrl(asset) });
  } else if (input.imageAssetId === null) {
    delete metadata.imageAssetId;
    delete metadata.customImageStoragePath;
    delete metadata.customImageUrl;
  }
  let mediaAssetIds: string[] | undefined;
  if (carousel && (input.slides || input.imageAssetId !== undefined)) {
    const current = Array.isArray(metadata.slides) ? (metadata.slides as SlideText[]) : [];
    const closing = current.at(-1);
    const all = [...validateSlideTexts(input.slides ?? current.slice(0, -1)), ...(closing ? [{ headline: closing.headline, body: closing.body }] : [])];
    const site = post.project.site;
    const settings = await getSiteSocialSettings(tenantId, site.id);
    const rendered = await renderSlideImages({
      tenantId, socialContentId: crypto.randomUUID(), slides: all,
      style: {
        fontFamily: settings.fontFamily, highlightStyle: settings.highlightStyle, imageStyle: settings.imageStyle,
        showBrandMark: settings.showBrandMark, brandName: site.name, accent: brandAccent(site.brandVoice),
      },
      backgroundStoragePath: (metadata.customImageStoragePath as string | undefined) ?? post.version.contentImage?.storagePath,
    });
    metadata.slides = all.map((slide, index) => ({ ...slide, ...rendered[index] }));
    mediaAssetIds = rendered.map(({ storagePath }) => storagePath);
  }
  const result = await prisma.socialContent.updateMany({
    where: { id, tenantId, updatedAt: post.updatedAt, editorialStatus: "draft", publications: { none: {} } },
    data: { metadata: metadata as Prisma.InputJsonObject, ...(mediaAssetIds ? { mediaAssetIds } : {}) },
  });
  if (!result.count) throw new Error("La publicación cambió. Vuelve a cargarla e inténtalo de nuevo.");
  await writeAudit({ tenantId, action: "social.media_updated", entityType: "social_content", entityId: id, actorType: "user" });
  return true;
}

/**
 * An approved post gets a delivery record: `scheduled` at its plan item's time, or the next free slot of the
 * cadence (the publication scheduler fires it), or `ready` when a human posts it: in manual mode, and on X
 * without a connected account (its API is paid, posting by hand is free). Every outcome is a decision,
 * including why nothing was scheduled. Thread replies ride on their head post, so only position 0 is scheduled.
 */
export async function scheduleApprovedSocial(
  tenantId: string,
  socialContentId: string,
  now: Date = new Date(),
  scheduledFor?: Date,
  accountId?: string,
  actorUserId: string | null = null,
) {
  const social = await prisma.socialContent.findFirst({
    where: { id: socialContentId, tenantId, editorialStatus: "approved", generationStatus: "done", OR: [{ threadPosition: null }, { threadPosition: 0 }] },
    include: { project: { select: { siteId: true } } },
  });
  if (!social) return null;
  const siteId = social.project.siteId;
  const account = await pickSocialAccount(tenantId, siteId, social.channel, accountId);
  if (accountId && !account) throw new Error("La cuenta elegida no está disponible para este canal.");
  const policy = await getChannelPolicy(tenantId, siteId, social.channel, { contentType: social.contentType, now });
  const decide = (kind: "scheduled" | "blocked", summary: string, reasons: DecisionReason[], at: Date | null) => recordDecision({
    tenantId, siteId, channel: social.channel, kind, summary, socialContentId: social.id, actorUserId,
    snapshot: { reasons, scheduledFor: at?.toISOString() ?? null, automationMode: policy.effectiveMode },
  });
  // A person who picks the time takes the post out of the cadence; without one the policy decides.
  const manual = !scheduledFor && (policy.effectiveMode === "manual" || !account);
  if (!scheduledFor && policy.effectiveMode === "disabled") {
    await decide("blocked", "No se programó: la red está desactivada.", [{ factor: "channel_disabled", detail: SOCIAL_BLOCKERS.channel_disabled.message }], null);
    return null;
  }
  // Without an account the scheduler could only fail; X can still be posted by hand.
  if (!account && (scheduledFor || social.channel !== "x")) {
    await decide("blocked", "No se programó: no hay cuenta conectada.", [{ factor: "account_missing", detail: SOCIAL_BLOCKERS.account_missing.message }], null);
    return null;
  }

  let slot: Date | null = scheduledFor ?? null;
  let why = "Hora elegida por una persona.";
  if (!slot) {
    const strategy = (await resolveSocialStrategy(tenantId, siteId, { channel: social.channel })).config.cadence;
    const settings = await getSiteSocialSettings(tenantId, siteId);
    const cadence = strategy.days.length && strategy.times.length
      ? strategy
      : { ...strategy, days: settings.postDays, times: [settings.postTime], timezone: settings.timezone };
    const planned = social.planItemId
      ? (await prisma.editorialPlanItem.findFirst({ where: { id: social.planItemId, tenantId }, select: { scheduledFor: true } }))?.scheduledFor
      : null;
    if (planned && planned.getTime() > now.getTime() && await isSocialSlotFree(tenantId, siteId, social.channel, planned, cadence.minGapMinutes, social.id)) {
      slot = planned;
      why = "Hora de su hueco en el calendario.";
    } else {
      slot = await nextFreeSocialSlot(tenantId, siteId, social.channel, cadence, planned && planned.getTime() > now.getTime() ? planned : now, social.id);
      why = planned ? "Su hueco del calendario estaba ocupado: se usó el siguiente libre." : "Siguiente hueco libre de la cadencia.";
    }
  }
  const { createPublication, updatePublicationSchedule } = await import("./publication");
  const publication = await createPublication({
    tenantId,
    projectId: social.projectId,
    versionId: social.versionId,
    channel: social.channel,
    accountId: account?.id ?? null,
    siteId,
    socialContentId: social.id,
    scheduledFor: slot,
    ...(manual || !slot ? { status: "ready" as const } : {}),
  });
  if (!scheduledFor) {
    if (!slot) await decide("blocked", "No hay hueco libre en las próximas dos semanas: queda listo, sin hora.", [{ factor: "no_slot", detail: "La cadencia y el mínimo entre publicaciones no dejan ningún hueco libre." }], null);
    else await decide("scheduled", manual ? "Listo para publicar a mano." : `Programado para ${utcMinute(slot)}.`, [{ factor: "slot", detail: manual ? `Modo ${({ disabled: "desactivada", manual: "manual", assisted: "asistida", autopilot: "piloto automático" } as Record<string, string>)[policy.effectiveMode] ?? policy.effectiveMode}: lo publica una persona. Hueco sugerido: ${why}` : why }], slot);
    return publication;
  }
  if (!["draft", "ready", "scheduled", "failed", "canceled"].includes(publication.status)) {
    throw new Error("No se puede reprogramar la publicación en su estado actual.");
  }
  if (publication.status === "scheduled" && publication.scheduleLocked && publication.accountId &&
      (!accountId || publication.accountId === accountId) &&
      publication.scheduledFor?.getTime() === scheduledFor.getTime()) return publication;
  const moved = await updatePublicationSchedule(tenantId, publication.id, { scheduledFor, accountId: accountId ?? publication.accountId ?? account?.id });
  if (moved) await decide("scheduled", `Programado por una persona para ${utcMinute(scheduledFor)}.`, [{ factor: "slot", detail: why }], scheduledFor);
  return moved;
}

/** The user posted it on the network themselves: close the delivery so nothing sends it again. */
export async function markSocialPublished(tenantId: string, socialContentId: string) {
  const publication = await scheduleApprovedSocial(tenantId, socialContentId);
  if (!publication) return false;
  const { count } = await prisma.publication.updateMany({
    where: { id: publication.id, tenantId, status: { in: ["draft", "ready", "scheduled", "failed", "canceled"] } },
    data: { status: "published", publishedAt: new Date(), lastError: null, failureReason: null, failureClass: null, nextRetryAt: null },
  });
  if (count) {
    await writeAudit({ tenantId, action: "publication.published_by_hand", entityType: "publication", entityId: publication.id, actorType: "user" });
    if (publication.siteId && publication.channel !== "website") {
      await recordDecision({
        tenantId, siteId: publication.siteId, channel: publication.channel, kind: "published", socialContentId, publicationId: publication.id,
        summary: "Marcado como publicado a mano.", snapshot: { reasons: [{ factor: "manual", detail: "Una persona lo publicó en la red por su cuenta." }] },
      });
    }
  }
  return count > 0;
}

export async function listSiteSocialContent(tenantId: string, siteId: string, channel?: SocialChannel, postId?: string | null) {
  const items = await prisma.socialContent.findMany({
    where: { tenantId, project: { siteId }, OR: [{ threadPosition: null }, { threadPosition: 0 }], ...(channel ? { channel } : {}), ...(postId ? { id: postId } : {}) },
    include: {
      project: { select: { title: true, origin: true } },
      version: { select: { contentImage: { select: { storagePath: true, assetVariants: { select: { kind: true, storagePath: true } } } } } },
      publications: { orderBy: { createdAt: "desc" }, take: 1, select: {
        id: true, status: true, scheduledFor: true, publishedAt: true, externalId: true, externalUrl: true, accountId: true, lastError: true, failureReason: true, metadata: true,
        account: { select: { id: true, displayName: true } },
      } },
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  // The article cover is what a single-image post goes out with when no library image was picked.
  return Promise.all(items.map(async ({ project, publications, version, ...item }) => ({
    ...item,
    projectTitle: project.title,
    fromArticle: project.origin !== "social",
    coverUrl: version.contentImage ? await contentImageSocialUrl(version.contentImage) : null,
    publication: publications[0] ?? null,
    manualPosts: await manualXPosts(item, publications[0]?.status),
  })));
}

/** The exact posts to paste on X by hand, with the article link; null when there is nothing to post. */
async function manualXPosts(social: SocialContent, status?: string): Promise<string[] | null> {
  // Replies of old threads live in their own rows; those only go out through the API.
  if (social.channel !== "x" || social.editorialStatus !== "approved" || social.threadPosition !== null
    || ["queued", "publishing", "published", "unpublished"].includes(status ?? "")) return null;
  const text = xArticleText(social.body, await findPublishedArticleUrl(social.tenantId, social.projectId));
  if (social.contentType === "x_thread") return formatXThread(text).map(({ body }) => body);
  // X blocks a post over the limit: drop the link rather than cut the approved text.
  return [xWeightedLength(text) <= X_POST_LIMIT ? text : social.body];
}

export async function listSocialContent(tenantId: string, input: { projectId?: string; versionId?: string; channel?: SocialChannel }) {
  return prisma.socialContent.findMany({
    where: {
      tenantId,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.versionId ? { versionId: input.versionId } : {}),
      ...(input.channel ? { channel: input.channel } : {}),
    },
    orderBy: [{ channel: "asc" }, { createdAt: "asc" }],
  });
}

// ────────────────────────────────────────────────────────────── Job handler

export type SocialGenerationJobData = {
  jobId: string;
  tenantId: string;
  projectId: string;
  versionId: string;
  threadLength?: number;
  socialContentIds?: string[];
  regenerateIds?: string[];
  /** Editor's note for a regeneration, e.g. "más cercano, sin emojis". */
  instructions?: string;
};

export async function runSocialGenerationJob(data: SocialGenerationJobData, seams: Pick<GenerateSocialOptions, "providerOverride" | "imageProviderOverride"> = {}) {
  const version = await prisma.contentVersion.findFirst({
    where: { id: data.versionId, tenantId: data.tenantId },
    select: { id: true, projectId: true },
  });
  if (!version) {
    throw new Error("version_not_found");
  }

  const regenerating = Boolean(data.regenerateIds?.length);
  const pending = await prisma.socialContent.findMany({
    where: {
      tenantId: data.tenantId,
      versionId: version.id,
      ...(regenerating ? { id: { in: data.regenerateIds } } : { generationStatus: "queued", ...(data.socialContentIds ? { id: { in: data.socialContentIds } } : {}) }),
    },
    orderBy: [{ channel: "asc" }, { createdAt: "asc" }],
    select: { id: true },
  });

  // Cycle: social-generation imports this file.
  const { generateSocialPost } = await import("./social-generation");
  let generated = 0;
  for (const { id } of pending) {
    // One post failing (or locked) never stops the others; generateSocialPost keeps the reason on the post.
    const result = await generateSocialPost(data.tenantId, id, { instructions: data.instructions, reason: regenerating ? "regenerated" : "generated", ...seams }).catch(() => ({ status: "failed" as const }));
    if (result.status !== "failed") generated += 1;
  }

  await writeAudit({
    tenantId: data.tenantId,
    action: "social.generated",
    entityType: "content_project",
    entityId: version.projectId,
    actorType: "automation",
    metadata: { versionId: version.id, generated },
  });

  return { generated };
}

export function brandAccent(brandVoice: unknown): string {
  const value = (brandVoice as { primaryColor?: unknown; accentColor?: unknown } | null) ?? {};
  const color = String(value.accentColor ?? value.primaryColor ?? "");
  return /^#[0-9a-f]{3,8}$/i.test(color) ? color : "#f5b301";
}

export async function findPublishedArticleUrl(tenantId: string, projectId: string): Promise<string | null> {
  const article = await prisma.publication.findFirst({
    where: { tenantId, projectId, channel: "website", status: "published", externalUrl: { not: null } },
    orderBy: { publishedAt: "desc" },
    select: { externalUrl: true },
  });
  return article?.externalUrl ?? null;
}

export async function socialAssetUrlForVersion(
  versionId: string,
  tenantId: string,
): Promise<string | null> {
  const version = await prisma.contentVersion.findFirst({
    where: { id: versionId, tenantId },
    include: { contentImage: { include: { assetVariants: true } } },
  });
  return version?.contentImage ? contentImageSocialUrl(version.contentImage) : null;
}

/** Public URL of a library image for social: its square variant when there is one. */
async function contentImageSocialUrl(image: { storagePath: string | null; assetVariants: Array<{ kind: string; storagePath: string }> }): Promise<string | null> {
  if (!image.storagePath) return null;
  const target = image.assetVariants.find((variant) => variant.kind === "social_square")
    ?? image.assetVariants.find((variant) => variant.kind === "original");
  return buildAssetPublicUrl(target?.storagePath ?? image.storagePath);
}
