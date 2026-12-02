-- Search Console connects with the site's own service account; OAuth refresh tokens no longer work.
ALTER TABLE "search_console_connections" ADD COLUMN "service_account_email" TEXT;
UPDATE "search_console_connections" SET "refresh_token_ciphertext" = NULL, "status" = 'disconnected', "next_sync_at" = NULL WHERE "refresh_token_ciphertext" IS NOT NULL;
