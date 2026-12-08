import { AuditAction, AuditResourceType, recordAuditOnce } from '@sim/audit'
import type { Principal, SessionPrincipal } from '@sim/auth/principal'
import { toPrincipalActor } from '@sim/auth/principal'
import { db } from '@sim/db'
import { emailCreditGrant, foldedEmail, member, organization, user } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { normalizeEmail } from '@sim/utils/string'
import { and, asc, eq, gt, sql } from 'drizzle-orm'
import { requireAdminAccess } from '@/lib/admin/credentials/authorization'
import {
  type EditCreditGrantInput,
  type IssueCreditGrantInput,
  issueCreditGrantBodySchema,
  type RemoveCreditGrantInput,
} from '@/lib/api/contracts/credit-grants'
import { ON_DEMAND_UNLIMITED } from '@/lib/billing/constants'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { creditGrantOperations } from '@/lib/billing/grants/application/operations'
import {
  appendGrantEntry,
  grantValue,
  mutateGrant,
  requireGrantRevision,
} from '@/lib/billing/grants/records'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { isOrgPlan } from '@/lib/billing/plan-helpers'
import {
  getOrgIncludedUsageDollars,
  invoicesOverage,
  isEnterpriseSelfServe,
  SETTLED_SUBSCRIPTION_STATUSES,
} from '@/lib/billing/subscriptions/utils'
import { Decimal, toDecimal } from '@/lib/billing/utils/decimal'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'

type GrantResult = { grant: ReturnType<typeof grantValue> }
type PageInput = { after?: string; limit: number }
type PageResult = { grants: ReturnType<typeof grantValue>[]; nextCursor: string | null }

function sessionRecipient(principal: Principal): SessionPrincipal {
  if (principal.kind !== 'session')
    throw new OrchestrationError('forbidden', 'Sign in to claim credits')
  return principal
}
async function verifiedEmail(principal: SessionPrincipal, executor: DbOrTx = db, lock = false) {
  const query = executor
    .select({ email: user.email, verified: user.emailVerified })
    .from(user)
    .where(eq(user.id, principal.userId))
  const [account] = lock ? await query.for('share').limit(1) : await query.limit(1)
  if (!account?.verified)
    throw new OrchestrationError('forbidden', 'Verify your email before claiming credits')
  return normalizeEmail(account.email)
}

/**
 * The audit_log actor for an Admin grant mutation. The dashboard adapter authenticates the human
 * operator's email, so their row names them; service keys and bare root-key calls are named as
 * credentials and never carry a human email, which only the dashboard adapter may assert.
 */
async function adminAuditActor(principal: Principal, executor: DbOrTx) {
  if (principal.kind === 'admin' && principal.credential.kind === 'service')
    return {
      actorId: null,
      actorName: `Admin service credential ${principal.credential.credentialId}`,
      actorEmail: null,
    }
  const humanEmail =
    principal.kind === 'admin' && principal.credential.kind === 'environment'
      ? principal.credential.humanEmail
      : undefined
  if (!humanEmail) return { actorId: null, actorName: 'Admin API', actorEmail: null }
  const email = normalizeEmail(humanEmail)
  const [operator] = await executor
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(eq(foldedEmail(user.email), email))
    .limit(1)
  return {
    actorId: operator?.id ?? null,
    actorName: operator?.name ?? 'Admin dashboard',
    actorEmail: email,
  }
}

async function issue(input: IssueCreditGrantInput, principal: Principal): Promise<GrantResult> {
  const normalized = issueCreditGrantBodySchema.parse(input)
  const fingerprint = JSON.stringify(normalized)
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(emailCreditGrant)
      .values({
        id: generateId(),
        recipientEmail: normalized.recipientEmail,
        amount: toDecimal(normalized.amountCents).div(100).toString(),
        issuanceKey: normalized.issuanceKey,
        issuanceFingerprint: fingerprint,
        reason: normalized.reason,
        issuer: { ...toPrincipalActor(principal) },
      })
      .onConflictDoNothing({ target: emailCreditGrant.issuanceKey })
      .returning()
    if (!created) {
      const [existing] = await tx
        .select()
        .from(emailCreditGrant)
        .where(eq(emailCreditGrant.issuanceKey, normalized.issuanceKey))
        .limit(1)
      if (!existing) throw new Error('Grant issuance disappeared')
      if (existing.issuanceFingerprint !== fingerprint)
        throw new OrchestrationError(
          'conflict',
          'Issuance key already used with a different request'
        )
      return { grant: grantValue(existing) }
    }
    await appendGrantEntry(tx, {
      grantId: created.id,
      operationId: `issue:${created.id}`,
      kind: 'issued',
      amount: '0',
      actor: { ...toPrincipalActor(principal) },
      reason: normalized.reason,
      details: {
        recipientEmail: created.recipientEmail,
        amount: created.amount,
        revision: created.revision,
      },
    })
    await recordAuditOnce(
      `credit-grant-issued:${created.id}`,
      {
        ...(await adminAuditActor(principal, tx)),
        action: AuditAction.CREDIT_ISSUED,
        resourceType: AuditResourceType.BILLING,
        resourceId: created.id,
        description: `Issued a ${created.amount} USD email credit grant`,
        metadata: {
          amount: created.amount,
          issuanceKey: created.issuanceKey,
          actor: toPrincipalActor(principal),
          reason: created.reason,
        },
      },
      tx
    )
    return { grant: grantValue(created) }
  })
}

export const issueCreditGrant: OperationUseCase<
  typeof creditGrantOperations.issue,
  IssueCreditGrantInput,
  GrantResult
> = {
  operation: creditGrantOperations.issue,
  async execute({ principal, input }) {
    await requireAdminAccess(principal, this.operation.access)
    return issue(input, principal)
  },
}

export const editCreditGrant: OperationUseCase<
  typeof creditGrantOperations.edit,
  EditCreditGrantInput,
  GrantResult
> = {
  operation: creditGrantOperations.edit,
  async execute({ principal, input }) {
    await requireAdminAccess(principal, this.operation.access)
    const normalized = issueCreditGrantBodySchema.parse({
      ...input,
      issuanceKey: input.operationId,
    })
    return mutateGrant(
      input.grantId,
      input.operationId,
      JSON.stringify({ action: 'edit', ...input, ...normalized }),
      async (tx, grant) => {
        requireGrantRevision(grant, input.expectedRevision)
        if (grant.status !== 'pending')
          throw new OrchestrationError('conflict', 'A claimed or revoked grant cannot be edited')
        const [updated] = await tx
          .update(emailCreditGrant)
          .set({
            recipientEmail: normalized.recipientEmail,
            amount: toDecimal(normalized.amountCents).div(100).toString(),
            reason: normalized.reason,
            revision: grant.revision + 1,
            updatedAt: new Date(),
          })
          .where(eq(emailCreditGrant.id, grant.id))
          .returning()
        await appendGrantEntry(tx, {
          grantId: grant.id,
          operationId: `admin:${input.operationId}`,
          kind: 'edited',
          amount: '0',
          actor: { ...toPrincipalActor(principal) },
          reason: normalized.reason,
          details: { before: grantValue(grant), after: grantValue(updated) },
        })
        await recordAuditOnce(
          `credit-grant-edited:${grant.id}:${input.operationId}`,
          {
            ...(await adminAuditActor(principal, tx)),
            action: AuditAction.CREDIT_UPDATED,
            resourceType: AuditResourceType.BILLING,
            resourceId: grant.id,
            metadata: {
              amountBefore: grant.amount,
              amountAfter: updated.amount,
              recipientChanged: grant.recipientEmail !== updated.recipientEmail,
              revision: updated.revision,
              actor: toPrincipalActor(principal),
              reason: normalized.reason,
            },
          },
          tx
        )
        return { grant: grantValue(updated) }
      }
    )
  },
}

export const removeCreditGrant: OperationUseCase<
  typeof creditGrantOperations.remove,
  RemoveCreditGrantInput,
  GrantResult
> = {
  operation: creditGrantOperations.remove,
  async execute({ principal, input }) {
    await requireAdminAccess(principal, this.operation.access)
    if ((input.action === 'remove_balance') !== (input.amountCents !== undefined))
      throw new OrchestrationError(
        'validation',
        'Specify an amount only for partial balance removal'
      )
    return mutateGrant(
      input.grantId,
      input.operationId,
      JSON.stringify(input),
      async (tx, grant) => {
        requireGrantRevision(grant, input.expectedRevision)
        if (grant.status === 'revoked')
          throw new OrchestrationError('conflict', 'Grant is already revoked')
        if (input.action === 'remove_balance' && grant.status !== 'claimed')
          throw new OrchestrationError('conflict', 'Only claimed balance can be removed')
        const requested =
          input.amountCents === undefined
            ? toDecimal(grant.remaining)
            : toDecimal(input.amountCents).div(100)
        if (
          !requested.isFinite() ||
          requested.isNegative() ||
          (input.action === 'remove_balance' && requested.isZero())
        )
          throw new OrchestrationError('validation', 'Removal amount must be positive')
        const removed = Decimal.min(requested, toDecimal(grant.remaining))
        if (grant.organizationId) {
          const [org] = await tx
            .select()
            .from(organization)
            .where(eq(organization.id, grant.organizationId))
            .for('update')
          if (!org || removed.gt(org.creditBalance))
            throw new OrchestrationError(
              'conflict',
              'Grant allocation exceeds available organization balance'
            )
          await tx
            .update(organization)
            .set({
              creditBalance: sql`${organization.creditBalance} - ${removed.toString()}::numeric`,
              ...(org.orgUsageLimit !== null && toDecimal(org.orgUsageLimit).lt(ON_DEMAND_UNLIMITED)
                ? {
                    orgUsageLimit: sql`greatest(0, ${organization.orgUsageLimit} - ${removed.toString()}::numeric)`,
                  }
                : {}),
              // A self-serve Enterprise reconcile keeps max(chosen, contract + balance), so the
              // chosen limit must give the removed funds back too.
              ...(org.selfServeUsageLimit !== null &&
              toDecimal(org.selfServeUsageLimit).lt(ON_DEMAND_UNLIMITED)
                ? {
                    selfServeUsageLimit: sql`greatest(0, ${organization.selfServeUsageLimit} - ${removed.toString()}::numeric)`,
                  }
                : {}),
            })
            .where(eq(organization.id, grant.organizationId))
        }
        const [updated] = await tx
          .update(emailCreditGrant)
          .set({
            remaining: sql`${emailCreditGrant.remaining} - ${removed.toString()}::numeric`,
            removed: sql`${emailCreditGrant.removed} + ${removed.toString()}::numeric`,
            ...(input.action === 'revoke'
              ? { status: 'revoked' as const, revokedAt: new Date() }
              : {}),
            revision: grant.revision + 1,
            updatedAt: new Date(),
          })
          .where(eq(emailCreditGrant.id, grant.id))
          .returning()
        const details = {
          action: input.action,
          requestedAmount: requested.toString(),
          removed: removed.toString(),
          remaining: updated.remaining,
          status: updated.status,
        }
        await appendGrantEntry(tx, {
          grantId: grant.id,
          operationId: `admin:${input.operationId}`,
          kind: input.action === 'revoke' ? 'revoked' : 'removed',
          amount: removed.toString(),
          actor: { ...toPrincipalActor(principal) },
          reason: input.reason,
          details,
        })
        await recordAuditOnce(
          `credit-grant-removal:${grant.id}:${input.operationId}`,
          {
            ...(await adminAuditActor(principal, tx)),
            action: AuditAction.CREDIT_REMOVED,
            resourceType: AuditResourceType.BILLING,
            resourceId: grant.id,
            metadata: { ...details, actor: toPrincipalActor(principal), reason: input.reason },
          },
          tx
        )
        return { grant: grantValue(updated) }
      }
    )
  },
}

export const claimCreditGrant: OperationUseCase<
  typeof creditGrantOperations.claim,
  { grantId: string; organizationId: string },
  GrantResult
> = {
  operation: creditGrantOperations.claim,
  async execute({ principal, input }) {
    return db.transaction((tx) => claimCreditGrantTx(tx, principal, input))
  },
}

async function claimCreditGrantTx(
  tx: DbTransaction,
  principal: Principal,
  input: { grantId: string; organizationId: string }
): Promise<GrantResult> {
  const recipient = sessionRecipient(principal)
  await acquireOrganizationMutationLock(tx, input.organizationId)
  const [membership] = await tx
    .select({ role: member.role })
    .from(member)
    .where(
      and(eq(member.organizationId, input.organizationId), eq(member.userId, recipient.userId))
    )
    .for('update')
    .limit(1)
  if (membership?.role !== 'owner')
    throw new OrchestrationError('forbidden', 'Only the organization owner can claim credits')
  const email = await verifiedEmail(recipient, tx, true)
  const [org] = await tx
    .select()
    .from(organization)
    .where(eq(organization.id, input.organizationId))
    .for('update')
    .limit(1)
  if (!org) throw new OrchestrationError('not_found', 'Organization not found')
  const [grant] = await tx
    .select()
    .from(emailCreditGrant)
    .where(eq(emailCreditGrant.id, input.grantId))
    .for('update')
    .limit(1)
  if (!grant || grant.recipientEmail !== email)
    throw new OrchestrationError('not_found', 'Grant not found for your verified email')
  if (grant.status === 'revoked') throw new OrchestrationError('conflict', 'Grant is revoked')
  if (grant.claimedAt) {
    if (grant.claimedUserId !== recipient.userId || grant.organizationId !== input.organizationId)
      throw new OrchestrationError('conflict', 'Grant has already been claimed')
    return { grant: grantValue(grant) }
  }
  // Grants are spent only by overage settlement (threshold billing, cycle close, final
  // settlement). A plan that never invoices overage would keep the raised usage limit every
  // period without ever debiting the grant, so only a settled, overage-invoicing plan qualifies.
  const sub = await getOrganizationSubscription(input.organizationId, {
    executor: tx,
    onError: 'throw',
  })
  if (
    !sub ||
    !isOrgPlan(sub.plan) ||
    !(SETTLED_SUBSCRIPTION_STATUSES as readonly string[]).includes(sub.status ?? '') ||
    !invoicesOverage(sub)
  )
    throw new OrchestrationError(
      'conflict',
      'Credit grants need an active Team or self-serve Enterprise plan that bills usage overage'
    )
  const included = getOrgIncludedUsageDollars(sub)
  const floor = toDecimal(included).plus(org.creditBalance)
  const wasUnlimited = toDecimal(org.orgUsageLimit).gte(ON_DEMAND_UNLIMITED)
  const limit = wasUnlimited
    ? toDecimal(org.orgUsageLimit)
    : Decimal.max(toDecimal(org.orgUsageLimit), floor).plus(grant.amount)
  if (!wasUnlimited && limit.gte(ON_DEMAND_UNLIMITED))
    throw new OrchestrationError('conflict', 'Grant exceeds the supported finite usage limit')
  await tx
    .update(organization)
    .set({
      creditBalance: sql`${organization.creditBalance} + ${grant.amount}::numeric`,
      orgUsageLimit: limit.toString(),
      // A self-serve Enterprise reconcile restores max(chosen, contract + balance); keeping the
      // chosen limit in step stops spent grant credit from shrinking the raised limit there.
      ...(isEnterpriseSelfServe(sub) ? { selfServeUsageLimit: limit.toString() } : {}),
      updatedAt: new Date(),
    })
    .where(eq(organization.id, org.id))
  const [updated] = await tx
    .update(emailCreditGrant)
    .set({
      status: 'claimed',
      organizationId: org.id,
      claimantUserId: recipient.userId,
      claimedOrganizationId: org.id,
      claimedUserId: recipient.userId,
      claimedAt: new Date(),
      remaining: grant.amount,
      revision: grant.revision + 1,
      updatedAt: new Date(),
    })
    .where(eq(emailCreditGrant.id, grant.id))
    .returning()
  await appendGrantEntry(tx, {
    grantId: grant.id,
    operationId: `claim:${grant.id}`,
    kind: 'claimed',
    amount: grant.amount,
    actor: { ...toPrincipalActor(principal) },
  })
  return { grant: grantValue(updated) }
}

async function list(input: PageInput & { email?: string }): Promise<PageResult> {
  if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100)
    throw new OrchestrationError('validation', 'Invalid page size')
  const rows = await db
    .select()
    .from(emailCreditGrant)
    .where(
      and(
        input.email ? eq(emailCreditGrant.recipientEmail, normalizeEmail(input.email)) : undefined,
        input.after ? gt(emailCreditGrant.id, input.after) : undefined
      )
    )
    .orderBy(asc(emailCreditGrant.id))
    .limit(input.limit + 1)
  const page = rows.slice(0, input.limit)
  return {
    grants: page.map(grantValue),
    nextCursor: rows.length > input.limit ? page[page.length - 1].id : null,
  }
}
export const listAdminCreditGrants: OperationUseCase<
  typeof creditGrantOperations.listAdmin,
  PageInput & { email?: string },
  PageResult
> = {
  operation: creditGrantOperations.listAdmin,
  async execute({ principal, input }) {
    await requireAdminAccess(principal, this.operation.access)
    return list(input)
  },
}
export const listRecipientCreditGrants: OperationUseCase<
  typeof creditGrantOperations.listRecipient,
  PageInput,
  PageResult
> = {
  operation: creditGrantOperations.listRecipient,
  async execute({ principal, input }) {
    return list({ ...input, email: await verifiedEmail(sessionRecipient(principal)) })
  },
}

type BulkResult = {
  results: (
    | { index: number; ok: true; grant: GrantResult['grant'] }
    | { index: number; ok: false; error: string }
  )[]
  processed: number
}
export const bulkIssueCreditGrants: OperationUseCase<
  typeof creditGrantOperations.bulkIssue,
  { rows: unknown[] },
  BulkResult
> = {
  operation: creditGrantOperations.bulkIssue,
  async execute({ principal, input }) {
    await requireAdminAccess(principal, this.operation.access)
    if (!input.rows.length || input.rows.length > 100)
      throw new OrchestrationError('validation', 'Submit 1 to 100 rows')
    const results: BulkResult['results'] = []
    for (const [index, row] of input.rows.entries()) {
      const parsed = issueCreditGrantBodySchema.safeParse(row)
      if (!parsed.success) {
        results.push({ index, ok: false, error: 'Invalid grant row' })
        continue
      }
      try {
        // Each row is its own transaction and stable issuance key. Retrying the whole chunk is safe.
        const result = await issueCreditGrant.execute({ principal, input: parsed.data })
        results.push({ index, ok: true, grant: result.grant })
      } catch (error) {
        if (!(error instanceof OrchestrationError) || error.code !== 'conflict') throw error
        results.push({ index, ok: false, error: error.message })
      }
    }
    return { results, processed: results.length }
  },
}
