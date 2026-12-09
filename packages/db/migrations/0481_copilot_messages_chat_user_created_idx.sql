-- Indexes a chat's live questions by time, (chat_id, created_at, id) where role = 'user' and the
-- message is not deleted. A person's chat history reads each of their chats' questions over a
-- window in time order; the existing (chat_id, created_at, id) index also holds every reply, so
-- that read fetched and discarded as many replies as questions.
--
-- Replay-safety: as 0472. The build is CONCURRENTLY below an embedded COMMIT, and a replay moves
-- only an INVALID index left by a failed build aside to be dropped, keeping a valid one.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('copilot_messages_chat_user_created_at_idx_failed')
      AND (indisvalid OR indrelid <> to_regclass('copilot_messages'))
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index copilot_messages_chat_user_created_at_idx_failed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('copilot_messages_chat_user_created_at_idx')
      AND indrelid = to_regclass('copilot_messages') AND NOT indisvalid
  ) THEN
    ALTER INDEX "copilot_messages_chat_user_created_at_idx" RENAME TO "copilot_messages_chat_user_created_at_idx_failed";
  END IF;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "copilot_messages_chat_user_created_at_idx_failed";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "copilot_messages_chat_user_created_at_idx" ON "copilot_messages" USING btree ("chat_id","created_at","id") WHERE "copilot_messages"."role" = 'user' AND "copilot_messages"."deleted_at" IS NULL;--> statement-breakpoint
SET lock_timeout = '5s';
