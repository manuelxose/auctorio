// A worker the test kills for real (SIGKILL) right after its request left: see seo-production.test.ts (not a test file itself).
import { acquireSeo, seoRoute, type SeoRoute } from "../src/studio/seo-manager";

async function main() {
  const [tenantId, siteId, keyword] = process.argv.slice(2);
  const hang = (async () => {
    process.stdout.write("SENT\n"); // the reservation was dispatched before this line
    await new Promise(() => undefined);
  }) as unknown as typeof fetch;
  const route = (await seoRoute("keyword_metrics", "es-ES")) as SeoRoute;
  await acquireSeo(route, "keyword_metrics", { keywords: [keyword] }, { tenantId, siteId, kind: "keyword_metrics", fetchImpl: hang });
}

if (require.main === module) main().catch((error) => { process.stderr.write(String(error)); process.exitCode = 1; });
