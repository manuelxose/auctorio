-- Rewrite slots look plan items up by their source item.
CREATE INDEX "editorial_plan_items_tenant_id_source_item_id_idx" ON "editorial_plan_items"("tenant_id", "source_item_id");
