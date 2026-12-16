-- Indexes a chat's user messages by transcript position, (chat_id, seq) where role = 'user',
-- deleted ones included. A person's chat history bounds each answer by the chat's next question,
-- deleted or not; the existing (chat_id, seq) index leaves deleted messages out, so that lookup
-- read the whole chat for every question.
--
-- Replay-safety: as 0481. The build is CONCURRENTLY below an embedded COMMIT, and a replay moves
-- only an INVALID index left by a failed build aside to be dropped, keeping a valid one.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('copilot_messages_chat_user_seq_idx_failed')
      AND (indisvalid OR indrelid <> to_regclass('copilot_messages'))
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index copilot_messages_chat_user_seq_idx_failed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('copilot_messages_chat_user_seq_idx')
      AND indrelid = to_regclass('copilot_messages') AND NOT indisvalid
  ) THEN
    ALTER INDEX "copilot_messages_chat_user_seq_idx" RENAME TO "copilot_messages_chat_user_seq_idx_failed";
  END IF;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "copilot_messages_chat_user_seq_idx_failed";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "copilot_messages_chat_user_seq_idx" ON "copilot_messages" USING btree ("chat_id","seq") WHERE "copilot_messages"."role" = 'user';--> statement-breakpoint
SET lock_timeout = '5s';
