import { db } from '@sim/db'
import {
  credential,
  credentialGroupConnectionRequest,
  credentialGroupConnectionRequestPolicy,
  credentialGroupEnrollment,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import {
  and,
  countDistinct,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  type SQL,
  sql,
} from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvent, processOutboxEventById } from '@/lib/core/outbox/service'
import { resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { resourceScopeCondition } from '@/lib/core/resource-scope.server'
import { runDetached } from '@/lib/core/utils/background'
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
  INVITATION_TTL_MS,
  isEnrollmentRevoked,
} from '@/lib/credential-groups/enrollment-lifecycle'
import {
  findOrCreateUnissuedEnrollment,
  lockCredentialGroupEnrollmentLifecycle,
} from '@/lib/credential-groups/enrollments'
import { DAY_MS } from '@/lib/credential-groups/limits'
import { acquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import type { DbTransaction } from '@/lib/db/types'

/** Reminders a workflow-requested enrollment may receive after its first email. */
const CONNECTION_REQUEST_MAX_REMINDERS = 3
/** No reminder goes out for an enrollment requested longer ago than this. */
const CONNECTION_REQUEST_REMINDER_WINDOW_MS = 30 * DAY_MS

type EnrollmentRow = typeof credentialGroupEnrollment.$inferSelect

/**
 * An enrollment that is still a workflow's open request: unbound, never revoked, and not taken
 * over by an admin's invitation (which clears `requestedByWorkflowId`).
 */
export function pendingWorkflowRequestCondition(enrollmentId: string): SQL | undefined {
  return and(
    eq(credentialGroupEnrollment.id, enrollmentId),
    inArray(credentialGroupEnrollment.status, ['invited', 'delivery_failed']),
    isNull(credentialGroupEnrollment.userId),
    isNotNull(credentialGroupEnrollment.requestedByWorkflowId)
  )
}

/** What a workflow may learn about one person and integration. Nothing finer is exposed. */
export type OrganizationAccountConnectionStatus = 'connected' | 'not_connected' | 'needs_reconnect'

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
  if (!row)
    throw new OrchestrationError(
      'conflict',
      'Someone else changed these settings. Review and save again.'
    )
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
 * Starts a new wait for an unbound enrollment nobody revoked; any other enrollment is left alone.
 * A workflow's open request then records this, the latest, request: the workflow and the
 * integration it asked for change together, so a reminder names the workflow that asked for that
 * integration. An admin's invitation keeps its attribution.
 */
async function renewEnrollmentRequest(
  tx: DbTransaction,
  enrollment: EnrollmentRow,
  now: Date,
  request: { workflowId: string; providerId: string }
): Promise<void> {
  if (enrollment.userId !== null || isEnrollmentRevoked(enrollment)) return
  await tx
    .update(credentialGroupEnrollment)
    .set({
      invitationExpiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
      ...(enrollment.requestedByWorkflowId !== null
        ? { requestedByWorkflowId: request.workflowId, requestedProviderId: request.providerId }
        : {}),
      updatedAt: now,
    })
    .where(eq(credentialGroupEnrollment.id, enrollment.id))
}

function enqueueConnectionRequestEmail(
  tx: DbTransaction,
  payload: ConnectionRequestEmailPayload
): Promise<string> {
  return enqueueOutboxEvent<ConnectionRequestEmailPayload>(
    tx,
    CONNECTION_REQUEST_EMAIL_EVENT,
    payload
  )
}

/**
 * Records one workflow's request that a person connect an account, in one transaction.
 *
 * The daily cap counts distinct addresses asked per group per day, under the group lock. Once it
 * is reached every request is refused with the same error, a repeat for an address asked today
 * included, so whether a request succeeds never reveals what other workspaces asked. Below the
 * cap a repeat for an address already asked today is not logged, so retries and loops over the
 * same person cost no slot. The per-email invitation lock is the one admin invitations
 * take, so a request never races an invite for the same address.
 *
 * Only an absent enrollment is created. An existing one keeps its status: a revoked person stays
 * revoked, an admin's invitation stays the admin's, and a connected person stays connected. An
 * unbound one is renewed (it waits {@link INVITATION_TTL_MS} again), and a workflow's open request
 * then records the latest workflow and integration asked for. A
 * reminder goes out only for an unbound, still-invited enrollment a workflow created (including one
 * whose last email failed): when nobody asked for this address in the last day, the enrollment was
 * requested within {@link CONNECTION_REQUEST_REMINDER_WINDOW_MS}, and it has had fewer than
 * {@link CONNECTION_REQUEST_MAX_REMINDERS} reminders.
 *
 * Emails are enqueued on the outbox in the same transaction, so nothing here waits on rendering
 * or delivery. Log rows are only read inside the cap's one-day window and are pruned after two
 * days by the hourly `cleanup-credential-group-links` job.
 */
export async function recordCredentialGroupConnectionRequest(input: {
  credentialGroupId: string
  email: string
  workspaceId: string
  workflowId: string
  providerId: string
  providerName: string
  connectUrl: string
  dailyLimit: number
  sendEmail: boolean
}): Promise<RecordedConnectionRequest> {
  return db.transaction(async (tx) => {
    const now = new Date()
    const dayAgo = new Date(now.getTime() - DAY_MS)
    const log = credentialGroupConnectionRequest
    await acquireAdvisoryXactLock(
      tx,
      'credential_group_connection_request',
      `credential-group-connection-request:${input.credentialGroupId}`
    )
    const [today] = await tx
      .select({ emails: countDistinct(log.email) })
      .from(log)
      .where(and(eq(log.credentialGroupId, input.credentialGroupId), gt(log.createdAt, dayAgo)))
    if ((today?.emails ?? 0) >= input.dailyLimit)
      throw new OrchestrationError(
        'conflict',
        'This organization reached its daily limit for workflow connection requests'
      )
    const [askedToday] = await tx
      .select({ id: log.id })
      .from(log)
      .where(
        and(
          eq(log.credentialGroupId, input.credentialGroupId),
          eq(log.email, input.email),
          gt(log.createdAt, dayAgo)
        )
      )
      .limit(1)
    if (!askedToday)
      await tx.insert(log).values({
        id: generateId(),
        credentialGroupId: input.credentialGroupId,
        email: input.email,
        workspaceId: input.workspaceId,
        workflowId: input.workflowId,
        createdAt: now,
      })

    const { row, created } = await findOrCreateUnissuedEnrollment(tx, {
      credentialGroupId: input.credentialGroupId,
      email: input.email,
      now,
      request: { workflowId: input.workflowId, providerId: input.providerId },
    })
    const email = (reminder: boolean) => ({
      enrollmentId: row.id,
      workflowId: input.workflowId,
      providerId: input.providerId,
      providerName: input.providerName,
      connectUrl: input.connectUrl,
      ...(reminder ? { reminder } : {}),
    })
    if (created)
      return {
        enrollmentId: row.id,
        created,
        emailEventId: input.sendEmail
          ? await enqueueConnectionRequestEmail(tx, email(false))
          : null,
      }

    await renewEnrollmentRequest(tx, row, now, {
      workflowId: input.workflowId,
      providerId: input.providerId,
    })
    if (!input.sendEmail || askedToday || row.requestedByWorkflowId === null)
      return { enrollmentId: row.id, created, emailEventId: null }
    const [reminded] = await tx
      .update(credentialGroupEnrollment)
      .set({
        connectionRequestReminders: sql`${credentialGroupEnrollment.connectionRequestReminders} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          pendingWorkflowRequestCondition(row.id),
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
      enrollmentId: row.id,
      created,
      emailEventId: reminded ? await enqueueConnectionRequestEmail(tx, email(true)) : null,
    }
  })
}

/**
 * An admin's "Send reminder" on a workflow's open request: emails the workflow's request for the
 * integration it asked for again and renews the wait, keeping the workflow's attribution (an
 * admin invitation would take the enrollment over). Returns null, writing nothing, when the
 * enrollment is no longer a workflow's open request or its integration is no longer active; the
 * admin's reminder is then an ordinary reinvitation.
 */
export async function remindWorkflowConnectionRequest(input: {
  credentialGroupId: string
  enrollmentId: string
  connectUrlFor: (enrollment: { providerId: string; email: string }) => string
  providerNameFor: (providerId: string) => string | null
}): Promise<{ enrollment: EnrollmentRow; emailEventId: string } | null> {
  return db.transaction(async (tx) => {
    const now = new Date()
    await lockCredentialGroupEnrollmentLifecycle(tx, input.enrollmentId)
    const [row] = await tx
      .select()
      .from(credentialGroupEnrollment)
      .where(
        and(
          pendingWorkflowRequestCondition(input.enrollmentId),
          eq(credentialGroupEnrollment.credentialGroupId, input.credentialGroupId)
        )
      )
      .limit(1)
    const workflowId = row?.requestedByWorkflowId
    const providerId = row?.requestedProviderId
    const providerName = providerId ? input.providerNameFor(providerId) : null
    if (!row || !workflowId || !providerId || !providerName) return null
    const [renewed] = await tx
      .update(credentialGroupEnrollment)
      .set({ invitationExpiresAt: new Date(now.getTime() + INVITATION_TTL_MS), updatedAt: now })
      .where(eq(credentialGroupEnrollment.id, row.id))
      .returning()
    if (!renewed) throw new Error('Credential group enrollment update returned no row')
    const emailEventId = await enqueueConnectionRequestEmail(tx, {
      enrollmentId: row.id,
      workflowId,
      providerId,
      providerName,
      connectUrl: input.connectUrlFor({ providerId, email: row.email }),
      reminder: true,
    })
    return { enrollment: renewed, emailEventId }
  })
}

/** Sends an enqueued request email now, off the request path; the outbox worker retries it otherwise. */
export function deliverConnectionRequestEmailSoon(eventId: string): void {
  runDetached('credential-group-connection-request-email', async () => {
    const { credentialGroupConnectionRequestOutboxHandlers } = await import(
      '@/lib/credential-groups/connection-request-email'
    )
    await processOutboxEventById(eventId, credentialGroupConnectionRequestOutboxHandlers)
  })
}
