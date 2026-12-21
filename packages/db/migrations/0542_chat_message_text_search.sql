-- A person's search of their own chats. copilot_messages is write-hot, so the index builds
-- CONCURRENTLY (runner convention: plain CREATE INDEX write-blocks the relation for the build).
-- btree_gin lets chat_id lead the GIN, so a search intersects the searcher's chats with the
-- matching terms inside the index. Idempotent: a failed build replays this whole file.
-- Replay moves only a failed build aside. A valid index survives a retry.
-- migration-safe: additive concurrent index on copilot_messages, only its invalid recovery index is dropped.
CREATE EXTENSION IF NOT EXISTS btree_gin;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('copilot_messages_text_search_idx_failed_0542')
      AND (indisvalid OR indrelid <> to_regclass('copilot_messages'))
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index copilot_messages_text_search_idx_failed_0542';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('copilot_messages_text_search_idx')
      AND indrelid = to_regclass('copilot_messages') AND NOT indisvalid
  ) THEN
    ALTER INDEX "copilot_messages_text_search_idx" RENAME TO "copilot_messages_text_search_idx_failed_0542";
  END IF;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "copilot_messages_text_search_idx_failed_0542";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "copilot_messages_text_search_idx" ON "copilot_messages" USING gin ("chat_id",to_tsvector('simple'::regconfig, left(coalesce("display_content", "content") ->> 'content', 100000))) WHERE "copilot_messages"."deleted_at" IS NULL;--> statement-breakpoint
SET lock_timeout = '5s';--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index
    WHERE indexrelid = 'copilot_messages_text_search_idx'::regclass
      AND indrelid = 'copilot_messages'::regclass AND indisvalid
  ) THEN
    RAISE EXCEPTION 'Expected a valid copilot_messages_text_search_idx on copilot_messages. Check the index owner and retry.';
  END IF;
END $$;
