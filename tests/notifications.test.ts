import test from "node:test";
import assert from "node:assert/strict";
import { getPrismaClient, siteRequestContextHook } from "../src/infrastructure/db/prisma";
import { closeEventPublisher } from "../src/studio/events";
import { sha256 } from "../src/shared/utils/hash";
import {
  archiveNotification,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  notify,
  setNotificationPreference,
} from "../src/studio/notifications";

const prisma = getPrismaClient();

async function createTenant(): Promise<string> {
  const seed = `notif-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const tenant = await prisma.tenant.create({
    data: { name: seed, apiKeyHash: sha256(`${seed}-key`), status: "active" },
  });
  return tenant.id;
}

test.after(async () => {
  await closeEventPublisher();
  await prisma.$disconnect();
});

test("notifications dedupe per tenant + dedupe key and update in place", async () => {
  const tenantId = await createTenant();
  const first = await notify({
    tenantId,
    category: "publication",
    severity: "warning",
    title: "Publication pending",
    message: "A publication requires review.",
    dedupeKey: "publication.review.1",
  });
  const second = await notify({
    tenantId,
    category: "publication",
    severity: "warning",
    title: "Publication pending",
    message: "A publication requires review.",
    dedupeKey: "publication.review.1",
  });
  assert.equal(first?.id, second?.id);

  const total = await prisma.notification.count({ where: { tenantId, dedupeKey: "publication.review.1" } });
  assert.equal(total, 1);
});

test("an archived alert stays archived while the failure is ongoing and returns when it recurs", async () => {
  const tenantId = await createTenant();
  const hour = 3_600_000;
  const raise = () => notify({ tenantId, category: "operations", title: "Stuck", message: "m", dedupeKey: "stuck.1", dedupeWindowMs: hour });
  const ago = (ms: number) => new Date(Date.now() - ms);
  const { id } = (await raise())!;
  const row = () => prisma.notification.findUniqueOrThrow({ where: { id } });

  await archiveNotification(tenantId, id, true);
  await prisma.notification.update({ where: { id }, data: { lastSeenAt: ago(hour / 2) } });
  assert.equal(await raise(), null, "suppressed inside the window");
  assert.ok(Date.now() - (await row()).lastSeenAt.getTime() < hour / 4, "a suppressed repeat still counts as seen");

  await prisma.notification.update({ where: { id }, data: { createdAt: ago(48 * hour), lastSeenAt: ago(2 * 60_000) } });
  await raise();
  assert.ok((await row()).archivedAt, "ongoing failure stays archived");

  await prisma.notification.update({ where: { id }, data: { lastSeenAt: ago(2 * hour) } });
  await raise();
  assert.equal((await row()).archivedAt, null, "a new failure after a quiet gap is visible again");
});

test("notification bodies never contain secrets or raw provider responses", async () => {
  const tenantId = await createTenant();
  await notify({
    tenantId,
    category: "connection",
    severity: "error",
    title: "Connection failed",
    message: "bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmnhSucgM6sYnWtGq6E9Kq0iHjN8R4 and api_key=abc123def456",
  });
  const rows = await prisma.notification.findMany({ where: { tenantId } });
  assert.ok(rows.length === 1);
  assert.ok(!rows[0].message.includes("eyJhbGciOiJIUzI1Ni"), "JWT redacted");
  assert.ok(!rows[0].message.includes("abc123def456"), "api key redacted");
});

test("read/archive lifecycle and unread counts are tenant-scoped", async () => {
  const tenantA = await createTenant();
  const tenantB = await createTenant();
  const a1 = await notify({ tenantId: tenantA, category: "system", severity: "info", title: "A one", message: "message" });
  await notify({ tenantId: tenantB, category: "system", severity: "info", title: "B one", message: "message" });

  const listA = await listNotifications(tenantA, {});
  assert.equal(listA.unread, 1);
  assert.ok(listA.items.every((item) => item.tenantId === tenantA));

  if (a1) {
    const read = await markNotificationRead(tenantA, a1.id, true);
    assert.ok(read.readAt);
    const unreadList = await listNotifications(tenantA, { unreadOnly: true });
    assert.equal(unreadList.unread, 0);

    await markNotificationRead(tenantA, a1.id, false);
    const archived = await archiveNotification(tenantA, a1.id, true);
    assert.ok(archived.archivedAt);
    const active = await listNotifications(tenantA, {});
    assert.equal(active.total, 0, "archived notifications leave the active inbox");
  }
});

test("mark all read is scoped and optional by category", async () => {
  const tenantId = await createTenant();
  await notify({ tenantId, category: "publication", severity: "info", title: "P1", message: "m" });
  await notify({ tenantId, category: "system", severity: "info", title: "S1", message: "m" });
  const result = await markAllNotificationsRead(tenantId, "publication");
  assert.equal(result.updated, 1);
  const list = await listNotifications(tenantId, {});
  assert.equal(list.unread, 1, "only the publication category was marked read");
});

test("workspace-wide notifications stay visible while a site is active", async () => {
  const tenantId = await createTenant();
  await notify({ tenantId, category: "operations", severity: "warning", title: "Tenant-wide", message: "m" });
  const list = await new Promise<Awaited<ReturnType<typeof listNotifications>>>((resolve, reject) => {
    siteRequestContextHook({ headers: { "x-studio-site-id": crypto.randomUUID() } }, null, () => {
      listNotifications(tenantId, {}).then(resolve, reject);
    });
  });
  assert.equal(list.total, 1);
  assert.equal(list.unread, 1);
});

test("categories a user switched off leave their inbox and unread count", async () => {
  const tenantId = await createTenant();
  const userId = crypto.randomUUID();
  await notify({ tenantId, category: "operations", severity: "info", title: "O1", message: "m" });
  await notify({ tenantId, category: "system", severity: "info", title: "S1", message: "m" });
  await setNotificationPreference(tenantId, userId, "operations", false);
  const mine = await listNotifications(tenantId, { userId });
  assert.deepEqual(mine.items.map((item) => item.category), ["system"]);
  assert.equal(mine.unread, 1);
  assert.equal((await listNotifications(tenantId, { userId, category: "operations" })).total, 0);
  assert.equal((await listNotifications(tenantId, {})).total, 2, "other users still see everything");
});

test("notification preferences upsert per user and category", async () => {
  const tenantId = await createTenant();
  const userId = crypto.randomUUID();
  await setNotificationPreference(tenantId, userId, "publication", false);
  await setNotificationPreference(tenantId, userId, "publication", true);
  const rows = await prisma.notificationPreference.findMany({ where: { tenantId, userId } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].enabled, true);
});
