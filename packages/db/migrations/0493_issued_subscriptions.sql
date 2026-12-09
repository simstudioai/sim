-- Issued subscriptions (sponsored Team, sponsored Enterprise, paid Enterprise).
-- "subscription_sponsorship" holds a sponsorship's lifecycle (end date, revisions, continuation,
-- rollover settlement), one row per sponsored subscription; an older release ignores it.
-- "issued_subscription_offer" holds offers of an issued subscription to an email address, claimed
-- through an emailed link. It replaces the Enterprise owner claim's outbox payloads as the claim
-- store; script migration 0038 copies those claims in. Both tables are new and empty: their foreign
-- keys take a brief SHARE ROW EXCLUSIVE on "subscription", "organization" and "user", and their
-- indexes are built on no rows, so none needs CONCURRENTLY. Every statement is idempotent so a
-- replay re-runs cleanly.
CREATE TABLE IF NOT EXISTS "subscription_sponsorship" (
	"subscription_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"kind" text NOT NULL,
	"seats" integer NOT NULL,
	"ends_at" timestamp NOT NULL,
	"original_ends_at" timestamp NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"applied_revision" integer DEFAULT 0 NOT NULL,
	"continuation" jsonb,
	"end_requested_at" timestamp,
	"continued_at" timestamp,
	"rollover_settled_period_start" timestamp,
	"rollover_settled_amount" numeric,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_sponsorship_kind_check" CHECK ("subscription_sponsorship"."kind" IS NOT NULL AND "subscription_sponsorship"."kind" IN ('team', 'enterprise')),
	CONSTRAINT "subscription_sponsorship_seats_check" CHECK ("subscription_sponsorship"."seats" IS NOT NULL AND "subscription_sponsorship"."seats" >= 1),
	CONSTRAINT "subscription_sponsorship_ends_at_check" CHECK (date_trunc('second', "subscription_sponsorship"."ends_at") = "subscription_sponsorship"."ends_at"),
	CONSTRAINT "subscription_sponsorship_revision_check" CHECK ("subscription_sponsorship"."revision" IS NOT NULL AND "subscription_sponsorship"."revision" >= 0 AND "subscription_sponsorship"."applied_revision" IS NOT NULL AND "subscription_sponsorship"."applied_revision" >= 0 AND "subscription_sponsorship"."applied_revision" <= "subscription_sponsorship"."revision"),
	CONSTRAINT "subscription_sponsorship_continuation_check" CHECK ("subscription_sponsorship"."continuation" IS NULL OR COALESCE(jsonb_typeof("subscription_sponsorship"."continuation") = 'object'
        AND "subscription_sponsorship"."continuation" ->> 'source' IN ('owner', 'admin')
        AND jsonb_typeof("subscription_sponsorship"."continuation" -> CASE WHEN "subscription_sponsorship"."kind" = 'team' THEN 'card' ELSE 'contract' END) = 'object', false)),
	CONSTRAINT "subscription_sponsorship_continued_at_check" CHECK ("subscription_sponsorship"."continued_at" IS NULL OR "subscription_sponsorship"."continuation" IS NOT NULL),
	CONSTRAINT "subscription_sponsorship_rollover_check" CHECK (("subscription_sponsorship"."rollover_settled_period_start" IS NULL AND "subscription_sponsorship"."rollover_settled_amount" IS NULL)
        OR ("subscription_sponsorship"."rollover_settled_period_start" IS NOT NULL AND "subscription_sponsorship"."rollover_settled_amount" IS NOT NULL AND "subscription_sponsorship"."rollover_settled_amount" >= 0 AND "subscription_sponsorship"."kind" = 'team'))
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "subscription_sponsorship" ADD CONSTRAINT "subscription_sponsorship_subscription_id_subscription_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscription"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "subscription_sponsorship" ADD CONSTRAINT "subscription_sponsorship_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "subscription_sponsorship_organization_idx" ON "subscription_sponsorship" USING btree ("organization_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "issued_subscription_offer" (
	"id" text PRIMARY KEY NOT NULL,
	"recipient_email" text NOT NULL,
	"kind" text NOT NULL,
	"plan" text NOT NULL,
	"seats" integer NOT NULL,
	"organization_name" text,
	"ends_at" timestamp,
	"usage_limit_credits" bigint,
	"concurrency_limit" integer,
	"workflow_execution_timeout_seconds" integer,
	"invoice_amount_cents" bigint,
	"billing_interval" text,
	"pause_payment_collection" boolean,
	"invitations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"token_hash" text NOT NULL,
	"claim_expires_at" timestamp NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"issuance_key" text,
	"organization_id" text,
	"claimant_user_id" text,
	"issue_operation_id" text,
	"claimed_at" timestamp,
	"created_by_actor" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"revoked_at" timestamp,
	CONSTRAINT "issued_subscription_offer_recipient_email_check" CHECK ("issued_subscription_offer"."recipient_email" = lower(btrim("issued_subscription_offer"."recipient_email")) AND length("issued_subscription_offer"."recipient_email") BETWEEN 3 AND 320),
	CONSTRAINT "issued_subscription_offer_kind_check" CHECK ("issued_subscription_offer"."kind" IN ('sponsored', 'paid')),
	CONSTRAINT "issued_subscription_offer_plan_check" CHECK ("issued_subscription_offer"."plan" IN ('pro_for_teams', 'max_for_teams', 'enterprise') AND ("issued_subscription_offer"."kind" = 'sponsored' OR "issued_subscription_offer"."plan" = 'enterprise')),
	CONSTRAINT "issued_subscription_offer_seats_check" CHECK ("issued_subscription_offer"."seats" >= 1 AND "issued_subscription_offer"."seats" <= CASE WHEN "issued_subscription_offer"."plan" = 'enterprise' THEN 100000 ELSE 500 END),
	CONSTRAINT "issued_subscription_offer_ends_at_check" CHECK (("issued_subscription_offer"."kind" = 'sponsored') = ("issued_subscription_offer"."ends_at" IS NOT NULL)),
	CONSTRAINT "issued_subscription_offer_enterprise_terms_check" CHECK (("issued_subscription_offer"."plan" = 'enterprise' OR ("issued_subscription_offer"."usage_limit_credits" IS NULL AND "issued_subscription_offer"."concurrency_limit" IS NULL AND "issued_subscription_offer"."workflow_execution_timeout_seconds" IS NULL))
        AND ("issued_subscription_offer"."usage_limit_credits" IS NULL OR "issued_subscription_offer"."usage_limit_credits" >= 0)
        AND ("issued_subscription_offer"."concurrency_limit" IS NULL OR "issued_subscription_offer"."concurrency_limit" > 0)
        AND ("issued_subscription_offer"."workflow_execution_timeout_seconds" IS NULL OR "issued_subscription_offer"."workflow_execution_timeout_seconds" > 0)),
	CONSTRAINT "issued_subscription_offer_sponsored_enterprise_allowance_check" CHECK (NOT ("issued_subscription_offer"."kind" = 'sponsored' AND "issued_subscription_offer"."plan" = 'enterprise') OR ("issued_subscription_offer"."usage_limit_credits" IS NOT NULL AND "issued_subscription_offer"."usage_limit_credits" > 0)),
	CONSTRAINT "issued_subscription_offer_contract_terms_check" CHECK (CASE WHEN "issued_subscription_offer"."kind" = 'paid'
        THEN "issued_subscription_offer"."invoice_amount_cents" IS NOT NULL AND "issued_subscription_offer"."invoice_amount_cents" > 0 AND "issued_subscription_offer"."billing_interval" IS NOT NULL AND "issued_subscription_offer"."billing_interval" IN ('month', 'year') AND "issued_subscription_offer"."pause_payment_collection" IS NOT NULL
        ELSE "issued_subscription_offer"."invoice_amount_cents" IS NULL AND "issued_subscription_offer"."billing_interval" IS NULL AND "issued_subscription_offer"."pause_payment_collection" IS NULL END),
	CONSTRAINT "issued_subscription_offer_invitations_check" CHECK (jsonb_typeof("issued_subscription_offer"."invitations") = 'array'),
	CONSTRAINT "issued_subscription_offer_token_hash_check" CHECK (length("issued_subscription_offer"."token_hash") = 64),
	CONSTRAINT "issued_subscription_offer_claim_window_check" CHECK ("issued_subscription_offer"."ends_at" IS NULL OR "issued_subscription_offer"."claim_expires_at" <= "issued_subscription_offer"."ends_at" - interval '1 day'),
	CONSTRAINT "issued_subscription_offer_status_check" CHECK ("issued_subscription_offer"."status" IN ('open', 'claimed', 'revoked', 'expired')),
	CONSTRAINT "issued_subscription_offer_claim_check" CHECK (CASE WHEN "issued_subscription_offer"."status" = 'claimed'
        THEN "issued_subscription_offer"."claimed_at" IS NOT NULL AND "issued_subscription_offer"."issue_operation_id" IS NOT NULL
        ELSE "issued_subscription_offer"."claimed_at" IS NULL AND "issued_subscription_offer"."issue_operation_id" IS NULL AND "issued_subscription_offer"."organization_id" IS NULL AND "issued_subscription_offer"."claimant_user_id" IS NULL END),
	CONSTRAINT "issued_subscription_offer_revoked_at_check" CHECK (("issued_subscription_offer"."status" = 'revoked') = ("issued_subscription_offer"."revoked_at" IS NOT NULL))
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "issued_subscription_offer" ADD CONSTRAINT "issued_subscription_offer_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "issued_subscription_offer" ADD CONSTRAINT "issued_subscription_offer_claimant_user_id_user_id_fk" FOREIGN KEY ("claimant_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "issued_subscription_offer_recipient_status_idx" ON "issued_subscription_offer" USING btree ("recipient_email","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "issued_subscription_offer_status_created_idx" ON "issued_subscription_offer" USING btree ("status","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "issued_subscription_offer_issuance_key_unique" ON "issued_subscription_offer" USING btree ("issuance_key") WHERE "issued_subscription_offer"."issuance_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "issued_subscription_offer_organization_idx" ON "issued_subscription_offer" USING btree ("organization_id") WHERE "issued_subscription_offer"."organization_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "issued_subscription_offer_claimant_idx" ON "issued_subscription_offer" USING btree ("claimant_user_id") WHERE "issued_subscription_offer"."claimant_user_id" IS NOT NULL;