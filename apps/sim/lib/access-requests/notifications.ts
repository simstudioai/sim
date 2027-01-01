import { db } from '@sim/db'
import { member, outboxEvent, permissionAccessRequest, user, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { resolveEffectiveWorkspacePermission } from '@sim/platform-authz/workspace'
import { and, asc, eq, gt, gte, inArray, isNull, ne } from 'drizzle-orm'
import { z } from 'zod'
import type { PermissionAccessRequestEmailKind } from '@/components/emails/notifications'
import { renderPermissionAccessRequestEmail } from '@/components/emails/render'
import { getEmailSubject } from '@/components/emails/subjects'
import { loadAccessRequestMembership } from '@/lib/access-requests/application/authorization'
import { ACCESS_REQUEST_MAX_JOINED } from '@/lib/access-requests/constants'
import { getMyAccessRequestHref } from '@/lib/access-requests/navigation'
import {
  PERMISSION_ACCESS_REQUEST_CREATED_EVENT,
  PERMISSION_ACCESS_REQUEST_DECIDED_EVENT,
  PERMISSION_ACCESS_REQUEST_NOTIFY_ADMIN_EVENT,
  PERMISSION_ACCESS_REQUEST_NOTIFY_FILER_EVENT,
} from '@/lib/access-requests/notification-events'
import { pendingEntryCondition, storedGrantedFor } from '@/lib/access-requests/repository'
import { isApprovedWithChange } from '@/lib/access-requests/requested-for'
import { isAccessRequestEnabled } from '@/lib/access-requests/settings'
import { WORKSPACE_MEMBERSHIP_TARGET_KEY } from '@/lib/access-requests/targets'
import { isAccountBlocked } from '@/lib/auth/ban'
import {
  continueOutboxHandler,
  type OutboxEventContext,
  type OutboxHandlerRegistry,
} from '@/lib/core/outbox/service'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { hasEmailService, sendEmail } from '@/lib/messaging/email/mailer'

const logger = createLogger('PermissionAccessRequestNotifications')
const ADMIN_RECIPIENT_PAGE_SIZE = 50
const notificationPayloadSchema = z.object({ requestId: z.string().min(1).max(256) }).strict()
const createdPayloadSchema = notificationPayloadSchema.extend({
  afterMemberId: z.string().min(1).max(256).optional(),
})
const adminPayloadSchema = notificationPayloadSchema.extend({
  recipientUserId: z.string().min(1).max(256),
})

async function loadRequest(requestId: string) {
  const [request] = await db
    .select({
      id: permissionAccessRequest.id,
      organizationId: permissionAccessRequest.organizationId,
      requesterId: permissionAccessRequest.requesterId,
      workspaceId: permissionAccessRequest.workspaceId,
      status: permissionAccessRequest.status,
      decidedAt: permissionAccessRequest.decidedAt,
      createdAt: permissionAccessRequest.createdAt,
      membershipId: permissionAccessRequest.membershipId,
      targetKey: permissionAccessRequest.targetKey,
      filedByUserId: permissionAccessRequest.filedByUserId,
      decidedBy: permissionAccessRequest.decidedBy,
      requestedFor: permissionAccessRequest.requestedFor,
      decision: permissionAccessRequest.decision,
    })
    .from(permissionAccessRequest)
    .where(eq(permissionAccessRequest.id, requestId))
    .limit(1)
  return request ?? null
}

type NotificationRequest = NonNullable<Awaited<ReturnType<typeof loadRequest>>>

/** Whether a closed request's requester has since asked for the same item again. */
async function wasAskedAgain(request: NotificationRequest): Promise<boolean> {
  if (request.status !== 'closed') return false
  const [again] = await db
    .select({ id: permissionAccessRequest.id })
    .from(permissionAccessRequest)
    .where(
      and(
        eq(permissionAccessRequest.organizationId, request.organizationId),
        eq(permissionAccessRequest.requesterId, request.requesterId),
        eq(permissionAccessRequest.targetKey, request.targetKey),
        eq(permissionAccessRequest.status, 'pending'),
        ne(permissionAccessRequest.id, request.id),
        gte(permissionAccessRequest.createdAt, request.createdAt)
      )
    )
    .limit(1)
  return Boolean(again)
}

/**
 * A workspace admin's invitation filed it for someone not yet in the workspace: the inviter hears
 * the decision, and the invitee learns of access as an invitation would tell them.
 */
function isMembershipRequest(request: NotificationRequest): boolean {
  return request.targetKey === WORKSPACE_MEMBERSHIP_TARGET_KEY
}

async function requesterHasCurrentAccess(request: NotificationRequest): Promise<boolean> {
  if (request.workspaceId) {
    const [scope] = await db
      .select({ organizationId: workspace.organizationId })
      .from(workspace)
      .where(and(eq(workspace.id, request.workspaceId), isNull(workspace.archivedAt)))
      .limit(1)
    if (!scope || scope.organizationId !== request.organizationId) return false
  }
  const membership = await loadAccessRequestMembership(
    db,
    request.requesterId,
    request.workspaceId &&
      !isMembershipRequest(request) &&
      request.requestedFor !== 'requester_everywhere'
      ? { kind: 'workspace', workspaceId: request.workspaceId }
      : { kind: 'organization', organizationId: request.organizationId },
    request.organizationId
  )
  return membership?.membershipId === request.membershipId
}

/**
 * The open request to tell reviewers about: the one filed or, once its requester withdrew it or
 * lost their access, the oldest other request in its workspace entry. Joining an entry announces
 * nothing, so nothing else tells them of it.
 */
async function loadReviewableRequest(requestId: string): Promise<NotificationRequest | null> {
  const request = await loadRequest(requestId)
  if (!request) return null
  if (request.status === 'pending' && (await requesterHasCurrentAccess(request))) return request
  if (request.requestedFor !== 'workspace' || !request.workspaceId) return null
  const joined = await db
    .select({ id: permissionAccessRequest.id })
    .from(permissionAccessRequest)
    .where(
      and(
        pendingEntryCondition({
          organizationId: request.organizationId,
          workspaceId: request.workspaceId,
          targetKey: request.targetKey,
        }),
        ne(permissionAccessRequest.id, request.id)
      )
    )
    .orderBy(asc(permissionAccessRequest.createdAt), asc(permissionAccessRequest.id))
    .limit(ACCESS_REQUEST_MAX_JOINED)
  for (const { id } of joined) {
    const other = await loadRequest(id)
    if (other?.status === 'pending' && (await requesterHasCurrentAccess(other))) return other
  }
  return null
}

/**
 * Who an email goes to: the requester; a reviewer — an organization owner or admin, among them
 * the person who filed a request for the requester; or the workspace admin whose invitation filed
 * a membership request.
 */
type NotificationRecipient = 'requester' | 'reviewer' | 'inviter'

function requestLink(request: NotificationRequest, recipient: NotificationRecipient): string {
  if (recipient === 'inviter' && request.workspaceId) {
    return new URL(
      `/workspace/${encodeURIComponent(request.workspaceId)}/settings/teammates`,
      getBaseUrl()
    ).toString()
  }
  if (recipient === 'requester') {
    return new URL(
      getMyAccessRequestHref(
        /** One for every workspace outlives the requester's place in the one it was filed from. */
        request.workspaceId && request.requestedFor !== 'requester_everywhere'
          ? { kind: 'workspace', workspaceId: request.workspaceId }
          : { kind: 'organization', organizationId: request.organizationId },
        request.id
      ),
      getBaseUrl()
    ).toString()
  }

  const url = new URL('/access-requests', getBaseUrl())
  url.searchParams.set('organizationId', request.organizationId)
  url.searchParams.set('view', 'review')
  url.searchParams.set('request-id', request.id)
  return url.toString()
}

async function deliverNotification(
  request: NotificationRequest,
  kind: PermissionAccessRequestEmailKind,
  recipientUserId: string,
  recipient: NotificationRecipient,
  context: OutboxEventContext
): Promise<void> {
  const html = await renderPermissionAccessRequestEmail({
    kind,
    requestLink: requestLink(request, recipient),
  })
  const recipientQuery = db
    .select({
      email: user.email,
      suspendedAt: user.suspendedAt,
      banned: user.banned,
      banExpires: user.banExpires,
    })
    .from(user)
    .where(eq(user.id, recipientUserId))
  const [recipientRow] = await recipientQuery.limit(1)
  if (!recipientRow || isAccountBlocked(recipientRow)) return
  if (recipient === 'reviewer') {
    const [membership] = await db
      .select({ id: member.id })
      .from(member)
      .where(
        and(
          eq(member.userId, recipientUserId),
          eq(member.organizationId, request.organizationId),
          inArray(member.role, ['admin', 'owner'])
        )
      )
      .limit(1)
    if (!membership) return
  }
  if (
    recipient === 'inviter' &&
    (!request.workspaceId ||
      (await resolveEffectiveWorkspacePermission(
        recipientUserId,
        request.workspaceId,
        request.organizationId
      )) !== 'admin')
  )
    return
  context.signal.throwIfAborted()
  const result = await sendEmail({
    to: recipientRow.email,
    subject: getEmailSubject(`permission-access-request-${kind}`),
    html,
    emailType: 'transactional',
  })
  if (!result.success) throw new Error('Failed to send access request notification')
}

/**
 * Fan-out replays insert the same child IDs; one failed recipient cannot prevent
 * other administrators receiving their messages. Provider sends remain at-least-once
 * across a crash between delivery and outbox completion.
 */
export const permissionAccessRequestOutboxHandlers = {
  [PERMISSION_ACCESS_REQUEST_CREATED_EVENT]: async (rawPayload, context) => {
    const { requestId, afterMemberId } = createdPayloadSchema.parse(rawPayload)
    const request = await loadReviewableRequest(requestId)
    if (!request || !(await isAccessRequestEnabled(request.organizationId))) {
      return
    }
    if (!hasEmailService()) {
      logger.info('Access request email skipped because email is not configured', { requestId })
      return
    }
    const recipients = await db
      .select({ id: member.id, userId: member.userId })
      .from(member)
      .where(
        and(
          eq(member.organizationId, request.organizationId),
          inArray(member.role, ['admin', 'owner']),
          afterMemberId ? gt(member.id, afterMemberId) : undefined
        )
      )
      .orderBy(asc(member.id))
      .limit(ADMIN_RECIPIENT_PAGE_SIZE)
    if (recipients.length === 0) return
    context.signal.throwIfAborted()
    await db
      .insert(outboxEvent)
      .values(
        recipients.map((recipient) => ({
          id: `${PERMISSION_ACCESS_REQUEST_NOTIFY_ADMIN_EVENT}:${requestId}:${recipient.userId}`,
          eventType: PERMISSION_ACCESS_REQUEST_NOTIFY_ADMIN_EVENT,
          payload: { requestId, recipientUserId: recipient.userId },
        }))
      )
      .onConflictDoNothing({ target: outboxEvent.id })
    await context.checkpointPayload({ afterMemberId: recipients[recipients.length - 1].id })
    if (recipients.length === ADMIN_RECIPIENT_PAGE_SIZE) {
      return continueOutboxHandler('Continue access request administrator notifications')
    }
  },
  [PERMISSION_ACCESS_REQUEST_NOTIFY_ADMIN_EVENT]: async (rawPayload, context) => {
    const { requestId, recipientUserId } = adminPayloadSchema.parse(rawPayload)
    const request = await loadReviewableRequest(requestId)
    if (
      !request ||
      recipientUserId === request.filedByUserId ||
      !hasEmailService() ||
      !(await isAccessRequestEnabled(request.organizationId))
    ) {
      return
    }
    await deliverNotification(request, 'created', recipientUserId, 'reviewer', context)
  },
  [PERMISSION_ACCESS_REQUEST_DECIDED_EVENT]: async (rawPayload, context) => {
    const { requestId } = notificationPayloadSchema.parse(rawPayload)
    const request = await loadRequest(requestId)
    if (!request || request.status === 'pending' || !hasEmailService()) return
    if (
      request.filedByUserId &&
      (request.status === 'fulfilled' || request.status === 'declined') &&
      request.filedByUserId !== request.decidedBy
    ) {
      await db
        .insert(outboxEvent)
        .values({
          id: `${PERMISSION_ACCESS_REQUEST_NOTIFY_FILER_EVENT}:${requestId}`,
          eventType: PERMISSION_ACCESS_REQUEST_NOTIFY_FILER_EVENT,
          payload: { requestId },
        })
        .onConflictDoNothing({ target: outboxEvent.id })
    }
    /** A requester who withdrew the request, or asked again and replaced it, needs no email. */
    if (
      isMembershipRequest(request) ||
      request.decidedBy === request.requesterId ||
      (await wasAskedAgain(request)) ||
      !(await requesterHasCurrentAccess(request))
    )
      return
    const changed = isApprovedWithChange({
      requestedFor: request.requestedFor,
      grantedFor: storedGrantedFor(request),
    })
    await deliverNotification(
      request,
      changed ? 'approved-with-change' : 'decided',
      request.requesterId,
      'requester',
      context
    )
  },
  /** The person who filed a request for the requester hears it was decided while they still review. */
  [PERMISSION_ACCESS_REQUEST_NOTIFY_FILER_EVENT]: async (rawPayload, context) => {
    const { requestId } = notificationPayloadSchema.parse(rawPayload)
    const request = await loadRequest(requestId)
    if (!request?.filedByUserId || request.status === 'pending' || !hasEmailService()) return
    if (isMembershipRequest(request))
      await deliverNotification(
        request,
        'invitation-decided',
        request.filedByUserId,
        'inviter',
        context
      )
    else
      await deliverNotification(
        request,
        'filed-decided',
        request.filedByUserId,
        'reviewer',
        context
      )
  },
} satisfies OutboxHandlerRegistry
