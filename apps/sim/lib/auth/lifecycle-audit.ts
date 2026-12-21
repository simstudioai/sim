import {
  AuditAction,
  type AuditActionType,
  auditChanges,
  type AuditLogParams,
  AuditResourceType,
  recordAudit,
} from '@sim/audit'
import { db } from '@sim/db'
import { foldedEmail, member, oauthClient, session, ssoProvider, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { isRecordLike } from '@sim/utils/object'
import { isAPIError } from 'better-auth/api'
import { and, count, eq, gt, ne } from 'drizzle-orm'
import { isSignInProviderAllowed } from '@/lib/auth/constants'
import { isSsoCallbackPath, SSO_PROVIDER_ID_PATTERN } from '@/lib/auth/sso/callback-provider'

const logger = createLogger('AuthenticationAudit')

type AuthenticationMethod = 'email_password' | 'email_otp' | 'social' | 'sso' | 'desktop_handoff'
type AuthenticationFailureReason =
  | 'credential_rejected'
  | 'access_denied'
  | 'too_many_failed_attempts'
  | 'invalid_request'
  | 'authentication_error'
  | 'provider_rejected'
  | 'sso_admission_denied'

/** What an audited sign-in or sign-out came to; `pending` still owes a second factor. */
type AuthenticationOutcome = 'success' | 'pending' | 'logout' | 'failure'

const AUTHENTICATION_EVENTS: Record<
  AuthenticationOutcome,
  { action: AuditActionType; description: string }
> = {
  success: { action: AuditAction.AUTH_LOGIN_SUCCEEDED, description: 'User signed in' },
  pending: {
    action: AuditAction.AUTH_SECOND_FACTOR_REQUIRED,
    description: 'Sign-in accepted, waiting for a second factor',
  },
  logout: { action: AuditAction.AUTH_LOGOUT, description: 'User signed out' },
  failure: {
    action: AuditAction.AUTH_LOGIN_FAILED,
    description: 'Authentication attempt rejected',
  },
}

interface AuthenticationAuditInput {
  path: string
  /** Whoever the endpoint created a session for. */
  userId?: string
  /** The session was created, but the person still has to prove a second factor to keep it. */
  awaitingSecondFactor?: boolean
  /** The account a sign-in resolved to, which names the target when Sim refused its session. */
  resolvedUserId?: string
  email?: unknown
  logoutUserId?: string
  providerId?: string
  returned?: unknown
  redirectLocation?: string | null
  failureReason?: AuthenticationFailureReason
  ssoAdmissionCompleted?: boolean
  request?: AuditLogParams['request']
}

function authenticationMethod(path: string): AuthenticationMethod | null {
  if (path === '/sign-in/email' || path === '/sign-up/email') return 'email_password'
  if (path === '/sign-in/email-otp') return 'email_otp'
  if (path === '/one-time-token/verify') return 'desktop_handoff'
  if (isSsoCallbackPath(path) || path === '/sign-in/sso') return 'sso'
  if (
    path === '/sign-in/social' ||
    path === '/sign-in/oauth2' ||
    path.startsWith('/callback/') ||
    path.startsWith('/oauth2/callback/')
  ) {
    return 'social'
  }
  return null
}

function failureReason(statusCode: number): AuthenticationFailureReason {
  if (statusCode === 401) return 'credential_rejected'
  if (statusCode === 403) return 'access_denied'
  if (statusCode === 429) return 'too_many_failed_attempts'
  if (statusCode >= 400 && statusCode < 500) return 'invalid_request'
  return 'authentication_error'
}

function isFailureRedirect(location: string | null | undefined): boolean {
  if (!location) return false
  try {
    return new URL(location, 'https://auth.invalid').searchParams.has('error')
  } catch {
    return false
  }
}

async function loadSubject(input: { userId?: string; email?: unknown }) {
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : undefined
  if (!input.userId && !email) return undefined
  const subjects = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
    })
    .from(user)
    .where(input.userId ? eq(user.id, input.userId) : eq(foldedEmail(user.email), email ?? ''))
    .limit(2)
  if (subjects.length !== 1) return undefined
  const subject = subjects[0]
  const [membership] = await db
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(eq(member.userId, subject.id))
    .limit(1)
  return { ...subject, organizationId: membership?.organizationId }
}

/** Records final authentication outcomes without persisting request bodies or bearer credentials. */
export async function recordAuthenticationAudit(input: AuthenticationAuditInput): Promise<void> {
  const statusCode = isAPIError(input.returned) ? input.returned.statusCode : undefined
  if (input.path === '/request-password-reset') {
    if ((statusCode && statusCode >= 400) || input.returned instanceof Error) return
    await recordPasswordResetAudit({
      kind: 'requested',
      email: typeof input.email === 'string' ? input.email : undefined,
      request: input.request,
    })
    return
  }
  const method = authenticationMethod(input.path)
  const reason =
    input.failureReason ??
    (statusCode && statusCode >= 400
      ? failureReason(statusCode)
      : input.returned instanceof Error && !isAPIError(input.returned)
        ? 'authentication_error'
        : method && !input.userId && isFailureRedirect(input.redirectLocation)
          ? input.resolvedUserId
            ? 'access_denied'
            : 'provider_rejected'
          : undefined)
  const outcome: AuthenticationOutcome | undefined = reason
    ? 'failure'
    : input.path === '/sign-out' && input.logoutUserId
      ? 'logout'
      : method && input.userId
        ? input.awaitingSecondFactor
          ? 'pending'
          : 'success'
        : undefined
  if (!outcome || (!method && outcome !== 'logout')) return
  if (
    outcome === 'failure' &&
    (input.path === '/sign-up/email' || input.path === '/one-time-token/verify')
  ) {
    return
  }
  if (
    (outcome === 'success' || outcome === 'pending') &&
    isSsoCallbackPath(input.path) &&
    !input.ssoAdmissionCompleted
  ) {
    return
  }

  try {
    const subject = await loadSubject({
      userId:
        outcome === 'logout'
          ? input.logoutUserId
          : (input.userId ?? (outcome === 'failure' ? input.resolvedUserId : undefined)),
      email: input.email,
    })
    if (!subject && outcome !== 'failure') return
    let organizationId = subject?.organizationId
    let providerId = isSignInProviderAllowed(input.providerId) ? input.providerId : undefined
    if (method === 'sso' && input.providerId && SSO_PROVIDER_ID_PATTERN.test(input.providerId)) {
      const [provider] = await db
        .select({ organizationId: ssoProvider.organizationId, providerId: ssoProvider.providerId })
        .from(ssoProvider)
        .where(eq(ssoProvider.providerId, input.providerId))
        .limit(1)
      providerId = provider?.providerId
      if (outcome === 'failure' || !organizationId) {
        organizationId = provider?.organizationId ?? organizationId
      }
    }
    const authenticatedActor = outcome === 'success' || outcome === 'logout' ? subject : undefined
    recordAudit({
      actorId: authenticatedActor?.id ?? null,
      actorName: authenticatedActor?.name ?? 'Unauthenticated requester',
      actorEmail: authenticatedActor?.email ?? null,
      action: AUTHENTICATION_EVENTS[outcome].action,
      resourceType: AuditResourceType.USER,
      resourceId: subject?.id,
      resourceName: subject?.email,
      description: AUTHENTICATION_EVENTS[outcome].description,
      metadata: {
        outcome,
        ...(method ? { authenticationMethod: method } : {}),
        ...(organizationId ? { organizationId } : {}),
        ...(providerId ? { providerId } : {}),
        ...(reason ? { failureReason: reason } : {}),
        ...(statusCode && statusCode >= 400 ? { statusCode } : {}),
        ...(!authenticatedActor && subject ? { targetUserId: subject.id } : {}),
      },
      request: input.request,
    })
  } catch {
    logger.warn('Failed to prepare authentication audit event', { outcome })
  }
}

/** Attributes a reset request to its anonymous requester and a completed reset to its user. */
export async function recordPasswordResetAudit(input: {
  kind: 'requested' | 'completed'
  userId?: string
  email?: string
  request?: AuditLogParams['request']
}): Promise<void> {
  try {
    const subject = await loadSubject(input)
    const completed = input.kind === 'completed'
    if (completed && !subject) return
    recordAudit({
      actorId: completed && subject ? subject.id : null,
      actorName: completed && subject ? subject.name : 'Unauthenticated requester',
      actorEmail: completed && subject ? subject.email : null,
      action: completed ? AuditAction.PASSWORD_RESET : AuditAction.PASSWORD_RESET_REQUESTED,
      resourceType: AuditResourceType.PASSWORD,
      resourceId: subject?.id,
      resourceName: subject?.email,
      description: completed ? 'Password reset completed' : 'Password reset requested',
      metadata: {
        outcome: 'success',
        ...(subject?.organizationId ? { organizationId: subject.organizationId } : {}),
        ...(!completed && subject ? { targetUserId: subject.id } : {}),
      },
      request: input.request,
    })
  } catch {
    logger.warn('Failed to prepare password reset audit event', { kind: input.kind })
  }
}

/** Records a sign-in identity attached to an account that already existed. */
export async function recordIdentityLinkedAudit(input: {
  path: string
  userId: string
  providerId: string
  request?: AuditLogParams['request']
}): Promise<void> {
  const method = authenticationMethod(input.path)
  /** Connectors share the callback paths; only a provider that can sign someone in is an identity. */
  if (method !== 'sso' && !(method === 'social' && isSignInProviderAllowed(input.providerId))) {
    return
  }
  try {
    const subject = await loadSubject({ userId: input.userId })
    if (!subject) return
    let organizationId = subject.organizationId
    if (method === 'sso' && !organizationId) {
      const [provider] = await db
        .select({ organizationId: ssoProvider.organizationId })
        .from(ssoProvider)
        .where(eq(ssoProvider.providerId, input.providerId))
        .limit(1)
      organizationId = provider?.organizationId ?? undefined
    }
    recordAudit({
      actorId: subject.id,
      actorName: subject.name,
      actorEmail: subject.email,
      action: AuditAction.AUTH_IDENTITY_LINKED,
      resourceType: AuditResourceType.USER,
      resourceId: subject.id,
      resourceName: subject.email,
      description: 'Linked a new sign-in identity to the account',
      metadata: {
        outcome: 'success',
        authenticationMethod: method,
        providerId: input.providerId,
        ...(organizationId ? { organizationId } : {}),
      },
      request: input.request,
    })
  } catch {
    logger.warn('Failed to prepare identity link audit event')
  }
}

type OAuthGrantEvent = 'authorized' | 'revoked_by_client' | 'refresh_token_reused'

const OAUTH_GRANT_EVENTS: Record<
  OAuthGrantEvent,
  { action: AuditActionType; describe: (clientName: string) => string }
> = {
  authorized: {
    action: AuditAction.OAUTH_APP_AUTHORIZED,
    describe: (clientName) => `Gave ${clientName} access to the account`,
  },
  revoked_by_client: {
    action: AuditAction.OAUTH_APP_REVOKED,
    describe: (clientName) => `${clientName} signed out of the account`,
  },
  refresh_token_reused: {
    action: AuditAction.AUTH_REFRESH_TOKEN_REUSED,
    describe: (clientName) =>
      `A refresh token of ${clientName} was used twice, so its access was revoked`,
  },
}

/**
 * Records a change to what an OAuth client may do as a person. Whoever presents a used refresh
 * token may not be its owner, so that event has no actor and names the owner as the target.
 */
export async function recordOAuthGrantAudit(input: {
  event: OAuthGrantEvent
  userId: string
  clientId: string
  scopes: readonly string[]
  request?: AuditLogParams['request']
}): Promise<void> {
  try {
    const [subject, [client]] = await Promise.all([
      loadSubject({ userId: input.userId }),
      db
        .select({ name: oauthClient.name })
        .from(oauthClient)
        .where(eq(oauthClient.clientId, input.clientId))
        .limit(1),
    ])
    if (!subject) return
    const reused = input.event === 'refresh_token_reused'
    const clientName = client?.name ?? input.clientId
    const { action, describe } = OAUTH_GRANT_EVENTS[input.event]
    recordAudit({
      actorId: reused ? null : subject.id,
      actorName: reused ? 'Unauthenticated requester' : subject.name,
      actorEmail: reused ? null : subject.email,
      action,
      resourceType: AuditResourceType.OAUTH_CLIENT,
      resourceId: input.clientId,
      resourceName: clientName,
      description: describe(clientName),
      metadata: {
        outcome: reused ? 'failure' : 'success',
        clientId: input.clientId,
        scopes: input.scopes,
        ...(subject.organizationId ? { organizationId: subject.organizationId } : {}),
        ...(reused ? { targetUserId: subject.id } : {}),
        ...(input.event === 'revoked_by_client' ? { revokedBy: 'client' } : {}),
      },
      request: input.request,
    })
  } catch {
    logger.warn('Failed to prepare OAuth grant audit event', { event: input.event })
  }
}

/** Records Sim signing a member out for not having the two-factor their organization requires. */
export async function recordTwoFactorSignOutAudit(input: {
  userId: string
  sessionsRevoked: number
}): Promise<void> {
  try {
    const subject = await loadSubject({ userId: input.userId })
    if (!subject) return
    recordAudit({
      actorId: null,
      actorName: 'System',
      action: AuditAction.AUTH_SESSIONS_REVOKED,
      resourceType: AuditResourceType.USER,
      resourceId: subject.id,
      resourceName: subject.email,
      description:
        'Signed out for not having the two-factor authentication the organization requires',
      metadata: {
        outcome: 'success',
        reason: 'two_factor_required',
        targetUserId: subject.id,
        revocationMode: 'all',
        sessionsRevoked: input.sessionsRevoked,
        ...(subject.organizationId ? { organizationId: subject.organizationId } : {}),
      },
    })
  } catch {
    logger.warn('Failed to prepare two-factor sign-out audit event')
  }
}

interface SecurityAuditActor {
  userId: string
  sessionId: string
  role?: unknown
  impersonatedBy?: unknown
}

export interface AuthenticationSecurityAuditSnapshot {
  kind: SecurityMutation
  actorUserId: string
  /** Absent for a created account, whose id only the response carries. */
  targetUserId?: string
  administrative: boolean
  revocationMode?: 'single' | 'all' | 'other'
  sessionsMatchedBefore?: number
  /** The platform role an account had before a role change. */
  previousRole?: string
}

type SecurityMutation =
  | 'impersonation_started'
  | 'impersonation_ended'
  | 'sessions_revoked'
  | 'user_banned'
  | 'user_unbanned'
  | 'user_created'
  | 'user_role_changed'

const SECURITY_EVENTS: Record<SecurityMutation, { action: AuditActionType; description: string }> =
  {
    impersonation_started: {
      action: AuditAction.AUTH_IMPERSONATION_STARTED,
      description: 'Administrator started impersonating a user',
    },
    impersonation_ended: {
      action: AuditAction.AUTH_IMPERSONATION_ENDED,
      description: 'Administrator stopped impersonating a user',
    },
    sessions_revoked: {
      action: AuditAction.AUTH_SESSIONS_REVOKED,
      description: 'Processed session revocation request',
    },
    user_banned: {
      action: AuditAction.USER_BANNED,
      description: 'Administrator banned a user',
    },
    user_unbanned: {
      action: AuditAction.USER_UNBANNED,
      description: 'Administrator lifted the ban on a user',
    },
    user_created: {
      action: AuditAction.USER_CREATED,
      description: 'Administrator created a user',
    },
    user_role_changed: {
      action: AuditAction.USER_PLATFORM_ROLE_CHANGED,
      description: 'Administrator changed the platform role of a user',
    },
  }

/** Platform-admin endpoints that act on the account named by the request's `userId`. */
const ADMIN_TARGET_MUTATIONS: ReadonlyMap<string, SecurityMutation> = new Map([
  ['/admin/impersonate-user', 'impersonation_started'],
  ['/admin/ban-user', 'user_banned'],
  ['/admin/unban-user', 'user_unbanned'],
  ['/admin/set-role', 'user_role_changed'],
])

const SECURITY_MUTATION_PATHS = new Set([
  ...ADMIN_TARGET_MUTATIONS.keys(),
  '/admin/create-user',
  '/admin/stop-impersonating',
  '/admin/revoke-user-session',
  '/admin/revoke-user-sessions',
  '/revoke-session',
  '/revoke-sessions',
  '/revoke-other-sessions',
])

/** Captures canonical session references and aggregate counts before revocation removes them. */
export async function captureAuthenticationSecurityAudit(input: {
  path: string
  resolveActor: () => Promise<SecurityAuditActor | null>
  requestedUserId?: unknown
  requestedToken?: unknown
}): Promise<AuthenticationSecurityAuditSnapshot | undefined> {
  if (!SECURITY_MUTATION_PATHS.has(input.path)) return undefined
  try {
    const actor = await input.resolveActor()
    if (!actor) return undefined
    if (input.path === '/admin/stop-impersonating') {
      if (typeof actor.impersonatedBy !== 'string' || !actor.impersonatedBy) return undefined
      return {
        kind: 'impersonation_ended',
        actorUserId: actor.impersonatedBy,
        targetUserId: actor.userId,
        administrative: true,
      }
    }

    const administrative = input.path.startsWith('/admin/')
    if (
      administrative &&
      !(typeof actor.role === 'string' && actor.role.split(',').includes('admin'))
    ) {
      return undefined
    }
    if (input.path === '/admin/create-user') {
      return { kind: 'user_created', actorUserId: actor.userId, administrative }
    }
    const adminMutation = ADMIN_TARGET_MUTATIONS.get(input.path)
    if (adminMutation) {
      if (typeof input.requestedUserId !== 'string') return undefined
      const [target] =
        adminMutation === 'user_role_changed'
          ? await db
              .select({ role: user.role })
              .from(user)
              .where(eq(user.id, input.requestedUserId))
              .limit(1)
          : []
      return {
        kind: adminMutation,
        actorUserId: actor.userId,
        targetUserId: input.requestedUserId,
        administrative,
        ...(target?.role ? { previousRole: target.role } : {}),
      }
    }

    const single = input.path === '/revoke-session' || input.path === '/admin/revoke-user-session'
    if (single) {
      if (typeof input.requestedToken !== 'string') return undefined
      const [target] = await db
        .select({ userId: session.userId })
        .from(session)
        .where(
          and(
            eq(session.token, input.requestedToken),
            administrative ? undefined : eq(session.userId, actor.userId)
          )
        )
        .limit(1)
      if (!target) return undefined
      return {
        kind: 'sessions_revoked',
        actorUserId: actor.userId,
        targetUserId: target.userId,
        administrative,
        revocationMode: 'single',
        sessionsMatchedBefore: 1,
      }
    }

    const targetUserId = administrative ? input.requestedUserId : actor.userId
    if (typeof targetUserId !== 'string') return undefined
    const other = input.path === '/revoke-other-sessions'
    const [matched] = await db
      .select({ total: count() })
      .from(session)
      .where(
        and(
          eq(session.userId, targetUserId),
          other ? ne(session.id, actor.sessionId) : undefined,
          other ? gt(session.expiresAt, new Date()) : undefined
        )
      )
    return {
      kind: 'sessions_revoked',
      actorUserId: actor.userId,
      targetUserId,
      administrative,
      revocationMode: other ? 'other' : 'all',
      sessionsMatchedBefore: matched?.total ?? 0,
    }
  } catch {
    logger.warn('Failed to capture authentication security audit context')
    return undefined
  }
}

/** Records accepted security mutations in the target organization with the actual operator. */
export async function recordAuthenticationSecurityAudit(input: {
  snapshot?: AuthenticationSecurityAuditSnapshot
  returned?: unknown
  request?: AuditLogParams['request']
}): Promise<void> {
  if (!input.snapshot || input.returned instanceof Error) return
  if (isAPIError(input.returned) && input.returned.statusCode >= 400) return
  const snapshot = input.snapshot
  /** The admin endpoints answer with the account as they left it. */
  const returnedUser =
    isRecordLike(input.returned) && isRecordLike(input.returned.user) ? input.returned.user : {}
  const targetUserId =
    snapshot.targetUserId ?? (typeof returnedUser.id === 'string' ? returnedUser.id : undefined)
  if (!targetUserId) return
  const roleChanges =
    snapshot.kind === 'user_role_changed'
      ? auditChanges({ role: snapshot.previousRole }, { role: returnedUser.role })
      : undefined
  if (roleChanges?.length === 0) return
  try {
    const [actor, target] = await Promise.all([
      loadSubject({ userId: snapshot.actorUserId }),
      loadSubject({ userId: targetUserId }),
    ])
    if (!actor || !target) return
    recordAudit({
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      action: SECURITY_EVENTS[snapshot.kind].action,
      resourceType: AuditResourceType.USER,
      resourceId: target.id,
      resourceName: target.email,
      description: SECURITY_EVENTS[snapshot.kind].description,
      metadata: {
        outcome: 'success',
        targetUserId: target.id,
        administrative: snapshot.administrative,
        ...(target.organizationId ? { organizationId: target.organizationId } : {}),
        ...(snapshot.revocationMode ? { revocationMode: snapshot.revocationMode } : {}),
        ...(snapshot.sessionsMatchedBefore !== undefined
          ? { sessionsMatchedBefore: snapshot.sessionsMatchedBefore }
          : {}),
        ...(roleChanges ? { changes: roleChanges } : {}),
        ...(snapshot.kind === 'user_created' ? { role: returnedUser.role } : {}),
        ...(snapshot.kind === 'user_banned' && returnedUser.banExpires
          ? { banExpires: returnedUser.banExpires }
          : {}),
      },
      request: input.request,
    })
  } catch {
    logger.warn('Failed to prepare authentication security audit event', { kind: snapshot.kind })
  }
}
