import { readFileSync } from "node:fs";

// Backend tests create tenants and sites. They must never run against production (2026-09: 705 test tenants ended up in prod
// because `npm test` on the server picked up its .env). Allowed databases: auctorio_*, *test*, or the local dev DB `content_ai`.
const ALLOWED = /^(auctorio_.*|.*test.*|content_ai)$/i;

export function testDatabaseProblem(databaseUrl: string | undefined, nodeEnv = process.env.NODE_ENV): string | null {
  if (nodeEnv === "production") return "NODE_ENV=production";
  if (!databaseUrl) return "DATABASE_URL is not set";
  let name: string;
  try {
    name = decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ""));
  } catch {
    return "DATABASE_URL is not a valid URL";
  }
  return ALLOWED.test(name) ? null : `database "${name}" is not a test database (allowed: auctorio_*, *test*, content_ai)`;
}

function resolveDatabaseUrl(): string | undefined {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    // Prisma loads ./.env on its own, so the guard has to look at the same file.
    return /^DATABASE_URL=["']?([^"'\r\n]+)/m.exec(readFileSync(".env", "utf8"))?.[1];
  } catch {
    return undefined;
  }
}

if (require.main === module) {
  const problem = testDatabaseProblem(resolveDatabaseUrl());
  if (problem) {
    console.error(`Refusing to run tests: ${problem}. Point DATABASE_URL at a disposable database.`);
    process.exit(1);
  }
}
