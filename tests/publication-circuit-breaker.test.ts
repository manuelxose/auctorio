// Phase 6 — retry classification, bounded backoff and the publish circuit breaker.
import test from "node:test";
import assert from "node:assert/strict";
import { getPrismaClient } from "../src/infrastructure/db/prisma";
import { sha256 } from "../src/shared/utils/hash";
import {
  canTransition,
  classifyPublicationError,
  maxPublicationRetries,
  nextRetryDelay,
  transitionPublication,
} from "../src/studio/publication";
import {
  CIRCUIT_BREAKER_THRESHOLD,
  isProviderOutOfBalance,
  isWebsitePublishCircuitOpen,
  pauseIfProviderOutOfBalance,
  recordWebsitePublishFailure,
  resetWebsitePublishCircuit,
  resumeAutomation,
} from "../src/studio/automation";

const prisma = getPrismaClient();

test.after(async () => {
  await prisma.$disconnect();
});

test("retry classification separates transient from permanent failures", () => {
  const transient = [
    "ECONNRESET",
    "connect ETIMEDOUT",
    "fetch failed",
    "Too Many Requests",
    "429 rate limit exceeded",
    "HTTP 503 Service Unavailable",
    "timeout of 10000ms exceeded",
    "socket hang up",
    "Network error",
  ];
  for (const message of transient) {
    assert.equal(classifyPublicationError(message), "transient", message);
  }

  const permanent = [
    "401 Unauthorized",
    "403 Forbidden",
    "invalid api key",
    "credentials rejected",
    "validation failed",
    "slug already exists",
  ];
  for (const message of permanent) {
    assert.equal(classifyPublicationError(message), "permanent", message);
  }
});

test("backoff ladder is bounded: 1, 5, 15, 60 minutes", () => {
  assert.equal(nextRetryDelay(0), 60_000);
  assert.equal(nextRetryDelay(1), 300_000);
  assert.equal(nextRetryDelay(2), 900_000);
  assert.equal(nextRetryDelay(3), 3_600_000);
  assert.equal(nextRetryDelay(9), 3_600_000);
  assert.ok(maxPublicationRetries() >= 3);
});

test("publication state transitions", () => {
  assert.equal(canTransition("scheduled", "queued"), true);
  assert.equal(canTransition("queued", "publishing"), true);
  assert.equal(canTransition("publishing", "published"), true);
  assert.equal(transitionPublication("publishing", "published"), "published");
});

test("circuit breaker opens after consecutive failures and resets on success", async () => {
  const seed = `cb-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const tenant = await prisma.tenant.create({
    data: { name: seed, apiKeyHash: sha256(`${seed}-key`), status: "active" },
  });
  try {
    const policy = await prisma.automationPolicy.create({
      data: { tenantId: tenant.id, enabled: true, mode: "autopilot" },
    });

    assert.equal(await isWebsitePublishCircuitOpen(tenant.id, null), false);

    for (let index = 0; index < CIRCUIT_BREAKER_THRESHOLD - 1; index += 1) {
      await recordWebsitePublishFailure(tenant.id, null);
    }
    assert.equal(await isWebsitePublishCircuitOpen(tenant.id, null), false);

    await recordWebsitePublishFailure(tenant.id, null);
    assert.equal(await isWebsitePublishCircuitOpen(tenant.id, null), true);

    const afterOpen = await prisma.automationPolicy.findUnique({ where: { id: policy.id } });
    assert.equal(afterOpen?.circuitOpen, true);
    assert.equal(afterOpen?.state, "degraded");
    assert.equal(afterOpen?.consecutivePublishFailures, CIRCUIT_BREAKER_THRESHOLD);

    await resetWebsitePublishCircuit(tenant.id, null);
    assert.equal(await isWebsitePublishCircuitOpen(tenant.id, null), false);
    const afterReset = await prisma.automationPolicy.findUnique({ where: { id: policy.id } });
    assert.equal(afterReset?.consecutivePublishFailures, 0);
    assert.equal(afterReset?.circuitOpen, false);
  } finally {
    await prisma.tenant.delete({ where: { id: tenant.id } });
  }
});

test("an empty provider account is told apart from other failures", () => {
  for (const message of [
    'http_error status=402 body={"error":{"message":"Insufficient Balance"}}',
    'http_error status=402 body={"code":30001,"message":"Sorry, your account balance is insufficient","data":null}',
    'http_error status=429 body={\n  "error": { "code": "insufficient_quota" }\n}',
    '400 {"type":"error","error":{"message":"Your credit balance is too low to access the Anthropic API."}}',
  ]) assert.equal(isProviderOutOfBalance(message), true, message);
  for (const message of ["http_error status=429 body=rate limit", "http_error status=500 body=id 402", "anyapi_http_402: insufficient balance", "budget_exceeded: daily", "fetch failed"]) {
    assert.equal(isProviderOutOfBalance(message), false, message);
  }
});

test("an empty provider account pauses only that workspace's running automations and alerts once", async () => {
  const create = (name: string) => prisma.tenant.create({ data: { name, apiKeyHash: sha256(`${name}-key`), status: "active" } });
  const seed = `bal-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const [tenant, other] = [await create(seed), await create(`${seed}-other`)];
  try {
    const policy = await prisma.automationPolicy.create({ data: { tenantId: tenant.id, enabled: true, mode: "assisted", autoGenerate: true } });
    const untouched = await prisma.automationPolicy.create({ data: { tenantId: other.id, enabled: true, mode: "assisted" } });
    const read = (id: string) => prisma.automationPolicy.findUniqueOrThrow({ where: { id } });
    const alerts = () => prisma.notification.findMany({ where: { tenantId: tenant.id } });

    await pauseIfProviderOutOfBalance(tenant.id, "image", "http_error status=500 body=oops");
    assert.equal((await read(policy.id)).state, "active");
    assert.equal((await alerts()).length, 0);

    await pauseIfProviderOutOfBalance(tenant.id, "image", "http_error status=402 body={}");
    await pauseIfProviderOutOfBalance(tenant.id, "image", "http_error status=402 body={}");
    const paused = await read(policy.id);
    assert.equal(paused.state, "paused");
    assert.equal(paused.pausedReason, "El proveedor de imágenes no tiene saldo");
    assert.equal(paused.mode, "assisted");
    assert.equal(paused.autoGenerate, true);
    assert.equal((await read(untouched.id)).state, "active");
    const [alert, ...rest] = await alerts();
    assert.equal(rest.length, 0);
    assert.match(alert.message, /se ha pausado/, "the repeat does not overwrite the pause alert");

    // Resumed without topping up: it pauses again and the alert is unread again.
    await prisma.notification.update({ where: { id: alert.id }, data: { readAt: new Date() } });
    await resumeAutomation(tenant.id, null);
    assert.equal((await read(policy.id)).state, "active");
    await pauseIfProviderOutOfBalance(tenant.id, "image", "http_error status=402 body={}");
    assert.equal((await read(policy.id)).state, "paused");
    assert.equal((await alerts())[0].readAt, null);
  } finally {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenant.id, other.id] } } });
  }
});

test("a failed publication can be rescheduled directly (one record, no duplicate)", () => {
  assert.equal(canTransition("failed", "scheduled"), true);
  assert.equal(canTransition("queued", "scheduled"), false);
  assert.equal(canTransition("publishing", "scheduled"), false);
});
