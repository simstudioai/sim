CREATE TABLE "email_credit_grant" (
	"id" text PRIMARY KEY NOT NULL,
	"recipient_email" text NOT NULL,
	"issuance_key" text NOT NULL,
	"issuance_fingerprint" text NOT NULL,
	"amount" numeric NOT NULL,
	"remaining" numeric DEFAULT '0' NOT NULL,
	"spent" numeric DEFAULT '0' NOT NULL,
	"removed" numeric DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"reason" text,
	"issuer" jsonb NOT NULL,
	"organization_id" text,
	"claimant_user_id" text,
	"claimed_organization_id" text,
	"claimed_user_id" text,
	"claimed_at" timestamp,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "email_credit_grant_recipient_normalized" CHECK ("email_credit_grant"."recipient_email" = lower(btrim("email_credit_grant"."recipient_email")) AND length("email_credit_grant"."recipient_email") > 0),
	CONSTRAINT "email_credit_grant_amounts_valid" CHECK ("email_credit_grant"."amount" > 0 AND "email_credit_grant"."amount" <= 1000000 AND "email_credit_grant"."amount" = round("email_credit_grant"."amount", 2) AND "email_credit_grant"."remaining" >= 0 AND "email_credit_grant"."spent" >= 0 AND "email_credit_grant"."removed" >= 0 AND "email_credit_grant"."revision" > 0),
	CONSTRAINT "email_credit_grant_state_valid" CHECK ("email_credit_grant"."status" IN ('pending', 'claimed', 'revoked') AND (("email_credit_grant"."status" = 'revoked') = ("email_credit_grant"."revoked_at" IS NOT NULL)) AND ("email_credit_grant"."status" <> 'pending' OR "email_credit_grant"."claimed_at" IS NULL) AND ("email_credit_grant"."status" <> 'claimed' OR "email_credit_grant"."claimed_at" IS NOT NULL) AND ("email_credit_grant"."status" <> 'revoked' OR "email_credit_grant"."remaining" = 0)),
	CONSTRAINT "email_credit_grant_claim_valid" CHECK (CASE WHEN "email_credit_grant"."claimed_at" IS NULL THEN "email_credit_grant"."organization_id" IS NULL AND "email_credit_grant"."claimant_user_id" IS NULL AND "email_credit_grant"."claimed_organization_id" IS NULL AND "email_credit_grant"."claimed_user_id" IS NULL AND "email_credit_grant"."remaining" = 0 AND "email_credit_grant"."spent" = 0 AND "email_credit_grant"."removed" = 0 ELSE "email_credit_grant"."claimed_organization_id" IS NOT NULL AND "email_credit_grant"."claimed_user_id" IS NOT NULL AND ("email_credit_grant"."organization_id" IS NULL OR "email_credit_grant"."organization_id" = "email_credit_grant"."claimed_organization_id") AND ("email_credit_grant"."claimant_user_id" IS NULL OR "email_credit_grant"."claimant_user_id" = "email_credit_grant"."claimed_user_id") AND "email_credit_grant"."amount" = "email_credit_grant"."remaining" + "email_credit_grant"."spent" + "email_credit_grant"."removed" END)
);
--> statement-breakpoint
CREATE TABLE "usage_credit_entry" (
	"id" text PRIMARY KEY NOT NULL,
	"grant_id" text NOT NULL,
	"operation_id" text NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric NOT NULL,
	"actor" jsonb NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "usage_credit_entry_amount_valid" CHECK ("usage_credit_entry"."amount" >= 0 AND "usage_credit_entry"."amount" < 'Infinity'::numeric),
	CONSTRAINT "usage_credit_entry_kind_valid" CHECK ("usage_credit_entry"."kind" IN ('issued', 'edited', 'claimed', 'consumed', 'removed', 'revoked'))
);
--> statement-breakpoint
ALTER TABLE "email_credit_grant" ADD CONSTRAINT "email_credit_grant_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_credit_grant" ADD CONSTRAINT "email_credit_grant_claimant_user_id_user_id_fk" FOREIGN KEY ("claimant_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_credit_entry" ADD CONSTRAINT "usage_credit_entry_grant_id_email_credit_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."email_credit_grant"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_credit_grant_issuance_key_unique" ON "email_credit_grant" USING btree ("issuance_key");--> statement-breakpoint
CREATE INDEX "email_credit_grant_recipient_idx" ON "email_credit_grant" USING btree ("recipient_email","id");--> statement-breakpoint
CREATE INDEX "email_credit_grant_org_remaining_idx" ON "email_credit_grant" USING btree ("organization_id","claimed_at","id") WHERE "email_credit_grant"."remaining" > 0;--> statement-breakpoint
CREATE UNIQUE INDEX "usage_credit_entry_operation_unique" ON "usage_credit_entry" USING btree ("grant_id","operation_id");--> statement-breakpoint
CREATE INDEX "usage_credit_entry_grant_idx" ON "usage_credit_entry" USING btree ("grant_id","id");