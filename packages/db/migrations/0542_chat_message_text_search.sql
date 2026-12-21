-- A person's search of their own chats. copilot_messages is write-hot, so the index builds
-- CONCURRENTLY (runner convention: plain CREATE INDEX write-blocks the relation for the build).
-- btree_gin lets chat_id lead the GIN, so a search intersects the searcher's chats with the
-- matching terms inside the index. Idempotent: a failed build replays this whole file.
CREATE EXTENSION IF NOT EXISTS btree_gin;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "copilot_messages_text_search_idx" ON "copilot_messages" USING gin ("chat_id",to_tsvector('simple'::regconfig, left(coalesce("display_content", "content") ->> 'content', 100000))) WHERE "copilot_messages"."deleted_at" IS NULL;--> statement-breakpoint
SET lock_timeout = '5s';--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index
    WHERE indexrelid = 'copilot_messages_text_search_idx'::regclass AND indisvalid
  ) THEN
    RAISE EXCEPTION 'Invalid copilot_messages_text_search_idx. Drop the invalid index concurrently and retry the migration.';
  END IF;
END $$;
