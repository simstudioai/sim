CREATE TABLE "admin_service_credential" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"audience" text NOT NULL,
	"token_hash" text NOT NULL,
	"access" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_service_credential_hash_check" CHECK ("admin_service_credential"."token_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "admin_service_credential_name_check" CHECK (length(trim("admin_service_credential"."name")) BETWEEN 1 AND 120),
	CONSTRAINT "admin_service_credential_expiry_check" CHECK ("admin_service_credential"."expires_at" > "admin_service_credential"."created_at"),
	CONSTRAINT "admin_service_credential_access_check" CHECK ("admin_service_credential"."access" IN ('read', 'write'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "admin_service_credential_token_hash_unique" ON "admin_service_credential" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "admin_service_credential_audience_id_idx" ON "admin_service_credential" USING btree ("audience","id");