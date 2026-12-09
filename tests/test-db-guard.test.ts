import test from "node:test";
import assert from "node:assert/strict";
import { testDatabaseProblem } from "../scripts/assert-test-db";

const url = (db: string) => `postgresql://u:p@localhost:5432/${db}?schema=public`;

test("test DB guard accepts disposable databases", () => {
  for (const db of ["auctorio_test", "auctorio_seo_v2_07", "scratch_test_1"]) {
    assert.equal(testDatabaseProblem(url(db), "development"), null, db);
  }
});

test("test DB guard refuses production and unknown databases", () => {
  assert.match(testDatabaseProblem(url("content_ai_platform"), "development") ?? "", /not a test database/);
  assert.match(testDatabaseProblem(url("content_ai"), "development") ?? "", /not a test database/);
  assert.match(testDatabaseProblem(url("auctorio_test"), "production") ?? "", /production/);
  assert.match(testDatabaseProblem(undefined, "development") ?? "", /not set/);
  assert.match(testDatabaseProblem("nonsense", "development") ?? "", /not a valid URL/);
});
