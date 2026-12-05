CREATE TABLE "organization_credit_period" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text,
	"claimed_organization_id" text NOT NULL,
	"accounting_identity" text NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"included_usage" numeric NOT NULL,
	"weekly_refresh" numeric NOT NULL,
	"seats" integer NOT NULL,
	"credits_applied" numeric DEFAULT '0' NOT NULL,
	"absorbed_overage" numeric DEFAULT '0' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_credit_period_bounds" CHECK ("organization_credit_period"."period_end" > "organization_credit_period"."period_start"),
	CONSTRAINT "organization_credit_period_amounts" CHECK ("organization_credit_period"."included_usage" >= 0 AND "organization_credit_period"."weekly_refresh" >= 0 AND "organization_credit_period"."seats" > 0 AND "organization_credit_period"."credits_applied" >= 0 AND "organization_credit_period"."absorbed_overage" >= 0)
);
--> statement-breakpoint
CREATE TABLE "team_sponsorship" (
	"id" text PRIMARY KEY NOT NULL,
	"recipient_email" text NOT NULL,
	"issuance_key" text NOT NULL,
	"issuance_fingerprint" text NOT NULL,
	"tier" text NOT NULL,
	"duration_seconds" integer NOT NULL,
	"seat_cap" integer NOT NULL,
	"status" text DEFAULT 'offered' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"organization_id" text,
	"claimant_user_id" text,
	"claimed_organization_id" text,
	"claimed_user_id" text,
	"claimed_workspace_id" text,
	"setup_fingerprint" text,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"issuer" jsonb NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_sponsorship_issuance_key_unique" UNIQUE("issuance_key"),
	CONSTRAINT "team_sponsorship_terms_check" CHECK ("team_sponsorship"."duration_seconds" > 0 AND "team_sponsorship"."seat_cap" > 0 AND "team_sponsorship"."revision" > 0),
	CONSTRAINT "team_sponsorship_status_check" CHECK ("team_sponsorship"."status" IN ('offered', 'active', 'revoked')),
	CONSTRAINT "team_sponsorship_claim_check" CHECK (
      ("team_sponsorship"."starts_at" IS NULL AND "team_sponsorship"."ends_at" IS NULL AND "team_sponsorship"."claimed_organization_id" IS NULL
        AND "team_sponsorship"."claimed_user_id" IS NULL AND "team_sponsorship"."claimed_workspace_id" IS NULL
        AND "team_sponsorship"."setup_fingerprint" IS NULL AND "team_sponsorship"."organization_id" IS NULL AND "team_sponsorship"."claimant_user_id" IS NULL
        AND "team_sponsorship"."status" IN ('offered', 'revoked'))
      OR ("team_sponsorship"."starts_at" IS NOT NULL AND "team_sponsorship"."ends_at" IS NOT NULL AND "team_sponsorship"."ends_at" > "team_sponsorship"."starts_at"
        AND "team_sponsorship"."claimed_organization_id" IS NOT NULL AND "team_sponsorship"."claimed_user_id" IS NOT NULL
        AND "team_sponsorship"."claimed_workspace_id" IS NOT NULL AND "team_sponsorship"."setup_fingerprint" IS NOT NULL
        AND "team_sponsorship"."status" IN ('active', 'revoked'))),
	CONSTRAINT "team_sponsorship_identity_check" CHECK (
      ("team_sponsorship"."organization_id" IS NULL OR "team_sponsorship"."organization_id" = "team_sponsorship"."claimed_organization_id")
      AND ("team_sponsorship"."claimant_user_id" IS NULL OR "team_sponsorship"."claimant_user_id" = "team_sponsorship"."claimed_user_id")),
	CONSTRAINT "team_sponsorship_revoked_check" CHECK (("team_sponsorship"."status" = 'revoked') = ("team_sponsorship"."revoked_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "organization_credit_period" ADD CONSTRAINT "organization_credit_period_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_sponsorship" ADD CONSTRAINT "team_sponsorship_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_sponsorship" ADD CONSTRAINT "team_sponsorship_claimant_user_id_user_id_fk" FOREIGN KEY ("claimant_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "organization_credit_period_org_idx" ON "organization_credit_period" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "organization_credit_period_identity_unique" ON "organization_credit_period" USING btree ("claimed_organization_id","accounting_identity","period_start");--> statement-breakpoint
CREATE INDEX "team_sponsorship_recipient_idx" ON "team_sponsorship" USING btree ("recipient_email","id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_sponsorship_organization_unique" ON "team_sponsorship" USING btree ("organization_id");