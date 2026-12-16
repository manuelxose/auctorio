-- Manual rollback of 20261216100100_social_autopilot_engine. Stop the API and the workers first, take a backup,
-- deploy the previous code, then run this and delete the two rows from "_prisma_migrations".
-- Strategies, decisions, revisions and optimizations are lost. "workflow" was never modified, so the old code
-- finds the settings it had. The enum values of 20261216100000 stay: PostgreSQL cannot drop them and the old
-- code ignores them, but presets that use them must go.
BEGIN;
DELETE FROM "studio_prompt_presets" WHERE "surface"::text LIKE 'social\_%';
DROP TABLE "social_optimizations", "social_strategy_versions", "social_strategies", "social_decisions", "social_content_revisions";
DROP FUNCTION "social_history_is_immutable"();
ALTER TABLE "social_content" DROP COLUMN "plan_item_id", DROP COLUMN "revision", DROP COLUMN "dimensions", DROP COLUMN "overrides", DROP COLUMN "approval_source", DROP COLUMN "approved_by_user_id";
ALTER TABLE "automation_policies" DROP COLUMN "emergency_stop_at", DROP COLUMN "emergency_stop_reason", DROP COLUMN "emergency_stop_by_user_id";
ALTER TABLE "campaigns" DROP COLUMN "site_id";
ALTER TABLE "site_social_settings" DROP COLUMN "channel_modes", DROP COLUMN "policy_review_pending";
COMMIT;
