CREATE TABLE "workspace_file_comment" (
	"id" text PRIMARY KEY NOT NULL,
	"thread_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"author_id" text,
	"body" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"edited_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "workspace_file_comment_thread" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"file_id" text NOT NULL,
	"anchor" jsonb NOT NULL,
	"created_by" text,
	"resolved_at" timestamp,
	"resolved_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workspace_file_comment" ADD CONSTRAINT "workspace_file_comment_thread_id_workspace_file_comment_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."workspace_file_comment_thread"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_file_comment" ADD CONSTRAINT "workspace_file_comment_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_file_comment" ADD CONSTRAINT "workspace_file_comment_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_file_comment_thread" ADD CONSTRAINT "workspace_file_comment_thread_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_file_comment_thread" ADD CONSTRAINT "workspace_file_comment_thread_file_id_workspace_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."workspace_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_file_comment_thread" ADD CONSTRAINT "workspace_file_comment_thread_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_file_comment_thread" ADD CONSTRAINT "workspace_file_comment_thread_resolved_by_user_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workspace_file_comment_thread_id_created_idx" ON "workspace_file_comment" USING btree ("thread_id","created_at");--> statement-breakpoint
CREATE INDEX "workspace_file_comment_workspace_id_idx" ON "workspace_file_comment" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "workspace_file_comment_thread_file_created_idx" ON "workspace_file_comment_thread" USING btree ("file_id","created_at");--> statement-breakpoint
CREATE INDEX "workspace_file_comment_thread_workspace_id_idx" ON "workspace_file_comment_thread" USING btree ("workspace_id");