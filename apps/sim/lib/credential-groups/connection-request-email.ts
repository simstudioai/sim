import { db } from '@sim/db'
import { credentialGroup, credentialGroupEnrollment, organization, workflow } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { truncate, truncateAtCodePoint } from '@sim/utils/string'
import { and, eq, inArray, isNotNull, isNull, type SQL } from 'drizzle-orm'
import { renderCredentialGroupInvitationEmail } from '@/components/emails/credential-groups/render'
import { getCredentialGroupConnectionRequestSubject } from '@/components/emails/subjects'
import type { OutboxHandler } from '@/lib/core/outbox/service'
import {
  CONNECTION_REQUEST_EMAIL_EVENT,
  type ConnectionRequestEmailPayload,
} from '@/lib/credential-groups/connection-request-event'
import { sendEmail } from '@/lib/messaging/email/mailer'
import { getFromEmailAddress } from '@/lib/messaging/email/utils'

const logger = createLogger('CredentialGroupConnectionRequestEmail')

const WORKFLOW_NAME_MAX_LENGTH = 60

function parsePayload(payload: unknown): ConnectionRequestEmailPayload {
  if (
    !isRecordLike(payload) ||
    typeof payload.enrollmentId !== 'string' ||
    typeof payload.workspaceId !== 'string' ||
    typeof payload.workflowId !== 'string' ||
    typeof payload.providerName !== 'string' ||
    typeof payload.connectUrl !== 'string'
  )
    throw new Error('Invalid connection request email payload')
  return {
    enrollmentId: payload.enrollmentId,
    workspaceId: payload.workspaceId,
    workflowId: payload.workflowId,
    providerName: payload.providerName,
    connectUrl: payload.connectUrl,
    reminder: payload.reminder === true,
  }
}

/**
 * The requesting workflow's name as the email body shows it. The name is whatever its builder
 * typed, so control and invisible formatting characters (which could reorder or hide text) are
 * removed, whitespace is collapsed, and it is cut to {@link WORKFLOW_NAME_MAX_LENGTH} characters.
 */
function connectionRequestWorkflowName(name: string | undefined): string {
  const cleaned = (name ?? '')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned ? truncateAtCodePoint(cleaned, WORKFLOW_NAME_MAX_LENGTH, '…') : 'A workflow'
}

/**
 * The enrollment as the request left it: still unbound, still the workflow's request (an
 * admin's invitation clears that), and not issued again since (a reinvitation moves `invitedAt`).
 */
function stillRequested(enrollmentId: string, invitedAt: Date): SQL | undefined {
  return and(
    eq(credentialGroupEnrollment.id, enrollmentId),
    eq(credentialGroupEnrollment.invitedAt, invitedAt),
    inArray(credentialGroupEnrollment.status, ['invited', 'delivery_failed']),
    isNull(credentialGroupEnrollment.userId),
    isNotNull(credentialGroupEnrollment.requestedByWorkflowId)
  )
}

/**
 * Sends the email a workflow's connection request enqueued. The enrollment is read again first,
 * so a person who was revoked, connected, or reinvited by an admin after the request was accepted
 * gets nothing.
 *
 * A failed delivery marks the enrollment `delivery_failed` with its error, as an admin invitation
 * does (People shows "Email failed"), and throws so the outbox retries. Once the provider accepted
 * the email the handler never throws: failing to record that would make the outbox send it again.
 * Both writes are conditional on the enrollment still being as the request left it, so they never
 * overwrite a later admin action.
 */
const sendConnectionRequestEmail: OutboxHandler = async (rawPayload) => {
  const payload = parsePayload(rawPayload)
  const [target] = await db
    .select({
      email: credentialGroupEnrollment.email,
      invitedAt: credentialGroupEnrollment.invitedAt,
      organizationName: organization.name,
      credentialGroupName: credentialGroup.name,
    })
    .from(credentialGroupEnrollment)
    .innerJoin(credentialGroup, eq(credentialGroup.id, credentialGroupEnrollment.credentialGroupId))
    .innerJoin(organization, eq(organization.id, credentialGroup.organizationId))
    .where(
      and(
        eq(credentialGroupEnrollment.id, payload.enrollmentId),
        inArray(credentialGroupEnrollment.status, ['invited', 'delivery_failed']),
        isNull(credentialGroupEnrollment.userId),
        isNotNull(credentialGroupEnrollment.requestedByWorkflowId)
      )
    )
    .limit(1)
  if (!target) return
  const [requester] = await db
    .select({ name: workflow.name })
    .from(workflow)
    .where(and(eq(workflow.id, payload.workflowId), eq(workflow.workspaceId, payload.workspaceId)))
    .limit(1)

  const html = await renderCredentialGroupInvitationEmail({
    recipientEmail: target.email,
    workspaceName: target.organizationName,
    ownerKind: 'organization',
    credentialGroupName: target.credentialGroupName,
    invitationLink: payload.connectUrl,
    workflowRequest: {
      workflowName: connectionRequestWorkflowName(requester?.name),
      providerName: payload.providerName,
    },
  })
  const result = await sendEmail({
    to: target.email,
    subject: getCredentialGroupConnectionRequestSubject({
      organizationName: target.organizationName,
      providerName: payload.providerName,
      reminder: payload.reminder,
    }),
    html,
    from: getFromEmailAddress(),
    emailType: 'transactional',
  })

  if (!result.success) {
    await db
      .update(credentialGroupEnrollment)
      .set({
        status: 'delivery_failed',
        lastDeliveryError: truncate(result.message, 500),
        updatedAt: new Date(),
      })
      .where(stillRequested(payload.enrollmentId, target.invitedAt))
    logger.warn('Connection request email failed', { enrollmentId: payload.enrollmentId })
    throw new Error('Connection request email delivery failed')
  }

  try {
    await db
      .update(credentialGroupEnrollment)
      .set({ status: 'invited', lastDeliveryError: null, updatedAt: new Date() })
      .where(stillRequested(payload.enrollmentId, target.invitedAt))
  } catch (error) {
    logger.error('Failed to record a sent connection request email', {
      enrollmentId: payload.enrollmentId,
      error: getErrorMessage(error),
    })
  }
}

export const credentialGroupConnectionRequestOutboxHandlers = {
  [CONNECTION_REQUEST_EMAIL_EVENT]: sendConnectionRequestEmail,
} as const
