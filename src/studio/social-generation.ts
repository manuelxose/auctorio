import { Prisma, type SocialChannel, type SocialContentType } from "@prisma/client";
import { getPrismaClient } from "../infrastructure/db/prisma";
import { generateStructured, StructuredOutputError, type StructuredGenerationAttempt } from "../infrastructure/ai/structured";
import type { TextProvider } from "../infrastructure/ai/text";
import { arr, bool, obj, optNul, optionalString, str, type SchemaDef } from "../shared/schema";
import { structuredEvent } from "../shared/utils/logger";
import { getImageProvider, type ImageProvider } from "../infrastructure/ai/image";
import { saveImageAsset } from "../infrastructure/storage/local-storage";
import { stripImageMetadata } from "../infrastructure/storage/image-processing";
import { getNumberEnv } from "../shared/utils/env";
import { computeTextCost, evaluateAiSpend, recordAiSpend } from "./cost-budgets";
import { buildAssetPublicUrl } from "./orchestration";
import {
  assertSocialTextEditable, brandAccent, deriveDimensions, findPublishedArticleUrl, parseGeneratedSocial,
  INTENT_HINTS, REGENERATE_PARTS, saveRevision, scheduleApprovedSocial, socialAssetUrlForVersion, STALE_CLAIM_MS, toPlainText, type GeneratedSocialPiece,
} from "./social";
import { checkSocialBudget, recordSocialSpend } from "./social-budget";
import { recordDecision } from "./social-decisions";
import { getChannelPolicy, isEmergencyStopped } from "./social-policy";
import {
  composeSocialPrompt, exampleVariables, getSocialSurface, oneLine, PromptRuleError, renderSocialPrompt, renderSocialTemplate, resolveSocialPrompt, surfaceForFormat,
  validateSocialTemplate, type ResolvedSocialPrompt, type SocialSurface,
} from "./social-prompts";
import { checkSocialPost, FIXABLE_CHECKS, normalizeText, requiresImage, textSimilarity } from "./social-quality";
import { renderSlideImages } from "./social-slides";
import { getSiteSocialSettings } from "./social-settings";
import { resolveSocialStrategy } from "./social-strategy";
import type {
  DecisionReason, EvidenceRef, QualityReport, ResolvedSocialStrategy, SocialDecisionSnapshot, SocialDimensions, SocialPostOverrides, SocialStrategyConfig,
} from "./social-types";
import { formatXThread, xArticleText, xWeightedLength } from "./social-x";

export { saveRevision } from "./social";

const prisma = getPrismaClient();

export type GenerateSocialOptions = {
  /** Editor's note for this run. Fenced and capped at 500 characters. */
  instructions?: string;
  reason: "generated" | "regenerated";
  /** Test seam: the provider every call of this run uses. */
  providerOverride?: TextProvider;
  /** Test seam: the provider of the one image a post may get. */
  imageProviderOverride?: ImageProvider;
};

// ---------------------------------------------------------------- output shapes

const hashtagList = optNul(arr(str({ maxLength: 120 })));
const SCHEMAS: Record<SocialContentType, SchemaDef<unknown>> = {
  x_post: obj({ post: str(), hashtags: hashtagList }),
  x_thread: obj({ posts: arr(obj({ body: str() }), { minItems: 1 }), hashtags: hashtagList }),
  instagram_caption: obj({ caption: str(), hashtags: hashtagList }),
  social_post: obj({ caption: str(), hashtags: hashtagList }),
  instagram_story: obj({ overlay: str() }),
  instagram_carousel: obj({ caption: str(), hashtags: hashtagList, slides: arr(obj({ headline: str(), body: optionalString() }), { minItems: 1 }) }),
  facebook_post: obj({ caption: str(), hashtags: hashtagList, slides: arr(obj({ headline: str(), body: optionalString() }), { minItems: 1 }) }),
};
const reviewSchema = obj({ approved: bool(), issues: arr(str({ maxLength: 400 })) });
const topicsSchema = obj({ topics: arr(obj({ topic: str({ maxLength: 200 }), pillar: optNul(str({ maxLength: 100 })), intent: optNul(str({ maxLength: 100 })), brief: str({ maxLength: 800 }) }), { minItems: 1 }) });
const analysisSchema = obj({ recommendations: arr(str({ maxLength: 400 }), { minItems: 1, maxItems: 8 }) });

/** Tokens a format needs at most; the strategy can only lower them. */
const FORMAT_MAX_TOKENS: Partial<Record<SocialContentType, number>> = { instagram_carousel: 1800, facebook_post: 1800, x_thread: 1800 };
const SOURCE_CAPS: Partial<Record<SocialContentType, number>> = { x_post: 900, instagram_caption: 900, social_post: 900, instagram_story: 300, x_thread: 1600, instagram_carousel: 2400, facebook_post: 2400 };

const languageLabel = (code: string | null | undefined) => (code?.toLowerCase().startsWith("en") ? "English" : "Spanish");

// ---------------------------------------------------------------- calls

type Tally = { calls: number; costUsd: number; estimatedUsd: number; tokensInput: number; tokensOutput: number; provider: string; model: string };
const emptyTally = (): Tally => ({ calls: 0, costUsd: 0, estimatedUsd: 0, tokensInput: 0, tokensOutput: 0, provider: "", model: "" });

class BlockedError extends Error {
  constructor(readonly code: "emergency_stop" | "budget", message: string) {
    super(message);
  }
}

/** The one door to the model: budget first, spend recorded after, whether the answer was valid or not. */
async function ask<T>(ctx: { tenantId: string; siteId: string; strategy: SocialStrategyConfig; tally: Tally; providerOverride?: TextProvider }, call: {
  schemaName: string; schema: SchemaDef<T>; systemPrompt: string; userPrompt: string; maxTokens: number; maxAttempts?: number; temperature?: number;
}): Promise<T> {
  const estimatedUsd = computeTextCost({ promptTokens: Math.ceil((call.systemPrompt.length + call.userPrompt.length) / 4), completionTokens: call.maxTokens }, undefined);
  const budget = await checkSocialBudget(ctx.tenantId, ctx.siteId, ctx.strategy.budget, estimatedUsd);
  if (!budget.allowed) throw new BlockedError("budget", budget.reason ?? "Presupuesto de IA agotado.");
  const record = async (attempts: StructuredGenerationAttempt[]) => {
    const spend = await recordSocialSpend(ctx.tenantId, ctx.siteId, attempts);
    ctx.tally.calls += attempts.length;
    ctx.tally.costUsd += spend.costUsd;
    ctx.tally.tokensInput += spend.tokensInput;
    ctx.tally.tokensOutput += spend.tokensOutput;
    ctx.tally.estimatedUsd += estimatedUsd;
    const last = attempts.at(-1);
    if (last) Object.assign(ctx.tally, { provider: last.provider, model: last.model });
  };
  try {
    const result = await generateStructured({
      schemaName: call.schemaName, schema: call.schema, prompt: call.userPrompt, systemPrompt: call.systemPrompt, use: "social",
      temperature: call.temperature ?? 0.7, maxTokens: call.maxTokens, maxAttempts: call.maxAttempts ?? 2,
      ...(budget.modelOverride ? { model: budget.modelOverride } : {}), ...(ctx.providerOverride ? { providerOverride: ctx.providerOverride } : {}),
    });
    await record(result.attempts);
    return result.data;
  } catch (error) {
    if (error instanceof StructuredOutputError) await record(error.attempts);
    throw error;
  }
}

const maxTokensFor = (strategy: SocialStrategyConfig, contentType: SocialContentType) => {
  const wanted = FORMAT_MAX_TOKENS[contentType] ?? 600;
  return strategy.budget.maxTokensPerPost > 0 ? Math.min(wanted, strategy.budget.maxTokensPerPost) : wanted;
};

// ---------------------------------------------------------------- context of one post

async function loadPost(tenantId: string, id: string) {
  return prisma.socialContent.findFirst({
    where: { id, tenantId },
    include: {
      project: { include: { site: true } },
      version: { include: { contentImage: { select: { storagePath: true } } } },
      publications: { select: { status: true } },
    },
  });
}
type LoadedPost = NonNullable<Awaited<ReturnType<typeof loadPost>>>;

const asDimensions = (value: unknown): SocialDimensions | null => (value && typeof value === "object" && "format" in value ? (value as SocialDimensions) : null);
const asOverrides = (value: unknown): SocialPostOverrides => (value && typeof value === "object" ? (value as SocialPostOverrides) : {});

const labelOf = (items: Array<{ id: string; label: string }>, id: string | null | undefined, fallback: string) => oneLine(items.find((item) => item.id === id)?.label ?? id ?? fallback, 80);

async function brandVoiceText(post: LoadedPost, strategy: SocialStrategyConfig): Promise<string> {
  const intelligence = await prisma.siteIntelligenceProfile.findFirst({ where: { siteId: post.project.siteId }, select: { editorialTone: true } });
  const raw = post.project.site.brandVoice ? JSON.stringify(post.project.site.brandVoice) : "";
  return [
    strategy.voice.personality && `Personality: ${strategy.voice.personality}`,
    strategy.voice.tone && `Tone: ${strategy.voice.tone}`,
    strategy.voice.style && `Style: ${strategy.voice.style}`,
    raw && `Site brand voice: ${raw.length > 800 ? `${raw.slice(0, 800)}…` : raw}`,
    intelligence?.editorialTone && `Detected tone: ${intelligence.editorialTone}`,
  ].filter(Boolean).join("\n");
}

type PostContext = {
  post: LoadedPost;
  strategy: ResolvedSocialStrategy;
  dimensions: SocialDimensions;
  overrides: SocialPostOverrides;
  evidence: EvidenceRef[];
  sourceText: string;
  variables: Record<string, string>;
  prohibited: string[];
  articleUrl: string | null;
  threadLength: number;
  selector: { siteId: string; channel: SocialChannel; campaignId: string | null; format: string; intent: string; audience: string | null };
};

async function buildPostContext(post: LoadedPost, strategy: ResolvedSocialStrategy): Promise<PostContext> {
  const { config } = strategy;
  const { project, version } = post;
  const overrides = asOverrides(post.overrides);
  const stored = asDimensions(post.dimensions);
  const topic = stored?.topic ?? version.title ?? project.title;
  const dimensions = stored
    ? { ...stored, ...Object.fromEntries(Object.entries(overrides).filter(([key, value]) => key in stored && value !== undefined && value !== null)) } as SocialDimensions
    : deriveDimensions(config, { contentType: post.contentType, topic, origin: project.origin === "social" ? "original" : "article", overrides });

  const plain = toPlainText(version.bodyHtml);
  const sourceItem = project.sourceItemId ? await prisma.sourceItem.findFirst({ where: { id: project.sourceItemId, tenantId: post.tenantId }, select: { id: true, title: true, description: true, cleanedText: true, sourceUrl: true } }) : null;
  const campaign = dimensions.campaignId ? await prisma.campaign.findFirst({ where: { id: dimensions.campaignId, tenantId: post.tenantId }, select: { id: true, name: true } }) : null;
  const cap = SOURCE_CAPS[post.contentType] ?? 900;
  const sourceItemText = sourceItem ? [sourceItem.title, sourceItem.description, sourceItem.cleanedText?.slice(0, 1500)].filter(Boolean).join("\n") : "";
  const overrideInstructions = overrides.instructions?.trim() ?? "";
  const articleUrl = config.links.policy === "never" ? null : await findPublishedArticleUrl(post.tenantId, post.projectId);
  const stateThreadLength = Number((post.metadata as { threadLength?: number } | null)?.threadLength);
  const threadLength = Number.isInteger(stateThreadLength) && stateThreadLength > 1 ? stateThreadLength : 3;

  const evidence: EvidenceRef[] = [
    { type: "article", id: project.id, title: (version.title || project.title).slice(0, 200), url: articleUrl },
    ...(sourceItem ? [{ type: "source_item" as const, id: sourceItem.id, title: sourceItem.title.slice(0, 200), url: sourceItem.sourceUrl }] : []),
    ...(campaign ? [{ type: "campaign" as const, id: campaign.id, title: campaign.name }] : []),
  ];
  const prohibited = [
    ...config.prohibited.topics.map((item) => `Topic: ${item}`),
    ...config.prohibited.expressions.map((item) => `Expression: ${item}`),
    ...config.hashtags.banned.map((item) => `Hashtag: #${item.replace(/^#/, "")}`),
    ...config.brandSafety.rules.map((item) => `Rule: ${item}`),
  ];
  const variables = {
    siteName: oneLine(project.site.name, 80),
    language: languageLabel(project.primaryLanguage),
    channel: post.channel,
    format: post.contentType,
    topic,
    sourceMaterial: [`Title: ${version.title || project.title}`, version.excerpt ? `Excerpt: ${version.excerpt}` : "", `Article: ${plain.slice(0, cap)}`].filter(Boolean).join("\n"),
    sourceItems: sourceItemText,
    brandVoice: await brandVoiceText(post, config),
    angle: INTENT_HINTS[dimensions.intent] ?? "",
    intent: labelOf(config.intents, dimensions.intent, "inform"),
    audience: labelOf(config.audiences, dimensions.audience, "general audience"),
    pillar: labelOf(config.pillars, dimensions.pillar, "none"),
    objective: oneLine(dimensions.objective, 80),
    threadLength: String(threadLength),
    adaptationGuidance: "",
    ctaGuidance: "",
  };
  return {
    post, strategy, dimensions, overrides, evidence, variables, prohibited, articleUrl, threadLength,
    sourceText: [topic, project.brief, version.title, version.excerpt, plain, sourceItemText, overrideInstructions].filter(Boolean).join("\n"),
    selector: { siteId: project.siteId, channel: post.channel, campaignId: dimensions.campaignId, format: post.contentType, intent: dimensions.intent, audience: dimensions.audience },
  };
}

/** Guidance fragments are resolved like any prompt and added to the call, so they cost no request of their own. */
async function fragments(tenantId: string, ctx: PostContext, surfaces: SocialSurface[], values: Record<string, string>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const surface of surfaces) {
    const resolved = await resolveSocialPrompt(tenantId, { ...ctx.selector, surface });
    out[surface] = renderSocialTemplate(surface, resolved.userTemplate, values);
  }
  return out;
}

async function postPrompt(tenantId: string, ctx: PostContext, instructions?: string) {
  const { config } = ctx.strategy;
  const surface = surfaceForFormat(ctx.post.contentType);
  const guidance = await fragments(tenantId, ctx, ["social_adaptation", "social_cta"], {
    channel: ctx.post.channel, language: ctx.variables.language,
    ctaPolicy: config.cta.policy, ctaOptions: config.cta.options.join("; "), linkPolicy: config.links.policy,
  });
  const variables = { ...ctx.variables, adaptationGuidance: guidance.social_adaptation, ctaGuidance: guidance.social_cta };
  const resolved = await resolveSocialPrompt(tenantId, { ...ctx.selector, surface, versionId: ctx.overrides.promptVersionId ?? null });
  const rendered = renderSocialPrompt(resolved, variables);
  const prompt = composeSocialPrompt(rendered, {
    contentType: ctx.post.contentType, prohibited: ctx.prohibited, hashtags: config.hashtags,
    instructions: [ctx.overrides.instructions, instructions].filter(Boolean).join("\n"),
  });
  return { resolved, variables, ...prompt };
}

// ---------------------------------------------------------------- one piece of text

type Draft = { piece: GeneratedSocialPiece; data: unknown };

function toPiece(ctx: PostContext, data: unknown): GeneratedSocialPiece {
  const { post } = ctx;
  const pieces = parseGeneratedSocial(post.channel, post.contentType, JSON.stringify(data));
  const piece = pieces[0];
  if (!piece) throw new Error("social_parse_failed");
  if (post.contentType === "x_thread") {
    piece.body = xArticleText(pieces.map(({ body }) => body).join("\n\n"), ctx.articleUrl);
    piece.hashtags = pieces.at(-1)?.hashtags ?? [];
  } else if (post.contentType === "x_post") {
    piece.body = xArticleText(piece.body, ctx.articleUrl);
  }
  return piece;
}

function quality(ctx: PostContext, piece: GeneratedSocialPiece, recentBodies: string[], hasMedia: boolean): QualityReport {
  return checkSocialPost({
    channel: ctx.post.channel, contentType: ctx.post.contentType, body: piece.body, hashtags: piece.hashtags, slides: piece.slides,
    strategy: ctx.strategy.config, sourceText: ctx.sourceText, recentBodies, hasMedia, linkAvailable: Boolean(ctx.articleUrl),
  });
}

async function recentBodies(post: LoadedPost): Promise<string[]> {
  const rows = await prisma.socialContent.findMany({
    where: { tenantId: post.tenantId, channel: post.channel, id: { not: post.id }, generationStatus: "done", body: { not: "" }, project: { siteId: post.project.siteId } },
    orderBy: { createdAt: "desc" }, take: 40, select: { body: true },
  });
  return rows.map((row) => row.body);
}

// ---------------------------------------------------------------- generation

/** Formats that draw their own slides never ask for a separate picture. */
const DRAWS_OWN_SLIDES = new Set<SocialContentType>(["instagram_carousel", "facebook_post"]);

/**
 * One picture for a post that has none, on the path article images use: the image budget before, the spend recorded after.
 * Never throws: a failure comes back as the reason, and the post stays a draft the quality check already explains.
 */
async function generatePostImage(ctx: PostContext, imageStyle: string, provider?: ImageProvider): Promise<{ storagePath: string; url: string | null } | { reason: string }> {
  const { post } = ctx;
  const { tenantId } = post;
  const siteId = post.project.siteId;
  try {
    const budget = await evaluateAiSpend({ tenantId, siteId, contentType: "image_generation", kind: "image_generation" });
    if (!budget.allowed) return { reason: `No se generó la imagen: ${budget.reason ?? "el presupuesto de imágenes no lo permite."}` };
    const resolved = await resolveSocialPrompt(tenantId, { ...ctx.selector, surface: "social_image" });
    const rendered = renderSocialPrompt(resolved, { topic: ctx.dimensions.topic, style: imageStyle });
    const prompt = [rendered.systemPrompt, rendered.userPrompt, "No text, logos or real identifiable people in the image."].filter(Boolean).join("\n");
    const result = await (provider ?? getImageProvider()).generate({ prompt, size: "1024x1024" });
    await recordAiSpend({ tenantId, siteId, contentType: "image_generation", kind: "image_generation", provider: result.provider, model: result.model, costUsd: getNumberEnv("IMAGE_COST_PER_GEN_USD", 0) });
    const clean = await stripImageMetadata(result.bytes);
    const extension = result.contentType === "image/jpeg" ? ".jpg" : result.contentType === "image/webp" ? ".webp" : ".png";
    const saved = await saveImageAsset({ tenantId, contentImageId: crypto.randomUUID(), bytes: clean.bytes, extension });
    return { storagePath: saved.relativePath, url: await buildAssetPublicUrl(saved.relativePath) };
  } catch (error) {
    return { reason: `No se pudo generar la imagen: ${error instanceof Error ? error.message : String(error)}` };
  }
}

const statusOf = (editorialStatus: string) => (editorialStatus === "approved" ? ("approved" as const) : ("draft" as const));

/**
 * Writes the text of one post. One request writes the whole post whatever its format; a failed check gets one repair
 * request; an optional AI review gets one more. Every request is budgeted before and recorded after.
 */
export async function generateSocialPost(tenantId: string, socialContentId: string, opts: GenerateSocialOptions): Promise<{ status: "approved" | "draft" | "failed" }> {
  const post = await loadPost(tenantId, socialContentId);
  if (!post) throw new Error("social_content_not_found");
  assertSocialTextEditable(post);
  const { siteId } = post.project;

  // Claim: only one job moves the row from queued to processing; a crashed claim becomes free again after a while.
  const claim = await prisma.socialContent.updateMany({
    where: { id: post.id, tenantId, OR: [{ generationStatus: "queued" }, { generationStatus: "processing", updatedAt: { lt: new Date(Date.now() - STALE_CLAIM_MS) } }] },
    data: { generationStatus: "processing" },
  });
  if (!claim.count) {
    const current = await prisma.socialContent.findFirst({ where: { id: post.id, tenantId }, select: { generationStatus: true, editorialStatus: true } });
    return { status: current?.generationStatus === "failed" ? "failed" : statusOf(current?.editorialStatus ?? "draft") };
  }

  const tally = emptyTally();
  let strategy: ResolvedSocialStrategy | null = null;
  try {
    if (await isEmergencyStopped(tenantId, siteId)) throw new BlockedError("emergency_stop", "La parada de emergencia está activada: no se genera nada.");
    strategy = await resolveSocialStrategy(tenantId, siteId, { channel: post.channel, campaignId: asDimensions(post.dimensions)?.campaignId ?? null });
    const ctx = await buildPostContext(post, strategy);
    const callCtx = { tenantId, siteId, strategy: strategy.config, tally, providerOverride: opts.providerOverride };
    const prompt = await postPrompt(tenantId, ctx, opts.instructions);
    const schemaName = `social_${post.contentType}`;
    const maxTokens = maxTokensFor(strategy.config, post.contentType);

    // A partial regeneration still asks for the whole post; only the chosen parts replace the previous version.
    const metadata: Record<string, unknown> = { ...((post.metadata ?? {}) as Record<string, unknown>) };
    const asked = Array.isArray(metadata.regenerateParts) ? (metadata.regenerateParts as unknown[]).filter((part) => (REGENERATE_PARTS as readonly unknown[]).includes(part)) : [];
    const only = post.body.trim() && asked.length ? asked : null;
    const oldSlides = Array.isArray(metadata.slides) ? (metadata.slides as Array<{ headline: string; body: string; imageUrl?: string | null; storagePath?: string }>) : null;
    const keepPrevious = (next: GeneratedSocialPiece): GeneratedSocialPiece => {
      if (!only) return next;
      if (!only.includes("text")) next.body = post.body;
      if (!only.includes("hashtags")) next.hashtags = Array.isArray(post.hashtags) ? (post.hashtags as string[]) : [];
      if (!only.includes("slides") && oldSlides) next.slides = oldSlides.slice(0, -1).map(({ headline, body }) => ({ headline, body }));
      return next;
    };

    let data = await ask(callCtx, { schemaName, schema: SCHEMAS[post.contentType], systemPrompt: prompt.systemPrompt, userPrompt: prompt.userPrompt, maxTokens });
    let piece = keepPrevious(toPiece(ctx, data));
    const recent = await recentBodies(post);
    const reasons: DecisionReason[] = [];
    const settings = await getSiteSocialSettings(tenantId, siteId);
    const xImageUrl = post.channel === "x" ? await socialAssetUrlForVersion(post.versionId, tenantId) : null;
    const owned = () => Boolean(post.version.contentImage?.storagePath || metadata.customImageUrl || metadata.customImageStoragePath || xImageUrl);
    // A post that comes from an article keeps its cover; one without an article may get its own picture, once.
    if (!owned() && strategy.config.media.generateImages && !DRAWS_OWN_SLIDES.has(post.contentType) && (requiresImage(post.channel, post.contentType) || strategy.config.media.required)) {
      const image = await generatePostImage(ctx, settings.imageStyle, opts.imageProviderOverride);
      if ("reason" in image) reasons.push({ factor: "image_skipped", detail: image.reason });
      else Object.assign(metadata, { customImageStoragePath: image.storagePath, customImageUrl: image.url, imageGenerated: true });
    }
    const hasMedia = owned();
    let report = quality(ctx, piece, recent, hasMedia);

    // One repair, only for what rewriting can fix.
    const fixable = report.checks.filter((check) => !check.passed && FIXABLE_CHECKS.has(check.id));
    if (!report.passed && fixable.length) {
      try {
        const repair = await repairPrompt(tenantId, ctx, data, fixable.map((check) => check.detail));
        const repairedData = await ask(callCtx, { schemaName: `${schemaName}_repair`, schema: SCHEMAS[post.contentType], ...repair, maxTokens, maxAttempts: 1, temperature: 0.3 });
        data = repairedData;
        piece = keepPrevious(toPiece(ctx, data));
        report = quality(ctx, piece, recent, hasMedia);
        reasons.push({ factor: "repair", detail: `Se corrigió una vez: ${fixable.map((check) => check.id).join(", ")}.` });
      } catch (error) {
        if (error instanceof BlockedError && error.code === "emergency_stop") throw error;
        reasons.push({ factor: "repair_failed", detail: error instanceof Error ? error.message : String(error) });
      }
    }

    if (strategy.config.quality.aiReview && report.passed) {
      try {
        const review = await reviewPrompt(tenantId, ctx, data);
        const result = await ask(callCtx, { schemaName: "social_quality_review", schema: reviewSchema, ...review, maxTokens: 400, maxAttempts: 1, temperature: 0 });
        report = { ...report, reviewedByAi: true, checks: [...report.checks, { id: "ai_review", passed: result.approved, detail: result.approved ? "La revisión con IA no encontró problemas." : `La revisión con IA encontró: ${result.issues.join("; ")}` }] };
        report.passed = report.passed && result.approved;
      } catch (error) {
        report = { ...report, passed: false, checks: [...report.checks, { id: "ai_review", passed: false, detail: `No se pudo hacer la revisión con IA: ${error instanceof Error ? error.message : String(error)}` }] };
      }
    }

    const policy = await getChannelPolicy(tenantId, siteId, post.channel, { contentType: post.contentType });
    const autoApproved = policy.autoApprove && report.passed;
    if (!autoApproved) reasons.push({ factor: "approval", detail: !policy.autoApprove ? "El canal no aprueba por su cuenta: queda como borrador." : "No pasó la calidad: queda como borrador." });

    // Images of a carousel are drawn only for text worth keeping.
    let slides: Array<{ headline: string; body: string; imageUrl?: string | null; storagePath?: string }> | undefined;
    if (piece.slides?.length && only && !only.includes("slides") && oldSlides) {
      slides = oldSlides;
    } else if (piece.slides?.length) {
      const all = [...piece.slides, { headline: post.project.site.name, body: ctx.articleUrl ?? "" }];
      const rendered = await renderSlideImages({
        tenantId, socialContentId: post.id, slides: all,
        style: { fontFamily: settings.fontFamily, highlightStyle: settings.highlightStyle, imageStyle: settings.imageStyle, showBrandMark: settings.showBrandMark, brandName: post.project.site.name, accent: brandAccent(post.project.site.brandVoice) },
        backgroundStoragePath: (metadata.customImageStoragePath as string | undefined) ?? post.version.contentImage?.storagePath ?? null,
      });
      slides = all.map((slide, index) => ({ ...slide, ...rendered[index] }));
    }

    const kept = Object.fromEntries(["imageAssetId", "customImageStoragePath", "customImageUrl", "imageGenerated"].filter((key) => metadata[key] !== undefined).map((key) => [key, metadata[key]]));
    const nextMetadata = {
      ...kept,
      ...(post.contentType === "x_thread" ? { threadLength: ctx.threadLength } : {}),
      provider: tally.provider, model: tally.model, generatedAt: new Date().toISOString(), category: ctx.variables.angle.split(":")[0],
      ...(xImageUrl ? { imageUrl: xImageUrl } : {}),
      ...(slides ? { slides } : {}),
    };
    const snapshot: SocialDecisionSnapshot = {
      strategy: strategy.versions, dimensions: ctx.dimensions, evidence: ctx.evidence, reasons: [...reasons, ...report.checks.filter((check) => !check.passed).map((check) => ({ factor: `quality_${check.id}`, detail: check.detail }))],
      prompt: { surface: prompt.resolved.surface, source: prompt.resolved.source, presetId: prompt.resolved.presetId, versionId: prompt.resolved.versionId, label: prompt.resolved.label, systemPrompt: prompt.systemPrompt, userPrompt: prompt.userPrompt },
      model: { provider: tally.provider, model: tally.model }, automationMode: policy.effectiveMode,
      cost: { estimatedUsd: tally.estimatedUsd, actualUsd: tally.costUsd, tokensInput: tally.tokensInput, tokensOutput: tally.tokensOutput, calls: tally.calls },
      quality: report, overrides: ctx.overrides, revision: post.revision + 1,
    };

    await prisma.$transaction(async (tx) => {
      await saveRevision(tx, post, opts.reason);
      const saved = await tx.socialContent.updateMany({
        where: { id: post.id, tenantId, generationStatus: "processing" },
        data: {
          body: piece.body,
          hashtags: piece.hashtags.length ? (piece.hashtags as Prisma.InputJsonValue) : Prisma.JsonNull,
          mentions: piece.mentions.length ? (piece.mentions as Prisma.InputJsonValue) : Prisma.JsonNull,
          characterCount: post.channel === "x" ? xWeightedLength(piece.body) : piece.body.length,
          generationStatus: "done",
          editorialStatus: autoApproved ? "approved" : "draft",
          approvalSource: autoApproved ? "auto" : null,
          approvedByUserId: null,
          ...(slides ? { mediaAssetIds: slides.map((slide) => slide.storagePath) as Prisma.InputJsonValue } : {}),
          metadata: nextMetadata as Prisma.InputJsonObject,
          promptPresetVersionId: prompt.resolved.versionId,
          dimensions: ctx.dimensions as unknown as Prisma.InputJsonObject,
          revision: post.revision + 1,
        },
      });
      if (!saved.count) throw new Error("social_claim_lost");
      // New text needs a new approval, so whatever was waiting to go out goes back to a draft.
      await tx.publication.updateMany({ where: { tenantId, socialContentId: post.id, status: { in: ["ready", "scheduled", "failed", "canceled"] } }, data: { status: "draft" } });
      await recordDecision({
        tenantId, siteId, channel: post.channel, kind: opts.reason, socialContentId: post.id, snapshot,
        summary: `${opts.reason === "regenerated" ? "Texto regenerado" : "Texto generado"} para ${post.channel}: ${autoApproved ? "aprobado automáticamente" : "queda como borrador"} (calidad ${report.score}/100).`,
      }, tx);
      if (autoApproved) {
        await recordDecision({ tenantId, siteId, channel: post.channel, kind: "approved", socialContentId: post.id, snapshot: { reasons: [{ factor: "autopilot", detail: "El canal está en piloto automático y el texto pasó la calidad." }], quality: report, automationMode: policy.effectiveMode }, summary: "Aprobado automáticamente: el canal está en piloto automático y pasó la calidad." }, tx);
      }
    });

    // Outside the generation: a scheduling error must never turn good text into a failed post.
    if (autoApproved) {
      await scheduleApprovedSocial(tenantId, post.id).catch((error) => structuredEvent("social.schedule_failed", { socialContentId: post.id, error: error instanceof Error ? error.message : String(error) }, "warn"));
    }
    return { status: autoApproved ? "approved" : "draft" };
  } catch (error) {
    await keepAfterFailure(post, error, tally, strategy);
    return { status: "failed" };
  }
}

/** The previous text and its status stay as they were; only a post with no text yet is marked failed. */
async function keepAfterFailure(post: LoadedPost, error: unknown, tally: Tally, strategy: ResolvedSocialStrategy | null) {
  const message = error instanceof Error ? error.message : String(error);
  const blocked = error instanceof BlockedError ? error.code : null;
  const hadText = post.body.trim().length > 0;
  const previous = (post.metadata ?? {}) as Record<string, unknown>;
  const { jobId: _job, regenerateParts: _parts, ...rest } = previous;
  const metadata = hadText ? { ...rest, lastError: { message, at: new Date().toISOString(), ...(blocked ? { blocked } : {}) } } : { ...rest, error: message, ...(blocked ? { blocked } : {}) };
  await prisma.socialContent.updateMany({
    where: { id: post.id, tenantId: post.tenantId, generationStatus: "processing" },
    data: { generationStatus: hadText ? "done" : "failed", metadata: metadata as Prisma.InputJsonObject },
  });
  await recordDecision({
    tenantId: post.tenantId, siteId: post.project.siteId, channel: post.channel, kind: blocked ? "blocked" : "failed", socialContentId: post.id,
    summary: blocked ? `Generación detenida: ${message}` : `La generación falló: ${message}`.slice(0, 300),
    snapshot: {
      strategy: strategy?.versions, reasons: [{ factor: blocked ?? "error", detail: message }],
      ...(tally.calls ? { cost: { estimatedUsd: tally.estimatedUsd, actualUsd: tally.costUsd, tokensInput: tally.tokensInput, tokensOutput: tally.tokensOutput, calls: tally.calls } } : {}),
    },
  }).catch((recordError) => structuredEvent("social.decision_failed", { socialContentId: post.id, error: String(recordError) }, "warn"));
}

async function repairPrompt(tenantId: string, ctx: PostContext, data: unknown, problems: string[]) {
  const resolved = await resolveSocialPrompt(tenantId, { ...ctx.selector, surface: "social_repair" });
  const rendered = renderSocialPrompt(resolved, { post: JSON.stringify(data), problems: problems.map((problem) => `- ${problem}`).join("\n"), sourceMaterial: ctx.variables.sourceMaterial });
  const { systemPrompt, userPrompt } = composeSocialPrompt(rendered, { contentType: ctx.post.contentType, prohibited: ctx.prohibited, hashtags: ctx.strategy.config.hashtags });
  return { systemPrompt, userPrompt };
}

async function reviewPrompt(tenantId: string, ctx: PostContext, data: unknown) {
  const resolved = await resolveSocialPrompt(tenantId, { ...ctx.selector, surface: "social_quality_review" });
  const { config } = ctx.strategy;
  const rules = [`Minimum quality score: ${config.quality.minScore}`, ...ctx.prohibited, config.sources.requireEvidence ? "Every claim needs support in the source material." : ""].filter(Boolean).join("\n");
  const rendered = renderSocialPrompt(resolved, { post: JSON.stringify(data), sourceMaterial: ctx.variables.sourceMaterial, rules });
  return composeSocialPrompt(rendered, {});
}

// ---------------------------------------------------------------- revisions

export async function listRevisions(tenantId: string, socialContentId: string) {
  const post = await prisma.socialContent.findFirst({ where: { id: socialContentId, tenantId }, select: { id: true, revision: true } });
  if (!post) return null;
  const rows = await prisma.socialContentRevision.findMany({ where: { tenantId, socialContentId }, orderBy: { revision: "desc" }, take: 100 });
  return { current: post.revision, items: rows };
}

/** Restoring copies an old text into the post as a new revision; the history is never rewritten. */
export async function restoreRevision(tenantId: string, socialContentId: string, revision: number, actorUserId: string | null) {
  const post = await prisma.socialContent.findFirst({ where: { id: socialContentId, tenantId }, include: { project: { select: { siteId: true } }, publications: { select: { status: true } } } });
  if (!post) return null;
  assertSocialTextEditable(post);
  if (post.generationStatus === "queued" || post.generationStatus === "processing") throw new Error("La publicación se está generando. Espera a que termine.");
  const old = await prisma.socialContentRevision.findFirst({ where: { tenantId, socialContentId, revision } });
  if (!old) throw new PromptRuleError(404, "Esa revisión no existe.");
  const slides = (old.metadata as { slides?: Array<{ storagePath?: string }> } | null)?.slides;
  return prisma.$transaction(async (tx) => {
    await saveRevision(tx, post, "restored", actorUserId);
    await tx.publication.updateMany({ where: { tenantId, socialContentId, status: { in: ["ready", "scheduled", "failed", "canceled"] } }, data: { status: "draft" } });
    const row = await tx.socialContent.update({
      where: { id: post.id },
      data: {
        body: old.body, title: old.title,
        hashtags: (old.hashtags ?? undefined) as Prisma.InputJsonValue | undefined,
        metadata: (old.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
        ...(slides ? { mediaAssetIds: slides.map((slide) => slide.storagePath).filter(Boolean) as string[] } : {}),
        characterCount: post.channel === "x" ? xWeightedLength(old.body) : old.body.length,
        editorialStatus: "draft", approvalSource: null, approvedByUserId: null, revision: { increment: 1 },
      },
    });
    await recordDecision({
      tenantId, siteId: post.project.siteId, channel: post.channel, kind: "edited", socialContentId: post.id, actorUserId,
      summary: `Se restauró el texto de la revisión ${revision}.`, snapshot: { reasons: [{ factor: "restore", detail: `Revisión ${revision} restaurada.` }], revision: row.revision },
    }, tx);
    return row;
  });
}

// ---------------------------------------------------------------- topics, previews, performance

type SiteCallContext = { tenantId: string; siteId: string; strategy: ResolvedSocialStrategy; tally: Tally; providerOverride?: TextProvider };

async function siteCall(tenantId: string, siteId: string, channel: SocialChannel | null, providerOverride?: TextProvider): Promise<SiteCallContext | null> {
  if (await isEmergencyStopped(tenantId, siteId)) return null;
  const strategy = await resolveSocialStrategy(tenantId, siteId, channel ? { channel } : {});
  return { tenantId, siteId, strategy, tally: emptyTally(), providerOverride };
}

const asAskContext = (ctx: SiteCallContext) => ({ tenantId: ctx.tenantId, siteId: ctx.siteId, strategy: ctx.strategy.config, tally: ctx.tally, providerOverride: ctx.providerOverride });

/** One budgeted request for new topics. Returns [] when the emergency stop or the budget says no. */
export async function discoverSocialTopics(
  tenantId: string, siteId: string, channel: SocialChannel, count: number, opts: { providerOverride?: TextProvider } = {},
): Promise<Array<{ topic: string; pillar: string | null; intent: string | null; brief: string }>> {
  const ctx = await siteCall(tenantId, siteId, channel, opts.providerOverride);
  if (!ctx) return [];
  const { config } = ctx.strategy;
  const site = await prisma.site.findFirst({ where: { id: siteId, tenantId }, select: { name: true } });
  if (!site) throw new PromptRuleError(404, "El sitio no existe en este workspace.");
  const recent = await prisma.socialContent.findMany({
    where: { tenantId, channel, generationStatus: "done", body: { not: "" }, project: { siteId } }, orderBy: { createdAt: "desc" }, take: 25, select: { body: true, dimensions: true },
  });
  const recentTopics = recent.map((row) => asDimensions(row.dimensions)?.topic ?? row.body.slice(0, 120));
  const wanted = Math.max(1, Math.min(count, 10));
  const selector = { siteId, channel };
  const guidance = await Promise.all((["social_editorial_planning", "social_content_selection", "social_intent_selection"] as const).map(async (surface) => {
    const resolved = await resolveSocialPrompt(tenantId, { ...selector, surface });
    return renderSocialTemplate(surface, resolved.userTemplate, { channel, count: String(wanted) });
  }));
  const resolved = await resolveSocialPrompt(tenantId, { ...selector, surface: "social_topic_discovery" });
  const rendered = renderSocialPrompt(resolved, {
    siteName: oneLine(site.name, 80), language: languageLabel(config.languages[0]), channel, count: String(wanted),
    pillars: config.pillars.map((pillar) => `${oneLine(pillar.label, 80)} (weight ${pillar.weight}): ${pillar.topics.map((topic) => oneLine(topic, 80)).join("; ")}`).join("\n"),
    recentPosts: recentTopics.join("\n"), brandVoice: [config.voice.personality, config.voice.tone, config.voice.style].filter(Boolean).join(". "),
    planningGuidance: guidance[0], selectionGuidance: guidance[1], intentGuidance: guidance[2],
  });
  const prompt = composeSocialPrompt(rendered, { prohibited: [...config.prohibited.topics, ...config.prohibited.expressions, ...config.brandSafety.rules] });
  let data;
  try {
    data = await ask(asAskContext(ctx), { schemaName: "social_topic_discovery", schema: topicsSchema, ...prompt, maxTokens: 1500 });
  } catch (error) {
    if (error instanceof BlockedError) return [];
    throw error;
  }
  const taken = [...recentTopics];
  const topics: Array<{ topic: string; pillar: string | null; intent: string | null; brief: string }> = [];
  for (const item of data.topics) {
    const text = `${item.topic} ${item.brief}`;
    const prohibited = [...config.prohibited.topics, ...config.prohibited.expressions].some((phrase) => phrase.trim() && normalizeText(text).includes(normalizeText(phrase.trim())));
    const repeated = taken.some((previous) => textSimilarity(previous, item.topic) > config.originality.maxSimilarity);
    if (prohibited || repeated) continue;
    taken.push(item.topic);
    topics.push({ topic: item.topic, pillar: item.pillar ?? null, intent: item.intent ?? null, brief: item.brief });
  }
  return topics.slice(0, wanted);
}

/** One budgeted request that turns metrics into short recommendations. `data` is what the analytics module aggregated. */
export async function analyzeSocialPerformance(
  tenantId: string, siteId: string, data: unknown, opts: { providerOverride?: TextProvider } = {},
): Promise<{ recommendations: string[]; blockedReason: string | null }> {
  const ctx = await siteCall(tenantId, siteId, null, opts.providerOverride);
  if (!ctx) return { recommendations: [], blockedReason: "La parada de emergencia está activada." };
  const site = await prisma.site.findFirst({ where: { id: siteId, tenantId }, select: { name: true } });
  if (!site) throw new PromptRuleError(404, "El sitio no existe en este workspace.");
  const { config } = ctx.strategy;
  const [scheduling, optimization] = await Promise.all((["social_scheduling", "social_strategy_optimization"] as const).map(async (surface) => {
    const resolved = await resolveSocialPrompt(tenantId, { siteId, surface });
    return renderSocialTemplate(surface, resolved.userTemplate, { timezone: config.cadence.timezone, dimensions: "intents, pillars, formats" });
  }));
  const resolved = await resolveSocialPrompt(tenantId, { siteId, surface: "social_performance_analysis" });
  const rendered = renderSocialPrompt(resolved, {
    siteName: oneLine(site.name, 80), language: languageLabel(config.languages[0]), data: JSON.stringify(data ?? {}), schedulingGuidance: scheduling, optimizationGuidance: optimization,
  });
  try {
    const result = await ask(asAskContext(ctx), { schemaName: "social_performance_analysis", schema: analysisSchema, ...composeSocialPrompt(rendered, {}), maxTokens: 700, temperature: 0.3 });
    return { recommendations: result.recommendations, blockedReason: null };
  } catch (error) {
    if (error instanceof BlockedError) return { recommendations: [], blockedReason: error.message };
    throw error;
  }
}

export type SocialPromptPreview = { systemPrompt: string; userPrompt: string; problems: string[]; output?: unknown };

const RUNNABLE: Partial<Record<SocialSurface, SocialContentType>> = { social_post: "x_post", social_thread: "x_thread", social_carousel: "instagram_carousel" };
/** Calls that are not a post: they run on the example values (or the site's own) through the same budgeted door. */
const RUNNABLE_CALLS: Partial<Record<SocialSurface, { schema: SchemaDef<unknown>; maxTokens: number }>> = {
  social_topic_discovery: { schema: topicsSchema, maxTokens: 1500 },
  social_performance_analysis: { schema: analysisSchema, maxTokens: 700 },
};

/** Renders a template against a real post (or example values) and, with `run`, makes one budgeted request. Saves nothing. */
export async function previewSocialPrompt(
  tenantId: string,
  input: { siteId: string; surface: SocialSurface; systemTemplate?: string | null; userTemplate: string; postId?: string | null; run?: boolean },
  opts: { providerOverride?: TextProvider } = {},
): Promise<SocialPromptPreview> {
  const site = await prisma.site.findFirst({ where: { id: input.siteId, tenantId }, select: { id: true } });
  if (!site) throw new PromptRuleError(404, "El sitio no existe en este workspace.");
  const problems = validateSocialTemplate(input.surface, input);
  let values = exampleVariables(input.surface);
  let parts: Parameters<typeof composeSocialPrompt>[1] = {};
  let ctx: PostContext | null = null;
  if (input.postId) {
    const post = await loadPost(tenantId, input.postId);
    if (!post || post.project.siteId !== input.siteId) throw new PromptRuleError(404, "La publicación no existe en este sitio.");
    const strategy = await resolveSocialStrategy(tenantId, input.siteId, { channel: post.channel });
    ctx = await buildPostContext(post, strategy);
    const guidance = await fragments(tenantId, ctx, ["social_adaptation", "social_cta"], { channel: post.channel, language: ctx.variables.language, ctaPolicy: strategy.config.cta.policy, ctaOptions: strategy.config.cta.options.join("; "), linkPolicy: strategy.config.links.policy });
    values = { ...values, ...ctx.variables, adaptationGuidance: guidance.social_adaptation, ctaGuidance: guidance.social_cta };
    parts = { contentType: post.contentType, prohibited: ctx.prohibited };
  } else if (RUNNABLE[input.surface]) {
    parts = { contentType: RUNNABLE[input.surface] };
  }
  const prompt = composeSocialPrompt(renderSocialPrompt({ surface: input.surface, systemTemplate: input.systemTemplate ?? "", userTemplate: input.userTemplate }, values), parts);
  if (!input.run) return { ...prompt, problems };
  if (problems.length) return { ...prompt, problems };
  const contentType = parts.contentType;
  const call = contentType ? { schemaName: `social_${contentType}_preview`, schema: SCHEMAS[contentType], maxTokens: -1 } : RUNNABLE_CALLS[input.surface] && { schemaName: `${input.surface}_preview`, ...RUNNABLE_CALLS[input.surface]! };
  if (!call) {
    const { kind, parent } = getSocialSurface(input.surface);
    return { ...prompt, problems: [...problems, kind === "fragment" && parent ? `Esta pieza no hace una llamada propia: se ejecuta dentro de «${getSocialSurface(parent).label}». Pruébala desde esa pieza.` : "Esta pieza no se puede probar con una llamada a la IA."] };
  }
  const strategy = ctx?.strategy ?? (await resolveSocialStrategy(tenantId, input.siteId, {}));
  if (await isEmergencyStopped(tenantId, input.siteId)) return { ...prompt, problems: [...problems, "La parada de emergencia está activada."] };
  try {
    const output = await ask({ tenantId, siteId: input.siteId, strategy: strategy.config, tally: emptyTally(), providerOverride: opts.providerOverride }, {
      schemaName: call.schemaName, schema: call.schema, ...prompt, maxTokens: contentType ? maxTokensFor(strategy.config, contentType) : call.maxTokens, maxAttempts: 1,
    });
    return { ...prompt, problems, output };
  } catch (error) {
    if (error instanceof BlockedError) return { ...prompt, problems: [...problems, error.message] };
    throw error;
  }
}
