import { AuditAction, AuditResourceType, recordAuditOnce } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { toPrincipalActor } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  member,
  sponsorshipPaidContinuation,
  subscription,
  teamSponsorship,
  user,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { normalizeEmail } from '@sim/utils/string'
import { and, asc, eq, gt, notInArray } from 'drizzle-orm'
import type { z } from 'zod'
import { requireAdminAccess } from '@/lib/admin/credentials/authorization'
import { claimCreditGrantTx } from '@/lib/billing/grants/application/use-cases'
import { createOrganizationWithOwnerTx } from '@/lib/billing/organizations/create-organization'
import { acquireUserBillingIdentityLock } from '@/lib/billing/organizations/identity-lock'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { preparePaidSponsorshipExtension } from '@/lib/billing/paid-continuation/application'
import { assertNoPaidContinuationIntent } from '@/lib/billing/paid-continuation/records'
import {
  extendSponsorshipInput,
  issueSponsorshipInput,
  setupSponsorshipInput,
} from '@/lib/billing/sponsorships/inputs'
import { sponsorshipOperations } from '@/lib/billing/sponsorships/operations'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { executeTransactionallyIdempotent } from '@/lib/core/idempotency/transaction'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import {
  createWorkspaceInTransaction,
  emitWorkspaceCreatedPlatformEvent,
} from '@/lib/workspaces/create'
import { WORKSPACE_MODE } from '@/lib/workspaces/policy'

type SponsorshipRecord = typeof teamSponsorship.$inferSelect
function receipt(row: SponsorshipRecord) {
  return {
    sponsorshipId: row.id,
    organizationId: row.organizationId,
    workspaceId: row.claimedWorkspaceId,
    revision: row.revision,
  }
}
async function audit(
  tx: DbTransaction,
  principal: Principal,
  row: SponsorshipRecord,
  action: 'issued' | 'claimed'
) {
  await recordAuditOnce(
    `sponsorship:${row.id}:${action}`,
    {
      action:
        action === 'issued' ? AuditAction.SPONSORSHIP_ISSUED : AuditAction.SPONSORSHIP_CLAIMED,
      resourceType: AuditResourceType.TEAM_SPONSORSHIP,
      resourceId: row.id,
      actorId: principal.kind === 'session' ? principal.userId : null,
      metadata: { actor: toPrincipalActor(principal), revision: row.revision },
    },
    tx
  )
}

/** Issues an email-matched sponsorship offer without creating billing resources. */
export const issueSponsorship: OperationUseCase<
  typeof sponsorshipOperations.issue,
  z.input<typeof issueSponsorshipInput>,
  ReturnType<typeof receipt>
> = {
  operation: sponsorshipOperations.issue,
  async execute({ principal, input: raw }) {
    await requireAdminAccess(principal, 'write')
    const input = issueSponsorshipInput.parse(raw)
    const fingerprint = JSON.stringify(input)
    return db.transaction(async (tx) => {
      const [created] = await tx
        .insert(teamSponsorship)
        .values({
          ...input,
          id: generateId(),
          issuanceFingerprint: fingerprint,
          issuer: { ...toPrincipalActor(principal) },
        })
        .onConflictDoNothing({ target: teamSponsorship.issuanceKey })
        .returning()
      if (created) {
        await audit(tx, principal, created, 'issued')
        return receipt(created)
      }
      const [existing] = await tx
        .select()
        .from(teamSponsorship)
        .where(eq(teamSponsorship.issuanceKey, input.issuanceKey))
        .limit(1)
      if (!existing || existing.issuanceFingerprint !== fingerprint)
        throw new OrchestrationError('conflict', 'Issuance key already used with different terms')
      return receipt(existing)
    })
  },
}

/**
 * Claims one award and creates its fresh org, owner, Project, permissions and workspace atomically.
 * No personal subscription, existing workspace, usage credit, or provider object is mutated.
 */
export const setupSponsorship: OperationUseCase<
  typeof sponsorshipOperations.setup,
  z.input<typeof setupSponsorshipInput>,
  ReturnType<typeof receipt>
> = {
  operation: sponsorshipOperations.setup,
  async execute({ principal, input: raw }) {
    if (principal.kind !== 'session')
      throw new OrchestrationError('forbidden', 'Sign in to claim sponsorship')
    const input = setupSponsorshipInput.parse(raw)
    const fingerprint = JSON.stringify(input)
    const outcome = await db.transaction(async (tx) => {
      await acquireUserBillingIdentityLock(tx, principal.userId)
      const [account] = await tx
        .select({ email: user.email, verified: user.emailVerified })
        .from(user)
        .where(eq(user.id, principal.userId))
        .for('share')
        .limit(1)
      if (!account?.verified)
        throw new OrchestrationError('forbidden', 'Verify your email before claiming sponsorship')
      const [award] = await tx
        .select()
        .from(teamSponsorship)
        .where(eq(teamSponsorship.id, input.sponsorshipId))
        .for('update')
        .limit(1)
      if (!award || award.recipientEmail !== normalizeEmail(account.email))
        throw new OrchestrationError('not_found', 'Sponsorship not found')
      if (award.claimedUserId !== null) {
        if (award.claimedUserId !== principal.userId || award.setupFingerprint !== fingerprint)
          throw new OrchestrationError(
            'conflict',
            'Sponsorship already claimed with different setup'
          )
        if (!award.organizationId)
          throw new OrchestrationError('conflict', 'Claimed organization no longer exists')
        return { result: receipt(award), workspace: null }
      }
      if (award.status !== 'offered')
        throw new OrchestrationError('conflict', 'Sponsorship is not claimable')
      const [existingMember] = await tx
        .select({ id: member.id })
        .from(member)
        .where(eq(member.userId, principal.userId))
        .limit(1)
      if (existingMember)
        throw new OrchestrationError(
          'conflict',
          'Existing organization membership prevents a fresh sponsored organization'
        )
      const { organizationId } = await createOrganizationWithOwnerTx(tx, {
        ownerUserId: principal.userId,
        name: input.organizationName,
        slug: `sponsored-${generateId()}`,
      })
      const workspaceId = generateId()
      const startsAt = new Date()
      const [claimed] = await tx
        .update(teamSponsorship)
        .set({
          status: 'active',
          organizationId,
          claimantUserId: principal.userId,
          claimedOrganizationId: organizationId,
          claimedUserId: principal.userId,
          claimedWorkspaceId: workspaceId,
          setupFingerprint: fingerprint,
          startsAt,
          endsAt: new Date(startsAt.getTime() + award.durationSeconds * 1000),
          revision: award.revision + 1,
          updatedAt: startsAt,
        })
        .where(eq(teamSponsorship.id, award.id))
        .returning()
      if (!claimed) throw new Error('Sponsorship disappeared during setup')
      const createdWorkspace = await createWorkspaceInTransaction(tx, {
        workspaceId,
        userId: principal.userId,
        name: input.workspaceName,
        organizationId,
        observedOrganizationId: organizationId,
        governingPermissionGroupOrganizationId: organizationId,
        workspaceMode: WORKSPACE_MODE.ORGANIZATION,
        billedAccountUserId: principal.userId,
        skipDefaultWorkflow: true,
      })
      if (input.grantId)
        await claimCreditGrantTx(tx, principal, { grantId: input.grantId, organizationId })
      await audit(tx, principal, claimed, 'claimed')
      return { result: receipt(claimed), workspace: createdWorkspace }
    })
    if (outcome.workspace)
      emitWorkspaceCreatedPlatformEvent({
        workspaceId: outcome.workspace.id,
        userId: principal.userId,
        name: outcome.workspace.name,
      })
    return outcome.result
  },
}

/** Extends time atomically, or queues provider reconciliation before changing the effective end. */
export const extendSponsorship: OperationUseCase<
  typeof sponsorshipOperations.extend,
  z.input<typeof extendSponsorshipInput>,
  ReturnType<typeof receipt> & { status: 'applied' | 'pending'; pendingOperationId: string | null }
> = {
  operation: sponsorshipOperations.extend,
  async execute({ principal, input: raw }) {
    await requireAdminAccess(principal, 'write')
    const input = extendSponsorshipInput.parse(raw)
    return db.transaction(async (tx) => {
      const [snapshot] = await tx
        .select({ organizationId: teamSponsorship.organizationId })
        .from(teamSponsorship)
        .where(eq(teamSponsorship.id, input.sponsorshipId))
        .limit(1)
      if (!snapshot?.organizationId)
        throw new OrchestrationError('conflict', 'A live claimed organization is required')
      await acquireOrganizationMutationLock(tx, snapshot.organizationId)
      const [award] = await tx
        .select()
        .from(teamSponsorship)
        .where(eq(teamSponsorship.id, input.sponsorshipId))
        .for('update')
        .limit(1)
      if (!award || award.organizationId !== snapshot.organizationId)
        throw new OrchestrationError('conflict', 'Sponsorship changed; refresh and retry')
      const outcome = await executeTransactionallyIdempotent(tx, {
        namespace: 'sponsorship-extension',
        operationId: input.operationId,
        requestFingerprint: JSON.stringify(input),
        operation: async () => {
          const endsAt = new Date(input.endsAt)
          if (
            award.status !== 'active' ||
            !award.endsAt ||
            award.revision !== input.expectedRevision ||
            endsAt <= award.endsAt ||
            endsAt <= new Date()
          ) {
            throw new OrchestrationError(
              'conflict',
              'Extension requires the current revision and a later future end'
            )
          }
          if (input.expectedPaidContinuationRevision !== undefined) {
            const pending = await preparePaidSponsorshipExtension(tx, principal, {
              sponsorshipId: award.id,
              expectedRevision: input.expectedPaidContinuationRevision,
              expectedSponsorshipRevision: input.expectedRevision,
              operationId: input.operationId,
              endsAt: input.endsAt,
            })
            return {
              ...receipt(award),
              status: 'pending' as const,
              pendingOperationId: pending.pendingOperationId,
            }
          }
          await assertNoPaidContinuationIntent(tx, award.id)
          const [paid] = await tx
            .select({ id: subscription.id })
            .from(subscription)
            .where(
              and(
                eq(subscription.referenceId, award.organizationId ?? ''),
                notInArray(subscription.status, ['canceled', 'incomplete_expired'])
              )
            )
            .limit(1)
          if (paid)
            throw new OrchestrationError(
              'conflict',
              'Reconcile paid continuation before extending sponsorship'
            )
          const [extended] = await tx
            .update(teamSponsorship)
            .set({ endsAt, revision: award.revision + 1, updatedAt: new Date() })
            .where(eq(teamSponsorship.id, award.id))
            .returning()
          if (!extended) throw new Error('Sponsorship disappeared during extension')
          await recordAuditOnce(
            `sponsorship:${award.id}:extended:${extended.revision}`,
            {
              action: AuditAction.SPONSORSHIP_EXTENDED,
              resourceType: AuditResourceType.TEAM_SPONSORSHIP,
              resourceId: award.id,
              actorId: null,
              metadata: {
                actor: toPrincipalActor(principal),
                revision: extended.revision,
                previousEnd: award.endsAt.toISOString(),
                endsAt: input.endsAt,
              },
            },
            tx
          )
          return { ...receipt(extended), status: 'applied' as const, pendingOperationId: null }
        },
      })
      return outcome.result
    })
  },
}

function sponsorshipValue(row: SponsorshipRecord) {
  return {
    ...receipt(row),
    status: row.status,
    recipientEmail: row.recipientEmail,
    tier: row.tier,
    durationSeconds: row.durationSeconds,
    seatCap: row.seatCap,
    startsAt: row.startsAt?.toISOString() ?? null,
    endsAt: row.endsAt?.toISOString() ?? null,
  }
}

export const getSponsorship: OperationUseCase<
  typeof sponsorshipOperations.get,
  { sponsorshipId: string },
  ReturnType<typeof sponsorshipValue> & {
    paidContinuation: { revision: number; state: string; pendingOperationId: string | null } | null
  }
> = {
  operation: sponsorshipOperations.get,
  async execute({ principal, input }) {
    await requireAdminAccess(principal, 'read')
    const [award] = await db
      .select()
      .from(teamSponsorship)
      .where(eq(teamSponsorship.id, input.sponsorshipId))
      .limit(1)
    if (!award) throw new OrchestrationError('not_found', 'Sponsorship not found')
    const [paidContinuation] = await db
      .select({
        revision: sponsorshipPaidContinuation.revision,
        state: sponsorshipPaidContinuation.state,
        pendingOperationId: sponsorshipPaidContinuation.pendingOperationId,
      })
      .from(sponsorshipPaidContinuation)
      .where(eq(sponsorshipPaidContinuation.sponsorshipId, award.id))
      .limit(1)
    return { ...sponsorshipValue(award), paidContinuation: paidContinuation ?? null }
  },
}

export const listRecipientSponsorships: OperationUseCase<
  typeof sponsorshipOperations.listRecipient,
  { after?: string; limit: number },
  { sponsorships: ReturnType<typeof sponsorshipValue>[]; nextCursor: string | null }
> = {
  operation: sponsorshipOperations.listRecipient,
  async execute({ principal, input }) {
    if (principal.kind !== 'session')
      throw new OrchestrationError('forbidden', 'Sign in to view sponsorships')
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100)
      throw new OrchestrationError('validation', 'Invalid page size')
    const [account] = await db
      .select({ email: user.email, verified: user.emailVerified })
      .from(user)
      .where(eq(user.id, principal.userId))
      .limit(1)
    if (!account?.verified)
      throw new OrchestrationError('forbidden', 'Verify your email to view sponsorships')
    const rows = await db
      .select()
      .from(teamSponsorship)
      .where(
        and(
          eq(teamSponsorship.recipientEmail, normalizeEmail(account.email)),
          input.after ? gt(teamSponsorship.id, input.after) : undefined
        )
      )
      .orderBy(asc(teamSponsorship.id))
      .limit(input.limit + 1)
    const page = rows.slice(0, input.limit)
    return {
      sponsorships: page.map(sponsorshipValue),
      nextCursor: rows.length > input.limit ? page[page.length - 1].id : null,
    }
  },
}
