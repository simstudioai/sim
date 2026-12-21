-- Weekly usage from the usage cost rollup (SIM-1846). Paid plans include a fixed amount of usage
-- per 7-day window counted from the billing period's start, which usually falls mid-day, so one
-- UTC-day bucket could hold cost of two weeks and the weekly reads had to sum the ledger. The
-- triggers from 0530 now also start a bucket at each week boundary, so every bucket lies in one day
-- and one week.
--
-- `day` keeps its meaning for every existing reader: a bucket starts inside its UTC day, and the
-- ones that start at midnight are unchanged, so sums by period or by whole days stay exact with old
-- and new buckets side by side. Rows already rolled up are moved by a second pass of the backfill
-- (lib/billing/usage-rollup), tracked by its own state row; its differences net to zero per day.
-- Weekly reads keep summing the ledger until that row records the pass complete AND an operator
-- sets its reads_enabled after scripts/verify-usage-rollup.ts reports no mismatch.
--
-- The lock waits for ledger writes in flight, so none that logged an old bucket can commit after
-- the backfill has passed its key. It holds off new writes only until this short transaction
-- commits (reads keep running), and the runner retries a lock timeout.
-- `scripts/apply-usage-log-cost-triggers.ts` applies the statements from the LOCK to COMMIT to
-- push-managed databases.
--
-- An earlier migration in the same deploy may COMMIT the runner's batch transaction, so this one
-- opens its own, and every statement is replay-safe.
BEGIN;--> statement-breakpoint

LOCK TABLE usage_log IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint

-- Where the bucket holding a ledger row starts: its UTC midnight, or the week boundary after it.
-- Weeks are counted from the period start in both directions.
CREATE OR REPLACE FUNCTION usage_log_cost_bucket(created_at timestamp, period_start timestamp)
RETURNS timestamp AS $$
    SELECT greatest(date_trunc('day', created_at), date_bin('7 days', created_at, period_start));
$$ LANGUAGE sql IMMUTABLE PARALLEL SAFE;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION log_usage_log_cost_insert()
RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO usage_log_cost_changes
        (billing_entity_type, billing_entity_id, billing_period_start, billing_period_end, day, cost)
    SELECT billing_entity_type, billing_entity_id, billing_period_start, billing_period_end,
           usage_log_cost_bucket(created_at, billing_period_start), sum(cost)
    FROM new_rows
    WHERE billing_entity_type IS NOT NULL
    GROUP BY 1, 2, 3, 4, 5
    HAVING sum(cost) <> 0;

    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION log_usage_log_cost_update()
RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO usage_log_cost_changes
        (billing_entity_type, billing_entity_id, billing_period_start, billing_period_end, day, cost)
    SELECT billing_entity_type, billing_entity_id, billing_period_start, billing_period_end,
           usage_log_cost_bucket(created_at, billing_period_start), sum(cost)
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
           usage_log_cost_bucket(created_at, billing_period_start), -sum(cost)
    FROM old_rows
    WHERE billing_entity_type IS NOT NULL
    GROUP BY 1, 2, 3, 4, 5
    HAVING sum(cost) <> 0;

    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

INSERT INTO usage_log_cost_rollup_state (id, backfill_completed_at, reads_enabled)
SELECT 'usage_log_weeks', CASE WHEN ledger.used THEN NULL ELSE now() END, NOT ledger.used
FROM (SELECT EXISTS (SELECT 1 FROM usage_log WHERE billing_entity_type IS NOT NULL) AS used) ledger
ON CONFLICT (id) DO NOTHING;
--> statement-breakpoint

COMMIT;
