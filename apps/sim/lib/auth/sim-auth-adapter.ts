import { getCurrentAuthContext } from '@better-auth/core/context'
import * as schema from '@sim/db/schema'
import { withUnreadableAsNull } from '@sim/db/sealed-text'
import { normalizeEmail } from '@sim/utils/string'
import type { BetterAuthOptions } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError, setShouldSkipSessionRefresh } from 'better-auth/api'
import { and, eq } from 'drizzle-orm'
import { getAuthPool, runWithAuthDatabase } from '@/lib/auth/database-context'
import {
  type FirstVerificationProof,
  passwordProofCookie,
  revokeAccessBeforeFirstVerification,
} from '@/lib/auth/first-verification'
import {
  type AuthDatabase,
  guardOAuthProviderWrites,
} from '@/lib/auth/oauth-provider-adapter-guard'
import { lockSsoProvider } from '@/lib/auth/sso/provider-lock'
import { guardSubscriptionPlanWrites } from '@/lib/auth/stripe-adapter-guard'
import type { DbTransaction } from '@/lib/db/types'
import { isEmailVerificationEffectivelyEnabled } from '@/lib/messaging/email/verification'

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

/**
 * How the request marking `userId` verified proved the address. A provider's callback is a new
 * sign-in. Anything else was done from the account's own session when
 * the request carries one. Without one it is a new sign-in by email: the password stays only when
 * this browser just proved it ({@link passwordProofCookie}), since an unverified account's
 * password sign-in makes no session.
 */
async function readFirstVerificationProof(
  database: AuthDatabase,
  userId: string
): Promise<FirstVerificationProof> {
  const context = await getCurrentAuthContext().catch(() => null)
  const path = context?.path ?? ''
  const providerId = context?.params?.id ?? context?.params?.providerId
  if (path.includes('/callback/') && typeof providerId === 'string') {
    return { kind: 'sign-in', providerId }
  }
  const readSigned = (name: string) =>
    context?.getSignedCookie?.(name, context.context.secret).catch(() => null) ?? null
  const token = context ? await readSigned(context.context.authCookies.sessionToken.name) : null
  const [current] = token
    ? await database
        .select({ id: schema.session.id })
        .from(schema.session)
        .where(and(eq(schema.session.token, token), eq(schema.session.userId, userId)))
        .limit(1)
    : []
  if (current) return { kind: 'session', sessionId: current.id }
  const provenPassword = (await readSigned(passwordProofCookie().name)) === userId
  return { kind: 'sign-in', providerId: provenPassword ? 'credential' : null }
}

/**
 * Every Better Auth write that marks an account verified passes here, with the account it
 * targets. The first such write for an account first takes back the access it gathered while
 * unverified (see {@link revokeAccessBeforeFirstVerification}) and marks it verified in the same
 * transaction, so a second verification that overlaps it finds the account verified and takes
 * nothing. A write that also changes the email proves a different address, and is left alone.
 */
function revokeAccessOnFirstVerification(
  adapter: BetterAuthAdapter,
  database: AuthDatabase
): BetterAuthAdapter {
  return {
    ...adapter,
    update: async (input) => {
      const changes = input.update as { emailVerified?: unknown; email?: unknown }
      const [target] = input.where
      if (
        input.model !== 'user' ||
        changes.emailVerified !== true ||
        input.where.length !== 1 ||
        (target.operator ?? 'eq') !== 'eq' ||
        typeof target.value !== 'string' ||
        (target.field !== 'id' && target.field !== 'email') ||
        !isEmailVerificationEffectivelyEnabled()
      ) {
        return adapter.update(input)
      }
      const [owner] = await database
        .select({ id: schema.user.id, email: schema.user.email })
        .from(schema.user)
        .where(
          target.field === 'id'
            ? eq(schema.user.id, target.value)
            : eq(schema.user.email, normalizeEmail(target.value))
        )
        .limit(1)
      const keepsEmail =
        typeof changes.email !== 'string' ||
        normalizeEmail(changes.email) === normalizeEmail(owner?.email ?? '')
      if (owner && keepsEmail) {
        const proof = await readFirstVerificationProof(database, owner.id)
        await database.transaction(async (tx) => {
          if (await revokeAccessBeforeFirstVerification(tx, owner.id, proof)) {
            await tx
              .update(schema.user)
              .set({ emailVerified: true, updatedAt: new Date() })
              .where(eq(schema.user.id, owner.id))
          }
        })
      }
      return adapter.update(input)
    },
  }
}

/**
 * Better Auth loads whole account rows to sign in, link and list, and reads the row back after each
 * write, so one stored token that does not open would lock its owner out of all of them. Its
 * `/refresh-token` and `/get-access-token` endpoints write the ID token they read back, which would
 * replace an unreadable one with null, so the auth route must keep refusing them.
 */
const authSchema = { ...schema, account: withUnreadableAsNull(schema.account) }

function createGuardedAdapter(options: BetterAuthOptions, database: AuthDatabase) {
  const base = drizzleAdapter(database, {
    provider: 'pg',
    schema: authSchema,
    transaction: false,
  })(options)
  return throttleSessionSlides(
    revokeAccessOnFirstVerification(
      guardSubscriptionPlanWrites(guardOAuthProviderWrites(base, database)),
      database
    )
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
