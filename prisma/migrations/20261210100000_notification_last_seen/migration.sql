-- Existing rows get the migration time, so failures still in progress keep their archived alerts archived.
ALTER TABLE "notifications" ADD COLUMN "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
