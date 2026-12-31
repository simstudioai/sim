ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "configured_by" text;--> statement-breakpoint
-- Best known author. The new check only ever narrows what a server could already read. An audit
-- entry that names nobody is a workspace API key's. If one added the server, or set its URL or
-- headers later, the creator does not vouch for them.
UPDATE "mcp_servers" SET "configured_by" = "created_by"
WHERE "configured_by" IS NULL AND "created_by" IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM "audit_log" WHERE "resource_type" = 'mcp_server' AND "resource_id" = "mcp_servers"."id"
    AND "actor_id" IS NULL AND ("action" = 'mcp_server.added' OR ("action" = 'mcp_server.updated'
      AND ("metadata" @> '{"updatedFields":["url"]}' OR "metadata" @> '{"updatedFields":["headers"]}')))
);--> statement-breakpoint
-- Last, so runs do not wait on the backfill above for this table's lock.
ALTER TABLE "workflow" ADD COLUMN IF NOT EXISTS "owner_is_stand_in" boolean DEFAULT false NOT NULL;
