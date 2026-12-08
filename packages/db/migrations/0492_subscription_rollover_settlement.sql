ALTER TABLE "subscription" ADD COLUMN "rollover_settled_period_start" timestamp;--> statement-breakpoint
ALTER TABLE "subscription" ADD COLUMN "rollover_settled_amount" numeric;