import { AuditAction, type AuditActionType, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { member, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'

const logger = createLogger('TwoFactorAudit')

type TwoFactorAuditEvent =
  | 'enabled'
  | 'changed'
  | 'disabled'
  | 'backup_codes_regenerated'
  | 'reset'
  | 'removed'
  | 'locked'
  | 'sign_in_succeeded'
  | 'sign_in_failed'

const EVENTS: Record<TwoFactorAuditEvent, { action: AuditActionType; description: string }> = {
  enabled: {
    action: AuditAction.AUTH_TWO_FACTOR_ENABLED,
    description: 'Turned on two-factor authentication',
  },
  changed: {
    action: AuditAction.AUTH_TWO_FACTOR_CHANGED,
    description: 'Changed two-factor authenticator app',
  },
  disabled: {
    action: AuditAction.AUTH_TWO_FACTOR_DISABLED,
    description: 'Turned off two-factor authentication',
  },
  backup_codes_regenerated: {
    action: AuditAction.AUTH_TWO_FACTOR_BACKUP_CODES_REGENERATED,
    description: 'Regenerated two-factor backup codes',
  },
  reset: {
    action: AuditAction.AUTH_TWO_FACTOR_RESET,
    description: 'Administrator reset two-factor authentication',
  },
  removed: {
    action: AuditAction.AUTH_TWO_FACTOR_REMOVED,
    description: 'Two-factor authentication set up before the email was verified was removed',
  },
  locked: {
    action: AuditAction.AUTH_TWO_FACTOR_LOCKED,
    description: 'Two-factor codes locked after repeated failures',
  },
  sign_in_succeeded: {
    action: AuditAction.AUTH_LOGIN_SUCCEEDED,
    description: 'User signed in',
  },
  sign_in_failed: {
    action: AuditAction.AUTH_LOGIN_FAILED,
    description: 'Authentication attempt rejected',
  },
}

interface TwoFactorAuditInput {
  event: TwoFactorAuditEvent
  /** Whose second factor this is about. */
  userId: string
  /** Who acted, when that is not the user themselves (an administrator reset). */
  actorUserId?: string
  metadata?: Record<string, unknown>
  request?: { headers: { get(name: string): string | null } }
}

async function loadUser(userId: string) {
  const [row] = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      organizationId: member.organizationId,
    })
    .from(user)
    .leftJoin(member, eq(member.userId, user.id))
    .where(eq(user.id, userId))
    .limit(1)
  return row
}

/**
 * Records a change to, or use of, a user's second factor. A failed code is attributed to the
 * user it was entered against but recorded without an authenticated actor, as other rejected
 * sign-ins are. Never throws: an audit write must not fail the request it describes.
 */
export async function recordTwoFactorAudit(input: TwoFactorAuditInput): Promise<void> {
  try {
    const subject = await loadUser(input.userId)
    if (!subject) return
    const actor =
      input.event === 'sign_in_failed' || input.event === 'locked'
        ? null
        : input.actorUserId && input.actorUserId !== subject.id
          ? await loadUser(input.actorUserId)
          : subject
    const { action, description } = EVENTS[input.event]
    recordAudit({
      actorId: actor?.id ?? null,
      actorName: actor?.name ?? 'Unauthenticated requester',
      actorEmail: actor?.email ?? null,
      action,
      resourceType: AuditResourceType.USER,
      resourceId: subject.id,
      resourceName: subject.email,
      description,
      metadata: {
        outcome:
          input.event === 'sign_in_failed' || input.event === 'locked' ? 'failure' : 'success',
        ...(input.event.startsWith('sign_in') ? { authenticationMethod: 'two_factor' } : {}),
        ...(subject.organizationId ? { organizationId: subject.organizationId } : {}),
        ...(actor?.id !== subject.id ? { targetUserId: subject.id } : {}),
        ...input.metadata,
      },
      request: input.request,
    })
  } catch {
    logger.warn('Failed to record two-factor audit event', { event: input.event })
  }
}
