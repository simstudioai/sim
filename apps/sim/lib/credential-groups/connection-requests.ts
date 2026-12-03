import { db } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  organization,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { truncate } from '@sim/utils/string'
import { and, count, eq, gt, inArray, isNotNull } from 'drizzle-orm'
import { renderCredentialGroupInvitationEmail } from '@/components/emails/credential-groups/render'
import { getCredentialGroupInvitationSubject } from '@/components/emails/subjects'
import { resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { resourceScopeCondition } from '@/lib/core/resource-scope.server'
import {
  LIVE_ENROLLMENT_STATUSES,
  listCredentialGroupCredentialReferences,
} from '@/lib/credential-groups/credentials'
import { lockCredentialGroupInvitationTarget } from '@/lib/credential-groups/enrollments'
import { acquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import { sendEmail } from '@/lib/messaging/email/mailer'
import { getFromEmailAddress } from '@/lib/messaging/email/utils'

const logger = createLogger('CredentialGroupConnectionRequests')

const DAY_MS = 24 * 60 * 60 * 1000
/** Matches the admin invitation lifetime, so an unbound requested enrollment ages out alike. */
const REQUESTED_ENROLLMENT_TTL_MS = 7 * DAY_MS

/** What a workflow may learn about one person and integration. Nothing finer is exposed. */
export type OrganizationAccountConnectionStatus = 'connected' | 'not_connected' | 'needs_reconnect'

export class ConnectionRequestDailyLimitError extends Error {
  constructor() {
    super('This organization reached its daily limit for workflow connection requests')
    this.name = 'ConnectionRequestDailyLimitError'
  }
}

/**
 * Collapses a person's enrollment and credentials for one integration into a workflow-safe
 * status. `connected` uses the same live-account query as Find Organization Account, so the
 * returned credential is the one that operation would return. `needs_reconnect` means a live
 * enrollment holds an account the provider stopped honoring. Everything else, including an
 * invitation, a revocation, a failed delivery, or no enrollment at all, is `not_connected`.
 */
export async function loadOrganizationAccountConnectionStatus(input: {
  organizationId: string
  credentialGroupId: string
  credentialGroupOptionIds: string[]
  email: string
  providerId: string
}): Promise<{ status: OrganizationAccountConnectionStatus; credentialId: string | null }> {
  if (input.credentialGroupOptionIds.length === 0)
    return { status: 'not_connected', credentialId: null }
  const { credentials } = await listCredentialGroupCredentialReferences({
    organizationId: input.organizationId,
    credentialGroupId: input.credentialGroupId,
    credentialGroupOptionIds: input.credentialGroupOptionIds,
    email: input.email,
    credentialProviderIds: [input.providerId],
    limit: 1,
  })
  const [connected] = credentials
  if (connected) return { status: 'connected', credentialId: connected.credentialId }

  const [stale] = await db
    .select({ id: credential.id })
    .from(credential)
    .innerJoin(
      credentialGroupEnrollment,
      eq(credentialGroupEnrollment.id, credential.credentialGroupEnrollmentId)
    )
    .where(
      and(
        resourceScopeCondition(
          credential,
          resourceScopeFromOwner({ organizationId: input.organizationId })
        ),
        eq(credential.type, 'managed_oauth'),
        eq(credential.managedOauthStatus, 'needs_reauth'),
        eq(credential.providerId, input.providerId),
        inArray(credential.credentialGroupOptionId, input.credentialGroupOptionIds),
        eq(credentialGroupEnrollment.credentialGroupId, input.credentialGroupId),
        eq(credentialGroupEnrollment.email, input.email),
        isNotNull(credentialGroupEnrollment.userId),
        eq(credential.createdBy, credentialGroupEnrollment.userId),
        inArray(credentialGroupEnrollment.status, [...LIVE_ENROLLMENT_STATUSES])
      )
    )
    .limit(1)
  return stale
    ? { status: 'needs_reconnect', credentialId: null }
    : { status: 'not_connected', credentialId: null }
}

/** The group's public identity and display names, for the connect link and its email. */
export async function loadConnectionRequestGroup(credentialGroupId: string) {
  const [row] = await db
    .select({
      publicId: credentialGroup.publicId,
      groupName: credentialGroup.name,
      organizationName: organization.name,
    })
    .from(credentialGroup)
    .innerJoin(organization, eq(organization.id, credentialGroup.organizationId))
    .where(eq(credentialGroup.id, credentialGroupId))
    .limit(1)
  if (!row) throw new Error('Credential group not found')
  return row
}

export interface RecordedConnectionRequest {
  enrollmentId: string
  /** Whether this request created the enrollment. */
  created: boolean
  /** Whether the person should be emailed now: a new request, or a reminder past the cooldown. */
  notify: boolean
}

/**
 * Records one workflow's request that a person connect an account. Runs in one transaction:
 * the group lock serializes the daily cap, and the per-email invitation lock is the one admin
 * invitations take, so a request never races an invite for the same address.
 *
 * Only an absent enrollment is created. An existing one is never changed in status or
 * attribution: a revoked person stays revoked, an admin's invitation stays the admin's, and a
 * connected person stays connected. The only write to an existing row is claiming the reminder
 * slot on an unbound, still-invited enrollment a workflow created, at most once a day.
 */
export async function recordCredentialGroupConnectionRequest(input: {
  credentialGroupId: string
  email: string
  workflowId: string
  dailyLimit: number
  sendEmail: boolean
}): Promise<RecordedConnectionRequest> {
  return db.transaction(async (tx) => {
    const now = new Date()
    await acquireAdvisoryXactLock(
      tx,
      'credential_group_connection_request',
      `credential-group-connection-request:${input.credentialGroupId}`
    )
    const [recent] = await tx
      .select({ total: count() })
      .from(credentialGroupEnrollment)
      .where(
        and(
          eq(credentialGroupEnrollment.credentialGroupId, input.credentialGroupId),
          isNotNull(credentialGroupEnrollment.requestedByWorkflowId),
          gt(credentialGroupEnrollment.createdAt, new Date(now.getTime() - DAY_MS))
        )
      )
    /** Checked before the address is looked up, so hitting the cap says nothing about the person. */
    if ((recent?.total ?? 0) >= input.dailyLimit) throw new ConnectionRequestDailyLimitError()

    await lockCredentialGroupInvitationTarget(tx, input.credentialGroupId, input.email)
    const [existing] = await tx
      .select({
        id: credentialGroupEnrollment.id,
        status: credentialGroupEnrollment.status,
        userId: credentialGroupEnrollment.userId,
        sentAt: credentialGroupEnrollment.sentAt,
        requestedByWorkflowId: credentialGroupEnrollment.requestedByWorkflowId,
      })
      .from(credentialGroupEnrollment)
      .where(
        and(
          eq(credentialGroupEnrollment.credentialGroupId, input.credentialGroupId),
          eq(credentialGroupEnrollment.email, input.email)
        )
      )
      .limit(1)

    if (existing) {
      const remind =
        input.sendEmail &&
        existing.requestedByWorkflowId !== null &&
        existing.status === 'invited' &&
        existing.userId === null &&
        (!existing.sentAt || existing.sentAt.getTime() <= now.getTime() - DAY_MS)
      if (remind) {
        await tx
          .update(credentialGroupEnrollment)
          .set({ sentAt: now, updatedAt: now })
          .where(eq(credentialGroupEnrollment.id, existing.id))
      }
      return { enrollmentId: existing.id, created: false, notify: remind }
    }

    const enrollmentId = generateId()
    await tx.insert(credentialGroupEnrollment).values({
      id: enrollmentId,
      credentialGroupId: input.credentialGroupId,
      email: input.email,
      status: 'invited',
      /** No invitation link is issued: the person signs in on the connect page instead. */
      invitationTokenHash: sha256Hex(generateId()),
      invitationExpiresAt: new Date(now.getTime() + REQUESTED_ENROLLMENT_TTL_MS),
      invitedAt: now,
      sentAt: input.sendEmail ? now : null,
      createdBy: null,
      requestedByWorkflowId: input.workflowId,
      createdAt: now,
      updatedAt: now,
    })
    return { enrollmentId, created: true, notify: input.sendEmail }
  })
}

/**
 * Emails the person the stable connect link. A failed delivery is recorded for admins on the
 * enrollment and never surfaces to the workflow, whose result must not depend on the person.
 */
export async function sendConnectionRequestEmail(input: {
  enrollmentId: string
  email: string
  organizationName: string
  credentialGroupName: string
  providerName: string
  connectUrl: string
}): Promise<void> {
  let failure: string
  try {
    const html = await renderCredentialGroupInvitationEmail({
      recipientEmail: input.email,
      workspaceName: input.organizationName,
      credentialGroupName: input.credentialGroupName,
      invitationLink: input.connectUrl,
      requestedProviderName: input.providerName,
    })
    const result = await sendEmail({
      to: input.email,
      subject: getCredentialGroupInvitationSubject(undefined, input.organizationName),
      html,
      from: getFromEmailAddress(),
      emailType: 'transactional',
    })
    if (result.success) return
    failure = result.message
  } catch (error) {
    failure = getErrorMessage(error, 'Failed to send connection request email')
  }
  logger.warn('Connection request email failed', { enrollmentId: input.enrollmentId })
  await db
    .update(credentialGroupEnrollment)
    .set({ lastDeliveryError: truncate(failure, 500), updatedAt: new Date() })
    .where(eq(credentialGroupEnrollment.id, input.enrollmentId))
}
