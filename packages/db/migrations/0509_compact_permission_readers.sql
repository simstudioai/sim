CREATE TABLE "knowledge_connector_permission_import_readers" (
	"import_id" text NOT NULL,
	"project_path" text NOT NULL,
	"group_key" text NOT NULL,
	"user_ids" text[] NOT NULL,
	CONSTRAINT "kcpir_pk" PRIMARY KEY("import_id","project_path")
);
--> statement-breakpoint
ALTER TABLE "knowledge_connector_permission_import" ADD COLUMN "reader_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "knowledge_connector_permission_import_readers" ADD CONSTRAINT "knowledge_connector_permission_import_readers_import_id_knowledge_connector_permission_import_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."knowledge_connector_permission_import"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "kcpir_group_idx" ON "knowledge_connector_permission_import_readers" USING btree ("import_id","group_key");--> statement-breakpoint
CREATE INDEX "kcpir_reader_idx" ON "knowledge_connector_permission_import_readers" USING gin ("user_ids");