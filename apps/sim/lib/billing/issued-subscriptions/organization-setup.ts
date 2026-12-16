import {
  foldedEmail,
  invitation,
  invitationWorkspaceGrant,
  member,
  organization,
  user,
  workspace,
} from '@sim/db/schema'
import { normalizeEmail } from '@sim/utils/string'
import { and, count, eq, gt, inArray, isNull, ne, or } from 'drizzle-orm'
import { z } from 'zod'
import { payerOrganizationIdSql } from '@/lib/billing/core/payer-organization'
import {
  ENTERPRISE_INVITE_PEOPLE_EVENT_TYPE,
  ENTERPRISE_WORKSPACE_MOVE_EVENT_TYPE,
} from '@/lib/billing/enterprise-outbox-events'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions/owner-organization'
import { countPendingSeatInvitations } from '@/lib/billing/validation/seat-management'
import { enqueueOutboxEvents } from '@/lib/core/outbox/service'
import type { DbOrTx } from '@/lib/db/types'
import { MAX_INVITE_EMAILS, MAX_INVITE_WORKSPACES } from '@/lib/invitations/limits'
import { ownedAttachableWorkspacesWhere } from '@/lib/workspaces/organization-workspaces'

/**
 * Setting up the organization an admin issues a subscription to: which of the owner's personal
 * workspaces move into it, who is invited, and the seats both reserve. Enterprise issues and
 * sponsored Team issues share it, so a workspace sweep and its invitations behave the same on
 * every plan an admin issues.
 */

export const MAX_ISSUANCE_WORKSPACE_SELECTION = 1_000
const MAX_MIGRATED_INVITATION_EMAILS = 10_000

/** An invitation an issue sends: who, with which organization role and workspace permission. */
export const issuanceInvitationSchema = z.object({
  email: z.string().min(1),
  role: z.enum(['admin', 'member']),
  permission: z.enum(['admin', 'write', 'read']),
})

export type IssuanceInvitationSpec = z.output<typeof issuanceInvitationSchema>

export interface IssuanceSelection {
  /** Sorted and unique; the order the moves run in. */
  workspaceIds: string[]
  invitationSpecs: IssuanceInvitationSpec[]
}

export interface IssuanceSeatRequirement {
  memberSeats: number
  pendingSeats: number
  migratedPendingSeats: number
  newInvitationSeats: number
  requiredSeats: number
}

/** Who requested the issue, recorded on each workspace move it schedules. */
interface IssuanceActor {
  userId: string | null
  name: string
  email: string
}

/** The operation an invitation follow-up belongs to, which its handler reads context from. */
export type IssuanceInvitationSource = 'enterprise' | 'sponsored-team'

export function normalizeIssuanceSelection(input: {
  workspaceIds?: string[]
  invitations?: IssuanceInvitationSpec[]
}): IssuanceSelection {
  const workspaceIds = [...new Set(input.workspaceIds ?? [])].sort()
  if (workspaceIds.length > MAX_ISSUANCE_WORKSPACE_SELECTION) {
    throw new IssuedSubscriptionError(
      `At most ${MAX_ISSUANCE_WORKSPACE_SELECTION.toLocaleString()} workspaces can be selected`
    )
  }
  const invitationSpecs = (input.invitations ?? []).map((invite) => ({
    ...invite,
    email: normalizeEmail(invite.email),
  }))
  if (invitationSpecs.length > MAX_INVITE_EMAILS) {
    throw new IssuedSubscriptionError(`At most ${MAX_INVITE_EMAILS} people can be invited at once`)
  }
  const invitationEmails = new Set(invitationSpecs.map((invite) => invite.email))
  if (
    invitationEmails.size !== invitationSpecs.length ||
    invitationSpecs.some((invite) => !invite.email.includes('@'))
  ) {
    throw new IssuedSubscriptionError('Invitation emails must be valid and unique')
  }
  if (invitationSpecs.length > 0 && workspaceIds.length === 0) {
    throw new IssuedSubscriptionError('Select at least one workspace before inviting people')
  }
  if (invitationSpecs.length > 0 && workspaceIds.length > MAX_INVITE_WORKSPACES) {
    throw new IssuedSubscriptionError(
      `Invitations can include at most ${MAX_INVITE_WORKSPACES} selected workspaces`
    )
  }
  return { workspaceIds, invitationSpecs }
}

/** Refuses a selection that includes anything other than the owner's own personal workspaces. */
export async function assertOwnedWorkspaceSelection({
  executor,
  ownerUserId,
  workspaceIds,
}: {
  executor: DbOrTx
  ownerUserId: string
  workspaceIds: string[]
}): Promise<void> {
  if (workspaceIds.length === 0) return
  const selectedWorkspaces = await executor
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        ownedAttachableWorkspacesWhere({ userId: ownerUserId, includeArchived: true }),
        inArray(workspace.id, workspaceIds)
      )
    )
    .orderBy(workspace.id)
  if (
    selectedWorkspaces.length !== workspaceIds.length ||
    selectedWorkspaces.some((row, index) => row.id !== workspaceIds[index])
  ) {
    throw new IssuedSubscriptionError(
      'One or more selected workspaces are no longer owned personal workspaces'
    )
  }
}

/**
 * Checks an issue's selection: every invitation can go out, the workspaces are the owner's own
 * personal ones, and, when `seats` is given, the issued seats cover what the organization will
 * need. Returns that need.
 */
export async function assertIssuanceSelection({
  executor,
  ownerUserId,
  organizationId,
  workspaceIds,
  invitationEmails,
  existingSeatEmails,
  seats,
}: {
  executor: DbOrTx
  ownerUserId: string
  organizationId: string | null
  workspaceIds: string[]
  invitationEmails: string[]
  existingSeatEmails?: string[]
  seats?: { issued: number; shortfallMessage: (requiredSeats: number) => string }
}): Promise<IssuanceSeatRequirement> {
  await assertInvitationEligibility({ executor, organizationId, invitationEmails })
  await assertOwnedWorkspaceSelection({ executor, ownerUserId, workspaceIds })
  const requirement = await getIssuanceSeatRequirement({
    executor,
    organizationId,
    workspaceIds,
    invitationEmails,
    existingSeatEmails,
  })
  if (seats && seats.issued < requirement.requiredSeats) {
    throw new IssuedSubscriptionError(seats.shortfallMessage(requirement.requiredSeats))
  }
  return requirement
}

/**
 * Re-checks, at the last step before Stripe creates an issued subscription, what the issue was
 * decided on: the selected owner still owns the organization, whose Stripe customer the
 * subscription bills, and the issued seats still hold every member, pending seat invitation and
 * selected workspace sweep. Enterprise issues and sponsored Team issues both run it, so an
 * ownership transfer or a new member committed since the issue is refused the same way on either.
 */
export async function assertIssuanceStillHolds({
  executor,
  organizationId,
  ownerUserId,
  seats,
  workspaceIds,
  invitationEmails,
}: {
  executor: DbOrTx
  organizationId: string
  ownerUserId: string
  seats: number
  workspaceIds: string[]
  invitationEmails: string[]
}): Promise<void> {
  const [owner] = await executor
    .select({ userId: member.userId })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.role, 'owner')))
    .limit(1)
  if (owner?.userId !== ownerUserId) {
    throw new Error('The organization owner changed before the subscription reached Stripe')
  }
  const { requiredSeats } = await getIssuanceSeatRequirement({
    executor,
    organizationId,
    workspaceIds,
    invitationEmails,
  })
  if (seats < requiredSeats) {
    throw new Error(
      'Issued seats are below the occupied or reserved seats, including the selected workspace sweep'
    )
  }
}

/**
 * Seats the organization needs once the selected workspaces move in and the invitations go out:
 * current members, pending seat invitations, internal invitations the moved workspaces carry, and
 * new invitees, each person counted once. An invitee already in a team takes no new seat; one in
 * only their personal organization does, since joining retires it.
 */
export async function getIssuanceSeatRequirement({
  executor,
  organizationId,
  workspaceIds,
  invitationEmails,
  existingSeatEmails = [],
}: {
  executor: DbOrTx
  organizationId: string | null
  workspaceIds: string[]
  invitationEmails: string[]
  existingSeatEmails?: string[]
}): Promise<IssuanceSeatRequirement> {
  const migratedInvitationRows =
    workspaceIds.length === 0
      ? []
      : await executor
          .select({ email: invitation.email })
          .from(invitation)
          .innerJoin(
            invitationWorkspaceGrant,
            eq(invitationWorkspaceGrant.invitationId, invitation.id)
          )
          .where(
            and(
              eq(invitation.status, 'pending'),
              eq(invitation.membershipIntent, 'internal'),
              gt(invitation.expiresAt, new Date()),
              inArray(invitationWorkspaceGrant.workspaceId, workspaceIds),
              organizationId
                ? or(
                    isNull(invitation.organizationId),
                    ne(invitation.organizationId, organizationId)
                  )
                : undefined
            )
          )
          .groupBy(invitation.email)
          .limit(MAX_MIGRATED_INVITATION_EMAILS + 1)
  if (migratedInvitationRows.length > MAX_MIGRATED_INVITATION_EMAILS) {
    throw new IssuedSubscriptionError(
      `The selected workspace sweep carries more than ${MAX_MIGRATED_INVITATION_EMAILS.toLocaleString()} pending invitation recipients. Reduce the workspace selection or resolve older invitations before issuing; none were omitted.`
    )
  }
  const migratedInvitationEmails = [
    ...new Set(migratedInvitationRows.map((row) => normalizeEmail(row.email))),
  ]
  const inviteeEmails = [...new Set(invitationEmails.map(normalizeEmail))]
  const relevantEmails = [...new Set([...migratedInvitationEmails, ...inviteeEmails])]
  const [memberCount, pendingSeats, existingMemberRows, pendingInvitationRows] = await Promise.all([
    organizationId
      ? executor
          .select({ value: count() })
          .from(member)
          .where(eq(member.organizationId, organizationId))
      : Promise.resolve([{ value: 1 }]),
    organizationId ? countPendingSeatInvitations(organizationId, executor) : Promise.resolve(0),
    relevantEmails.length === 0
      ? Promise.resolve([])
      : executor
          .select({ email: user.email })
          .from(user)
          .innerJoin(member, eq(member.userId, user.id))
          .innerJoin(
            organization,
            and(eq(organization.id, member.organizationId), eq(organization.kind, 'team'))
          )
          .where(inArray(foldedEmail(user.email), relevantEmails)),
    !organizationId || relevantEmails.length === 0
      ? Promise.resolve([])
      : executor
          .select({ email: invitation.email })
          .from(invitation)
          .where(
            and(
              eq(invitation.organizationId, organizationId),
              eq(invitation.status, 'pending'),
              eq(invitation.membershipIntent, 'internal'),
              gt(invitation.expiresAt, new Date()),
              inArray(foldedEmail(invitation.email), relevantEmails)
            )
          ),
  ])
  const existingMemberEmails = new Set([
    ...existingMemberRows.map((row) => normalizeEmail(row.email)),
    ...existingSeatEmails.map(normalizeEmail),
  ])
  const pendingInvitationEmails = new Set(
    pendingInvitationRows.map((row) => normalizeEmail(row.email))
  )
  const migratedPendingSeats = migratedInvitationEmails.filter(
    (email) => !existingMemberEmails.has(email) && !pendingInvitationEmails.has(email)
  ).length
  const migratedSeatEmails = new Set(migratedInvitationEmails)
  const newInvitationSeats = inviteeEmails.filter(
    (email) =>
      !migratedSeatEmails.has(email) &&
      !existingMemberEmails.has(email) &&
      !pendingInvitationEmails.has(email)
  ).length
  const memberSeats = memberCount[0]?.value ?? 0
  return {
    memberSeats,
    pendingSeats,
    migratedPendingSeats,
    newInvitationSeats,
    requiredSeats: memberSeats + pendingSeats + migratedPendingSeats + newInvitationSeats,
  }
}

/**
 * An invitee already belongs to another organization. Its message names them, for admin callers
 * only; a claimant sees {@link CLAIM_INVITEE_CONFLICT_REASON} instead.
 */
export class InvitationEligibilityError extends IssuedSubscriptionError {
  constructor(message: string) {
    super(message)
    this.name = 'InvitationEligibilityError'
  }
}

/** What a claimant sees in place of an {@link InvitationEligibilityError}, which names invitees. */
export const CLAIM_INVITEE_CONFLICT_REASON =
  'Some invited teammates already belong to another organization; ask the Sim team to update the offer.'

/** Refuses inviting someone who already belongs to a different organization. */
export async function assertInvitationEligibility({
  executor,
  organizationId,
  invitationEmails,
}: {
  executor: DbOrTx
  organizationId: string | null
  invitationEmails: string[]
}): Promise<void> {
  if (invitationEmails.length === 0) return
  const existingInvitees = await executor
    .select({
      email: user.email,
      organizationId: payerOrganizationIdSql(member.organizationId),
    })
    .from(user)
    .leftJoin(member, eq(member.userId, user.id))
    .where(inArray(foldedEmail(user.email), invitationEmails.map(normalizeEmail)))
  const crossOrganizationInvitees = existingInvitees.filter(
    (invitee) => invitee.organizationId !== null && invitee.organizationId !== organizationId
  )
  if (crossOrganizationInvitees.length > 0) {
    throw new InvitationEligibilityError(
      `Cannot invite existing users who belong to another organization: ${crossOrganizationInvitees.map((invitee) => invitee.email).join(', ')}`
    )
  }
}

/**
 * Schedules the selected workspace moves and invitations once the issued subscription is in
 * place. Moves run one at a time in selection order and each respects the organization's seat
 * cap; invitations wait for every move to finish. The caller enqueues this exactly once per
 * operation, inside the transaction that records the subscription as applied.
 */
export async function enqueueIssuanceSetup(
  executor: DbOrTx,
  {
    source,
    operationId,
    organizationId,
    ownerUserId,
    workspaceIds,
    invitations,
    actor,
  }: {
    source: IssuanceInvitationSource
    operationId: string
    organizationId: string
    ownerUserId: string
    workspaceIds: string[]
    invitations: IssuanceInvitationSpec[]
    actor: IssuanceActor
  }
): Promise<void> {
  await enqueueOutboxEvents(
    executor,
    ENTERPRISE_WORKSPACE_MOVE_EVENT_TYPE,
    workspaceIds.map((workspaceId, sequence) => ({
      provisioningOperationId: operationId,
      workspaceId,
      destinationOrganizationId: organizationId,
      expectedOwnerId: ownerUserId,
      adminUserId: actor.userId,
      adminName: actor.name,
      adminEmail: actor.email,
      sequence,
    }))
  )
  if (invitations.length === 0) return
  await enqueueOutboxEvents(
    executor,
    ENTERPRISE_INVITE_PEOPLE_EVENT_TYPE,
    invitations.map((invite, sequence) => ({
      source,
      provisioningOperationId: operationId,
      organizationId,
      ownerUserId,
      sequence,
      ...invite,
    }))
  )
}
