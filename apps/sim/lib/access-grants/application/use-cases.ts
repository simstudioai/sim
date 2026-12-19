import { AuditAction, AuditResourceType } from '@sim/audit'
import { type Principal, resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { getPostgresConstraintName, getPostgresErrorCode } from '@sim/utils/errors'
import { filterUndefined } from '@sim/utils/object'
import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import {
  type AccessItemHolders,
  type MemberEffectiveAccess,
  readAccessItemHolders,
  readEffectiveAccess,
} from '@/lib/access-grants/effective-access'
import { expandAccessGrantItems } from '@/lib/access-grants/items'
import {
  type AccessGrantActor,
  type AccessGrantDetail,
  type AccessGrantMemberPageOptions,
  type AccessGrantSummary,
  accessGrantExists,
  countAccessGrantPeople,
  deleteAccessGrantMember,
  deleteAccessGrantRecord,
  insertAccessGrantRecord,
  listAccessGrantMemberRecords,
  listAccessGrantRecords,
  listPersonalAccessGrantRecords,
  listPersonalAccessGrantsHoldingItem,
  readAccessGrantRecord,
  readOrganizationMemberIdentity,
  requireOrganizationWorkspaces,
  updateAccessGrantRecord,
  upsertAccessGrantMembers,
} from '@/lib/access-grants/repository'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import { accessItemKey, parseAccessItemKey } from '@/lib/permission-groups/access-items'
import { rethrowPermissionGroupWriteError } from '@/lib/permission-groups/errors'
import { withPermissionGroupMutation } from '@/lib/permission-groups/mutation'
import { isOrganizationPermissionRegimeActive } from '@/lib/permission-groups/resolve.server'
import { loadAccessRequestCatalog } from '@/ee/access-requests/lib/catalog'
import { validateAccessGrantTarget } from '@/ee/access-requests/lib/targets'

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
  /** Workspaces the grant applies in, replacing the list. */
  workspaceIds?: string[]
  /** Applies the grant everywhere, in place of its workspaces. */
  appliesEverywhere?: true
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
  /** Workspaces it applies in; zero for a grant that applies everywhere, or nowhere any longer. */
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
  if (
    getPostgresErrorCode(error) === '23505' &&
    getPostgresConstraintName(error) === ACCESS_GRANT_NAME_CONSTRAINT
  )
    throw new OrchestrationError('conflict', 'A grant with this name already exists')
  rethrowPermissionGroupWriteError(error)
}

/**
 * Runs a grant write the way permission-group writes run: the organization mutation lock, then
 * the permission-group lock that invitation approval and access-request apply read policy under,
 * so neither decides on a grant that is half written, with the Enterprise regime rechecked there.
 */
function writeGrant<R>(organizationId: string, write: (tx: DbOrTx) => Promise<R>) {
  return withPermissionGroupMutation(organizationId, write).catch(rethrowAccessGrantWriteError)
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
  const people = await countAccessGrantPeople(db, {
    id: grant.id,
    endsAt: grant.endsAt,
    directoryGroupId: grant.directoryGroup?.scimGroupId ?? null,
  })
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
  /** The shared grants, or with `personalUserId` that member's personal grants. */
  execute: ({
    input,
  }: OrganizationUseCaseContext<OrganizationInput & { personalUserId?: string }>): Promise<
    AccessGrantSummary[]
  > =>
    input.personalUserId
      ? listPersonalAccessGrantRecords(input.organizationId, input.personalUserId)
      : listAccessGrantRecords(input.organizationId),
})

export const getAccessGrant = defineAuthorizedOrganizationUseCase({
  operation: accessGrantOperations.read,
  authorizeResource: requireAccessControl,
  async execute({ input }: OrganizationUseCaseContext<GrantInput>): Promise<AccessGrantWithImpact> {
    return presentWithImpact(input.organizationId, input.grantId)
  },
})

/** The people a grant names by hand, by email, a page at a time and narrowed by `search`. */
export const listAccessGrantMembers = defineAuthorizedOrganizationUseCase({
  operation: accessGrantOperations.read,
  authorizeResource: requireAccessControl,
  async execute({ input }: OrganizationUseCaseContext<GrantInput & AccessGrantMemberPageOptions>) {
    if (!(await accessGrantExists(db, input.organizationId, input.grantId)))
      throw new OrchestrationError('not_found', 'Grant not found')
    return listAccessGrantMemberRecords(input.grantId, input)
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
    const { appliesEverywhere, ...requested } = input.changes
    /** The record's own form: no workspaces applies a grant everywhere. */
    const changes = appliesEverywhere ? { ...requested, workspaceIds: [] } : requested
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
            {
              limitedToWorkspaces: changes.workspaceIds
                ? changes.workspaceIds.length > 0
                : !current.appliesEverywhere,
            }
          )
        : undefined
      await updateAccessGrantRecord(
        tx,
        input.organizationId,
        input.grantId,
        actor,
        filterUndefined({ ...changes, items })
      )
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

export const readMemberEffectiveAccess = defineAuthorizedOrganizationUseCase({
  operation: accessGrantOperations.readEffectiveAccess,
  authorizeResource: requireAccessControl,
  async execute({
    input,
  }: OrganizationUseCaseContext<
    OrganizationInput & { userId: string; workspaceId?: string }
  >): Promise<MemberEffectiveAccess> {
    const [member] = await Promise.all([
      readOrganizationMemberIdentity(db, input.organizationId, input.userId),
      input.workspaceId
        ? requireOrganizationWorkspaces(db, input.organizationId, [input.workspaceId])
        : null,
    ])
    if (!member) throw new OrchestrationError('not_found', 'Member not found')
    return {
      ...(await readEffectiveAccess(input.organizationId, input.userId, input.workspaceId ?? null)),
      member,
    }
  },
})

export const listAccessItemHolders = defineAuthorizedOrganizationUseCase({
  operation: accessGrantOperations.listItemHolders,
  authorizeResource: requireAccessControl,
  async execute({
    input,
    principal,
  }: OrganizationUseCaseContext<
    OrganizationInput & { item: string; workspaceId?: string; memberLimit?: number }
  >): Promise<AccessItemHolders> {
    const actor = actorOf(principal)
    if (input.workspaceId)
      await requireOrganizationWorkspaces(db, input.organizationId, [input.workspaceId])
    const [catalog, grants] = await Promise.all([
      loadCatalog(input.organizationId, actor),
      listAccessGrantRecords(input.organizationId),
    ])
    const parsed = parseAccessItemKey(input.item)
    const canonical = parsed && validateAccessGrantTarget(parsed, catalog)
    if (!canonical)
      throw new OrchestrationError('validation', `${input.item}: not an item a grant can give`)
    const itemKey = accessItemKey(canonical)
    const workspaceId = input.workspaceId ?? null
    const personal = await listPersonalAccessGrantsHoldingItem(
      input.organizationId,
      itemKey,
      workspaceId
    )
    return readAccessItemHolders(
      input.organizationId,
      itemKey,
      workspaceId,
      catalog,
      [
        ...grants.filter((grant) => grant.items.some((item) => item.key === itemKey)),
        ...personal.grants,
      ],
      personal.truncated,
      input.memberLimit
    )
  },
})
