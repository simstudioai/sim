import { createLogger } from '@sim/logger'
import { safeCompare } from '@sim/security/compare'
import { sha256Hex } from '@sim/security/hash'
import { clientNetwork } from '@sim/security/ip'
import { isRecordLike } from '@sim/utils/object'
import { normalizeEmail } from '@sim/utils/string'
import type { BetterAuthPlugin } from 'better-auth'
import { APIError, createAuthMiddleware, isAPIError } from 'better-auth/api'
import type { TokenBucketConfig } from '@/lib/core/rate-limiter'
import { createStorageAdapter } from '@/lib/core/rate-limiter/storage'
import { getClientIp } from '@/lib/core/utils/request'

/**
 * Limits on the codes Sim emails to verify an address: how many are mailed, how many may be
 * requested, and how many wrong ones are checked.
 *
 * Codes exist only for addresses that still have to be verified. A browser known to have the
 * account it names, because it signed up for it or signed in to it, is counted by that account,
 * apart from every other browser. People verifying at one network address also share a limit
 * there, of which each account can use only a part. Right codes are not counted, so an office can
 * verify at once, and wrong ones leave the mailed code valid.
 *
 * Asking again renews a code, for an hour at most; the next request then mails a new one, so the
 * last mail always holds a working code. Signing in again renews it too, however old it is.
 *
 * The counts are kept in Redis, shared by every app instance. While it cannot be read, no code is
 * checked and requests for one are refused, except a new code for a browser known to have the
 * account. Signing up and signing in still send theirs.
 */

const logger = createLogger('VerificationCodeLimits')

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

/** `max` in each window of `minutes`. */
const perWindow = (max: number, minutes: number): TokenBucketConfig => ({
  maxTokens: max,
  refillRate: max,
  refillIntervalMs: minutes * MINUTE_MS,
})

/** `burst` at once, then refilled one at a time, `hourly` an hour. */
const refilled = (burst: number, hourly: number): TokenBucketConfig => ({
  maxTokens: burst,
  refillRate: 1,
  refillIntervalMs: HOUR_MS / hourly,
})

/** How long asking again may keep renewing one code. */
const CODE_LIFETIME_MS = HOUR_MS

/** Repeats of a code mailed to one address. A new code is mailed regardless. */
const MAILBOX_LIMIT = perWindow(5, 15)
/** Notices that someone signed up with an address that already has an account. */
const SIGN_UP_NOTICE_LIMIT = perWindow(3, 60)

/** Code requests from browsers not known to have the account. */
const REQUESTS_PER_NETWORK = perWindow(45, 15)
const REQUESTS_PER_ADDRESS = perWindow(3, 15)

/**
 * Wrong codes checked. Each account, and for other browsers each address, has a short limit and a
 * daily one. A network may use many at once, so that an office can mistype, and refills slowly.
 * Browsers not known to have the account count by IPv6 /48 rather than /64, and together across
 * the deployment.
 */
const WRONG_CODES_PER_ACCOUNT = refilled(5, 20)
const WRONG_CODES_PER_ACCOUNT_DAILY = refilled(20, 20 / 24)
const KNOWN_WRONG_CODES_PER_NETWORK = refilled(30, 90)
const WRONG_CODES_PER_NETWORK = refilled(30, 30)
const WRONG_CODES_PER_DEPLOYMENT = refilled(1000, 1000)
const UNKNOWN_IPV6_PREFIX_LENGTH = 48

const ACCOUNT_COOKIE = 'verifying_account'
const ACCOUNT_COOKIE_MAX_AGE_SECONDS = 24 * 60 * 60

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0]

interface Limit {
  key: string
  config: TokenBucketConfig
}

const limit = (key: string, config: TokenBucketConfig): Limit => ({
  key: `verification-code:${key}`,
  config,
})

const addressKey = (email: string) => sha256Hex(normalizeEmail(email))
const mailboxLimit = (email: string) => limit(`mailbox:${addressKey(email)}`, MAILBOX_LIMIT)
/** The email OTP plugin's verification row, whose value is `code:attempts`. */
const codeIdentifier = (email: string) => `email-verification-otp-${email}`

/** Counts one against every limit, or against none of them when any is used up. */
function count(limits: Limit[], cost = 1) {
  return createStorageAdapter().consumeTokensAtomically(
    limits.map((entry) => ({ ...entry, cost })),
    { cooldownKeys: [], deadlineAt: Number.MAX_SAFE_INTEGER }
  )
}

/** Takes back what {@link count} counted. A count that stays only runs out early. */
async function uncount(limits: Limit[]): Promise<void> {
  try {
    await count(limits, -1)
  } catch (error) {
    logger.error('Failed to take back a verification code count', { error })
  }
}

function tryAgainLater(reason: string, retryAfterMs: number): APIError {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000))
  const minutes = Math.ceil(seconds / 60)
  return new APIError(
    'TOO_MANY_REQUESTS',
    {
      code: 'TOO_MANY_VERIFICATION_CODES',
      message: `${reason} try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`,
    },
    { 'Retry-After': String(seconds) }
  )
}

/** {@link count}, refusing the request when a limit is used up or cannot be read. */
async function countOrRefuse(limits: Limit[], reason: string): Promise<void> {
  const result = await count(limits).catch((error) => {
    logger.error('Verification code limits cannot be read, so the request is refused', { error })
    throw tryAgainLater('Verification codes are unavailable. You can', MINUTE_MS)
  })
  if (result.allowed) return
  logger.warn('Limited a verification code request', {
    limits: limits.map(({ key }) => key),
    retryAfterMs: result.retryAfterMs,
  })
  throw tryAgainLater(reason, result.retryAfterMs)
}

/** Who a request is for, and what is known about the browser that sent it. */
interface Asker {
  email: string
  ip: string | null
  /** The account to verify: one that exists and is not verified yet. */
  accountId: string | null
  /** Whether the browser signed up for that account or signed in to it. */
  known: boolean
}

/**
 * By its open session, or by the cookie a sign-up or sign-in left while the account waits. Read
 * the same way when there is no account, so the time an answer takes says nothing either.
 */
async function browserHasAccount(ctx: HookContext, accountId: string | null): Promise<boolean> {
  const { authCookies, createAuthCookie, internalAdapter, secret } = ctx.context
  const token = await ctx.getSignedCookie(authCookies.sessionToken.name, secret)
  const open = token ? await internalAdapter.findSession(token) : null
  const cookie = await ctx.getSignedCookie(createAuthCookie(ACCOUNT_COOKIE).name, secret)
  const [userId, expiresAt] = cookie ? cookie.split(':') : []
  if (!accountId) return false
  if (open?.session.userId === accountId && open.session.expiresAt > new Date()) return true
  return userId === accountId && Number(expiresAt) > Date.now()
}

/**
 * Null without an email, which Better Auth refuses itself once this hook has run. An account
 * already verified is treated as no account at all.
 */
async function readAsker(ctx: HookContext): Promise<Asker | null> {
  if (typeof ctx.body?.email !== 'string') return null
  const email = ctx.body.email.toLowerCase()
  const found = await ctx.context.internalAdapter.findUserByEmail(email)
  const accountId = found && !found.user.emailVerified ? found.user.id : null
  return {
    email,
    ip: ctx.headers ? getClientIp({ headers: ctx.headers }) : null,
    accountId,
    known: await browserHasAccount(ctx, accountId),
  }
}

/**
 * What this request's mail is decided to be: `counted` against the mailbox limit already,
 * `uncounted`, a new code mailed although the limit is used up, `new`, a new code still to be
 * counted and mailed either way, or `none`, for an address already verified.
 */
const mailDecisions = new WeakMap<object, 'counted' | 'uncounted' | 'new' | 'none'>()

/**
 * Whether the code the plugin is about to mail is a new one: none is live, or the live one has
 * been renewed for {@link CODE_LIFETIME_MS} and is dropped here.
 */
async function startsNewCode(ctx: HookContext, email: string): Promise<boolean> {
  const { internalAdapter } = ctx.context
  const stored = await internalAdapter.findVerificationValue(codeIdentifier(email))
  if (!stored || stored.expiresAt <= new Date()) return true
  if (Number(stored.value.split(':')[1]) >= 3) return true
  if (Date.now() - new Date(stored.createdAt).getTime() < CODE_LIFETIME_MS) return false
  await internalAdapter.deleteVerificationByIdentifier(codeIdentifier(email))
  return true
}

async function limitRequest(ctx: HookContext, { email, ip, accountId, known }: Asker) {
  if (accountId && known) {
    if (await startsNewCode(ctx, email)) {
      const counted = await count([mailboxLimit(email)]).catch(() => null)
      mailDecisions.set(ctx.context, counted?.allowed ? 'counted' : 'uncounted')
    } else {
      await countOrRefuse(
        [mailboxLimit(email)],
        'Too many codes requested. Enter the last one we sent, or'
      )
      mailDecisions.set(ctx.context, 'counted')
    }
    return
  }
  /** Says nothing about a full mailbox, which only an address with an account has. */
  await countOrRefuse(
    [
      limit(`request:network:${ip ? clientNetwork(ip) : 'unresolved'}`, REQUESTS_PER_NETWORK),
      limit(`request:address:${addressKey(email)}`, REQUESTS_PER_ADDRESS),
    ],
    'Too many codes requested. Enter the last one we sent, sign in again, or'
  )
  const startsNew = await startsNewCode(ctx, email)
  if (!accountId) mailDecisions.set(ctx.context, 'none')
  else if (startsNew) mailDecisions.set(ctx.context, 'new')
}

/**
 * Checks a code before Better Auth does, which would otherwise drop it after three wrong ones.
 * Counted before it is compared, so codes sent at once cannot outrun the count, and taken back when
 * it is right. Every wrong code gets one answer, whether a code was mailed, has expired or never
 * existed, and so does every code for an address that is verified or has no account.
 */
async function checkCode(ctx: HookContext, { email, ip, accountId, known }: Asker, code: string) {
  const limits =
    accountId && known
      ? [
          limit(`wrong:account:${accountId}`, WRONG_CODES_PER_ACCOUNT),
          limit(`wrong:account-daily:${accountId}`, WRONG_CODES_PER_ACCOUNT_DAILY),
          limit(
            `wrong:known-network:${ip ? clientNetwork(ip) : 'unresolved'}`,
            KNOWN_WRONG_CODES_PER_NETWORK
          ),
        ]
      : [
          limit(`wrong:address:${addressKey(email)}`, WRONG_CODES_PER_ACCOUNT),
          limit(`wrong:address-daily:${addressKey(email)}`, WRONG_CODES_PER_ACCOUNT_DAILY),
          limit(
            `wrong:network:${ip ? clientNetwork(ip, UNKNOWN_IPV6_PREFIX_LENGTH) : 'unresolved'}`,
            WRONG_CODES_PER_NETWORK
          ),
          limit('wrong:deployment', WRONG_CODES_PER_DEPLOYMENT),
        ]
  await countOrRefuse(
    limits,
    known ? 'Too many wrong codes. You can' : 'Too many wrong codes. Sign in again, or'
  )

  const stored = await ctx.context.internalAdapter.findVerificationValue(codeIdentifier(email))
  const live = accountId && stored && stored.expiresAt > new Date()
  const mailed = live ? stored.value.split(':')[0] : null
  if (!mailed || !safeCompare(code, mailed)) {
    throw new APIError('BAD_REQUEST', { code: 'INVALID_OTP', message: 'Invalid OTP' })
  }
  await uncount(limits)
}

/**
 * The account a sign-up or sign-in just left waiting for its code. A sign-up for an address already
 * taken answers with a made-up user, whose id then names no account.
 */
async function accountAwaitingCode(ctx: HookContext): Promise<string | null> {
  const { returned, newSession, internalAdapter } = ctx.context
  if (newSession) return null
  if (isAPIError(returned)) {
    if (returned.body?.code !== 'EMAIL_NOT_VERIFIED') return null
    return (await internalAdapter.findUserByEmail(ctx.body.email))?.user.id ?? null
  }
  const user = isRecordLike(returned) ? returned.user : null
  return isRecordLike(user) && typeof user.id === 'string' ? user.id : null
}

/**
 * Whether one more code may be mailed to an address, counting it, and whether it was counted, so
 * that only a count that was made is taken back. When it may not be mailed, the last one mailed
 * still works: asking again renews that code, and a new code is always mailed. An address already
 * verified gets none, and the code made for it is dropped, as for an address without an account.
 */
export async function countCodeMail(
  email: string,
  authContext?: { internalAdapter: { deleteVerificationByIdentifier(id: string): Promise<void> } }
): Promise<{ mail: boolean; counted: boolean }> {
  const decided = authContext ? mailDecisions.get(authContext) : undefined
  if (decided === 'none') {
    await authContext?.internalAdapter.deleteVerificationByIdentifier(codeIdentifier(email))
    return { mail: false, counted: false }
  }
  if (decided === 'counted' || decided === 'uncounted') {
    return { mail: true, counted: decided === 'counted' }
  }
  try {
    const { allowed } = await count([mailboxLimit(email)])
    if (allowed || decided === 'new') return { mail: true, counted: allowed }
    logger.warn('Not mailing an address the same verification code again for now')
    return { mail: false, counted: false }
  } catch (error) {
    logger.error('Verification code limits cannot be read, so the code is mailed', { error })
    return { mail: true, counted: false }
  }
}

/** Takes back what {@link countCodeMail} counted, for a code that could not be mailed. */
export async function uncountCodeMail(email: string): Promise<void> {
  await uncount([mailboxLimit(email)])
}

/** Whether to send one more notice that someone signed up with this address, counting it. */
export async function countSignUpNotice(email: string): Promise<boolean> {
  try {
    const { allowed } = await count([
      limit(`sign-up-notice:${addressKey(email)}`, SIGN_UP_NOTICE_LIMIT),
    ])
    return allowed
  } catch (error) {
    logger.error('Verification code limits cannot be read, so the notice is mailed', { error })
    return true
  }
}

export function verificationCodeLimitsPlugin() {
  return {
    id: 'sim-verification-code-limits',
    hooks: {
      before: [
        {
          matcher: (context) => context.path === '/email-otp/send-verification-otp',
          handler: createAuthMiddleware(async (ctx) => {
            const asker = await readAsker(ctx)
            if (asker) return limitRequest(ctx, asker)
          }),
        },
        {
          matcher: (context) => context.path === '/email-otp/verify-email',
          handler: createAuthMiddleware(async (ctx) => {
            const asker = await readAsker(ctx)
            if (asker && typeof ctx.body.otp === 'string') await checkCode(ctx, asker, ctx.body.otp)
          }),
        },
      ],
      after: [
        {
          matcher: (context) =>
            context.path === '/sign-up/email' || context.path === '/sign-in/email',
          handler: createAuthMiddleware(async (ctx) => {
            const userId = await accountAwaitingCode(ctx)
            if (!userId) return
            const cookie = ctx.context.createAuthCookie(ACCOUNT_COOKIE, {
              maxAge: ACCOUNT_COOKIE_MAX_AGE_SECONDS,
            })
            const expiresAt = Date.now() + ACCOUNT_COOKIE_MAX_AGE_SECONDS * 1000
            await ctx.setSignedCookie(
              cookie.name,
              `${userId}:${expiresAt}`,
              ctx.context.secret,
              cookie.attributes
            )
          }),
        },
        {
          matcher: (context) =>
            context.path === '/sign-out' || context.path === '/email-otp/verify-email',
          handler: createAuthMiddleware(async (ctx) => {
            if (isAPIError(ctx.context.returned)) return
            const cookie = ctx.context.createAuthCookie(ACCOUNT_COOKIE)
            if (!ctx.getCookie(cookie.name)) return
            ctx.setCookie(cookie.name, '', { ...cookie.attributes, maxAge: 0 })
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin
}
