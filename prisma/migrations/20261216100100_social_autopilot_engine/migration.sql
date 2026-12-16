-- Social autopilot: channel modes, emergency stop, strategies, decisions, revisions and optimizations.
-- AlterTable
ALTER TABLE "social_content" ADD COLUMN     "approval_source" TEXT,
ADD COLUMN     "approved_by_user_id" UUID,
ADD COLUMN     "dimensions" JSONB,
ADD COLUMN     "overrides" JSONB,
ADD COLUMN     "plan_item_id" UUID,
ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "automation_policies" ADD COLUMN     "emergency_stop_at" TIMESTAMPTZ(6),
ADD COLUMN     "emergency_stop_by_user_id" UUID,
ADD COLUMN     "emergency_stop_reason" TEXT;

-- AlterTable
ALTER TABLE "campaigns" ADD COLUMN     "site_id" UUID;

-- AlterTable
ALTER TABLE "site_social_settings" ADD COLUMN     "channel_modes" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "policy_review_pending" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "social_content_revisions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "social_content_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "title" TEXT,
    "hashtags" JSONB,
    "metadata" JSONB,
    "reason" TEXT NOT NULL,
    "prompt_version_id" UUID,
    "actor_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_content_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_decisions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "channel" "SocialChannel" NOT NULL,
    "kind" TEXT NOT NULL,
    "social_content_id" UUID,
    "plan_item_id" UUID,
    "publication_id" UUID,
    "summary" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "actor_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_strategies" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "site_id" UUID,
    "channel" "SocialChannel",
    "campaign_id" UUID,
    "scope_key" TEXT NOT NULL,
    "active_version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "social_strategies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_strategy_versions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "strategy_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "config" JSONB NOT NULL,
    "note" TEXT,
    "source" TEXT NOT NULL DEFAULT 'user',
    "restored_from_version" INTEGER,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_strategy_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_optimizations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "channel" "SocialChannel",
    "dimension" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "changes" JSONB NOT NULL,
    "evidence" JSONB NOT NULL,
    "strategy_version_from" INTEGER,
    "strategy_version_to" INTEGER,
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_optimizations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "social_content_revisions_tenant_id_idx" ON "social_content_revisions"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_content_revisions_social_content_id_revision_key" ON "social_content_revisions"("social_content_id", "revision");

-- CreateIndex
CREATE INDEX "social_decisions_tenant_id_social_content_id_created_at_idx" ON "social_decisions"("tenant_id", "social_content_id", "created_at");

-- CreateIndex
CREATE INDEX "social_decisions_tenant_id_plan_item_id_idx" ON "social_decisions"("tenant_id", "plan_item_id");

-- CreateIndex
CREATE INDEX "social_decisions_tenant_id_site_id_created_at_idx" ON "social_decisions"("tenant_id", "site_id", "created_at");

-- CreateIndex
CREATE INDEX "social_strategies_tenant_id_site_id_idx" ON "social_strategies"("tenant_id", "site_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_strategies_tenant_id_scope_key_key" ON "social_strategies"("tenant_id", "scope_key");

-- CreateIndex
CREATE INDEX "social_strategy_versions_tenant_id_idx" ON "social_strategy_versions"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_strategy_versions_strategy_id_version_key" ON "social_strategy_versions"("strategy_id", "version");

-- CreateIndex
CREATE INDEX "social_optimizations_tenant_id_site_id_status_created_at_idx" ON "social_optimizations"("tenant_id", "site_id", "status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "social_content_plan_item_id_key" ON "social_content"("plan_item_id");

-- CreateIndex
CREATE INDEX "campaigns_tenant_id_site_id_status_idx" ON "campaigns"("tenant_id", "site_id", "status");

-- AddForeignKey
ALTER TABLE "social_content" ADD CONSTRAINT "social_content_plan_item_id_fkey" FOREIGN KEY ("plan_item_id") REFERENCES "editorial_plan_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_content_revisions" ADD CONSTRAINT "social_content_revisions_social_content_id_fkey" FOREIGN KEY ("social_content_id") REFERENCES "social_content"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_decisions" ADD CONSTRAINT "social_decisions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_decisions" ADD CONSTRAINT "social_decisions_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_strategies" ADD CONSTRAINT "social_strategies_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_strategies" ADD CONSTRAINT "social_strategies_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_strategies" ADD CONSTRAINT "social_strategies_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_strategy_versions" ADD CONSTRAINT "social_strategy_versions_strategy_id_fkey" FOREIGN KEY ("strategy_id") REFERENCES "social_strategies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_optimizations" ADD CONSTRAINT "social_optimizations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_optimizations" ADD CONSTRAINT "social_optimizations_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- History tables are append-only. Deleting a site or a post still cascades.
CREATE FUNCTION "social_history_is_immutable"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "social_decisions_immutable" BEFORE UPDATE ON "social_decisions" FOR EACH ROW EXECUTE FUNCTION "social_history_is_immutable"();
CREATE TRIGGER "social_strategy_versions_immutable" BEFORE UPDATE ON "social_strategy_versions" FOR EACH ROW EXECUTE FUNCTION "social_history_is_immutable"();
CREATE TRIGGER "social_content_revisions_immutable" BEFORE UPDATE ON "social_content_revisions" FOR EACH ROW EXECUTE FUNCTION "social_history_is_immutable"();

-- Existing sites keep the behaviour they had, as explicit channel modes: "approve" was the default, so a site
-- without a row gets it too. Nothing is planned or written automatically until the migration preview is accepted.
UPDATE "site_social_settings" SET
  "channel_modes" = CASE "workflow"
    WHEN 'auto' THEN '{}'::jsonb
    WHEN 'manual' THEN '{"x":"manual","instagram":"manual","facebook":"manual"}'::jsonb
    ELSE '{"x":"assisted","instagram":"assisted","facebook":"assisted"}'::jsonb END,
  "policy_review_pending" = true;

INSERT INTO "site_social_settings" ("id", "tenant_id", "site_id", "channel_modes", "policy_review_pending", "updated_at")
SELECT gen_random_uuid(), s."tenant_id", s."id", '{"x":"assisted","instagram":"assisted","facebook":"assisted"}'::jsonb, true, CURRENT_TIMESTAMP
FROM "sites" s
WHERE NOT EXISTS (SELECT 1 FROM "site_social_settings" x WHERE x."site_id" = s."id");

-- Who approved the posts that are already approved.
UPDATE "social_content" SET "approval_source" = CASE WHEN "metadata"->>'workflow' = 'auto' THEN 'auto' ELSE 'user' END
WHERE "editorial_status" = 'approved';
