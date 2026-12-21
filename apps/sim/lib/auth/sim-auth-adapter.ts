import * as schema from '@sim/db/schema'
import type { BetterAuthOptions } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError, setShouldSkipSessionRefresh } from 'better-auth/api'
import { and, eq } from 'drizzle-orm'
import { getAuthPool, runWithAuthDatabase } from '@/lib/auth/database-context'
import {
  type AuthDatabase,
  guardOAuthProviderWrites,
} from '@/lib/auth/oauth-provider-adapter-guard'
import { lockSsoProvider } from '@/lib/auth/sso/provider-lock'
import { guardSubscriptionPlanWrites } from '@/lib/auth/stripe-adapter-guard'
import type { DbTransaction } from '@/lib/db/types'

type BetterAuthAdapter = ReturnType<ReturnType<typeof drizzleAdapter>>
type TransactionAdapter = Omit<BetterAuthAdapter, 'transaction'>

/**
 * The least time between two slides of one session's expiry. Better Auth slides a session on any
 * read once its expiry is under `expiresIn - updateAge` away, and a session policy's clamp keeps it
 * there, so without this every read would rewrite the row and re-send the cookie. An hour keeps
 * idle timeouts accurate to the hour and leaves daily-slid 30-day sessions unchanged.
 */
const SESSION_REFRESH_INTERVAL_MS = 60 * 60 * 1000

/**
 * Skips the slide of a session created or slid within the refresh interval. Better Auth decides
 * whether to slide right after it loads the session by its token, so the decision reads `updatedAt`
 * from that load instead of reading the row a second time. Skipping only spares a slide, and the
 * skip lasts for the current request alone.
 */
function throttleSessionSlides(adapter: BetterAuthAdapter): BetterAuthAdapter {
  return {
    ...adapter,
    findOne: async <T>(data: Parameters<BetterAuthAdapter['findOne']>[0]) => {
      if (data.model !== 'session') return adapter.findOne<T>(data)
      const row = await adapter.findOne<T>(data)
      const updatedAt = (row as { updatedAt?: unknown } | null)?.updatedAt
      if (
        updatedAt instanceof Date &&
        Date.now() - updatedAt.getTime() < SESSION_REFRESH_INTERVAL_MS
      ) {
        try {
          await setShouldSkipSessionRefresh(true)
        } catch {
          // Outside a Better Auth request there is no slide to skip.
        }
      }
      return row
    },
  }
}

function createGuardedAdapter(options: BetterAuthOptions, database: AuthDatabase) {
  const base = drizzleAdapter(database, {
    provider: 'pg',
    schema,
    transaction: false,
  })(options)
  return throttleSessionSlides(
    guardSubscriptionPlanWrites(guardOAuthProviderWrites(base, database))
  )
}

function createTransactionAdapter(
  options: BetterAuthOptions,
  tx: DbTransaction
): TransactionAdapter {
  const guarded = createGuardedAdapter(options, tx)
  const { transaction: _transaction, ...surface } = guarded
  return {
    ...surface,
    create: async (input) => {
      if (input.model === 'account' && typeof input.data.providerId === 'string') {
        const [provider] = await tx
          .select({ id: schema.ssoProvider.id })
          .from(schema.ssoProvider)
          .where(eq(schema.ssoProvider.providerId, input.data.providerId))
          .limit(1)
        if (provider) {
          await lockSsoProvider(tx, input.data.providerId)
          const [current] = await tx
            .select({ id: schema.ssoProvider.id })
            .from(schema.ssoProvider)
            .where(
              and(
                eq(schema.ssoProvider.id, provider.id),
                eq(schema.ssoProvider.providerId, input.data.providerId)
              )
            )
            .limit(1)
          if (!current) throw new APIError('NOT_FOUND', { message: 'SSO provider not found' })
        }
      }
      return guarded.create(input)
    },
  }
}

/**
 * Builds every Better Auth adapter surface, including transactional callbacks,
 * with Sim's write invariants applied to the actual Drizzle connection in use.
 */
export function createSimAuthAdapter(
  options: BetterAuthOptions,
  database: AuthDatabase = getAuthPool()
): BetterAuthAdapter {
  const guarded = createGuardedAdapter(options, database)
  const transaction: BetterAuthAdapter['transaction'] = (callback) =>
    database.transaction(async (tx) => {
      const surface = createTransactionAdapter(options, tx)
      return runWithAuthDatabase(tx, () => callback(surface))
    })
  return {
    ...guarded,
    create: (input) =>
      input.model === 'account' ? transaction((tx) => tx.create(input)) : guarded.create(input),
    transaction,
  }
}
