import { Queue, type JobsOptions } from "bullmq";
import { getRedisConnectionOptions } from "./redis";
import { QUEUE_NAMES } from "./queues";
import { getNumberEnv } from "../../shared/utils/env";

const queues = new Map<string, Queue>();

function getQueue(name: string): Queue {
  const existing = queues.get(name);
  if (existing) {
    return existing;
  }

  const queue = new Queue(name, {
    connection: getRedisConnectionOptions(),
  });
  queues.set(name, queue);
  return queue;
}

function retryOptions(): JobsOptions {
  const attempts = Math.max(1, getNumberEnv("WORKER_MAX_ATTEMPTS", 3));
  const backoffMs = Math.max(250, getNumberEnv("WORKER_BACKOFF_MS", 2_000));
  return {
    attempts,
    backoff: { type: "exponential", delay: backoffMs },
    removeOnComplete: 100,
    removeOnFail: 200,
  };
}

export async function enqueueScrapingJob(jobId: string, data: Record<string, unknown>) {
  const queue = getQueue(QUEUE_NAMES.scraping);
  await queue.add("scraping", data, { jobId, ...retryOptions() });
}

/** Full article text for a source item picked for a rewrite; one job per item. */
export async function enqueueSourceEnrichment(tenantId: string, sourceItemId: string) {
  const queue = getQueue(QUEUE_NAMES.scraping);
  await queue.add("enrich_source_item", { kind: "enrich_source_item", tenantId, sourceItemId }, { jobId: `enrich-${sourceItemId}`, ...retryOptions() });
}

export async function enqueueTextJob(jobId: string, data: Record<string, unknown>) {
  const queue = getQueue(QUEUE_NAMES.text);
  await queue.add("text", data, { jobId, ...retryOptions() });
}

export async function enqueueImageJob(jobId: string, data: Record<string, unknown>) {
  const queue = getQueue(QUEUE_NAMES.image);
  await queue.add("image", data, { jobId, ...retryOptions() });
}

export async function enqueuePublishingJob(jobId: string, data: Record<string, unknown>) {
  const queue = getQueue(QUEUE_NAMES.publishing);
  await queue.add("publishing", data, { jobId, ...retryOptions() });
}

export async function enqueueSocialJob(jobId: string, data: Record<string, unknown>) {
  const queue = getQueue(QUEUE_NAMES.social);
  // A publish job that ran twice could post twice: it runs once, and the publication ladder owns retries.
  await queue.add("social", data, { jobId, ...retryOptions(), ...(data.kind === "publish" ? { attempts: 1 } : {}) });
}

export async function enqueueConnectionJob(jobId: string, data: Record<string, unknown>) {
  const queue = getQueue(QUEUE_NAMES.connection);
  await queue.add("connection", data, { jobId, ...retryOptions() });
}

export async function getPublishingQueue() {
  return getQueue(QUEUE_NAMES.publishing);
}

/** Close every cached producer Queue connection. Tests and short-lived
 *  scripts call this so lingering Redis sockets do not keep the process
 *  alive; long-running workers never need it. */
export async function closeProducerQueues(): Promise<void> {
  const open = [...queues.values()];
  queues.clear();
  await Promise.all(open.map((queue) => queue.close().catch(() => undefined)));
}
