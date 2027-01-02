import { AuditAction, auditChanges, AuditResourceType } from '@sim/audit'
import { type Principal, resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import type { AccessGrantAudience } from '@sim/db/schema'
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
  accessGrantExists,
  type AccessGrantMemberPageOptions,
  type AccessGrantSummary,
  deleteAccessGrantMember,
  deleteAccessGrantRecord,
  insertAccessGrantMembers,
  insertAccessGrantRecord,
  listAccessGrantMemberRecords,
  listAccessGrantRecords,
  listPersonalAccessGrantRecords,
  listPersonalAccessGrantsHoldingItem,
  readAccessGrantRecord,
  readOrganizationMemberIdentity,
  requireOrganizationWorkspaces,
  updateAccessGrantMemberEndsAt,
  updateAccessGrantRecord,
} from '@/lib/access-grants/repository'
import { loadAccessRequestCatalog } from '@/lib/access-requests/catalog'
import { validateAccessGrantTarget } from '@/lib/access-requests/targets'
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
  /** Workspaces the grant applies in, replacing the list; at least one. */
  workspaceIds?: string[]
  /** Whether the grant applies everywhere: true takes no `workspaceIds`, false needs them. */
  appliesEverywhere?: boolean
  /** The directory group whose members it also applies to; null removes it. */
  directoryGroupId?: string | null
}

export type CreateAccessGrantInput = OrganizationInput &
  Required<Pick<AccessGrantChanges, 'name' | 'reason' | 'items'>> &
  Pick<AccessGrantChanges, 'endsAt' | 'workspaceIds' | 'appliesEverywhere' | 'directoryGroupId'> & {
    /** Whom the grant is for, people when omitted. Fixed once created. */
    audience?: AccessGrantAudience
    members?: AccessGrantPersonInput[]
  }

/** Who acts, as a grant's audit and events record them. */
function actorOf(principal: Principal): AccessGrantActor {
  if (principal.kind === 'organization_api_key')
    return { kind: 'organization_api_key', id: principal.keyId }
  const userId = resolvePrincipalSubjectUserId(principal)
  return userId ? { kind: 'user', id: userId } : null
}

/** What a grant gives, where and until when, as its audit entries compare it. */
function auditedGrant(grant: AccessGrantDetail): Record<string, unknown> {
  return {
    name: grant.name,
    reason: grant.reason,
    audience: grant.audience,
    endsAt: grant.endsAt?.toISOString() ?? null,
    items: grant.items.map((item) => item.key).sort(),
    appliesEverywhere: grant.appliesEverywhere,
    workspaceIds: grant.workspaceIds,
    directoryGroupId: grant.directoryGroup?.scimGroupId ?? null,
  }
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
      'Grants are an Enterprise feature'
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

async function readGrant(
  organizationId: string,
  grantId: string,
  executor: DbOrTx = db
): Promise<AccessGrantDetail> {
  const grant = await readAccessGrantRecord(organizationId, grantId, executor)
  if (!grant) throw new OrchestrationError('not_found', 'Grant not found')
  return grant
}

/**
 * The workspaces to store for the requested places, where none applies a grant everywhere;
 * undefined leaves them as they are. `required` asks for places, as a new grant needs them.
 */
function workspacesFor(
  {
    appliesEverywhere,
    workspaceIds,
  }: Pick<AccessGrantChanges, 'appliesEverywhere' | 'workspaceIds'>,
  required: boolean
): string[] | undefined {
  if (appliesEverywhere) {
    if (workspaceIds)
      throw new OrchestrationError(
        'validation',
        'A grant that applies everywhere takes no workspaceIds'
      )
    return []
  }
  if (workspaceIds?.length) return workspaceIds
  if (required || appliesEverywhere === false || workspaceIds)
    throw new OrchestrationError(
      'validation',
      'Name at least one workspace in workspaceIds, or, for a grant for people, set appliesEverywhere to true'
    )
  return undefined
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
  execute: ({ input }: OrganizationUseCaseContext<GrantInput>): Promise<AccessGrantDetail> =>
    readGrant(input.organizationId, input.grantId),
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
    const audience = input.audience ?? 'people'
    const workspaceIds = workspacesFor(input, true) ?? []
    const items = expandAccessGrantItems(
      input.items,
      await loadCatalog(input.organizationId, actor),
      { audience, limitedToWorkspaces: workspaceIds.length > 0 }
    )
    const grantId = await writeGrant(input.organizationId, async (tx) => {
      const id = await insertAccessGrantRecord(tx, input.organizationId, actor, {
        audience,
        name: input.name,
        reason: input.reason,
        endsAt: input.endsAt ?? null,
        items,
        workspaceIds,
        directoryGroupId: input.directoryGroupId ?? null,
      })
      if (input.members?.length)
        await insertAccessGrantMembers(tx, input.organizationId, id, actor, input.members)
      return id
    })
    return readGrant(input.organizationId, grantId)
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ACCESS_GRANT_CREATED,
    resourceType: AuditResourceType.ACCESS_GRANT,
    resourceId: result.id,
    resourceName: result.name,
    description: `Created access grant "${result.name}"`,
    metadata: {
      reason: result.reason,
      audience: result.audience,
      endsAt: result.endsAt?.toISOString() ?? null,
      items: result.items.map((item) => item.key),
      workspaceIds: result.workspaceIds,
      directoryGroupId: result.directoryGroup?.scimGroupId ?? null,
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
    const changes = { ...requested, workspaceIds: workspacesFor(input.changes, false) }
    /** Items are re-expanded whenever they or the places change, so both are checked together. */
    const reexpand = Boolean(changes.items || changes.workspaceIds)
    const catalog = reexpand ? await loadCatalog(input.organizationId, actor) : null
    return writeGrant(input.organizationId, async (tx) => {
      const previous = await readGrant(input.organizationId, input.grantId, tx)
      const items = catalog
        ? expandAccessGrantItems(
            changes.items ??
              previous.items.filter((item) => item.includedForKey === null).map((item) => item.key),
            catalog,
            {
              audience: previous.audience,
              heldKeys: previous.items.map((item) => item.key),
              limitedToWorkspaces: changes.workspaceIds
                ? changes.workspaceIds.length > 0
                : !previous.appliesEverywhere,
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
      return { grant: await readGrant(input.organizationId, input.grantId, tx), previous }
    })
  },
  projectAudit: ({ result: { grant, previous } }) => ({
    action: AuditAction.ACCESS_GRANT_UPDATED,
    resourceType: AuditResourceType.ACCESS_GRANT,
    resourceId: grant.id,
    resourceName: grant.name,
    description: `Updated access grant "${grant.name}"`,
    metadata: { changes: auditChanges(auditedGrant(previous), auditedGrant(grant)) },
  }),
})

export const deleteAccessGrant = defineAuthorizedOrganizationUseCase({
  operation: accessGrantOperations.delete,
  authorizeResource: requireAccessControl,
  async execute({ input, principal }: OrganizationUseCaseContext<GrantInput>) {
    const actor = actorOf(principal)
    return writeGrant(input.organizationId, async (tx) => {
      const deleted = await readGrant(input.organizationId, input.grantId, tx)
      await deleteAccessGrantRecord(tx, input.organizationId, input.grantId, actor)
      return deleted
    })
  },
  projectAudit: ({ result }) => ({
    action: AuditAction.ACCESS_GRANT_DELETED,
    resourceType: AuditResourceType.ACCESS_GRANT,
    resourceId: result.id,
    resourceName: result.name,
    description: `Deleted access grant "${result.name}"`,
    metadata: auditedGrant(result),
  }),
})

/** Names people on a grant; anyone already on it keeps their end date. */
export const addAccessGrantMembers = defineAuthorizedOrganizationUseCase({
  operation: accessGrantOperations.addMembers,
  authorizeResource: requireAccessControl,
  async execute({
    input,
    principal,
  }: OrganizationUseCaseContext<GrantInput & { members: AccessGrantPersonInput[] }>) {
    const actor = actorOf(principal)
    const added = await writeGrant(input.organizationId, (tx) =>
      insertAccessGrantMembers(tx, input.organizationId, input.grantId, actor, input.members)
    )
    return { grant: await readGrant(input.organizationId, input.grantId), added }
  },
  projectAudit: ({ input, result: { grant, added } }) =>
    added.length === 0
      ? []
      : {
          action: AuditAction.ACCESS_GRANT_MEMBER_ADDED,
          resourceType: AuditResourceType.ACCESS_GRANT,
          resourceId: grant.id,
          resourceName: grant.name,
          description: `Added ${added.length} ${added.length === 1 ? 'person' : 'people'} to access grant "${grant.name}"`,
          metadata: {
            members: input.members
              .filter((person) => added.includes(person.userId))
              .map((person) => ({
                userId: person.userId,
                endsAt: person.endsAt?.toISOString() ?? null,
              })),
          },
        },
})

/** Changes when one person's access through a grant ends. */
export const updateAccessGrantMember = defineAuthorizedOrganizationUseCase({
  operation: accessGrantOperations.updateMember,
  authorizeResource: requireAccessControl,
  async execute({
    input,
    principal,
  }: OrganizationUseCaseContext<GrantInput & AccessGrantPersonInput>) {
    const actor = actorOf(principal)
    const updated = await writeGrant(input.organizationId, (tx) =>
      updateAccessGrantMemberEndsAt(
        tx,
        input.organizationId,
        input.grantId,
        input.userId,
        input.endsAt,
        actor
      )
    )
    if (!updated) throw new OrchestrationError('not_found', 'This person is not on the grant')
    return readGrant(input.organizationId, input.grantId)
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ACCESS_GRANT_MEMBER_UPDATED,
    resourceType: AuditResourceType.ACCESS_GRANT,
    resourceId: result.id,
    resourceName: result.name,
    description: `Changed when a person's access through grant "${result.name}" ends`,
    metadata: { userId: input.userId, endsAt: input.endsAt?.toISOString() ?? null },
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
    return readGrant(input.organizationId, input.grantId)
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ACCESS_GRANT_MEMBER_REMOVED,
    resourceType: AuditResourceType.ACCESS_GRANT,
    resourceId: result.id,
    resourceName: result.name,
    description: `Removed a person from access grant "${result.name}"`,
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
