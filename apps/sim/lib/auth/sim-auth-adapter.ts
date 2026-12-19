import * as schema from '@sim/db/schema'
import { toRecord } from '@sim/utils/object'
import type { BetterAuthOptions } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError, setShouldSkipSessionRefresh } from 'better-auth/api'
import { and, eq } from 'drizzle-orm'
import { getAuthPool, runWithAuthDatabase } from '@/lib/auth/database-context'
import {
  assertNotVerifiedMeanwhile,
  endAccessFromBeforeVerification,
  lockUnverifiedEmail,
  readRequestProof,
  rememberEndedAccess,
  rememberProvenUser,
  rememberSignedInAccount,
  rememberSignedInIdentity,
  rememberUnverifiedUser,
  startedUnverified,
} from '@/lib/auth/first-verification'
import {
  type AuthDatabase,
  guardOAuthProviderWrites,
} from '@/lib/auth/oauth-provider-adapter-guard'
import { lockSsoProvider } from '@/lib/auth/sso/provider-lock'
import { guardSubscriptionPlanWrites } from '@/lib/auth/stripe-adapter-guard'
import type { DbTransaction } from '@/lib/db/types'

type BetterAuthAdapter = ReturnType<ReturnType<typeof drizzleAdapter>>
type TransactionAdapter = Omit<BetterAuthAdapter, 'transaction'>
type CreateInput = Parameters<BetterAuthAdapter['create']>[0]
type UpdateInput = Parameters<BetterAuthAdapter['update']>[0]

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

/**
 * Notes how a request signs in, for the first verification of the account's email. Better Auth reads
 * the account, alone or joined to a provider account or session, before it lets anyone in. It stores
 * a provider account's tokens, on a new row or the existing one, before it marks the address the
 * provider vouched for verified.
 */
function rememberSignIn(adapter: BetterAuthAdapter): BetterAuthAdapter {
  /** Better Auth finds a provider's person by the account's provider and id, before anything else. */
  const rememberIdentity = async (input: Parameters<BetterAuthAdapter['findOne']>[0]) => {
    if (input.model !== 'account') return
    const value = (field: string) => input.where.find((clause) => clause.field === field)?.value
    const providerId = value('providerId')
    const accountId = value('accountId')
    if (typeof providerId === 'string' && typeof accountId === 'string') {
      await rememberSignedInIdentity({ providerId, accountId })
    }
  }
  const rememberUser = async <R>(model: string, read: Promise<R>): Promise<R> => {
    const row = await read
    const found = toRecord(model === 'user' ? row : toRecord(row).user)
    if (found.emailVerified === false && typeof found.id === 'string') {
      await rememberUnverifiedUser(found.id)
    }
    return row
  }
  const rememberAccount = async <R>(model: string, write: Promise<R>): Promise<R> => {
    const row = await write
    const { id } = toRecord(row)
    if (model === 'account' && typeof id === 'string') await rememberSignedInAccount(id)
    return row
  }
  return {
    ...adapter,
    findOne: async (input) => {
      await rememberIdentity(input)
      return rememberUser(input.model, adapter.findOne(input))
    },
    create: (input) =>
      rememberUser(input.model, rememberAccount(input.model, adapter.create(input))),
    update: (input) => rememberAccount(input.model, adapter.update(input)),
  }
}

function marksEmailVerified(input: UpdateInput): boolean {
  return input.model === 'user' && input.update.emailVerified === true
}

/** Whether a write opens a session for a sign-in that a first verification may have overtaken. */
async function opensUnprovenSession(input: CreateInput): Promise<boolean> {
  return input.model === 'session' && (await startedUnverified(input.data.userId))
}

function createGuardedAdapter(options: BetterAuthOptions, database: AuthDatabase) {
  const base = drizzleAdapter(database, {
    provider: 'pg',
    schema,
    transaction: false,
  })(options)
  return throttleSessionSlides(
    rememberSignIn(guardSubscriptionPlanWrites(guardOAuthProviderWrites(base, database)))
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
      if (await opensUnprovenSession(input)) {
        await assertNotVerifiedMeanwhile(tx, input.data.userId)
      }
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
    update: async <T>(input: UpdateInput) => {
      if (!marksEmailVerified(input)) return guarded.update<T>(input)
      const target = await guarded.findOne<{ id: string }>({ model: 'user', where: input.where })
      const firstTime = target !== null && (await lockUnverifiedEmail(tx, target.id)) !== null
      const updated = await guarded.update<T>(input)
      if (firstTime) {
        const proof = await readRequestProof(tx, target.id)
        await rememberEndedAccess(await endAccessFromBeforeVerification(tx, target.id, proof))
      }
      if (target) await rememberProvenUser(target.id)
      return updated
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
    create: async (input) =>
      input.model === 'account' || (await opensUnprovenSession(input))
        ? transaction((tx) => tx.create(input))
        : guarded.create(input),
    update: (input) =>
      marksEmailVerified(input) ? transaction((tx) => tx.update(input)) : guarded.update(input),
    transaction,
  }
}
