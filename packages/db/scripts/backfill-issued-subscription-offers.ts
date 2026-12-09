import { backfillIssuedSubscriptionOffers } from '@sim/db/script-migrations/0038_backfill_issued_subscription_offers'
import { createLogger } from '@sim/logger'
import postgres from 'postgres'

/**
 * Second pass of script migration 0038, run once the release before offers has drained: copies
 * owner claims that release created, accepted or revoked after the migrate step. Idempotent.
 * Refuses without `--previous-release-drained`:
 * `bun run db:backfill-issued-subscription-offers -- --previous-release-drained`.
 * Remove in SIM-941.
 */
const logger = createLogger('IssuedSubscriptionOfferBackfill', { enabled: true, logLevel: 'INFO' })

/** The operator's acknowledgement that the release before offers has drained (SIM-941). */
const DRAINED_FLAG = '--previous-release-drained'
if (!process.argv.includes(DRAINED_FLAG)) {
  throw new Error(
    `Refusing to backfill: pass ${DRAINED_FLAG} once the release before offers has fully drained (SIM-941). Run before that and its owner claims can still change after this pass.`
  )
}

const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL
if (!url) throw new Error('Missing MIGRATION_DATABASE_URL or DATABASE_URL')

/**
 * The pass reads and writes unqualified tables, so a URL-supplied path cannot redirect it: the
 * path is pinned, and `options` is dropped because `-c search_path=...` in it would override the
 * pin. The connection's schema is checked before anything runs.
 */
const databaseUrl = new URL(url)
databaseUrl.searchParams.delete('options')
databaseUrl.searchParams.set('search_path', 'public, pg_temp')

const sql = postgres(databaseUrl.toString(), {
  max: 1,
  prepare: false,
  connect_timeout: 10,
  max_lifetime: null,
  connection: { application_name: 'sim-issued-subscription-offer-backfill' },
})

try {
  const [schema] = await sql<{ schema: string | null }[]>`select current_schema() as schema`
  if (schema?.schema !== 'public') {
    throw new Error(
      `Refusing to backfill: the connection's schema is ${schema?.schema ?? 'unset'}, not public`
    )
  }
  const result = await backfillIssuedSubscriptionOffers(sql)
  logger.info('Issued subscription offer backfill finished', result)
} finally {
  await sql.end()
}
