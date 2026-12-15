import {
  ADMIN_API_ACTOR_ID,
  AuditAction,
  AuditResourceType,
  auditUpdatedFields,
  recordAudit,
  recordAuditBatch,
} from '@sim/audit'
import { db, dbReplica } from '@sim/db'
import { member, type OrganizationKind, organization, subscription, user } from '@sim/db/schema'
import { slugify } from '@sim/utils/string'
import { and, count, eq, getTableColumns, inArray, isNull, not, or } from 'drizzle-orm'
import { toMembershipActor } from '@/lib/admin/actor'
import {
  AdminOperationFailedError,
  type AdminUseCaseArgs,
  defineAdminUseCase,
} from '@/lib/admin/operation'
import { adminOrganizationOperations } from '@/lib/admin/organizations/operations'
import {
  PERSONAL_ORGANIZATION_EDIT_REFUSAL,
  requireAdminTeamOrganization,
} from '@/lib/admin/organizations/personal'
import { toAdminOrganization } from '@/lib/admin/organizations/views'
import { type AdminPageInput, adminPagination } from '@/lib/admin/pagination'
import { requireAdminOrganization } from '@/lib/admin/records'
import { toAdminSubscription } from '@/lib/admin/subscriptions/views'
import {
  createOrganizationWithOwner,
  ensureOrganizationSlugAvailable,
  OrganizationOwnerAlreadyInTeamError,
  OrganizationSlugInvalidError,
  OrganizationSlugTakenError,
  validateOrganizationSlugOrThrow,
} from '@/lib/billing/organizations/create-organization'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/identity-lock'
import { transferOrganizationOwnership } from '@/lib/billing/organizations/membership'
import {
  ENTITLED_SUBSCRIPTION_STATUSES,
  TERMINAL_SUBSCRIPTION_STATUSES,
} from '@/lib/billing/subscriptions/utils'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import { ALREADY_IN_ANOTHER_ORGANIZATION_MESSAGE } from '@/lib/organizations/membership-read'
import { enqueueOrganizationResourceCleanup } from '@/lib/organizations/resource-cleanup'
import { detachOrganizationWorkspacesTx } from '@/lib/workspaces/organization-workspaces'
import { getOrganizationOwnerId } from '@/lib/workspaces/policy'

/** Classifies the slug and membership failures of the create and update paths. */
function classifySlugError(error: unknown): unknown {
  if (error instanceof OrganizationOwnerAlreadyInTeamError) {
    return new OrchestrationError('conflict', ALREADY_IN_ANOTHER_ORGANIZATION_MESSAGE)
  }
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
  async ({ input }: AdminUseCaseArgs<AdminPageInput & { kind: OrganizationKind }>) => {
    const { limit, offset, kind } = input
    const [[{ total }], organizations] = await Promise.all([
      dbReplica.select({ total: count() }).from(organization).where(eq(organization.kind, kind)),
      dbReplica
        .select({
          id: organization.id,
          name: organization.name,
          slug: organization.slug,
          kind: organization.kind,
          logo: organization.logo,
          orgUsageLimit: organization.orgUsageLimit,
          storageUsedBytes: organization.storageUsedBytes,
          createdAt: organization.createdAt,
          updatedAt: organization.updatedAt,
        })
        .from(organization)
        .where(eq(organization.kind, kind))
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
    actor,
  }: AdminUseCaseArgs<{ name: string; ownerId: string; slug?: string }>) => {
    const { name, ownerId, slug: requestedSlug } = input

    const [owner] = await db.select({ id: user.id }).from(user).where(eq(user.id, ownerId)).limit(1)
    if (!owner) throw new OrchestrationError('not_found', 'Owner user not found')

    const slug = requestedSlug?.trim() || slugify(name)
    const recordedBy = await actor()

    /**
     * The team-membership check runs under the owner's billing identity lock, which every
     * membership insert takes, so of two concurrent creates for one owner the second is refused
     * instead of failing on the `member.user_id` unique index. A personal organization is no
     * obstacle: it becomes the new team in place.
     */
    const { organizationId, memberId } = await createOrganizationWithOwner({
      ownerUserId: ownerId,
      name,
      slug,
      actor: toMembershipActor(recordedBy),
    }).catch((error: unknown) => {
      throw classifySlugError(error)
    })

    const [createdOrg] = await db
      .select()
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1)

    recordAudit({
      workspaceId: null,
      actorId: recordedBy.id,
      actorName: recordedBy.name,
      actorEmail: recordedBy.email,
      action: AuditAction.ORGANIZATION_CREATED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      resourceName: name,
      description: `Admin created organization "${name}"`,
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

/**
 * Renames an organization or changes its slug, for the v1 API and the dashboard alike. A personal
 * organization follows its owner's account and is refused; an unchanged value writes and records
 * nothing.
 */
export const updateAdminOrganization = defineAdminUseCase(
  adminOrganizationOperations.update,
  async ({
    input,
    request,
    actor,
  }: AdminUseCaseArgs<{ organizationId: string; name?: string; slug?: string }>) => {
    const { organizationId, name, slug } = input
    await requireAdminTeamOrganization(organizationId, PERSONAL_ORGANIZATION_EDIT_REFUSAL)
    if (name === undefined && slug === undefined) {
      throw new OrchestrationError(
        'validation',
        'No valid fields to update. Use /billing endpoint for orgUsageLimit.'
      )
    }
    if (slug !== undefined) {
      try {
        validateOrganizationSlugOrThrow(slug)
        await ensureOrganizationSlugAvailable({ slug, excludeOrganizationId: organizationId })
      } catch (error) {
        throw classifySlugError(error)
      }
    }

    const { previous, updated, changes } = await db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, organizationId)
      const [current] = await tx
        .select()
        .from(organization)
        .where(eq(organization.id, organizationId))
        .for('update')
        .limit(1)
      if (!current) throw new OrchestrationError('not_found', 'Organization not found')
      const changed: Partial<typeof organization.$inferInsert> = {}
      if (name !== undefined && name !== current.name) changed.name = name
      if (slug !== undefined && slug !== current.slug) changed.slug = slug
      if (Object.keys(changed).length === 0) {
        return { previous: current, updated: current, changes: changed }
      }
      const [row] = await tx
        .update(organization)
        .set({ ...changed, updatedAt: new Date() })
        .where(eq(organization.id, organizationId))
        .returning()
      return { previous: current, updated: row, changes: changed }
    })

    const updatedFields = auditUpdatedFields(changes)
    if (updatedFields.length > 0) {
      const recordedBy = await actor()
      recordAudit({
        workspaceId: null,
        actorId: recordedBy.id,
        actorName: recordedBy.name,
        actorEmail: recordedBy.email,
        action: AuditAction.ORGANIZATION_UPDATED,
        resourceType: AuditResourceType.ORGANIZATION,
        resourceId: organizationId,
        resourceName: updated.name,
        description: `Admin updated organization "${updated.name}"`,
        metadata: { updatedFields, previousName: previous.name, previousSlug: previous.slug },
        request,
      })
    }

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
      kind: organization.kind,
    })
    if (existing.kind === 'personal') {
      throw new OrchestrationError('conflict', PERSONAL_ORGANIZATION_EDIT_REFUSAL)
    }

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
      const detached = await detachOrganizationWorkspacesTx(tx, organizationId)
      /**
       * Checked again now that the detach holds the organization lock, which subscription
       * transfers, enterprise provisioning and sponsored team issues also take: one they attached
       * since the check above would otherwise outlive the organization.
       */
      await assertNoLiveOrganizationSubscription(tx, organizationId)
      await enqueueOrganizationResourceCleanup(tx, organizationId)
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

/**
 * Moves a team's ownership to one of its members, for the v1 API and the dashboard alike. The
 * current owner becomes an admin and the team's workspaces are billed to the new owner.
 */
export const transferAdminOrganizationOwnership = defineAdminUseCase(
  adminOrganizationOperations.transferOwnership,
  async ({
    input,
    request,
    actor,
  }: AdminUseCaseArgs<{
    organizationId: string
    newOwnerUserId: string
    currentOwnerUserId?: string
  }>) => {
    const { organizationId, newOwnerUserId } = input
    await requireAdminTeamOrganization(organizationId)

    const currentOwnerUserId =
      input.currentOwnerUserId ?? (await getOrganizationOwnerId(organizationId))
    if (!currentOwnerUserId) {
      throw new OrchestrationError('conflict', 'Organization has no owner')
    }
    if (currentOwnerUserId === newOwnerUserId) {
      throw new OrchestrationError('validation', 'New owner must differ from current owner')
    }

    const [newOwnerMember] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, newOwnerUserId)))
      .limit(1)
    if (!newOwnerMember) {
      throw new OrchestrationError('validation', 'Target user is not a member of this organization')
    }

    const result = await transferOrganizationOwnership({
      organizationId,
      currentOwnerUserId,
      newOwnerUserId,
    })
    if (!result.success) {
      throw new AdminOperationFailedError(result.error ?? 'Failed to transfer ownership')
    }

    const recordedBy = await actor()
    recordAudit({
      workspaceId: null,
      actorId: recordedBy.id,
      actorName: recordedBy.name,
      actorEmail: recordedBy.email,
      action: AuditAction.ORG_MEMBER_ROLE_CHANGED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      description: 'Admin transferred organization ownership',
      metadata: {
        currentOwnerUserId,
        newOwnerUserId,
        workspacesReassigned: result.workspacesReassigned,
        billedAccountReassigned: result.billedAccountReassigned,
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
