import { AuditAction, AuditResourceType } from '@sim/audit'
import { type Principal, resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { workspace } from '@sim/db/schema'
import { getPostgresConstraintName, getPostgresErrorCode } from '@sim/utils/errors'
import { and, eq, isNull } from 'drizzle-orm'
import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import {
  type AccessItemHolders,
  type EffectiveAccess,
  readAccessItemHolders,
  readEffectiveAccess,
} from '@/lib/access-grants/effective-access'
import { expandAccessGrantItems } from '@/lib/access-grants/items'
import {
  type AccessGrantActor,
  type AccessGrantDetail,
  type AccessGrantSummary,
  countAccessGrantPeople,
  deleteAccessGrantMember,
  deleteAccessGrantRecord,
  insertAccessGrantRecord,
  isOrganizationMember,
  listAccessGrantRecords,
  readAccessGrantRecord,
  updateAccessGrantRecord,
  upsertAccessGrantMembers,
} from '@/lib/access-grants/repository'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { PermissionGroupBusyError } from '@/lib/permission-groups/errors'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'
import { isOrganizationPermissionRegimeActive } from '@/lib/permission-groups/resolve.server'
import { loadAccessRequestCatalog } from '@/ee/access-requests/lib/catalog'

const ACCESS_GRANT_NAME_CONSTRAINT = 'access_grant_organization_name_unique'

interface OrganizationInput {
  organizationId: string
}
interface GrantInput extends OrganizationInput {
  grantId: string
}

export interface AccessGrantPersonInput {
  userId: string
  endsAt: Date | null
}

export interface AccessGrantChanges {
  name?: string
  reason?: string
  endsAt?: Date | null
  /** Item keys to give; prerequisites are added as items of their own. Replaces the list. */
  items?: string[]
  /** Workspaces the grant applies in; empty applies it everywhere. Replaces the list. */
  workspaceIds?: string[]
  /** The directory group whose members it also applies to; null removes it. */
  directoryGroupId?: string | null
}

export type CreateAccessGrantInput = OrganizationInput &
  Required<Pick<AccessGrantChanges, 'name' | 'reason' | 'items'>> &
  Pick<AccessGrantChanges, 'endsAt' | 'workspaceIds' | 'directoryGroupId'> & {
    members?: AccessGrantPersonInput[]
  }

/** How far a grant reaches: people, items, and places, which multiply. */
interface AccessGrantImpact {
  memberCount: number
  directoryMemberCount: number
  itemCount: number
  /** Zero when the grant applies everywhere. */
  workspaceCount: number
}

export interface AccessGrantWithImpact {
  grant: AccessGrantDetail
  impact: AccessGrantImpact
}

/** Who acts, as a grant's audit and events record them. */
function actorOf(principal: Principal): AccessGrantActor {
  if (principal.kind === 'organization_api_key')
    return { kind: 'organization_api_key', id: principal.keyId }
  const userId = resolvePrincipalSubjectUserId(principal)
  return userId ? { kind: 'user', id: userId } : null
}

/** Permission groups must govern the organization, as for the groups grants add to. */
async function requireAccessControl<I extends OrganizationInput>({
  input,
}: {
  input: I
}): Promise<void> {
  if (!(await isOrganizationPermissionRegimeActive(input.organizationId)))
    throw new ForbiddenOperationError(
      'ENTERPRISE_PLAN_REQUIRED',
      'Access Control is an Enterprise feature'
    )
}

function rethrowAccessGrantWriteError(error: unknown): never {
  if (getPostgresErrorCode(error) === '55P03') throw new PermissionGroupBusyError()
  if (
    getPostgresErrorCode(error) === '23505' &&
    getPostgresConstraintName(error) === ACCESS_GRANT_NAME_CONSTRAINT
  )
    throw new OrchestrationError('conflict', 'A grant with this name already exists')
  throw error
}

/**
 * Runs a grant write in one transaction under the organization's permission-group lock, the lock
 * invitation approval and access-request apply read policy under, so neither decides on a grant
 * that is half written. It is a leaf lock: nothing here takes another lock after it.
 */
function writeGrant<R>(organizationId: string, write: (tx: DbTransaction) => Promise<R>) {
  return db
    .transaction(async (tx) => {
      await acquirePermissionGroupOrgLock(tx, organizationId)
      return write(tx)
    })
    .catch(rethrowAccessGrantWriteError)
}

async function loadCatalog(organizationId: string, actor: AccessGrantActor) {
  return loadAccessRequestCatalog({
    organizationId,
    workspaceId: null,
    ...(actor?.kind === 'user' ? { userId: actor.id } : {}),
  })
}

async function presentWithImpact(
  organizationId: string,
  grantId: string
): Promise<AccessGrantWithImpact> {
  const grant = await readAccessGrantRecord(organizationId, grantId)
  if (!grant) throw new OrchestrationError('not_found', 'Grant not found')
  const people = await countAccessGrantPeople(
    db,
    grant.id,
    grant.directoryGroup?.scimGroupId ?? null
  )
  return {
    grant,
    impact: {
      ...people,
      itemCount: grant.items.length,
      workspaceCount: grant.workspaceIds.length,
    },
  }
}

export const listAccessGrants = defineAuthorizedOrganizationUseCase({
  operation: accessGrantOperations.list,
  authorizeResource: requireAccessControl,
  execute: ({
    input,
  }: OrganizationUseCaseContext<OrganizationInput>): Promise<AccessGrantSummary[]> =>
    listAccessGrantRecords(input.organizationId),
})

export const getAccessGrant = defineAuthorizedOrganizationUseCase({
  operation: accessGrantOperations.read,
  authorizeResource: requireAccessControl,
  async execute({ input }: OrganizationUseCaseContext<GrantInput>): Promise<AccessGrantWithImpact> {
    return presentWithImpact(input.organizationId, input.grantId)
  },
})

export const createAccessGrant = defineAuthorizedOrganizationUseCase({
  operation: accessGrantOperations.create,
  authorizeResource: requireAccessControl,
  async execute({ input, principal }: OrganizationUseCaseContext<CreateAccessGrantInput>) {
    const actor = actorOf(principal)
    const workspaceIds = input.workspaceIds ?? []
    const items = expandAccessGrantItems(
      input.items,
      await loadCatalog(input.organizationId, actor),
      { limitedToWorkspaces: workspaceIds.length > 0 }
    )
    const grantId = await writeGrant(input.organizationId, async (tx) => {
      const id = await insertAccessGrantRecord(tx, input.organizationId, actor, {
        name: input.name,
        reason: input.reason,
        endsAt: input.endsAt ?? null,
        items,
        workspaceIds,
        directoryGroupId: input.directoryGroupId ?? null,
      })
      if (input.members?.length)
        await upsertAccessGrantMembers(tx, input.organizationId, id, actor, input.members)
      return id
    })
    return presentWithImpact(input.organizationId, grantId)
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ACCESS_GRANT_CREATED,
    resourceType: AuditResourceType.ACCESS_GRANT,
    resourceId: result.grant.id,
    resourceName: result.grant.name,
    description: `Created access grant "${result.grant.name}"`,
    metadata: {
      reason: result.grant.reason,
      endsAt: result.grant.endsAt?.toISOString() ?? null,
      items: result.grant.items.map((item) => item.key),
      workspaceIds: result.grant.workspaceIds,
      directoryGroupId: result.grant.directoryGroup?.scimGroupId ?? null,
      memberUserIds: (input.members ?? []).map((person) => person.userId),
    },
  }),
})

export const updateAccessGrant = defineAuthorizedOrganizationUseCase({
  operation: accessGrantOperations.update,
  authorizeResource: requireAccessControl,
  async execute({
    input,
    principal,
  }: OrganizationUseCaseContext<GrantInput & { changes: AccessGrantChanges }>) {
    const actor = actorOf(principal)
    const { changes } = input
    /** Items are re-expanded whenever they or the places change, so both are checked together. */
    const reexpand = Boolean(changes.items || changes.workspaceIds)
    const catalog = reexpand ? await loadCatalog(input.organizationId, actor) : null
    await writeGrant(input.organizationId, async (tx) => {
      const current = await readAccessGrantRecord(input.organizationId, input.grantId, tx)
      if (!current) throw new OrchestrationError('not_found', 'Grant not found')
      const items = catalog
        ? expandAccessGrantItems(
            changes.items ??
              current.items.filter((item) => item.includedForKey === null).map((item) => item.key),
            catalog,
            { limitedToWorkspaces: (changes.workspaceIds ?? current.workspaceIds).length > 0 }
          )
        : undefined
      await updateAccessGrantRecord(tx, input.organizationId, input.grantId, actor, {
        ...(changes.name !== undefined ? { name: changes.name } : {}),
        ...(changes.reason !== undefined ? { reason: changes.reason } : {}),
        ...(changes.endsAt !== undefined ? { endsAt: changes.endsAt } : {}),
        ...(items ? { items } : {}),
        ...(changes.workspaceIds ? { workspaceIds: changes.workspaceIds } : {}),
        ...(changes.directoryGroupId !== undefined
          ? { directoryGroupId: changes.directoryGroupId }
          : {}),
      })
    })
    return presentWithImpact(input.organizationId, input.grantId)
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ACCESS_GRANT_UPDATED,
    resourceType: AuditResourceType.ACCESS_GRANT,
    resourceId: result.grant.id,
    resourceName: result.grant.name,
    description: `Updated access grant "${result.grant.name}"`,
    metadata: {
      updatedFields: Object.keys(input.changes).filter(
        (key) => input.changes[key as keyof AccessGrantChanges] !== undefined
      ),
      items: result.grant.items.map((item) => item.key),
      workspaceIds: result.grant.workspaceIds,
      endsAt: result.grant.endsAt?.toISOString() ?? null,
    },
  }),
})

export const deleteAccessGrant = defineAuthorizedOrganizationUseCase({
  operation: accessGrantOperations.delete,
  authorizeResource: requireAccessControl,
  async execute({ input, principal }: OrganizationUseCaseContext<GrantInput>) {
    const actor = actorOf(principal)
    const current = await readAccessGrantRecord(input.organizationId, input.grantId)
    if (!current) throw new OrchestrationError('not_found', 'Grant not found')
    await writeGrant(input.organizationId, (tx) =>
      deleteAccessGrantRecord(tx, input.organizationId, input.grantId, actor)
    )
    return { id: current.id, name: current.name }
  },
  projectAudit: ({ result }) => ({
    action: AuditAction.ACCESS_GRANT_DELETED,
    resourceType: AuditResourceType.ACCESS_GRANT,
    resourceId: result.id,
    resourceName: result.name,
    description: `Deleted access grant "${result.name}"`,
  }),
})

export const addAccessGrantMembers = defineAuthorizedOrganizationUseCase({
  operation: accessGrantOperations.addMembers,
  authorizeResource: requireAccessControl,
  async execute({
    input,
    principal,
  }: OrganizationUseCaseContext<GrantInput & { members: AccessGrantPersonInput[] }>) {
    const actor = actorOf(principal)
    await writeGrant(input.organizationId, (tx) =>
      upsertAccessGrantMembers(tx, input.organizationId, input.grantId, actor, input.members)
    )
    return presentWithImpact(input.organizationId, input.grantId)
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ACCESS_GRANT_MEMBER_ADDED,
    resourceType: AuditResourceType.ACCESS_GRANT,
    resourceId: result.grant.id,
    resourceName: result.grant.name,
    description: `Added ${input.members.length} ${input.members.length === 1 ? 'person' : 'people'} to access grant "${result.grant.name}"`,
    metadata: {
      members: input.members.map((person) => ({
        userId: person.userId,
        endsAt: person.endsAt?.toISOString() ?? null,
      })),
    },
  }),
})

export const removeAccessGrantMember = defineAuthorizedOrganizationUseCase({
  operation: accessGrantOperations.removeMember,
  authorizeResource: requireAccessControl,
  async execute({ input, principal }: OrganizationUseCaseContext<GrantInput & { userId: string }>) {
    const actor = actorOf(principal)
    const removed = await writeGrant(input.organizationId, (tx) =>
      deleteAccessGrantMember(tx, input.organizationId, input.grantId, input.userId, actor)
    )
    if (!removed) throw new OrchestrationError('not_found', 'This person is not on the grant')
    return presentWithImpact(input.organizationId, input.grantId)
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ACCESS_GRANT_MEMBER_REMOVED,
    resourceType: AuditResourceType.ACCESS_GRANT,
    resourceId: result.grant.id,
    resourceName: result.grant.name,
    description: `Removed a person from access grant "${result.grant.name}"`,
    metadata: { userId: input.userId },
  }),
})

/** Refuses a workspace that is not an active workspace of the organization. */
async function requireWorkspaceOfOrganization(organizationId: string, workspaceId: string) {
  const [row] = await db
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        eq(workspace.id, workspaceId),
        eq(workspace.organizationId, organizationId),
        isNull(workspace.archivedAt)
      )
    )
    .limit(1)
  if (!row) throw new OrchestrationError('not_found', 'Workspace not found')
}

export const readMemberEffectiveAccess = defineAuthorizedOrganizationUseCase({
  operation: accessGrantOperations.readEffectiveAccess,
  authorizeResource: requireAccessControl,
  async execute({
    input,
  }: OrganizationUseCaseContext<
    OrganizationInput & { userId: string; workspaceId?: string }
  >): Promise<EffectiveAccess> {
    if (!(await isOrganizationMember(db, input.organizationId, input.userId)))
      throw new OrchestrationError('not_found', 'Member not found')
    if (input.workspaceId)
      await requireWorkspaceOfOrganization(input.organizationId, input.workspaceId)
    return readEffectiveAccess(input.organizationId, input.userId, input.workspaceId ?? null)
  },
})

export const listAccessItemHolders = defineAuthorizedOrganizationUseCase({
  operation: accessGrantOperations.listItemHolders,
  authorizeResource: requireAccessControl,
  async execute({
    input,
    principal,
  }: OrganizationUseCaseContext<
    OrganizationInput & { item: string; workspaceId?: string }
  >): Promise<AccessItemHolders> {
    const actor = actorOf(principal)
    if (input.workspaceId)
      await requireWorkspaceOfOrganization(input.organizationId, input.workspaceId)
    const [catalog, grants] = await Promise.all([
      loadCatalog(input.organizationId, actor),
      listAccessGrantRecords(input.organizationId),
    ])
    return readAccessItemHolders(
      input.organizationId,
      input.item,
      input.workspaceId ?? null,
      catalog,
      grants.filter((grant) => grant.items.some((item) => item.key === input.item))
    )
  },
})
