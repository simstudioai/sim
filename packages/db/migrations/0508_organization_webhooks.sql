-- Organization webhooks (SIM-1247): endpoints an organization registers, the events it emits, and
-- each event's deliveries, plus the function that records an event and the `permissions` triggers
-- that call it for workspace membership changes. `scripts/apply-organization-webhook-triggers.ts`
-- reads the function and trigger statements below, from the first function to COMMIT, and applies
-- them to push-managed databases.
--
-- Additive: three new tables, three new functions, and two new statement triggers on `permissions`
-- that write only to the new tables and `outbox_event`. The deployed app never reads the new
-- tables, and the triggers record nothing until an organization registers an endpoint.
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
	"drain_locked_until" timestamp,
	"last_success_at" timestamp,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "organization_webhook_endpoint_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "organization_webhook_endpoint_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action,
	CONSTRAINT "organization_webhook_endpoint_status_check" CHECK ("organization_webhook_endpoint"."status" in ('active', 'disabled')),
	CONSTRAINT "organization_webhook_endpoint_disabled_state_check" CHECK (("organization_webhook_endpoint"."status" = 'active' and "organization_webhook_endpoint"."disabled_reason" is null and "organization_webhook_endpoint"."disabled_at" is null) or ("organization_webhook_endpoint"."status" = 'disabled' and "organization_webhook_endpoint"."disabled_reason" is not null and "organization_webhook_endpoint"."disabled_reason" in ('manual', 'failing') and "organization_webhook_endpoint"."disabled_at" is not null))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "organization_webhook_event" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "organization_webhook_delivery" (
	"id" text PRIMARY KEY NOT NULL,
	"event_id" text NOT NULL,
	"endpoint_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"event_created_at" timestamp NOT NULL,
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
CREATE INDEX IF NOT EXISTS "organization_webhook_delivery_pending_queue_idx" ON "organization_webhook_delivery" USING btree ("endpoint_id","event_created_at","event_id","created_at","id") WHERE "organization_webhook_delivery"."status" = 'pending';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_webhook_delivery_endpoint_created_idx" ON "organization_webhook_delivery" USING btree ("endpoint_id","created_at" DESC NULLS LAST,"id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_webhook_endpoint_org_created_idx" ON "organization_webhook_endpoint" USING btree ("organization_id","created_at","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_webhook_endpoint_active_org_idx" ON "organization_webhook_endpoint" USING btree ("organization_id") WHERE "organization_webhook_endpoint"."status" = 'active';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_webhook_event_org_created_idx" ON "organization_webhook_event" USING btree ("organization_id","created_at","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "organization_webhook_event_created_idx" ON "organization_webhook_event" USING btree ("created_at");--> statement-breakpoint

-- Records one event for an organization, in the caller's transaction, when at least one of its
-- active endpoints subscribes to the type; otherwise does nothing and returns NULL. The outbox row
-- is the one `enqueueOutboxEvent` writes for `organization-webhook.fanout`, with a deterministic id
-- so each event is fanned out once, and the delivery rows' attempt budget (50), so an outage of
-- several hours delays the fan-out instead of dead-lettering it.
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
        50,
        v_created_at
    );

    RETURN v_id;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

-- Workspace membership is a `permissions` row with entity_type 'workspace': inserting one adds a
-- member and deleting one (including the cascade from deleting the user) removes one. A
-- permission-level UPDATE emits nothing, and a row an ON CONFLICT clause skips is not in the
-- transition table. Statement-level, so one set-based query per statement keeps only the rows of
-- organizations with an active subscribed endpoint before any event is recorded.
CREATE OR REPLACE FUNCTION organization_webhook_workspace_members_added()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM enqueue_organization_webhook_event(
        w.organization_id,
        'workspace.member.added',
        jsonb_build_object(
            'workspaceId', r.entity_id,
            'userId', r.user_id,
            'permission', r.permission_type::text
        )
    )
    FROM new_rows r
    JOIN workspace w ON w.id = r.entity_id
    WHERE r.entity_type = 'workspace'
      AND EXISTS (
          SELECT 1 FROM organization_webhook_endpoint e
          WHERE e.organization_id = w.organization_id
            AND e.status = 'active'
            AND 'workspace.member.added' = ANY (e.event_types)
      );
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION organization_webhook_workspace_members_removed()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM enqueue_organization_webhook_event(
        w.organization_id,
        'workspace.member.removed',
        jsonb_build_object('workspaceId', r.entity_id, 'userId', r.user_id)
    )
    FROM old_rows r
    JOIN workspace w ON w.id = r.entity_id
    WHERE r.entity_type = 'workspace'
      AND EXISTS (
          SELECT 1 FROM organization_webhook_endpoint e
          WHERE e.organization_id = w.organization_id
            AND e.status = 'active'
            AND 'workspace.member.removed' = ANY (e.event_types)
      );
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

-- CREATE OR REPLACE TRIGGER (PostgreSQL 14+) takes SHARE ROW EXCLUSIVE on `permissions`, which
-- leaves reads running; DROP TRIGGER would take ACCESS EXCLUSIVE.
CREATE OR REPLACE TRIGGER permissions_organization_webhook_insert_trigger
    AFTER INSERT ON permissions
    REFERENCING NEW TABLE AS new_rows
    FOR EACH STATEMENT
    EXECUTE FUNCTION organization_webhook_workspace_members_added();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER permissions_organization_webhook_delete_trigger
    AFTER DELETE ON permissions
    REFERENCING OLD TABLE AS old_rows
    FOR EACH STATEMENT
    EXECUTE FUNCTION organization_webhook_workspace_members_removed();
--> statement-breakpoint

COMMIT;
