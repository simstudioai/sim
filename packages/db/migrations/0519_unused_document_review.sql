-- The unused document review (SIM-1253): each uploaded document's review state, keyed to its
-- knowledge base so a base moved between workspaces keeps it, the weekly digest claims, and an index
-- over a base's live uploaded documents for the candidate scan.
--
-- Replay-safety: the document index build is CONCURRENTLY, below an embedded COMMIT, and a failure
-- there replays the whole file from the top, so everything above it is idempotent. A failed
-- concurrent build leaves an INVALID index that IF NOT EXISTS would keep: the replay moves only
-- that one aside to be dropped, so a valid index built by an earlier attempt is kept as is.
CREATE TABLE IF NOT EXISTS "document_review" (
	"document_id" text PRIMARY KEY NOT NULL,
	"knowledge_base_id" text NOT NULL,
	"requested_at" timestamp with time zone,
	"kept_at" timestamp with time zone,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "document_review_digest" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"week_start" timestamp with time zone NOT NULL,
	CONSTRAINT "document_review_digest_workspace_id_user_id_week_start_pk" PRIMARY KEY("workspace_id","user_id","week_start")
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "document_review" ADD CONSTRAINT "document_review_document_id_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "document_review" ADD CONSTRAINT "document_review_knowledge_base_id_knowledge_base_id_fk" FOREIGN KEY ("knowledge_base_id") REFERENCES "public"."knowledge_base"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "document_review_digest" ADD CONSTRAINT "document_review_digest_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "document_review_digest" ADD CONSTRAINT "document_review_digest_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_review_requested_at_idx" ON "document_review" USING btree ("requested_at") WHERE "document_review"."requested_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_review_kb_archived_idx" ON "document_review" USING btree ("knowledge_base_id","archived_at","document_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_review_digest_user_idx" ON "document_review_digest" USING btree ("user_id");--> statement-breakpoint
-- migration-safe: one partial index built concurrently on document; additive, and the deployed app neither reads nor depends on it.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('doc_upload_review_idx_failed_0519')
      AND (indisvalid OR indrelid <> to_regclass('document'))
  ) THEN
    RAISE EXCEPTION 'Refusing to drop unexpected recovery index doc_upload_review_idx_failed_0519';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('doc_upload_review_idx')
      AND indrelid = to_regclass('document') AND NOT indisvalid
  ) THEN
    ALTER INDEX "doc_upload_review_idx" RENAME TO "doc_upload_review_idx_failed_0519";
  END IF;
END $$;--> statement-breakpoint
COMMIT;--> statement-breakpoint
SET lock_timeout = 0;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "doc_upload_review_idx_failed_0519";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "doc_upload_review_idx" ON "document" USING btree ("knowledge_base_id","uploaded_at") WHERE "document"."connector_id" IS NULL AND "document"."archived_at" IS NULL AND "document"."deleted_at" IS NULL;--> statement-breakpoint
SET lock_timeout = '5s';
