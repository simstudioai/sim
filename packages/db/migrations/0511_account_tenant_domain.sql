ALTER TABLE "account" ADD COLUMN "tenant_domain" text;--> statement-breakpoint
-- Shopify kept its shop domain in id_token; copy it so installs are looked up by tenant_domain.
-- Bounded to Shopify rows (served by idx_account_on_provider_id_account_id) and idempotent.
UPDATE "account" SET "tenant_domain" = lower("id_token")
WHERE "provider_id" = 'shopify'
  AND "tenant_domain" IS NULL
  AND "id_token" ~* '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$';
