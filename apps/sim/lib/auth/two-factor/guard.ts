import { createHMAC } from '@better-auth/utils/hmac'
import { db } from '@sim/db'
import { twoFactor } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import type { BetterAuthPlugin } from 'better-auth'
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
  isAPIError,
  sessionMiddleware,
} from 'better-auth/api'
import { deleteSessionCookie } from 'better-auth/cookies'
import { generateRandomString } from 'better-auth/crypto'
import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  TWO_FACTOR_ISSUER,
  TWO_FACTOR_PAGE_PATH,
  TWO_FACTOR_REQUIRED_ERROR_CODE,
  TWO_FACTOR_REQUIRED_MESSAGE,
  TWO_FACTOR_SETUP_INCOMPLETE_ERROR_CODE,
} from '@/lib/auth/constants'
import { isSsoCallbackPath } from '@/lib/auth/sso/callback-provider'
import {
  isValidBackupCode,
  isValidTotpCode,
  mintEnrollment,
  type StoredTwoFactor,
} from '@/lib/auth/two-factor/codes'
import { getTwoFactorState, needsTwoFactorSetup } from '@/lib/auth/two-factor/policy'
import type { DbOrTx } from '@/lib/db/types'

const logger = createLogger('TwoFactorGuard')

/**
 * Cookie names, lifetimes and the verification-record layout of Better Auth's two-factor plugin.
 * A challenge minted here is completed by the plugin's own verify endpoints, so these must match
 * the plugin exactly; the integration test signs in through both to hold them together.
 */
const PENDING_CHALLENGE_COOKIE = 'two_factor'
const TRUSTED_DEVICE_COOKIE = 'trust_device'
const CHALLENGE_MAX_AGE_SECONDS = 10 * 60
const TWO_FACTOR_MODEL = 'twoFactor'

/** Consecutive failed step-up codes before the enrollment locks, matching the sign-in lockout. */
const STEP_UP_MAX_FAILED_ATTEMPTS = 10
const STEP_UP_LOCKOUT_MS = 15 * 60 * 1000

/**
 * Endpoints that prove a first factor and create a session from it. Each is challenged after it
 * runs: the session it created is deleted and the person continues at the two-factor page. The
 * plugin itself challenges `/sign-in/email` for users who have two-factor enabled; this guard adds
 * that path only for members who still have to enroll.
 */
const FIRST_FACTOR_PATHS = new Set([
  '/sign-in/email',
  '/sign-up/email',
  '/sign-in/email-otp',
  '/email-otp/verify-email',
  '/verify-email',
  '/sign-in/social',
  '/sign-in/oauth2',
  '/callback/:id',
  '/oauth2/callback/:providerId',
])

/** The plugin challenges these for enrolled users, and honors its trusted-device cookie there. */
const PLUGIN_CHALLENGED_PATHS = new Set(['/sign-in/email'])

const CONCRETE_CALLBACK_PATH = /^\/(?:callback|oauth2\/callback)\/[^/]+$/

function isFirstFactorPath(path: string): boolean {
  return (
    FIRST_FACTOR_PATHS.has(path) || CONCRETE_CALLBACK_PATH.test(path) || isSsoCallbackPath(path)
  )
}

/** Endpoints that create a session because a second factor was just proven. */
const SECOND_FACTOR_PATHS = new Set(['/two-factor/verify-totp', '/two-factor/verify-backup-code'])

/**
 * Endpoints that re-issue or hand over a session someone already holds: the desktop handoff,
 * platform-admin impersonation, a password change, and the plugin re-issuing the session after
 * two-factor is turned on or off.
 */
const DERIVED_SESSION_PATHS = new Set([
  '/one-time-token/verify',
  '/admin/impersonate-user',
  '/change-password',
  '/two-factor/enable',
  '/two-factor/disable',
])

/**
 * Refuses a session that would let a two-factor user, or a member who still has to enroll, skip
 * the second factor. Every endpoint that creates sessions is either challenged after it runs,
 * proves the second factor itself, or re-issues a session that already passed; an endpoint that
 * is none of these is refused rather than trusted, so a sign-in method added later cannot quietly
 * become a way around two-factor.
 *
 * A session created outside any endpoint has no path. The only such caller is the desktop handoff,
 * which mints a session for a browser that is already signed in.
 */
export async function assertTwoFactorAllowsSession(
  userId: string,
  path: string | undefined,
  executor: DbOrTx
): Promise<void> {
  if (!path) return
  if (isFirstFactorPath(path) || SECOND_FACTOR_PATHS.has(path) || DERIVED_SESSION_PATHS.has(path))
    return

  const state = await getTwoFactorState(userId, executor)
  if (!state.enabled && !needsTwoFactorSetup(state)) return

  logger.warn('Refusing a session from an endpoint that does not satisfy two-factor', {
    userId,
    path,
  })
  throw new APIError('FORBIDDEN', {
    code: TWO_FACTOR_REQUIRED_ERROR_CODE,
    message: TWO_FACTOR_REQUIRED_MESSAGE,
  })
}

type AuthMiddlewareContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0]
type NewSession = NonNullable<AuthMiddlewareContext['context']['newSession']>
type ChallengeKind = 'verify' | 'setup'

interface PendingChallenge {
  userId: string
}

interface StoredEnrollmentRow extends StoredTwoFactor {
  id: string
  verified?: boolean | null
}

/**
 * Builds the two-factor page URL a redirecting sign-in continues at. Only the path and query of
 * the original destination are kept, so the page can never be pointed at another origin.
 */
export function buildTwoFactorPageUrl(
  baseURL: string,
  destination: string | null,
  kind: ChallengeKind
): string {
  const page = new URL(TWO_FACTOR_PAGE_PATH, baseURL)
  if (destination) {
    try {
      const target = new URL(destination, baseURL)
      if (target.origin === page.origin) {
        page.searchParams.set('callbackUrl', `${target.pathname}${target.search}${target.hash}`)
      }
    } catch {}
  }
  if (kind === 'setup') page.searchParams.set('setup', '1')
  return page.toString()
}

/** The user a pending challenge belongs to, while the challenge is still live. */
async function readPendingChallenge(ctx: AuthMiddlewareContext): Promise<PendingChallenge | null> {
  const cookie = ctx.context.createAuthCookie(PENDING_CHALLENGE_COOKIE)
  const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret)
  if (!identifier) return null
  const record = await ctx.context.internalAdapter.findVerificationValue(identifier)
  if (!record || new Date(record.expiresAt).getTime() <= Date.now()) return null
  return { userId: record.value }
}

async function findEnrollment(
  ctx: AuthMiddlewareContext,
  userId: string
): Promise<StoredEnrollmentRow | null> {
  return ctx.context.adapter.findOne<StoredEnrollmentRow>({
    model: TWO_FACTOR_MODEL,
    where: [{ field: 'userId', value: userId }],
  })
}

/**
 * Whether the request carries the plugin's trusted-device cookie for this user. Mirrors the
 * plugin's check, without its rotation: the record still expires on the plugin's schedule.
 */
async function isTrustedDevice(ctx: AuthMiddlewareContext, userId: string): Promise<boolean> {
  const cookie = ctx.context.createAuthCookie(TRUSTED_DEVICE_COOKIE)
  const value = await ctx.getSignedCookie(cookie.name, ctx.context.secret)
  if (!value) return false
  const [token, identifier] = value.split('!')
  if (!token || !identifier) return false
  const expected = await createHMAC('SHA-256', 'base64urlnopad').sign(
    ctx.context.secret,
    `${userId}!${identifier}`
  )
  if (token !== expected) return false
  const record = await ctx.context.internalAdapter.findVerificationValue(identifier)
  return record?.value === userId && new Date(record.expiresAt).getTime() > Date.now()
}

/**
 * Converts a sign-in that just created a session into a pending challenge, exactly as the plugin
 * does for password sign-in: the session and its cookie are dropped, and a short-lived signed
 * cookie names the user until the second factor is proven. JSON endpoints answer with the plugin's
 * `twoFactorRedirect` shape; redirecting endpoints send the browser to the two-factor page.
 */
async function challenge(ctx: AuthMiddlewareContext, created: NewSession, kind: ChallengeKind) {
  const returned = ctx.context.returned
  const isRedirect = isAPIError(returned) && returned.statusCode === 302
  const destination = isRedirect ? (ctx.context.responseHeaders?.get('location') ?? null) : null

  deleteSessionCookie(ctx, true)
  await ctx.context.internalAdapter.deleteSession(created.session.token)
  ctx.context.setNewSession(null)

  const cookie = ctx.context.createAuthCookie(PENDING_CHALLENGE_COOKIE, {
    maxAge: CHALLENGE_MAX_AGE_SECONDS,
  })
  const identifier = `2fa-${generateRandomString(20)}`
  const expiresAt = new Date(Date.now() + CHALLENGE_MAX_AGE_SECONDS * 1000)
  await ctx.context.internalAdapter.createVerificationValue({
    value: created.user.id,
    identifier,
    expiresAt,
  })
  await ctx.context.internalAdapter.createVerificationValue({
    value: '0',
    identifier: `2fa-attempts-${identifier}`,
    expiresAt,
  })
  await ctx.setSignedCookie(cookie.name, identifier, ctx.context.secret, cookie.attributes)

  logger.info('Challenged a sign-in for a second factor', {
    userId: created.user.id,
    path: ctx.path,
    kind,
  })

  if (isRedirect) {
    throw ctx.redirect(buildTwoFactorPageUrl(ctx.context.baseURL, destination, kind))
  }
  return ctx.json({
    twoFactorRedirect: true,
    twoFactorMethods: kind === 'verify' ? ['totp'] : [],
    twoFactorSetupRequired: kind === 'setup',
  })
}

function readCode(body: unknown): string {
  if (!body || typeof body !== 'object' || !('code' in body)) return ''
  return typeof body.code === 'string' ? body.code.trim() : ''
}

/**
 * Requires a current authenticator or backup code before a signed-in user changes their second
 * factor, so a stolen session cannot remove or replace it. Failures count toward the same lockout
 * the plugin applies to sign-in codes.
 */
async function assertStepUpCode(
  ctx: AuthMiddlewareContext,
  enrollment: StoredEnrollmentRow
): Promise<void> {
  const [row] = await db
    .select({ lockedUntil: twoFactor.lockedUntil })
    .from(twoFactor)
    .where(eq(twoFactor.id, enrollment.id))
    .limit(1)
  if (row?.lockedUntil) {
    if (row.lockedUntil.getTime() > Date.now()) {
      throw new APIError('TOO_MANY_REQUESTS', {
        code: 'ACCOUNT_TEMPORARILY_LOCKED',
        message: 'Too many incorrect codes. Try again in a few minutes.',
      })
    }
    /** An expired lock starts a fresh budget, as the plugin's sign-in lockout does. */
    await db
      .update(twoFactor)
      .set({ failedVerificationCount: 0, lockedUntil: null })
      .where(eq(twoFactor.id, enrollment.id))
  }

  const code = readCode(ctx.body)
  const key = ctx.context.secretConfig
  const valid =
    code.length > 0 &&
    ((await isValidTotpCode(enrollment, code, key)) ||
      (await isValidBackupCode(enrollment, code, key)))

  if (valid) {
    await db
      .update(twoFactor)
      .set({ failedVerificationCount: 0, lockedUntil: null })
      .where(eq(twoFactor.id, enrollment.id))
    return
  }

  const [counted] = await db
    .update(twoFactor)
    .set({ failedVerificationCount: sql`${twoFactor.failedVerificationCount} + 1` })
    .where(eq(twoFactor.id, enrollment.id))
    .returning({ failed: twoFactor.failedVerificationCount })
  if ((counted?.failed ?? 0) >= STEP_UP_MAX_FAILED_ATTEMPTS) {
    await db
      .update(twoFactor)
      .set({ lockedUntil: new Date(Date.now() + STEP_UP_LOCKOUT_MS) })
      .where(eq(twoFactor.id, enrollment.id))
  }
  throw new APIError('UNAUTHORIZED', {
    code: 'INVALID_CODE',
    message: 'Enter a current code from your authenticator app, or a backup code.',
  })
}

const STEP_UP_PATHS = new Set([
  '/two-factor/enable',
  '/two-factor/disable',
  '/two-factor/generate-backup-codes',
])

/**
 * Sim's half of two-factor authentication, registered after Better Auth's plugin. The plugin owns
 * enrollment, codes and the password sign-in challenge; this adds what Sim's sign-in surface
 * needs on top:
 *
 * - every other first-factor sign-in (email codes, email verification, social and SSO callbacks)
 *   is challenged the same way, so two-factor cannot be skipped by choosing another method;
 * - members of an organization that requires two-factor are challenged to enroll before they get
 *   a session, through `/two-factor/setup` and the plugin's own verify endpoint;
 * - turning two-factor off, replacing it, or regenerating backup codes needs a current code, and
 *   turning it off is refused while the organization requires it.
 */
export function twoFactorGuardPlugin() {
  return {
    id: 'sim-two-factor-guard',
    endpoints: {
      /**
       * Recovery for someone who lost both their authenticator and their backup codes: a platform
       * administrator removes the enrollment, and the person's sessions with it, so they sign in
       * with their first factor alone — or enroll again, where their organization requires it.
       */
      resetUserTwoFactor: createAuthEndpoint(
        '/admin/reset-two-factor',
        {
          method: 'POST',
          body: z.object({ userId: z.string().min(1) }),
          use: [sessionMiddleware],
        },
        async (ctx) => {
          const actor = ctx.context.session.user as { id: string; role?: string | null }
          if (actor.role !== 'admin') {
            throw new APIError('FORBIDDEN', {
              message: 'Only platform administrators can reset two-factor authentication',
            })
          }
          const target = await ctx.context.internalAdapter.findUserById(ctx.body.userId)
          if (!target) throw new APIError('NOT_FOUND', { message: 'User not found' })

          await ctx.context.adapter.deleteMany({
            model: TWO_FACTOR_MODEL,
            where: [{ field: 'userId', value: target.id }],
          })
          await ctx.context.internalAdapter.updateUser(target.id, { twoFactorEnabled: false })
          await ctx.context.internalAdapter.deleteUserSessions(target.id)
          logger.warn('Platform administrator reset two-factor authentication', {
            actorUserId: actor.id,
            userId: target.id,
          })
          return ctx.json({ success: true })
        }
      ),
      /**
       * Starts enrollment for a member whose organization requires two-factor, authenticated by
       * the pending challenge rather than a session — they have none until they finish. Refused
       * once the user has two-factor, so a first factor alone can never replace an enrollment.
       */
      startRequiredTwoFactorSetup: createAuthEndpoint(
        '/two-factor/setup',
        { method: 'POST' },
        async (ctx) => {
          const pending = await readPendingChallenge(ctx)
          if (!pending) {
            throw new APIError('UNAUTHORIZED', {
              code: 'INVALID_TWO_FACTOR_COOKIE',
              message: 'Your sign-in expired. Sign in again.',
            })
          }
          const user = await ctx.context.internalAdapter.findUserById(pending.userId)
          if (!user) {
            throw new APIError('UNAUTHORIZED', {
              code: 'INVALID_TWO_FACTOR_COOKIE',
              message: 'Your sign-in expired. Sign in again.',
            })
          }
          if ((user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled) {
            throw new APIError('BAD_REQUEST', {
              code: 'TWO_FACTOR_ALREADY_ENABLED',
              message: 'Two-factor authentication is already set up. Enter a code to continue.',
            })
          }

          const enrollment = await mintEnrollment({
            key: ctx.context.secretConfig,
            issuer: TWO_FACTOR_ISSUER,
            accountName: user.email,
          })
          await ctx.context.adapter.deleteMany({
            model: TWO_FACTOR_MODEL,
            where: [{ field: 'userId', value: user.id }],
          })
          await ctx.context.adapter.create({
            model: TWO_FACTOR_MODEL,
            data: { ...enrollment.stored, userId: user.id, verified: false },
          })
          return ctx.json({ totpURI: enrollment.totpURI, backupCodes: enrollment.backupCodes })
        }
      ),
    },
    hooks: {
      before: [
        {
          /**
           * Completes a required enrollment. The plugin refuses to sign anyone in against an
           * unverified secret, so the first code is checked here; once it proves the secret, the
           * enrollment is marked verified and the plugin's endpoint signs the person in with the
           * same code, applying its own attempt limits and session handling.
           */
          matcher: (context) => context.path === '/two-factor/verify-totp',
          handler: createAuthMiddleware(async (ctx) => {
            if (await getSessionFromCtx(ctx)) return
            const pending = await readPendingChallenge(ctx)
            if (!pending) return
            const state = await getTwoFactorState(pending.userId)
            if (state.enabled) return
            const enrollment = await findEnrollment(ctx, pending.userId)
            if (!enrollment || enrollment.verified !== false) return

            if (
              !(await isValidTotpCode(enrollment, readCode(ctx.body), ctx.context.secretConfig))
            ) {
              throw new APIError('UNAUTHORIZED', { code: 'INVALID_CODE', message: 'Invalid code' })
            }
            await ctx.context.adapter.update({
              model: TWO_FACTOR_MODEL,
              where: [{ field: 'id', value: enrollment.id }],
              update: { verified: true },
            })
            await ctx.context.internalAdapter.updateUser(pending.userId, {
              twoFactorEnabled: true,
            })
            logger.info('Completed required two-factor enrollment', { userId: pending.userId })
          }),
        },
        {
          /**
           * The plugin's backup-code endpoint does not look at whether the enrollment was ever
           * verified, so during a required enrollment a backup code shown on the setup screen
           * would sign the person in without their authenticator ever being proven.
           */
          matcher: (context) => context.path === '/two-factor/verify-backup-code',
          handler: createAuthMiddleware(async (ctx) => {
            if (await getSessionFromCtx(ctx)) return
            const pending = await readPendingChallenge(ctx)
            if (!pending) return
            if ((await getTwoFactorState(pending.userId)).enabled) return
            throw new APIError('BAD_REQUEST', {
              code: TWO_FACTOR_SETUP_INCOMPLETE_ERROR_CODE,
              message: 'Finish setting up your authenticator app to continue.',
            })
          }),
        },
        {
          matcher: (context) => Boolean(context.path && STEP_UP_PATHS.has(context.path)),
          handler: createAuthMiddleware(async (ctx) => {
            const session = await getSessionFromCtx(ctx)
            if (!session) return
            const state = await getTwoFactorState(session.user.id)
            if (ctx.path === '/two-factor/disable' && state.required) {
              throw new APIError('FORBIDDEN', {
                code: TWO_FACTOR_REQUIRED_ERROR_CODE,
                message: 'Your organization requires two-factor authentication.',
              })
            }
            if (!state.enabled) return
            const enrollment = await findEnrollment(ctx, session.user.id)
            if (!enrollment) return
            await assertStepUpCode(ctx, enrollment)
          }),
        },
      ],
      after: [
        {
          matcher: (context) => Boolean(context.path && isFirstFactorPath(context.path)),
          handler: createAuthMiddleware(async (ctx) => {
            const created = ctx.context.newSession
            if (!created) return
            /**
             * Sim's own after hook runs first and may already have refused this sign-in — an SSO
             * admission without a seat deletes the session and redirects with an error. Only a
             * session that survived is challenged; challenging a refused one would replace the
             * refusal with a code prompt that then signs the person in anyway.
             */
            if (!(await ctx.context.internalAdapter.findSession(created.session.token))) return
            /**
             * Email verification re-sets the cookie of a session the person already holds; that
             * session passed its own challenge, and is not a new sign-in.
             */
            const requestToken = await ctx.getSignedCookie(
              ctx.context.authCookies.sessionToken.name,
              ctx.context.secret
            )
            if (requestToken === created.session.token) return
            const state = await getTwoFactorState(created.user.id)
            if (state.enabled) {
              if (PLUGIN_CHALLENGED_PATHS.has(ctx.path)) return
              if (await isTrustedDevice(ctx, created.user.id)) return
              return challenge(ctx, created, 'verify')
            }
            if (needsTwoFactorSetup(state)) return challenge(ctx, created, 'setup')
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin
}
