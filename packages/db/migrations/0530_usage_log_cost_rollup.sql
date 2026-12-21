-- Exact payer usage without summing the whole window (SIM-1695). A payer's usage over a window
-- summed every usage_log row in it, a cost that grows with every charge the payer makes.
-- Statement triggers on usage_log now append each statement's cost change, per payer, period
-- stamp and UTC day of created_at, to usage_log_cost_changes in the writer's own transaction; a
-- fold cron moves those rows into usage_log_daily_cost. Writers only insert into the log, so no
-- ledger write waits on a shared row. A read adds the folded days, the unfolded log rows and the
-- exact ledger rows of the window's partial first and last days, in one statement.
--
-- The triggers see every change, whatever made it: inserts, cumulative top-ups, period restamps,
-- created_at changes, and the deletes cascaded from removing a user. Rows written before the
-- triggers are added once by a backfill (lib/billing/usage-rollup), and reads keep summing the
-- ledger until the state row below records it complete AND an operator sets reads_enabled after
-- verifying it (scripts/verify-usage-rollup.ts); the backfill never sets reads_enabled. A database
-- with no attributed usage yet has nothing to backfill or verify, so it is marked complete and
-- enabled here, under the triggers' table lock, which keeps writers out until this commits.
--
-- usage_log_cost_changes is on the billing write path from here on: every ledger write inserts
-- into it. Treat it like usage_log (no DDL that blocks writes), and re-reconcile (clear
-- backfill_completed_at and the cursor columns) after anything that skips the triggers, such as
-- DISABLE TRIGGER or session_replication_role = replica.
--
-- Additive: three new tables, four functions and four statement triggers on usage_log that write
-- only to the new tables. The deployed app never reads them. CREATE OR REPLACE TRIGGER takes
-- SHARE ROW EXCLUSIVE on usage_log until this commits (reads keep running), so the triggers come
-- last and the transaction stays short; the runner retries a lock timeout.
-- `scripts/apply-usage-log-cost-triggers.ts` reads the statements below, from the first function
-- to COMMIT, and applies them to push-managed databases.
--
-- An earlier migration in the same deploy may COMMIT the runner's batch transaction, so this one
-- opens its own, and every statement is replay-safe.
BEGIN;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "usage_log_cost_changes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "usage_log_cost_changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"billing_entity_type" "billing_entity_type" NOT NULL,
	"billing_entity_id" text NOT NULL,
	"billing_period_start" timestamp NOT NULL,
	"billing_period_end" timestamp NOT NULL,
	"day" timestamp NOT NULL,
	"cost" numeric NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "usage_log_cost_rollup_state" (
	"id" text PRIMARY KEY NOT NULL,
	"cursor_entity_type" "billing_entity_type",
	"cursor_entity_id" text,
	"cursor_period_start" timestamp,
	"cursor_period_end" timestamp,
	"backfill_completed_at" timestamp with time zone,
	"reads_enabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "usage_log_daily_cost" (
	"billing_entity_type" "billing_entity_type" NOT NULL,
	"billing_entity_id" text NOT NULL,
	"billing_period_start" timestamp NOT NULL,
	"billing_period_end" timestamp NOT NULL,
	"day" timestamp NOT NULL,
	"cost" numeric NOT NULL,
	CONSTRAINT "usage_log_daily_cost_pk" PRIMARY KEY("billing_entity_type","billing_entity_id","billing_period_start","billing_period_end","day")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "usage_log_cost_changes_entity_day_idx" ON "usage_log_cost_changes" USING btree ("billing_entity_type","billing_entity_id","day");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "usage_log_daily_cost_entity_day_idx" ON "usage_log_daily_cost" USING btree ("billing_entity_type","billing_entity_id","day","cost");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "usage_log_daily_cost_day_idx" ON "usage_log_daily_cost" USING btree ("day");--> statement-breakpoint

-- One log row per bucket an INSERT adds cost to. Unattributed (legacy) rows belong to no payer
-- and zero-cost rows change nothing, so neither is logged.
CREATE OR REPLACE FUNCTION log_usage_log_cost_insert()
RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO usage_log_cost_changes
        (billing_entity_type, billing_entity_id, billing_period_start, billing_period_end, day, cost)
    SELECT billing_entity_type, billing_entity_id, billing_period_start, billing_period_end,
           date_trunc('day', created_at), sum(cost)
    FROM new_rows
    WHERE billing_entity_type IS NOT NULL
    GROUP BY 1, 2, 3, 4, 5
    HAVING sum(cost) <> 0;

    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

-- Every UPDATE, whichever columns it sets: the old rows leave their buckets and the new rows
-- enter theirs, so a top-up, a period restamp or a created_at change moves exactly its cost, and
-- an update that changes none of them (metadata, a workspace delete's SET NULL) nets to nothing.
CREATE OR REPLACE FUNCTION log_usage_log_cost_update()
RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO usage_log_cost_changes
        (billing_entity_type, billing_entity_id, billing_period_start, billing_period_end, day, cost)
    SELECT billing_entity_type, billing_entity_id, billing_period_start, billing_period_end,
           date_trunc('day', created_at), sum(cost)
    FROM (
        SELECT billing_entity_type, billing_entity_id, billing_period_start, billing_period_end,
               created_at, cost
        FROM new_rows
        WHERE billing_entity_type IS NOT NULL
        UNION ALL
        SELECT billing_entity_type, billing_entity_id, billing_period_start, billing_period_end,
               created_at, -cost
        FROM old_rows
        WHERE billing_entity_type IS NOT NULL
    ) changed
    GROUP BY 1, 2, 3, 4, 5
    HAVING sum(cost) <> 0;

    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION log_usage_log_cost_delete()
RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO usage_log_cost_changes
        (billing_entity_type, billing_entity_id, billing_period_start, billing_period_end, day, cost)
    SELECT billing_entity_type, billing_entity_id, billing_period_start, billing_period_end,
           date_trunc('day', created_at), -sum(cost)
    FROM old_rows
    WHERE billing_entity_type IS NOT NULL
    GROUP BY 1, 2, 3, 4, 5
    HAVING sum(cost) <> 0;

    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

-- A truncated ledger holds no cost anywhere, so neither does its rollup. The fold's advisory lock
-- and the table locks keep a running fold from writing into the cleared tables, and the backfill
-- starts over, so one that was mid-pass cannot finish on totals read before the truncate.
-- A backfill transaction that holds the state row and is about to read usage_log deadlocks with a
-- TRUNCATE that holds usage_log and waits for the state table: PostgreSQL aborts one of the two,
-- and the TRUNCATE (or the next backfill pass) is simply retried. Neither leaves a wrong total.
CREATE OR REPLACE FUNCTION clear_usage_log_cost_rollup()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('usage-log-cost-fold', 0));
    LOCK TABLE usage_log_cost_changes, usage_log_daily_cost, usage_log_cost_rollup_state
        IN EXCLUSIVE MODE;
    DELETE FROM usage_log_cost_changes;
    DELETE FROM usage_log_daily_cost;
    UPDATE usage_log_cost_rollup_state
    SET backfill_completed_at = NULL, cursor_entity_type = NULL, cursor_entity_id = NULL,
        cursor_period_start = NULL, cursor_period_end = NULL, updated_at = now();

    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE OR REPLACE TRIGGER usage_log_cost_insert_trigger
    AFTER INSERT ON usage_log
    REFERENCING NEW TABLE AS new_rows
    FOR EACH STATEMENT
    EXECUTE FUNCTION log_usage_log_cost_insert();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER usage_log_cost_update_trigger
    AFTER UPDATE ON usage_log
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
    FOR EACH STATEMENT
    EXECUTE FUNCTION log_usage_log_cost_update();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER usage_log_cost_delete_trigger
    AFTER DELETE ON usage_log
    REFERENCING OLD TABLE AS old_rows
    FOR EACH STATEMENT
    EXECUTE FUNCTION log_usage_log_cost_delete();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER usage_log_cost_truncate_trigger
    AFTER TRUNCATE ON usage_log
    FOR EACH STATEMENT
    EXECUTE FUNCTION clear_usage_log_cost_rollup();
--> statement-breakpoint

INSERT INTO usage_log_cost_rollup_state (id, backfill_completed_at, reads_enabled)
SELECT 'usage_log', CASE WHEN ledger.used THEN NULL ELSE now() END, NOT ledger.used
FROM (SELECT EXISTS (SELECT 1 FROM usage_log WHERE billing_entity_type IS NOT NULL) AS used) ledger
ON CONFLICT (id) DO NOTHING;
--> statement-breakpoint

COMMIT;
