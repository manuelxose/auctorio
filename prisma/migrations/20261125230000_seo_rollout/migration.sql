-- SEO-V2-07. Additive. NULL rollout = external SEO closed (stage 0) until an administrator opens it.
ALTER TABLE "seo_control_settings" ADD COLUMN "rollout" JSONB;

-- Budget sums per site and per provider.
CREATE INDEX "seo_spend_reservations_target_site_id_created_at_idx" ON "seo_spend_reservations"("target_site_id", "created_at");
CREATE INDEX "seo_spend_reservations_provider_id_created_at_idx" ON "seo_spend_reservations"("provider_id", "created_at");