-- Organization webhooks (SIM-1247): endpoints an organization registers, the events it emits, and
-- each event's deliveries, plus the function that records an event and the `permissions` triggers
-- that call it for workspace membership changes. `scripts/apply-organization-webhook-triggers.ts`
-- installs the same function and triggers on push-managed databases; keep the two in step.
--
-- Additive: three new tables, two new functions, and two new row triggers on `permissions` that
-- write only to the new tables and `outbox_event`. The deployed app never reads the new tables, and
-- the triggers do nothing until an organization registers an endpoint.
--
-- An earlier migration in the same deploy may COMMIT the runner's batch transaction, so this one
-- opens its own: the triggers never exist without the tables and function they write to. Every
-- statement is also replay-safe, in case the runner stops after the COMMIT and before journaling.
BEGIN;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "organization_webhook_endpoint" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"url" text NOT NULL,
	"description" text,
	"event_types" text[] NOT NULL,
	"encrypted_secret" text NOT NULL,
	"previous_encrypted_secret" text,
	"previous_secret_expires_at" timestamp,
	"secret_rotated_at" timestamp,
	"status" text DEFAULT 'active' NOT NULL,
	"disabled_reason" text,
	"disabled_at" timestamp,
	"failing_since" timestamp,
	"last_success_at" timestamp,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "organization_webhook_endpoint_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "organization_webhook_endpoint_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action,
	CONSTRAINT "organization_webhook_endpoint_status_check" CHECK ("organization_webhook_endpoint"."status" in ('active', 'disabled')),
	CONSTRAINT "organization_webhook_endpoint_disabled_state_check" CHECK (("organization_webhook_endpoint"."status" = 'active' and "organization_webhook_endpoint"."disabled_reason" is null and "organization_webhook_endpoint"."disabled_at" is null) or ("organization_webhook_endpoint"."status" = 'disabled' and "organization_webhook_endpoint"."disabled_reason" in ('manual', 'failing') and "organization_webhook_endpoint"."disabled_at" is not null))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "organization_webhook_event" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "organization_webhook_event_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "organization_webhook_delivery" (
	"id" text PRIMARY KEY NOT NULL,
	"event_id" text NOT NULL,
	"endpoint_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp,
	"expires_at" timestamp NOT NULL,
	"last_attempt_at" timestamp,
	"last_response_status" integer,
	"last_error" text,
	"completed_at" timestamp,
	"redelivery_of_id" text,
	"requested_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "organization_webhook_delivery_event_id_organization_webhook_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."organization_webhook_event"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "organization_webhook_delivery_endpoint_id_organization_webhook_endpoint_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "public"."organization_webhook_endpoint"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "organization_webhook_delivery_redelivery_of_id_organization_webhook_delivery_id_fk" FOREIGN KEY ("redelivery_of_id") REFERENCES "public"."organization_webhook_delivery"("id") ON DELETE set null ON UPDATE no action,
	CONSTRAINT "organization_webhook_delivery_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action,
	CONSTRAINT "organization_webhook_delivery_status_check" CHECK ("organization_webhook_delivery"."status" in ('pending', 'succeeded', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "organization_webhook_delivery_fan_out_unique" ON "organization_webhook_delivery" USING btree ("event_id","endpoint_id") WHERE "organization_webhook_delivery"."redelivery_of_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "organization_webhook_delivery_pending_unique" ON "organization_webhook_delivery" USING btree ("event_id","endpoint_id") WHERE "organization_webhook_delivery"."status" = 'pending';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_webhook_delivery_event_idx" ON "organization_webhook_delivery" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_webhook_delivery_endpoint_created_idx" ON "organization_webhook_delivery" USING btree ("endpoint_id","created_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_webhook_endpoint_org_created_idx" ON "organization_webhook_endpoint" USING btree ("organization_id","created_at","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_webhook_endpoint_active_org_idx" ON "organization_webhook_endpoint" USING btree ("organization_id") WHERE "organization_webhook_endpoint"."status" = 'active';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_webhook_event_org_created_idx" ON "organization_webhook_event" USING btree ("organization_id","created_at","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_webhook_event_created_idx" ON "organization_webhook_event" USING btree ("created_at");--> statement-breakpoint

-- Records one event for an organization, in the caller's transaction, when at least one of its
-- active endpoints subscribes to the type; otherwise does nothing and returns NULL. The outbox row
-- is the one `enqueueOutboxEvent` writes for `organization-webhook.fanout`, with a deterministic id
-- so each event is fanned out once.
CREATE OR REPLACE FUNCTION enqueue_organization_webhook_event(
    p_organization_id text,
    p_type text,
    p_data jsonb
)
RETURNS text AS $$
DECLARE
    v_id text;
    v_created_at timestamp := now() AT TIME ZONE 'UTC';
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM organization_webhook_endpoint
        WHERE organization_id = p_organization_id
          AND status = 'active'
          AND p_type = ANY (event_types)
    ) THEN
        RETURN NULL;
    END IF;

    v_id := 'evt_' || replace(gen_random_uuid()::text, '-', '');

    INSERT INTO organization_webhook_event (id, organization_id, type, payload, created_at)
    VALUES (
        v_id,
        p_organization_id,
        p_type,
        jsonb_build_object(
            'id', v_id,
            'type', p_type,
            'createdAt', to_char(v_created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'organizationId', p_organization_id,
            'data', p_data
        ),
        v_created_at
    );

    INSERT INTO outbox_event (id, event_type, payload, max_attempts, available_at)
    VALUES (
        'organization-webhook.fanout:' || v_id,
        'organization-webhook.fanout',
        json_build_object('eventId', v_id),
        10,
        v_created_at
    );

    RETURN v_id;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

-- Workspace membership is a `permissions` row with entity_type 'workspace': inserting one adds a
-- member and deleting one (including the cascade from deleting the user) removes one. A
-- permission-level UPDATE emits nothing, and a row an ON CONFLICT clause skips never fires.
CREATE OR REPLACE FUNCTION organization_webhook_workspace_member_change()
RETURNS TRIGGER AS $$
DECLARE
    v_organization_id text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT organization_id INTO v_organization_id FROM workspace WHERE id = NEW.entity_id;
        IF v_organization_id IS NOT NULL THEN
            PERFORM enqueue_organization_webhook_event(
                v_organization_id,
                'workspace.member.added',
                jsonb_build_object(
                    'workspaceId', NEW.entity_id,
                    'userId', NEW.user_id,
                    'permission', NEW.permission_type::text
                )
            );
        END IF;
    ELSE
        SELECT organization_id INTO v_organization_id FROM workspace WHERE id = OLD.entity_id;
        IF v_organization_id IS NOT NULL THEN
            PERFORM enqueue_organization_webhook_event(
                v_organization_id,
                'workspace.member.removed',
                jsonb_build_object('workspaceId', OLD.entity_id, 'userId', OLD.user_id)
            );
        END IF;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

DROP TRIGGER IF EXISTS permissions_organization_webhook_insert_trigger ON permissions;--> statement-breakpoint
CREATE TRIGGER permissions_organization_webhook_insert_trigger
    AFTER INSERT ON permissions
    FOR EACH ROW
    WHEN (NEW.entity_type = 'workspace')
    EXECUTE FUNCTION organization_webhook_workspace_member_change();
--> statement-breakpoint
DROP TRIGGER IF EXISTS permissions_organization_webhook_delete_trigger ON permissions;--> statement-breakpoint
CREATE TRIGGER permissions_organization_webhook_delete_trigger
    AFTER DELETE ON permissions
    FOR EACH ROW
    WHEN (OLD.entity_type = 'workspace')
    EXECUTE FUNCTION organization_webhook_workspace_member_change();
--> statement-breakpoint

COMMIT;
