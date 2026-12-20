-- Every workflow belongs to one workspace, but the planner multiplies the two selectivities as if
-- they were independent. A log list filtered on both then expects a few hundred rows, so it loads
-- and sorts every run the workflow has instead of reading the newest page from
-- workflow_execution_logs_workflow_started_at_idx. The dependency corrects the estimate.
CREATE STATISTICS IF NOT EXISTS "workflow_execution_logs_workflow_workspace_stats" (dependencies) ON "workflow_id", "workspace_id" FROM "workflow_execution_logs";
--> statement-breakpoint

-- Release the lock before the sample. Both statements are idempotent, so replaying this file after
-- a partial run is safe.
COMMIT;
--> statement-breakpoint

ANALYZE "workflow_execution_logs";
