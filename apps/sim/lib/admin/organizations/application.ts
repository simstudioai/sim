import {
  ADMIN_API_ACTOR_ID,
  AuditAction,
  AuditResourceType,
  auditUpdatedFields,
  recordAudit,
  recordAuditBatch,
} from '@sim/audit'
import { db, dbReplica } from '@sim/db'
import { copilotChats, member, organization, subscription, user } from '@sim/db/schema'
import { slugify } from '@sim/utils/string'
import { and, count, eq, getTableColumns, inArray, isNull, not, or } from 'drizzle-orm'
import {
  AdminOperationFailedError,
  type AdminUseCaseArgs,
  defineAdminUseCase,
} from '@/lib/admin/operation'
import { adminOrganizationOperations } from '@/lib/admin/organizations/operations'
import { toAdminOrganization } from '@/lib/admin/organizations/views'
import { type AdminPageInput, adminPagination } from '@/lib/admin/pagination'
import { requireAdminOrganization } from '@/lib/admin/records'
import { toAdminSubscription } from '@/lib/admin/subscriptions/views'
import {
  createOrganizationWithOwnerTx,
  ensureOrganizationSlugAvailable,
  OrganizationSlugInvalidError,
  OrganizationSlugTakenError,
  validateOrganizationSlugOrThrow,
} from '@/lib/billing/organizations/create-organization'
import { acquireUserBillingIdentityLock } from '@/lib/billing/organizations/identity-lock'
import { transferOrganizationOwnership } from '@/lib/billing/organizations/membership'
import {
  ENTITLED_SUBSCRIPTION_STATUSES,
  TERMINAL_SUBSCRIPTION_STATUSES,
} from '@/lib/billing/subscriptions/utils'
import { lockChatsForRemovalTx } from '@/lib/cleanup/chat-backend-cleanup'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import { deleteOrganizationWebhookEndpointsTx } from '@/lib/organization-webhooks/application'
import { assertRoleFitsSeatClass } from '@/lib/organizations/members/seat-class'
import { enqueueOrganizationResourceCleanup } from '@/lib/organizations/resource-cleanup'
import { detachOrganizationWorkspacesTx } from '@/lib/workspaces/organization-workspaces'
import { getOrganizationOwnerId } from '@/lib/workspaces/policy'

/** Classifies the slug failures the create and update paths answer with a 400. */
function classifySlugError(error: unknown): unknown {
  if (error instanceof OrganizationSlugInvalidError) {
    return new OrchestrationError(
      'validation',
      'Organization slug can only contain lowercase letters, numbers, hyphens, and underscores.'
    )
  }
  if (error instanceof OrganizationSlugTakenError) {
    return new OrchestrationError('validation', 'This slug is already taken')
  }
  return error
}

export const listAdminOrganizations = defineAdminUseCase(
  adminOrganizationOperations.list,
  async ({ input }: AdminUseCaseArgs<AdminPageInput>) => {
    const { limit, offset } = input
    const [[{ total }], organizations] = await Promise.all([
      dbReplica.select({ total: count() }).from(organization),
      dbReplica
        .select({
          id: organization.id,
          name: organization.name,
          slug: organization.slug,
          logo: organization.logo,
          orgUsageLimit: organization.orgUsageLimit,
          storageUsedBytes: organization.storageUsedBytes,
          createdAt: organization.createdAt,
          updatedAt: organization.updatedAt,
        })
        .from(organization)
        .orderBy(organization.name)
        .limit(limit)
        .offset(offset),
    ])
    return {
      data: organizations.map(toAdminOrganization),
      pagination: adminPagination(total, limit, offset),
    }
  }
)

export const createAdminOrganization = defineAdminUseCase(
  adminOrganizationOperations.create,
  async ({
    input,
    request,
  }: AdminUseCaseArgs<{ name: string; ownerId: string; slug?: string }>) => {
    const { name, ownerId, slug: requestedSlug } = input

    const [owner] = await db.select({ id: user.id }).from(user).where(eq(user.id, ownerId)).limit(1)
    if (!owner) throw new OrchestrationError('not_found', 'Owner user not found')

    const slug = requestedSlug?.trim() || slugify(name)

    /**
     * The membership check runs under the owner's billing identity lock, which every membership
     * insert takes, so of two concurrent creates for one owner the second sees the first's
     * membership here instead of failing on the `member.user_id` unique index.
     */
    const { organizationId, memberId } = await db
      .transaction(async (tx) => {
        await acquireUserBillingIdentityLock(tx, ownerId)
        const [existingMembership] = await tx
          .select({ organizationId: member.organizationId })
          .from(member)
          .where(eq(member.userId, ownerId))
          .limit(1)
        if (existingMembership) {
          throw new OrchestrationError(
            'validation',
            'User is already a member of another organization. Users can only belong to one organization at a time.'
          )
        }
        return createOrganizationWithOwnerTx(tx, { ownerUserId: ownerId, name, slug })
      })
      .catch((error: unknown) => {
        throw classifySlugError(error)
      })

    const [createdOrg] = await db
      .select()
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1)

    recordAudit({
      workspaceId: null,
      actorId: ADMIN_API_ACTOR_ID,
      action: AuditAction.ORGANIZATION_CREATED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      resourceName: name,
      description: `Admin API created organization "${name}"`,
      metadata: { slug, ownerId, memberId },
      request,
    })

    return { data: { ...toAdminOrganization(createdOrg), memberId } }
  }
)

export const getAdminOrganization = defineAdminUseCase(
  adminOrganizationOperations.get,
  async ({ input }: AdminUseCaseArgs<{ organizationId: string }>) => {
    const { organizationId } = input
    const orgData = await requireAdminOrganization(organizationId, getTableColumns(organization))

    const [[memberCount], [entitledSubscription]] = await Promise.all([
      db.select({ count: count() }).from(member).where(eq(member.organizationId, organizationId)),
      db
        .select()
        .from(subscription)
        .where(
          and(
            eq(subscription.referenceId, organizationId),
            inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES)
          )
        )
        .limit(1),
    ])

    return {
      data: {
        ...toAdminOrganization(orgData),
        memberCount: memberCount.count,
        subscription: entitledSubscription ? toAdminSubscription(entitledSubscription) : null,
      },
    }
  }
)

export const updateAdminOrganization = defineAdminUseCase(
  adminOrganizationOperations.update,
  async ({
    input,
    request,
  }: AdminUseCaseArgs<{ organizationId: string; name?: string; slug?: string }>) => {
    const { organizationId } = input
    await requireAdminOrganization(organizationId)
    if (input.name === undefined && input.slug === undefined) {
      throw new OrchestrationError(
        'validation',
        'No valid fields to update. Use /billing endpoint for orgUsageLimit.'
      )
    }

    const updateData: Partial<typeof organization.$inferInsert> = { updatedAt: new Date() }
    if (input.name !== undefined) updateData.name = input.name
    if (input.slug !== undefined) {
      const nextSlug = input.slug
      try {
        validateOrganizationSlugOrThrow(nextSlug)
        await ensureOrganizationSlugAvailable({
          slug: nextSlug,
          excludeOrganizationId: organizationId,
        })
      } catch (error) {
        throw classifySlugError(error)
      }
      updateData.slug = nextSlug
    }

    const [updated] = await db
      .update(organization)
      .set(updateData)
      .where(eq(organization.id, organizationId))
      .returning()

    recordAudit({
      workspaceId: null,
      actorId: ADMIN_API_ACTOR_ID,
      action: AuditAction.ORGANIZATION_UPDATED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      resourceName: updated.name,
      description: `Admin API updated organization "${updated.name}"`,
      metadata: { updatedFields: auditUpdatedFields(updateData) },
      request,
    })

    return { data: toAdminOrganization(updated) }
  }
)

/**
 * Refuses while a live subscription references the organization. `subscription.reference_id` is
 * polymorphic (a user id or an organization id), so it carries no foreign key and nothing
 * cascades: deleting under a live subscription would strand it, and its Stripe billing, against a
 * dangling id. Refuse instead of guessing whether to cancel.
 *
 * Scoped to non-terminal rows: a canceled row bills nobody, while a `trialing` one grants nothing
 * yet is still live in Stripe. A null status is unknown, so it blocks.
 */
async function assertNoLiveOrganizationSubscription(
  executor: DbOrTx,
  organizationId: string
): Promise<void> {
  const [liveSubscription] = await executor
    .select({ plan: subscription.plan })
    .from(subscription)
    .where(
      and(
        eq(subscription.referenceId, organizationId),
        or(
          isNull(subscription.status),
          not(inArray(subscription.status, TERMINAL_SUBSCRIPTION_STATUSES))
        )
      )
    )
    .limit(1)
  if (liveSubscription) {
    throw new OrchestrationError(
      'conflict',
      `Organization still has a "${liveSubscription.plan}" subscription. Cancel it before deleting the organization.`
    )
  }
}

export const deleteAdminOrganization = defineAdminUseCase(
  adminOrganizationOperations.delete,
  async ({ input, request }: AdminUseCaseArgs<{ organizationId: string; confirmSlug: string }>) => {
    const { organizationId, confirmSlug } = input
    const existing = await requireAdminOrganization(organizationId, {
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
    })

    if (confirmSlug !== existing.slug) {
      throw new OrchestrationError(
        'validation',
        `confirmSlug does not match this organization's slug. Pass confirmSlug=${existing.slug} to confirm deletion.`
      )
    }

    await assertNoLiveOrganizationSubscription(db, organizationId)

    const [memberCountRow] = await db
      .select({ value: count() })
      .from(member)
      .where(eq(member.organizationId, organizationId))
    const membersRemoved = memberCountRow?.value ?? 0

    /**
     * Detach before deleting rather than leaning on the `ON DELETE SET NULL` key, which leaves
     * `workspace_mode` at `organization`, keeps the departing organization as payer, and drops its
     * storage ledger. One transaction, so a failed delete never leaves workspaces re-billed while
     * the organization survives.
     */
    const { detachedWorkspaceIds, auditEntries } = await db.transaction(async (tx) => {
      await deleteOrganizationWebhookEndpointsTx(tx, organizationId)
      const detached = await detachOrganizationWorkspacesTx(tx, organizationId)
      /**
       * Checked again now that the detach holds the organization lock, which subscription
       * transfers, enterprise provisioning and sponsored team issues also take: one they attached
       * since the check above would otherwise outlive the organization.
       */
      await assertNoLiveOrganizationSubscription(tx, organizationId)
      await enqueueOrganizationResourceCleanup(tx, organizationId)
      /**
       * Locks the organization's chats in id order, after its row, so the cascade cannot deadlock
       * with the run sweep or a chat writer. Its runs are all in these chats.
       */
      await lockChatsForRemovalTx(tx, eq(copilotChats.organizationId, organizationId))
      await tx.delete(organization).where(eq(organization.id, organizationId))
      return detached
    })

    recordAuditBatch(auditEntries)

    recordAudit({
      workspaceId: null,
      actorId: ADMIN_API_ACTOR_ID,
      action: AuditAction.ORGANIZATION_DELETED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      resourceName: existing.name,
      description: `Admin API deleted organization "${existing.name}"`,
      metadata: {
        slug: existing.slug,
        membersRemoved,
        workspacesDetached: detachedWorkspaceIds.length,
      },
      request,
    })

    return {
      data: {
        success: true as const,
        organizationId,
        slug: existing.slug,
        membersRemoved,
        workspacesDetached: detachedWorkspaceIds.length,
      },
    }
  }
)

export const transferAdminOrganizationOwnership = defineAdminUseCase(
  adminOrganizationOperations.transferOwnership,
  async ({
    input,
    request,
  }: AdminUseCaseArgs<{
    organizationId: string
    newOwnerUserId: string
    currentOwnerUserId?: string
  }>) => {
    const { organizationId, newOwnerUserId } = input
    await requireAdminOrganization(organizationId)

    let currentOwnerUserId: string
    if (input.currentOwnerUserId) {
      currentOwnerUserId = input.currentOwnerUserId
    } else {
      const ownerUserId = await getOrganizationOwnerId(organizationId)
      if (!ownerUserId) {
        throw new OrchestrationError(
          'validation',
          'Organization has no owner; provide currentOwnerUserId explicitly to seed ownership'
        )
      }
      currentOwnerUserId = ownerUserId
    }

    if (currentOwnerUserId === newOwnerUserId) {
      throw new OrchestrationError('validation', 'New owner must differ from current owner')
    }

    const [newOwnerMember] = await db
      .select({ id: member.id, seatClass: member.seatClass })
      .from(member)
      .innerJoin(user, eq(member.userId, user.id))
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, newOwnerUserId)))
      .limit(1)
    if (!newOwnerMember) {
      throw new OrchestrationError('validation', 'Target user is not a member of this organization')
    }
    assertRoleFitsSeatClass('owner', newOwnerMember.seatClass)

    const result = await transferOrganizationOwnership({
      organizationId,
      currentOwnerUserId,
      newOwnerUserId,
    })
    if (!result.success) {
      throw new AdminOperationFailedError(result.error ?? 'Failed to transfer ownership')
    }

    recordAudit({
      workspaceId: null,
      actorId: ADMIN_API_ACTOR_ID,
      action: AuditAction.ORG_MEMBER_ROLE_CHANGED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      description: 'Admin API transferred organization ownership',
      metadata: {
        currentOwnerUserId,
        newOwnerUserId,
        workspacesReassigned: result.workspacesReassigned,
        billedAccountReassigned: result.billedAccountReassigned,
        newOwnerCreditLimitCleared: result.newOwnerCreditLimitCleared,
        formerOwnerSetToNoLimit: result.formerOwnerSetToNoLimit,
      },
      request,
    })

    return {
      data: {
        organizationId,
        currentOwnerUserId,
        newOwnerUserId,
        workspacesReassigned: result.workspacesReassigned,
        billedAccountReassigned: result.billedAccountReassigned,
        overageMigrated: result.overageMigrated,
        billingBlockInherited: result.billingBlockInherited,
      },
    }
  }
)
