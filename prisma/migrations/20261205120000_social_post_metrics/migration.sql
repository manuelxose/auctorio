-- Engagement reads of published social posts (X, Instagram).
CREATE TABLE "social_post_metrics" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "publication_id" UUID NOT NULL,
    "fetched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "impressions" INTEGER,
    "reach" INTEGER,
    "likes" INTEGER,
    "comments" INTEGER,
    "shares" INTEGER,
    "saves" INTEGER,
    "clicks" INTEGER,
    "error" TEXT,
    "raw" JSONB,

    CONSTRAINT "social_post_metrics_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "social_post_metrics_tenant_id_publication_id_fetched_at_idx" ON "social_post_metrics"("tenant_id", "publication_id", "fetched_at");

ALTER TABLE "social_post_metrics" ADD CONSTRAINT "social_post_metrics_publication_id_fkey" FOREIGN KEY ("publication_id") REFERENCES "publications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
