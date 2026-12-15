import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createLogger } from '@sim/logger'
import postgres from 'postgres'

/**
 * Push-managed databases (local, dev and the `push` integration path run `db:push`, which runs
 * this after every push) never receive the raw SQL that versioned migrations install, so
 * workspace membership changes would emit no organization webhook events there. This applies the
 * current `enqueue_organization_webhook_event` function and the `permissions` triggers that call
 * it, read from migration `0507_organization_webhooks.sql`, idempotently. On a migrated database every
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

/**
 * The function and trigger statements of the migration, read from it so the two cannot drift:
 * everything from the first function to the migration's closing COMMIT.
 */
function readTriggerSql(): string {
  const migration = readFileSync(
    fileURLToPath(new URL('../migrations/0507_organization_webhooks.sql', import.meta.url)),
    'utf8'
  )
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION enqueue_organization_webhook_event')
  const end = migration.lastIndexOf('COMMIT;')
  if (start === -1 || end < start) {
    throw new Error('0507_organization_webhooks.sql no longer has the expected trigger section')
  }
  return migration.slice(start, end).replaceAll('--> statement-breakpoint', '')
}

try {
  // One transaction, so a concurrent membership change never sees the triggers half installed.
  await sql.begin((tx) => tx.unsafe(readTriggerSql()))
  logger.info('Organization webhook triggers applied')
} finally {
  await sql.end()
}
