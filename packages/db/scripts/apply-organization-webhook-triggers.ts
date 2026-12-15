import { createLogger } from '@sim/logger'
import postgres from 'postgres'

/**
 * Push-managed databases (local, dev and the `push` integration path run `db:push`, which runs
 * this after every push) never receive the raw SQL that versioned migrations install, so
 * workspace membership changes would emit no organization webhook events there. This applies the
 * current `enqueue_organization_webhook_event` function and the `permissions` triggers that call
 * it, from migration `0507_organization_webhooks.sql`, idempotently. On a migrated database every
 * statement replaces an object with its identical self.
 */
const logger = createLogger('OrganizationWebhookTriggers')

const url = process.env.DATABASE_URL
if (!url) {
  throw new Error('Missing DATABASE_URL')
}

const sql = postgres(url, {
  max: 1,
  connect_timeout: 10,
  max_lifetime: null,
  onnotice: () => undefined,
  connection: { application_name: 'sim-organization-webhook-triggers' },
})

const TRIGGER_SQL = `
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

DROP TRIGGER IF EXISTS permissions_organization_webhook_insert_trigger ON permissions;
CREATE TRIGGER permissions_organization_webhook_insert_trigger
    AFTER INSERT ON permissions
    FOR EACH ROW
    WHEN (NEW.entity_type = 'workspace')
    EXECUTE FUNCTION organization_webhook_workspace_member_change();

DROP TRIGGER IF EXISTS permissions_organization_webhook_delete_trigger ON permissions;
CREATE TRIGGER permissions_organization_webhook_delete_trigger
    AFTER DELETE ON permissions
    FOR EACH ROW
    WHEN (OLD.entity_type = 'workspace')
    EXECUTE FUNCTION organization_webhook_workspace_member_change();
`

try {
  // One transaction, so a concurrent membership change never sees the triggers half installed.
  await sql.begin((tx) => tx.unsafe(TRIGGER_SQL))
  logger.info('Organization webhook triggers applied')
} finally {
  await sql.end()
}
