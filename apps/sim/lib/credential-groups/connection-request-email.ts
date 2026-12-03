import { db } from '@sim/db'
import { credentialGroup, credentialGroupEnrollment, organization, workflow } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { isRecordLike } from '@sim/utils/object'
import { truncate } from '@sim/utils/string'
import { and, eq, isNull } from 'drizzle-orm'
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
  }
}

/**
 * Sends the email a workflow's connection request enqueued. The enrollment is read again first,
 * so a person who was revoked, or who connected, after the request was accepted gets nothing.
 * A failed delivery is recorded on the enrollment for admins and retried by the outbox; a
 * successful one clears it.
 */
const sendConnectionRequestEmail: OutboxHandler = async (rawPayload) => {
  const payload = parsePayload(rawPayload)
  const [target] = await db
    .select({
      email: credentialGroupEnrollment.email,
      organizationName: organization.name,
      credentialGroupName: credentialGroup.name,
    })
    .from(credentialGroupEnrollment)
    .innerJoin(credentialGroup, eq(credentialGroup.id, credentialGroupEnrollment.credentialGroupId))
    .innerJoin(organization, eq(organization.id, credentialGroup.organizationId))
    .where(
      and(
        eq(credentialGroupEnrollment.id, payload.enrollmentId),
        eq(credentialGroupEnrollment.status, 'invited'),
        isNull(credentialGroupEnrollment.userId)
      )
    )
    .limit(1)
  if (!target) return
  const [requester] = await db
    .select({ name: workflow.name })
    .from(workflow)
    .where(and(eq(workflow.id, payload.workflowId), eq(workflow.workspaceId, payload.workspaceId)))
    .limit(1)
  const workflowName = requester?.name ?? 'A workflow'

  const html = await renderCredentialGroupInvitationEmail({
    recipientEmail: target.email,
    workspaceName: target.organizationName,
    credentialGroupName: target.credentialGroupName,
    invitationLink: payload.connectUrl,
    workflowRequest: { workflowName, providerName: payload.providerName },
  })
  const result = await sendEmail({
    to: target.email,
    subject: getCredentialGroupConnectionRequestSubject({
      workflowName,
      organizationName: target.organizationName,
      providerName: payload.providerName,
    }),
    html,
    from: getFromEmailAddress(),
    emailType: 'transactional',
  })
  await db
    .update(credentialGroupEnrollment)
    .set({
      lastDeliveryError: result.success ? null : truncate(result.message, 500),
      updatedAt: new Date(),
    })
    .where(eq(credentialGroupEnrollment.id, payload.enrollmentId))
  if (!result.success) {
    logger.warn('Connection request email failed', { enrollmentId: payload.enrollmentId })
    throw new Error('Connection request email delivery failed')
  }
}

export const credentialGroupConnectionRequestOutboxHandlers = {
  [CONNECTION_REQUEST_EMAIL_EVENT]: sendConnectionRequestEmail,
} as const
