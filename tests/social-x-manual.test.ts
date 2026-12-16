import test from "node:test";
import assert from "node:assert/strict";
import { getPrismaClient } from "../src/infrastructure/db/prisma";
import { sha256 } from "../src/shared/utils/hash";
import { listSiteSocialContent, markSocialPublished, scheduleApprovedSocial } from "../src/studio/social";

const prisma = getPrismaClient();
test.after(() => prisma.$disconnect());

test("X without an account is posted by hand: final text with link, then closed once", async () => {
  const seed = `xmanual-${Date.now()}`;
  const { id: tenantId } = await prisma.tenant.create({ data: { name: seed, apiKeyHash: sha256(seed), status: "active" } });
  try {
    const site = await prisma.site.create({ data: { tenantId, key: seed, name: "Sitio", type: "generic_rest", locale: "es-ES" } });
    const project = await prisma.contentProject.create({ data: { tenantId, siteId: site.id, title: "Artículo", brief: "Artículo" } });
    const version = await prisma.contentVersion.create({ data: { tenantId, projectId: project.id, versionNumber: 1, title: "Artículo" } });
    const base = { tenantId, projectId: project.id, versionId: version.id };
    const url = "https://example.com/articulo";
    await prisma.publication.create({ data: { ...base, siteId: site.id, channel: "website", status: "published", publishedAt: new Date(), externalUrl: url } });
    const approved = { ...base, generationStatus: "done" as const, editorialStatus: "approved" as const };
    const post = await prisma.socialContent.create({ data: { ...approved, channel: "x", contentType: "x_post", body: "Hola" } });
    const thread = await prisma.socialContent.create({ data: { ...approved, channel: "x", contentType: "x_thread", body: "Uno\n\nDos" } });
    const instagram = await prisma.socialContent.create({ data: { ...approved, channel: "instagram", contentType: "instagram_caption", body: "Foto" } });

    assert.equal((await scheduleApprovedSocial(tenantId, post.id))?.status, "ready");
    assert.equal(await scheduleApprovedSocial(tenantId, instagram.id), null);

    const texts = async (id: string) => (await listSiteSocialContent(tenantId, site.id)).find((item) => item.id === id);
    assert.deepEqual((await texts(post.id))?.manualPosts, [`Hola\n${url}`]);
    assert.deepEqual((await texts(thread.id))?.manualPosts, ["1/2 Uno", `2/2 Dos ${url}`]);
    assert.equal((await texts(instagram.id))?.manualPosts, null);
    const long = "a ".repeat(135).trim();
    await prisma.socialContent.update({ where: { id: post.id }, data: { body: long } });
    assert.deepEqual((await texts(post.id))?.manualPosts, [long], "the link is dropped when it does not fit");

    assert.equal((await texts(post.id))?.fromArticle, true);
    const own = await prisma.contentProject.create({ data: { tenantId, siteId: site.id, title: "Propio", brief: "Propio", origin: "social" } });
    const ownVersion = await prisma.contentVersion.create({ data: { tenantId, projectId: own.id, versionNumber: 1, title: "Propio" } });
    const ownPost = await prisma.socialContent.create({ data: { tenantId, projectId: own.id, versionId: ownVersion.id, generationStatus: "done", editorialStatus: "approved", channel: "x", contentType: "x_post", body: "Sin artículo" } });
    assert.equal((await texts(ownPost.id))?.fromArticle, false);

    assert.equal(await markSocialPublished(tenantId, post.id), true);
    assert.equal(await markSocialPublished(tenantId, post.id), false);
    const done = await texts(post.id);
    assert.equal(done?.publication?.status, "published");
    assert.equal(done?.manualPosts, null);
  } finally {
    await prisma.contentVersion.deleteMany({ where: { tenantId } });
    await prisma.contentProject.deleteMany({ where: { tenantId } });
    await prisma.site.deleteMany({ where: { tenantId } });
    await prisma.tenant.delete({ where: { id: tenantId } });
  }
});
