import { db } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupConnectionRequest,
  credentialGroupConnectionRequestPolicy,
  credentialGroupEnrollment,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, count, eq, gt, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import { resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { resourceScopeCondition } from '@/lib/core/resource-scope.server'
import {
  CONNECTION_REQUEST_EMAIL_EVENT,
  type ConnectionRequestEmailPayload,
} from '@/lib/credential-groups/connection-request-event'
import {
  type ConnectionRequestPolicy,
  storedConnectionRequestPolicySchema,
} from '@/lib/credential-groups/connection-request-policy'
import {
  LIVE_ENROLLMENT_STATUSES,
  listCredentialGroupCredentialReferences,
} from '@/lib/credential-groups/credentials'
import {
  createUnissuedInvitationTokenHash,
  lockCredentialGroupInvitationTarget,
} from '@/lib/credential-groups/enrollments'
import { acquireAdvisoryXactLock } from '@/lib/db/advisory-locks'

const DAY_MS = 24 * 60 * 60 * 1000
/** Matches the admin invitation lifetime, so an unbound requested enrollment ages out alike. */
const REQUESTED_ENROLLMENT_TTL_MS = 7 * DAY_MS
/** Reminders a workflow-requested enrollment may receive after its first email. */
const CONNECTION_REQUEST_MAX_REMINDERS = 3
/** No reminder goes out for an enrollment requested longer ago than this. */
const CONNECTION_REQUEST_REMINDER_WINDOW_MS = 30 * DAY_MS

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

/** The group's public identity, for the connect link. */
export async function loadConnectionRequestGroup(credentialGroupId: string) {
  const [row] = await db
    .select({ publicId: credentialGroup.publicId })
    .from(credentialGroup)
    .where(eq(credentialGroup.id, credentialGroupId))
    .limit(1)
  if (!row) throw new Error('Credential group not found')
  return row
}

/**
 * The admin's stored connection request policy and its revision. `revision` is `0` and
 * `policy` is `null` while none was ever saved, which means requests are off.
 */
export async function loadConnectionRequestPolicy(
  credentialGroupId: string
): Promise<{ revision: number; policy: ConnectionRequestPolicy | null }> {
  const [row] = await db
    .select({
      revision: credentialGroupConnectionRequestPolicy.revision,
      policy: credentialGroupConnectionRequestPolicy.policy,
    })
    .from(credentialGroupConnectionRequestPolicy)
    .where(eq(credentialGroupConnectionRequestPolicy.credentialGroupId, credentialGroupId))
    .limit(1)
  if (!row) return { revision: 0, policy: null }
  return { revision: row.revision, policy: storedConnectionRequestPolicySchema.parse(row.policy) }
}

export class ConnectionRequestPolicyConflictError extends Error {
  constructor() {
    super('Connection request settings changed. Reload before saving again.')
    this.name = 'ConnectionRequestPolicyConflictError'
  }
}

/**
 * Saves the policy when the stored revision still equals `expectedRevision` (`0` for the first
 * save), returning the new revision.
 */
export async function writeConnectionRequestPolicy(input: {
  credentialGroupId: string
  expectedRevision: number
  policy: ConnectionRequestPolicy
  actorUserId: string
}): Promise<number> {
  const now = new Date()
  const written =
    input.expectedRevision === 0
      ? await db
          .insert(credentialGroupConnectionRequestPolicy)
          .values({
            credentialGroupId: input.credentialGroupId,
            policy: input.policy,
            revision: 1,
            updatedBy: input.actorUserId,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing()
          .returning({ revision: credentialGroupConnectionRequestPolicy.revision })
      : await db
          .update(credentialGroupConnectionRequestPolicy)
          .set({
            policy: input.policy,
            revision: input.expectedRevision + 1,
            updatedBy: input.actorUserId,
            updatedAt: now,
          })
          .where(
            and(
              eq(credentialGroupConnectionRequestPolicy.credentialGroupId, input.credentialGroupId),
              eq(credentialGroupConnectionRequestPolicy.revision, input.expectedRevision)
            )
          )
          .returning({ revision: credentialGroupConnectionRequestPolicy.revision })
  const [row] = written
  if (!row) throw new ConnectionRequestPolicyConflictError()
  return row.revision
}

interface RecordedConnectionRequest {
  enrollmentId: string
  /** Whether this request created the enrollment. */
  created: boolean
  /** The outbox event that will email the person, when one was enqueued. */
  emailEventId: string | null
}

/**
 * Records one workflow's request that a person connect an account, in one transaction.
 *
 * The group lock serializes the daily cap, which counts every accepted request in the request
 * log, before the address is looked up: whatever the person's state, a request past the cap
 * fails the same way, and a request under it is logged and counted the same way. The per-email
 * invitation lock is the one admin invitations take, so a request never races an invite for the
 * same address.
 *
 * Only an absent enrollment is created. An existing one keeps its status and attribution: a
 * revoked person stays revoked, an admin's invitation stays the admin's, and a connected person
 * stays connected. The only write to an existing row is a reminder on an unbound, still-invited
 * enrollment a workflow created: when nobody asked for this address in the last day, the
 * enrollment was requested within the last 30 days, and it has had fewer than
 * {@link CONNECTION_REQUEST_MAX_REMINDERS} reminders. That update re-checks the row's state, so a
 * revocation committed meanwhile sends nothing.
 *
 * Emails are enqueued on the outbox in the same transaction, so nothing here waits on rendering
 * or delivery. Log rows are only read inside the cap's one-day window and are pruned after two
 * days by {@link pruneCredentialGroupConnectHistory}.
 */
export async function recordCredentialGroupConnectionRequest(input: {
  credentialGroupId: string
  email: string
  workspaceId: string
  workflowId: string
  providerName: string
  connectUrl: string
  dailyLimit: number
  sendEmail: boolean
}): Promise<RecordedConnectionRequest> {
  return db.transaction(async (tx) => {
    const now = new Date()
    const dayAgo = new Date(now.getTime() - DAY_MS)
    await acquireAdvisoryXactLock(
      tx,
      'credential_group_connection_request',
      `credential-group-connection-request:${input.credentialGroupId}`
    )
    const [recent] = await tx
      .select({ total: count() })
      .from(credentialGroupConnectionRequest)
      .where(
        and(
          eq(credentialGroupConnectionRequest.credentialGroupId, input.credentialGroupId),
          gt(credentialGroupConnectionRequest.createdAt, dayAgo)
        )
      )
    if ((recent?.total ?? 0) >= input.dailyLimit) throw new ConnectionRequestDailyLimitError()

    await lockCredentialGroupInvitationTarget(tx, input.credentialGroupId, input.email)
    const [[askedToday], [existing]] = await Promise.all([
      tx
        .select({ id: credentialGroupConnectionRequest.id })
        .from(credentialGroupConnectionRequest)
        .where(
          and(
            eq(credentialGroupConnectionRequest.credentialGroupId, input.credentialGroupId),
            eq(credentialGroupConnectionRequest.email, input.email),
            gt(credentialGroupConnectionRequest.createdAt, dayAgo)
          )
        )
        .limit(1),
      tx
        .select({
          id: credentialGroupEnrollment.id,
          requestedByWorkflowId: credentialGroupEnrollment.requestedByWorkflowId,
        })
        .from(credentialGroupEnrollment)
        .where(
          and(
            eq(credentialGroupEnrollment.credentialGroupId, input.credentialGroupId),
            eq(credentialGroupEnrollment.email, input.email)
          )
        )
        .limit(1),
    ])
    await tx.insert(credentialGroupConnectionRequest).values({
      id: generateId(),
      credentialGroupId: input.credentialGroupId,
      email: input.email,
      workspaceId: input.workspaceId,
      workflowId: input.workflowId,
      createdAt: now,
    })

    const enqueueEmail = (enrollmentId: string) =>
      enqueueOutboxEvent<ConnectionRequestEmailPayload>(
        tx,
        CONNECTION_REQUEST_EMAIL_EVENT,
        {
          enrollmentId,
          workspaceId: input.workspaceId,
          workflowId: input.workflowId,
          providerName: input.providerName,
          connectUrl: input.connectUrl,
        },
        { maxAttempts: 3 }
      )

    if (existing) {
      if (!input.sendEmail || askedToday || existing.requestedByWorkflowId === null)
        return { enrollmentId: existing.id, created: false, emailEventId: null }
      const [reminded] = await tx
        .update(credentialGroupEnrollment)
        .set({
          sentAt: now,
          connectionRequestReminders: sql`${credentialGroupEnrollment.connectionRequestReminders} + 1`,
          updatedAt: now,
        })
        .where(
          and(
            eq(credentialGroupEnrollment.id, existing.id),
            eq(credentialGroupEnrollment.status, 'invited'),
            isNull(credentialGroupEnrollment.userId),
            isNotNull(credentialGroupEnrollment.requestedByWorkflowId),
            lt(
              credentialGroupEnrollment.connectionRequestReminders,
              CONNECTION_REQUEST_MAX_REMINDERS
            ),
            gt(
              credentialGroupEnrollment.createdAt,
              new Date(now.getTime() - CONNECTION_REQUEST_REMINDER_WINDOW_MS)
            )
          )
        )
        .returning({ id: credentialGroupEnrollment.id })
      return {
        enrollmentId: existing.id,
        created: false,
        emailEventId: reminded ? await enqueueEmail(existing.id) : null,
      }
    }

    const enrollmentId = generateId()
    await tx.insert(credentialGroupEnrollment).values({
      id: enrollmentId,
      credentialGroupId: input.credentialGroupId,
      email: input.email,
      status: 'invited',
      /** No invitation link is issued: the person signs in on the connect page instead. */
      invitationTokenHash: createUnissuedInvitationTokenHash(),
      invitationExpiresAt: new Date(now.getTime() + REQUESTED_ENROLLMENT_TTL_MS),
      invitedAt: now,
      sentAt: input.sendEmail ? now : null,
      createdBy: null,
      requestedByWorkflowId: input.workflowId,
      createdAt: now,
      updatedAt: now,
    })
    return {
      enrollmentId,
      created: true,
      emailEventId: input.sendEmail ? await enqueueEmail(enrollmentId) : null,
    }
  })
}
