-- Open requests stored before a request could name a workspace say `requester`, even for an item only
-- a workspace can use: a trigger block or the public API. They belong to the workspace's shared entry,
-- where the app now files them, so this moves them there and the app stops reading them as the
-- workspace's. The release before this one already files them that way, so none appears after this
-- runs. The keys are the trigger blocks and the public API as this release defines them, under the
-- ids filing stores (the start blocks all as `start_trigger`); a trigger block added later was never
-- filed the old way. Both statements are replay-safe.
--
-- A requester who already joined the workspace's entry keeps that request and their older one closes,
-- since the pending unique index allows one per person in the entry. It is their own duplicate, so no
-- decision is announced for it, by email or organization webhook. Moving first, and closing whatever
-- is left, holds when someone joins between the two statements.
UPDATE "permission_access_request" AS legacy
SET "requested_for" = 'workspace',
  "scope_key" = 'workspace:' || legacy."workspace_id" || ':shared',
  "updated_at" = now()
WHERE legacy."status" = 'pending'
  AND legacy."requested_for" = 'requester'
  AND legacy."scope_key" = 'workspace:' || legacy."workspace_id"
  AND legacy."target_key" IN (
    'feature:disablePublicApi',
    'integration:generic_webhook',
    'integration:imap',
    'integration:rss',
    'integration:schedule',
    'integration:sim_workspace_event',
    'integration:start_trigger'
  )
  AND NOT EXISTS (
    SELECT 1 FROM "permission_access_request" AS shared
    WHERE shared."organization_id" = legacy."organization_id"
      AND shared."requester_id" = legacy."requester_id"
      AND shared."target_key" = legacy."target_key"
      AND shared."scope_key" = 'workspace:' || legacy."workspace_id" || ':shared'
      AND shared."status" = 'pending'
  );--> statement-breakpoint
UPDATE "permission_access_request" AS legacy
SET "status" = 'closed',
  "decision_reason" = 'Replaced by this person''s request for the workspace.',
  "decided_at" = now(),
  "updated_at" = now()
WHERE legacy."status" = 'pending'
  AND legacy."requested_for" = 'requester'
  AND legacy."scope_key" = 'workspace:' || legacy."workspace_id"
  AND legacy."target_key" IN (
    'feature:disablePublicApi',
    'integration:generic_webhook',
    'integration:imap',
    'integration:rss',
    'integration:schedule',
    'integration:sim_workspace_event',
    'integration:start_trigger'
  )
  AND EXISTS (
    SELECT 1 FROM "permission_access_request" AS shared
    WHERE shared."organization_id" = legacy."organization_id"
      AND shared."requester_id" = legacy."requester_id"
      AND shared."target_key" = legacy."target_key"
      AND shared."scope_key" = 'workspace:' || legacy."workspace_id" || ':shared'
      AND shared."status" = 'pending'
  );
