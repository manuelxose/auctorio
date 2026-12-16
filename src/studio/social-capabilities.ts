import type { SocialChannel, SocialContentType } from "@prisma/client";
import { FACEBOOK_POST_LIMIT, INSTAGRAM_CAPTION_LIMIT, INSTAGRAM_CAROUSEL_MAX, X_POST_LIMIT, type SocialConnectionCapabilities } from "./social-provider";
import { PLATFORM_OPERATIONS, SOCIAL_CHANNELS, type CapabilitySupport, type PlatformCapabilities, type PlatformOperation } from "./social-types";

/**
 * The one table of what each network and connection really does. It lists only what the code executes today:
 * adapters refuse what is not here, and the connection views, the metrics sync and the policy read it.
 */

type Platform = PlatformCapabilities["platform"];
type ProviderKey = "direct" | "ayrshare" | "legacy" | "none";
type Entry = Omit<PlatformCapabilities, "platform" | "provider">;

const NO_EDIT = "Una publicación ya enviada no se puede editar desde el producto.";
const OWN_SCHEDULE = "La hora la gestiona Auctorio: la red no programa nada por su cuenta.";
const UNVERIFIED = "Las cifras y el formato de hilo de Ayrshare siguen la documentación, no se han comprobado con una cuenta real.";

const OFF = Object.fromEntries(PLATFORM_OPERATIONS.map((operation) => [operation, "unsupported"])) as Record<PlatformOperation, CapabilitySupport>;

function operations(supported: PlatformOperation[], manual: PlatformOperation[] = []): Record<PlatformOperation, CapabilitySupport> {
  const result = { ...OFF };
  for (const operation of supported) result[operation] = "supported";
  for (const operation of manual) result[operation] = "manual";
  return result;
}

const X_METRICS = ["impressions", "likes", "comments", "shares", "saves"];
const IG_METRICS = ["impressions", "reach", "likes", "comments", "shares", "saves"];
const AYRSHARE_METRICS = [...IG_METRICS, "clicks"];

const NOT_CONNECTED: Entry = {
  operations: operations(["connect"]),
  metrics: [],
  limits: { maxCharacters: null, maxImages: null, postsPerDay: null },
  notes: ["No hay ninguna cuenta conectada: no se puede publicar nada."],
};

const x = (supported: PlatformOperation[], metrics: string[], notes: string[]): Entry => ({
  operations: operations(supported),
  metrics,
  limits: { maxCharacters: X_POST_LIMIT, maxImages: 4, postsPerDay: null },
  notes: [...notes, "No hay historias ni carruseles en X.", NO_EDIT],
});

const instagram = (supported: PlatformOperation[], metrics: string[], maxImages: number, notes: string[]): Entry => ({
  operations: operations(supported),
  metrics,
  limits: { maxCharacters: INSTAGRAM_CAPTION_LIMIT, maxImages, postsPerDay: null },
  notes: [...notes, "Instagram no publica texto solo: cada publicación necesita imagen.", NO_EDIT],
});

const facebook = (supported: PlatformOperation[], notes: string[]): Entry => ({
  operations: operations(supported),
  metrics: [],
  limits: { maxCharacters: FACEBOOK_POST_LIMIT, maxImages: null, postsPerDay: null },
  notes: [...notes, "Facebook no devuelve métricas todavía.", "No hay historias en Facebook.", NO_EDIT],
});

const MULTI_PHOTO = "Varias imágenes se publican como una sola publicación con fotos, no como carrusel de la red.";
const LEGACY = "Cuenta heredada: se configura fuera del producto y no devuelve métricas.";

const TABLE: Record<string, Entry> = {
  "x:direct": x(["connect", "text", "image", "thread", "schedule", "delete", "metrics"], X_METRICS, [OWN_SCHEDULE]),
  "x:ayrshare": x(["connect", "text", "image", "thread", "schedule", "delete", "metrics"], AYRSHARE_METRICS, [OWN_SCHEDULE, UNVERIFIED]),
  "x:legacy": x(["text", "image", "thread", "schedule", "delete"], [], [OWN_SCHEDULE, LEGACY]),
  "instagram:direct": instagram(["connect", "image", "carousel", "story", "schedule", "delete", "metrics"], IG_METRICS, INSTAGRAM_CAROUSEL_MAX, [OWN_SCHEDULE]),
  "instagram:ayrshare": instagram(["connect", "image", "schedule", "delete", "metrics"], AYRSHARE_METRICS, 1, [OWN_SCHEDULE, "Ayrshare ignora historias y carruseles.", UNVERIFIED]),
  "instagram:legacy": instagram(["image", "carousel", "story", "schedule", "delete"], [], INSTAGRAM_CAROUSEL_MAX, [OWN_SCHEDULE, LEGACY]),
  "facebook:direct": facebook(["connect", "text", "image", "carousel", "schedule", "delete"], [OWN_SCHEDULE, MULTI_PHOTO]),
  "facebook:ayrshare": facebook(["connect", "text", "image", "schedule", "delete"], [OWN_SCHEDULE, "Ayrshare ignora los carruseles."]),
  "facebook:legacy": facebook(["text", "image", "carousel", "schedule", "delete"], [OWN_SCHEDULE, MULTI_PHOTO, LEGACY]),
};

const MANUAL_ONLY: Entry = {
  operations: operations([], ["text"]),
  metrics: [],
  limits: { maxCharacters: null, maxImages: null, postsPerDay: null },
  notes: ["Auctorio prepara la respuesta en el módulo de interacciones y una persona la publica a mano. No se publica ni se mide nada desde aquí."],
};

function providerKey(provider: string | null): ProviderKey {
  return provider === "direct" || provider === "ayrshare" || provider === "legacy" ? provider : "none";
}

export function getPlatformCapabilities(platform: Platform, provider: string | null): PlatformCapabilities {
  const key = providerKey(provider);
  const entry = platform === "reddit" || platform === "quora" ? MANUAL_ONLY : key === "none" ? NOT_CONNECTED : TABLE[`${platform}:${key}`];
  return structuredClone({ platform, provider: key === "none" ? null : key, ...entry });
}

/** The operation a content type needs. Null when the content type belongs to another network. */
function formatOperation(platform: SocialChannel, contentType: SocialContentType): PlatformOperation | null {
  switch (contentType) {
    case "x_post": return platform === "x" ? "text" : null;
    case "x_thread": return platform === "x" ? "thread" : null;
    case "instagram_caption": return platform === "instagram" ? "image" : null;
    case "instagram_story": return platform === "instagram" ? "story" : null;
    case "instagram_carousel": return platform === "instagram" ? "carousel" : null;
    case "facebook_post": return platform === "facebook" ? "text" : null;
    case "social_post": return platform === "instagram" ? "image" : "text";
  }
}

export function supportsFormat(platform: SocialChannel, provider: string | null, contentType: SocialContentType): boolean {
  const operation = formatOperation(platform, contentType);
  return operation !== null && getPlatformCapabilities(platform, provider).operations[operation] === "supported";
}

/** Without an account there is no provider to ask: the format is only unsupported when no provider could publish it. */
export const supportsFormatWithAnyProvider = (platform: SocialChannel, contentType: SocialContentType): boolean =>
  (["direct", "ayrshare", "legacy"] as const).some((provider) => supportsFormat(platform, provider, contentType));

/** What a publish payload asks the network to do. */
export function publishOperation(input: { mediaType: "text" | "photo" | "carousel" | "story"; mediaUrls?: string[]; imageUrls?: string[]; thread?: unknown[] }): PlatformOperation {
  if (input.mediaType === "story" || input.mediaType === "carousel") return input.mediaType;
  if ((input.thread?.length ?? 0) > 1) return "thread";
  return (input.mediaUrls ?? input.imageUrls ?? []).length > 0 ? "image" : "text";
}

/**
 * Null when the connection can send the payload, else the error to show. The words "validation" and
 * "capability_unsupported" make the publication ladder treat it as permanent: retrying cannot help.
 */
export function unsupportedPublishReason(platform: SocialChannel, provider: string | null, input: Parameters<typeof publishOperation>[0]): string | null {
  const operation = publishOperation(input);
  if (getPlatformCapabilities(platform, provider).operations[operation] === "supported") return null;
  return `capability_unsupported validation: ${platform} (${providerKey(provider)}) no admite ${operation}`;
}

export function connectionCapabilities(platform: SocialChannel, provider: string | null): SocialConnectionCapabilities {
  const { operations: ops } = getPlatformCapabilities(platform, provider);
  const on = (operation: PlatformOperation) => ops[operation] === "supported";
  return {
    canPublish: on("text") || on("image"),
    canPostMedia: on("image"),
    canPostStories: on("story"),
    canPostCarousel: on("carousel"),
    canPostThreads: on("thread"),
  };
}

/** What each network can do for a site, through the account the site would publish with. */
export async function listPlatformCapabilities(tenantId: string, siteId: string): Promise<PlatformCapabilities[]> {
  // Loaded here because the policy module reads this one.
  const { pickSocialAccount } = await import("./social-policy");
  const items = await Promise.all(SOCIAL_CHANNELS.map(async (channel) => getPlatformCapabilities(channel, (await pickSocialAccount(tenantId, siteId, channel))?.provider ?? null)));
  return [...items, getPlatformCapabilities("reddit", null), getPlatformCapabilities("quora", null)];
}
