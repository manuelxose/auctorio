// Deployment smoke test of external SEO (SEO-V2-07). Reads stored state only: no provider is called and nothing is written.
// Exit code 1 = do not open the next rollout stage.

import { getPrismaClient } from "../src/infrastructure/db/prisma";
import { readSeoControl } from "../src/studio/seo-control";
import { DEFAULT_SEO_BUDGETS } from "../src/studio/seo-governor";
import { seoHealth } from "../src/studio/seo-health";

async function main(): Promise<void> {
  const prisma = getPrismaClient();
  const failures: string[] = [];
  const [{ pending }] = await prisma.$queryRaw<Array<{ pending: number }>>`SELECT COUNT(*)::int AS pending FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL`;
  if (pending) failures.push(`${pending} unfinished migrations`);
  for (const name of ["STUDIO_PROXY_SHARED_SECRET", "SOCIAL_TOKEN_ENCRYPTION_KEY", "PLATFORM_ADMIN_EMAILS"]) if (!process.env[name]) failures.push(`${name} is not set`);
  const control = await readSeoControl(); // also proves the rollout column exists
  if (!DEFAULT_SEO_BUDGETS.some((budget) => budget.scope === "global")) failures.push("no global budget");
  const health = await seoHealth();
  for (const check of health.checks) if (check.level === "critical") failures.push(`${check.code} ${check.subject ?? ""} ${check.value ?? ""}`.trim());
  console.log(JSON.stringify({ ok: !failures.length, stage: control.rollout?.stage ?? null, mode: control.mode, emergencyStop: control.emergencyStop, health: health.status, checks: health.checks, failures }, null, 2));
  await prisma.$disconnect();
  process.exit(failures.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
