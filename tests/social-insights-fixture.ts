import type { Prisma, SocialChannel } from "@prisma/client";
import { getPrismaClient } from "../src/infrastructure/db/prisma";
import { sha256 } from "../src/shared/utils/hash";

const prisma = getPrismaClient();

export type Fixture = { tenantId: string; siteId: string; projectId: string; versionId: string };
export type Figures = Partial<Record<"impressions" | "reach" | "likes" | "comments" | "shares" | "saves" | "clicks", number | null>>;

/** A tenant with one site, project and version, removed afterwards with everything it owns. */
export async function withSite(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  const seed = `insights-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  const tenant = await prisma.tenant.create({ data: { name: seed, apiKeyHash: sha256(seed), status: "active" } });
  try {
    const site = await prisma.site.create({ data: { tenantId: tenant.id, key: seed, name: seed, type: "guiatv", baseUrl: "https://insights.example" } });
    const project = await prisma.contentProject.create({ data: { tenantId: tenant.id, siteId: site.id, title: "T", brief: "B" } });
    const version = await prisma.contentVersion.create({ data: { tenantId: tenant.id, projectId: project.id, versionNumber: 1, title: "T", bodyHtml: "<p>x</p>" } as never });
    await run({ tenantId: tenant.id, siteId: site.id, projectId: project.id, versionId: version.id });
  } finally {
    const where = { tenantId: tenant.id };
    await prisma.socialOptimization.deleteMany({ where });
    await prisma.publication.deleteMany({ where });
    await prisma.socialContent.deleteMany({ where });
    await prisma.socialStrategy.deleteMany({ where });
    await prisma.publishingAccount.deleteMany({ where });
    await prisma.contentVersion.deleteMany({ where });
    await prisma.contentProject.deleteMany({ where });
    await prisma.site.deleteMany({ where });
    await prisma.tenant.deleteMany({ where: { id: tenant.id } });
  }
}

export async function addAccount(fixture: Fixture, platform: SocialChannel, provider = "direct", extra: Partial<Prisma.PublishingAccountUncheckedCreateInput> = {}) {
  return prisma.publishingAccount.create({
    data: { tenantId: fixture.tenantId, siteId: fixture.siteId, platform, provider, displayName: `${platform}-${provider}`, providerProfileId: `${platform}-${Math.random()}`, status: "active", connectionStatus: "connected", enabled: true, ...extra },
  });
}

/** A published post. `reads` are metric rows, oldest first: figures, or a string for a failed read. */
export async function addPost(
  fixture: Fixture,
  opts: { channel?: SocialChannel; dimensions?: Record<string, unknown>; publishedAt?: Date; externalId?: string; accountId?: string; reads?: Array<Figures | string> },
) {
  const channel = opts.channel ?? "x";
  const publishedAt = opts.publishedAt ?? new Date();
  const social = await prisma.socialContent.create({
    data: {
      tenantId: fixture.tenantId, projectId: fixture.projectId, versionId: fixture.versionId, channel,
      contentType: channel === "x" ? "x_post" : channel === "instagram" ? "instagram_caption" : "facebook_post",
      body: "texto", generationStatus: "done", editorialStatus: "approved",
      dimensions: (opts.dimensions ?? null) as Prisma.InputJsonValue,
    },
  });
  const publication = await prisma.publication.create({
    data: {
      tenantId: fixture.tenantId, projectId: fixture.projectId, versionId: fixture.versionId, channel, status: "published",
      socialContentId: social.id, siteId: fixture.siteId, accountId: opts.accountId, publishedAt,
      externalId: opts.externalId ?? `real-${social.id}`,
    },
  });
  for (const [index, read] of (opts.reads ?? []).entries()) {
    await prisma.socialPostMetric.create({
      data: { tenantId: fixture.tenantId, publicationId: publication.id, fetchedAt: new Date(publishedAt.getTime() + (index + 1) * 60_000), ...(typeof read === "string" ? { error: read } : read) },
    });
  }
  return { publicationId: publication.id, socialContentId: social.id };
}
