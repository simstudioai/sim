import {
  defineRequestState,
  getCurrentAuthContext,
  hasRequestState,
} from '@better-auth/core/context'
import { createHMAC } from '@better-auth/utils/hmac'
import { account, session, twoFactor, user, verification } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { isRecordLike } from '@sim/utils/object'
import type { BetterAuthPlugin } from 'better-auth'
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from 'better-auth/api'
import { and, eq, gt, inArray, isNull, like, lt, ne, notInArray } from 'drizzle-orm'
import { NEW_PASSWORD_NEEDED_FIELD, SIGN_IN_PROVIDER_IDS } from '@/lib/auth/constants'
import { revokeUserOAuthGrants } from '@/lib/auth/oauth-access-token'
import { recordTwoFactorAudit } from '@/lib/auth/two-factor/audit'
import { forgetTrustedDevices } from '@/lib/auth/two-factor/guard'
import { notifyTwoFactorChange } from '@/lib/auth/two-factor/notify'
import type { DbOrTx } from '@/lib/db/types'
import { isEmailVerificationEffectivelyEnabled } from '@/lib/messaging/email/verification'
import { deleteCopilotApiKey, listCopilotApiKeys } from '@/lib/mothership/server/api-keys'
import {
  revokePersonalApiKeysTx,
  revokeUserSessionsTx,
} from '@/lib/organizations/members/revocation'

/**
 * The first time an account's email is verified.
 *
 * Until then the address is only what someone typed or an identity provider passed on, so access
 * opened earlier says nothing about who owns the mailbox. The transaction that marks the address
 * verified therefore also ends that access, whichever path proves it: the Better Auth adapter does
 * so for every verification it writes, and single sign-on admission for its own.
 *
 * What stays is what the person proving the address holds. The method they prove it with is one; the
 * others are known from their browser, by its open session on the account or by a signed cookie that
 * names the sign-in identities it used there ({@link firstVerificationPlugin}).
 */

const logger = createLogger('FirstVerification')

/**
 * The ways to sign in that can exist before an address is verified. Connected apps are not among
 * them, and neither is single sign-on: each such sign-in is admitted only when the provider's
 * verified domain matches the address, so a link left on the account opens nothing by itself.
 */
const SIGN_IN_METHODS = ['credential', ...SIGN_IN_PROVIDER_IDS]

/** A sign-in identity: the provider and its id for the person, which for a password is the user. */
interface SignInIdentity {
  providerId: string
  accountId: string
}

/**
 * Longer than a sign-in takes. A provider account linked more recently may be the sign-in that is
 * proving the address now, or the retry of one that stopped halfway, rather than how the person
 * has been signing in.
 */
const ESTABLISHED_LINK_AGE_MS = 60 * 60 * 1000

const HELD_METHODS_COOKIE = 'held_sign_in_methods'
/** Of each entry, from when the browser last used that identity. */
const HELD_METHODS_MAX_AGE_SECONDS = 24 * 60 * 60
/** Per kind, so provider sign-ins can never push out the password a browser signed up with. */
const HELD_METHODS_COOKIE_MAX_ENTRIES = 10
const PASSWORD_PROVIDER_ID = 'credential'

/**
 * The account's sign-in methods a person holds: the row id of each provider account, and the user
 * id for the account's password. `all` when they were already using the account itself.
 */
export type HeldSignInMethods = string[] | 'all'

interface AddressProof {
  methods: HeldSignInMethods
  /** The session of the person who proved the address, which is kept. */
  sessionId?: string
}

type AuthContext = Awaited<ReturnType<typeof getCurrentAuthContext>>

/** What a first verification took away, for what follows once it has committed. */
export interface EndedAccess {
  userId: string
  removedTwoFactor: boolean
  /** Whether personal API keys were revoked, which chat API keys follow once this has committed. */
  revokedApiKeys: boolean
  /** Whether the account is left with a session and no way to sign in again. */
  needsNewPassword: boolean
}

/** The provider account this request signed in with, noted as Better Auth stores its tokens. */
const signedInAccountId = defineRequestState<string | null>(() => null)

/** The provider identity this request signed in as, noted as Better Auth looks it up. */
const signedInIdentity = defineRequestState<SignInIdentity | null>(() => null)

/** The accounts this request found unverified and has not proved the address of. */
const unprovenUserIds = defineRequestState(() => new Set<string>())

const endedAccess = defineRequestState<EndedAccess | null>(() => null)

export async function rememberSignedInAccount(accountId: string): Promise<void> {
  if (await hasRequestState()) await signedInAccountId.set(accountId)
}

export async function rememberSignedInIdentity(identity: SignInIdentity): Promise<void> {
  if ((await hasRequestState()) && !(await signedInIdentity.get())) {
    await signedInIdentity.set(identity)
  }
}

export async function rememberUnverifiedUser(userId: string): Promise<void> {
  if (await hasRequestState()) (await unprovenUserIds.get()).add(userId)
}

/** Call it once this request has proved the account's address, whether or not it was the first to. */
export async function rememberProvenUser(userId: string): Promise<void> {
  if (await hasRequestState()) (await unprovenUserIds.get()).delete(userId)
}

export async function rememberEndedAccess(ended: EndedAccess): Promise<void> {
  if (await hasRequestState()) await endedAccess.set(ended)
}

/** Whether this request started on an account that was unverified, and has not proved its address. */
export async function startedUnverified(userId: string): Promise<boolean> {
  return (await hasRequestState()) && (await unprovenUserIds.get()).has(userId)
}

/**
 * Refuses a session for a sign-in that {@link startedUnverified} on an account which another request
 * has verified since: what it signed in with may be among what that verification ended. Call it in
 * the transaction that creates the session, before creating it. It waits out a verification holding
 * {@link lockUnverifiedEmail}, and one that comes later finds the session and ends it.
 */
export async function assertNotVerifiedMeanwhile(tx: DbOrTx, userId: string): Promise<void> {
  const [current] = await tx
    .select({ emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1)
    .for('key share')
  if (!current?.emailVerified) return
  logger.warn('Refused a session for a sign-in that began before the email was verified', {
    userId,
  })
  throw new APIError('FORBIDDEN', {
    code: 'SIGN_IN_INTERRUPTED',
    message: 'This account changed while you were signing in. Sign in again.',
  })
}

/**
 * Locks an account whose email is still unverified and returns that email, or `null` once it is
 * verified. Of two verifications racing, the second waits here and then finds nothing to do. A
 * session being created waits too, and {@link assertNotVerifiedMeanwhile} then decides it.
 */
export async function lockUnverifiedEmail(tx: DbOrTx, userId: string): Promise<string | null> {
  const [row] = await tx
    .select({ email: user.email })
    .from(user)
    .where(and(eq(user.id, userId), eq(user.emailVerified, false)))
    .limit(1)
    .for('update')
  return row?.email ?? null
}

/** What the browser behind a request is known to hold of this account. An impersonation holds nothing. */
export async function readBrowserProof(
  ctx: AuthContext,
  userId: string,
  database: DbOrTx
): Promise<AddressProof> {
  if (!ctx.getSignedCookie) return { methods: [] }
  const { authCookies, createAuthCookie, secret } = ctx.context

  const token = await ctx.getSignedCookie(authCookies.sessionToken.name, secret)
  if (token) {
    const [open] = await database
      .select({ id: session.id })
      .from(session)
      .where(
        and(
          eq(session.token, token),
          eq(session.userId, userId),
          isNull(session.impersonatedBy),
          gt(session.expiresAt, new Date())
        )
      )
      .limit(1)
    if (open) return { methods: 'all', sessionId: open.id }
  }

  const cookie = await ctx.getSignedCookie(createAuthCookie(HELD_METHODS_COOKIE).name, secret)
  const held = new Set(readHeldEntries(cookie).flatMap((entries) => [...entries.keys()]))
  if (held.size === 0) return { methods: [] }
  const methods = await database
    .select({ id: account.id, providerId: account.providerId, accountId: account.accountId })
    .from(account)
    .where(isSignInMethodOf(userId))
  const matched = await Promise.all(
    methods.map(async (method) => (held.has(await digestOf(secret, method)) ? [method] : []))
  )
  return {
    methods: matched
      .flat()
      .map(({ id, providerId }) => (providerId === PASSWORD_PROVIDER_ID ? userId : id)),
  }
}

/**
 * Adds the provider account that proved the address to what the browser holds. A provider that has
 * been the account's way in all along, and only now vouches for the address, shows that everything
 * on the account is theirs.
 */
export async function withProvingAccount(
  tx: DbOrTx,
  accountId: string,
  held: HeldSignInMethods
): Promise<HeldSignInMethods> {
  if (held === 'all') return 'all'
  const [established] = await tx
    .select({ id: account.id })
    .from(account)
    .where(
      and(
        eq(account.id, accountId),
        lt(account.createdAt, new Date(Date.now() - ESTABLISHED_LINK_AGE_MS))
      )
    )
    .limit(1)
  return established ? 'all' : [accountId, ...held]
}

/** The proof the current Better Auth request gives for the account it is marking verified. */
export async function readRequestProof(tx: DbOrTx, userId: string): Promise<AddressProof> {
  const ctx = await getCurrentAuthContext().catch(() => null)
  if (!ctx) return { methods: [] }
  const browser = await readBrowserProof(ctx, userId, tx)
  const accountId = await signedInAccountId.get()
  if (!accountId) return browser
  return { ...browser, methods: await withProvingAccount(tx, accountId, browser.methods) }
}

function isSignInMethodOf(userId: string) {
  return and(eq(account.userId, userId), inArray(account.providerId, SIGN_IN_METHODS))
}

/** Removes the account's sign-in methods the person does not hold, and returns which. */
async function removeOtherSignInMethods(
  tx: DbOrTx,
  userId: string,
  held: HeldSignInMethods
): Promise<string[]> {
  if (held === 'all') return []
  const removed = await tx
    .delete(account)
    .where(
      and(
        isSignInMethodOf(userId),
        notInArray(account.id, held),
        ...(held.includes(userId) ? [ne(account.providerId, 'credential')] : [])
      )
    )
    .returning({ providerId: account.providerId })
  return removed.map(({ providerId }) => providerId)
}

/**
 * Removes the account's second factor, set up or half set up, and the devices trusted to skip it.
 * Returns whether it was on.
 */
async function removeTwoFactor(tx: DbOrTx, userId: string): Promise<boolean> {
  await tx.delete(twoFactor).where(eq(twoFactor.userId, userId))
  await forgetTrustedDevices(userId, tx)
  const turnedOff = await tx
    .update(user)
    .set({ twoFactorEnabled: false })
    .where(and(eq(user.id, userId), eq(user.twoFactorEnabled, true)))
    .returning({ id: user.id })
  return turnedOff.length > 0
}

/**
 * Ends the access an account gave before its email was first verified, and returns what it removed
 * for {@link rememberEndedAccess}. Call it in the transaction that marks the email verified, after
 * {@link lockUnverifiedEmail}.
 *
 * Every other session ends, an administrator's impersonation included, with any sign-in still
 * waiting for its second factor. So do the password and provider sign-ins the person does not hold.
 * Where there was such a method, nothing shows that what else signs in or stands in the way of it
 * is theirs, so the OAuth grants (the CLI, MCP clients and connected apps), the personal API keys
 * and the second factor end too. A new password is one reset email away, a provider that does prove
 * the address links again by itself at the next sign-in, and an organization that requires a second
 * factor asks for a new one.
 *
 * Personal API keys stay on a deployment that does not verify email: there every password account
 * is unverified, and the first Google or single sign-on sign-in would stop its owner's automation.
 *
 * Nothing the account owns is touched: workspaces, connected integrations, memberships and
 * invitations all stay.
 */
export async function endAccessFromBeforeVerification(
  tx: DbOrTx,
  userId: string,
  { methods, sessionId }: AddressProof
): Promise<EndedAccess> {
  const sessions = await revokeUserSessionsTx(tx, {
    userId,
    spareSessionId: sessionId,
    includeImpersonation: true,
  })
  /** Better Auth's two-factor plugin names a pending challenge `2fa-…` and stores the user in it. */
  await tx
    .delete(verification)
    .where(
      and(
        eq(verification.value, userId),
        like(verification.identifier, '2fa-%'),
        gt(verification.expiresAt, new Date())
      )
    )

  const removedMethods = await removeOtherSignInMethods(tx, userId, methods)
  let revokedApiKeys: number | null = null
  let removedTwoFactor = false
  if (removedMethods.length > 0) {
    /** After the sessions: a grant issued concurrently then fails its session reference. */
    await revokeUserOAuthGrants(userId, tx)
    if (isEmailVerificationEffectivelyEnabled()) {
      revokedApiKeys = (await revokePersonalApiKeysTx(tx, { userId })).revoked
    }
    removedTwoFactor = await removeTwoFactor(tx, userId)
  }
  logger.info('Ended access from before the first email verification', {
    userId,
    sessions: sessions.revoked,
    removedMethods,
    revokedApiKeys,
    removedTwoFactor,
  })
  const needsNewPassword =
    removedMethods.length > 0 && (await tx.$count(account, isSignInMethodOf(userId))) === 0
  return { userId, removedTwoFactor, revokedApiKeys: revokedApiKeys !== null, needsNewPassword }
}

type AuthMiddlewareContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0]

const PROVIDER_CALLBACK_PATH = '/callback/:id'
const SIGN_OUT_PATH = '/sign-out'
const ENTER_CODE_PATH = '/email-otp/verify-email'
const HELD_METHODS_PATHS = new Set<string | undefined>([
  '/sign-up/email',
  '/sign-in/email',
  PROVIDER_CALLBACK_PATH,
  SIGN_OUT_PATH,
])

/**
 * What the cookie stores for an identity: a keyed digest, the same length whether or not an
 * account has it, so the cookie never says which.
 */
function digestOf(secret: string, { providerId, accountId }: SignInIdentity): Promise<string> {
  return createHMAC('SHA-256', 'base64urlnopad').sign(secret, `${providerId}:${accountId}`)
}

/** Digests of identities, each with the time it stops counting, in seconds. */
type HeldEntries = Map<string, number>

/** The cookie's two lists, passwords and then provider identities, without the expired entries. */
function readHeldEntries(cookie: string | null | false): [HeldEntries, HeldEntries] {
  const [passwords = '', providers = ''] = cookie ? cookie.split('|') : []
  const read = (list: string): HeldEntries =>
    new Map(
      list
        .split(',')
        .map((entry): [string, number] => {
          const [digest, expiresAt] = entry.split(':')
          return [digest, Number(expiresAt)]
        })
        .filter(([, expiresAt]) => expiresAt * 1000 > Date.now())
    )
  return [read(passwords), read(providers)]
}

/** Every method of the account a browser just signed out of, while its email is unverified. */
async function signedOutIdentities(ctx: AuthMiddlewareContext): Promise<SignInIdentity[]> {
  const signedOut = ctx.context.session
  if (!signedOut || signedOut.user.emailVerified || signedOut.session.impersonatedBy) return []
  const accounts = await ctx.context.internalAdapter.findAccounts(signedOut.user.id)
  return accounts.filter(({ providerId }) => SIGN_IN_METHODS.includes(providerId))
}

/**
 * The identities a request shows its browser to hold without leaving it a session: all of the
 * account's at sign-out, and otherwise the one it just signed up or signed in with. A provider
 * sign-in counts once the provider has named the person, whether or not an account has them, and
 * a sign-up for a taken address names the made-up user it answered with, so the cookie says no
 * more than the answer does about whether an account exists.
 */
async function identitiesWithoutSession(ctx: AuthMiddlewareContext): Promise<SignInIdentity[]> {
  if (ctx.path === SIGN_OUT_PATH) return signedOutIdentities(ctx)
  if (ctx.context.newSession) return []
  if (ctx.path === PROVIDER_CALLBACK_PATH) {
    const identity = await signedInIdentity.get()
    return identity ? [identity] : []
  }
  const returned = ctx.context.returned
  let userId: string | undefined
  if (ctx.path === '/sign-in/email') {
    if (!isAPIError(returned) || returned.body?.code !== 'EMAIL_NOT_VERIFIED') return []
    userId = (await ctx.context.internalAdapter.findUserByEmail(ctx.body.email))?.user.id
  } else if (isRecordLike(returned) && isRecordLike(returned.user)) {
    userId = typeof returned.user.id === 'string' ? returned.user.id : undefined
  }
  return userId ? [{ providerId: PASSWORD_PROVIDER_ID, accountId: userId }] : []
}

/** Puts the identities in the cookie ahead of the ones already there, which keep their own expiry. */
async function holdIdentities(ctx: AuthMiddlewareContext, identities: SignInIdentity[]) {
  const { secret } = ctx.context
  const cookie = ctx.context.createAuthCookie(HELD_METHODS_COOKIE, {
    maxAge: HELD_METHODS_MAX_AGE_SECONDS,
  })
  const [passwords, providers] = readHeldEntries(await ctx.getSignedCookie(cookie.name, secret))
  const expiresAt = Math.floor(Date.now() / 1000) + HELD_METHODS_MAX_AGE_SECONDS
  const add = async (kept: HeldEntries, kind: SignInIdentity[]) => {
    const used = await Promise.all(kind.map((each) => digestOf(secret, each)))
    for (const digest of used) kept.delete(digest)
    return [...used.map((digest): [string, number] => [digest, expiresAt]), ...kept]
      .slice(0, HELD_METHODS_COOKIE_MAX_ENTRIES)
      .map((entry) => entry.join(':'))
      .join(',')
  }
  const isPassword = ({ providerId }: SignInIdentity) => providerId === PASSWORD_PROVIDER_ID
  const value = [
    await add(passwords, identities.filter(isPassword)),
    await add(
      providers,
      identities.filter((identity) => !isPassword(identity))
    ),
  ].join('|')
  await ctx.setSignedCookie(cookie.name, value, secret, cookie.attributes)
}

/**
 * Chat API keys live with the agent service, outside this database, so they go once the
 * verification has committed. One that cannot be listed or deleted is logged, not retried.
 */
async function revokeChatApiKeys(userId: string): Promise<void> {
  try {
    const keys = await listCopilotApiKeys(userId)
    await Promise.all(keys.map((key) => deleteCopilotApiKey(userId, key.id)))
  } catch (error) {
    logger.warn('Could not revoke chat API keys at the first email verification', {
      userId,
      error,
    })
  }
}

/**
 * The parts of a first verification around its transaction.
 *
 * Beforehand it keeps, in a signed cookie, which sign-in identities a browser has used while it has
 * no session to show for them: after a sign-up or sign-in that did not get one, as when it has to
 * enter an emailed code first, and after signing out of an unverified account. New entries join
 * those already there, so signing up again does not forget the account the first sign-up created.
 *
 * Afterwards it reports a second factor that was removed, as any other removal is, revokes the
 * chat API keys where personal ones were revoked, and tells the page that took the code when the
 * person needs a new password to sign in again.
 */
export function firstVerificationPlugin() {
  return {
    id: 'sim-first-verification',
    hooks: {
      before: [
        {
          matcher: (context) => context.path === SIGN_OUT_PATH,
          /** Loads the session onto the request, whose row is gone by the time the hook below runs. */
          handler: createAuthMiddleware(async (ctx) => {
            await getSessionFromCtx(ctx)
          }),
        },
      ],
      after: [
        {
          matcher: (context) => HELD_METHODS_PATHS.has(context.path),
          handler: createAuthMiddleware(async (ctx) => {
            const identities = await identitiesWithoutSession(ctx)
            if (identities.length > 0) await holdIdentities(ctx, identities)
          }),
        },
        {
          /** Every path, because any may have verified the account. */
          matcher: () => true,
          handler: createAuthMiddleware(async (ctx) => {
            const ended = await endedAccess.get()
            if (!ended) return
            if (ended.removedTwoFactor) {
              await recordTwoFactorAudit({
                event: 'removed',
                userId: ended.userId,
                request: ctx.request ?? (ctx.headers ? { headers: ctx.headers } : undefined),
              })
              await notifyTwoFactorChange(ended.userId, 'disabled')
            }
            if (ended.revokedApiKeys) await revokeChatApiKeys(ended.userId)
            const { returned } = ctx.context
            if (ctx.path !== ENTER_CODE_PATH || !ended.needsNewPassword) return
            if (isRecordLike(returned) && !isAPIError(returned)) {
              return ctx.json({ ...returned, [NEW_PASSWORD_NEEDED_FIELD]: true })
            }
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin
}
