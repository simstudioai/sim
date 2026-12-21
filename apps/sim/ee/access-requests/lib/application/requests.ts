import { AuditAction, AuditResourceType } from '@sim/audit'
import {
  organizationAccessRequestSettings,
  permissionAccessRequest,
  user,
  workspace,
} from '@sim/db/schema'
import { resolveEffectiveWorkspacePermission } from '@sim/platform-authz/workspace'
import { compareStrings, truncateAtCodePoint } from '@sim/utils/string'
import { and, eq, isNull, or } from 'drizzle-orm'
import { withRefusalAudit } from '@/lib/core/application/attempt-authorization'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { authorizeOrganizationAuthority } from '@/lib/core/application/organization-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import {
  type AccessRequestContext,
  loadAccessRequestMembership,
} from '@/ee/access-requests/lib/application/authorization'
import {
  admitWorkspaceDelegation,
  defineAuthorizedAccessRequestAdministrationUseCase,
  defineAuthorizedAccessRequestUseCase,
} from '@/ee/access-requests/lib/application/authorized-use-case'
import {
  accessRequestOperations,
  fileForMemberOperation,
} from '@/ee/access-requests/lib/application/operations'
import { prepareAccessRequestPolicy } from '@/ee/access-requests/lib/application/prepare'
import {
  type AccessRequestActor,
  actingUserId,
} from '@/ee/access-requests/lib/application/principal'
import {
  listAccessRequestTargets,
  loadAccessRequestCatalog,
} from '@/ee/access-requests/lib/catalog'
import { ACCESS_REQUEST_MAX_PENDING } from '@/ee/access-requests/lib/constants'
import {
  accessRequestFilingColumns,
  accessRequestScopeKey,
  beginAccessRequestFiling,
  decideAccessRequest,
  findLivePendingWorkspaceBudgetRequest,
  findPendingAccessRequest,
  insertAccessRequest,
  isStillWorkspaceAdminWhoFiled,
} from '@/ee/access-requests/lib/filing'
import {
  evaluateAccessRequestTarget,
  loadAccessRequestPolicy,
} from '@/ee/access-requests/lib/policy'
import {
  listAccessRequestRecords,
  loadStoredAccessRequest,
  presentAccessRequest,
} from '@/ee/access-requests/lib/repository'
import {
  isAccessRequestEnabled,
  readAccessRequestSettings,
} from '@/ee/access-requests/lib/settings'
import {
  type AccessRequestScope,
  describeAccessRequestTarget,
  getAccessRequestTargetKey,
  validateAccessRequestTarget,
  WORKSPACE_BUDGET_TARGET_KEY,
  WORKSPACE_MEMBERSHIP_TARGET_KEY,
} from '@/ee/access-requests/lib/targets'
import type {
  AccessRequestDiscovery,
  AccessRequestPaging,
  AccessRequestParty,
  AccessRequestRecord,
  AccessRequestSettings,
  AccessRequestStatus,
  CreateAccessRequestInput,
  DiscoverAccessRequestsInput,
} from '@/ee/access-requests/lib/types'
import { loadWorkspaceScope } from '@/ee/access-requests/lib/workspace-scope'

function requireOrganization(organizationId: string | null): string {
  if (!organizationId)
    throw new ForbiddenOperationError(
      'ACCESS_REQUEST_ORGANIZATION_REQUIRED',
      'Access requests require an organization-owned workspace'
    )
  return organizationId
}

function memberLimitScopeKey(organizationId: string): string {
  return `organization:${organizationId}:member-limit`
}

async function hasCurrentMemberLimitMembership(
  executor: DbOrTx,
  context: AccessRequestContext,
  userId: string,
  pending: { workspaceId: string | null; membershipId: string }
): Promise<boolean> {
  if (!context.organizationId) return false
  if (pending.workspaceId && pending.workspaceId === context.workspaceId)
    return pending.membershipId === context.membershipId
  if (pending.workspaceId) {
    const [origin] = await executor
      .select({ id: workspace.id })
      .from(workspace)
      .where(
        and(
          eq(workspace.id, pending.workspaceId),
          eq(workspace.organizationId, context.organizationId),
          isNull(workspace.archivedAt)
        )
      )
      .limit(1)
    if (!origin) return false
  }
  const membership = await loadAccessRequestMembership(
    executor,
    userId,
    pending.workspaceId
      ? { kind: 'workspace', workspaceId: pending.workspaceId }
      : { kind: 'organization', organizationId: context.organizationId },
    context.organizationId
  )
  return membership?.membershipId === pending.membershipId
}

export const discoverAccessRequests = defineAuthorizedAccessRequestUseCase({
  operation: accessRequestOperations.discover,
  scope: (input: DiscoverAccessRequestsInput) => input,
  subject: (input) => ({ field: 'forUserId', userId: input.forUserId }),
  async execute({ input, subjectUserId, context, executor }): Promise<AccessRequestDiscovery> {
    const organizationId = context.organizationId
    if (!organizationId)
      return { enabled: false, organizationId, entries: [], total: 0, hasMore: false }
    const [enabled, catalog, policy, pending] = await Promise.all([
      isAccessRequestEnabled(organizationId, executor),
      loadAccessRequestCatalog(
        {
          userId: subjectUserId,
          organizationId,
          workspaceId: context.workspaceId,
        },
        input.targetKind
      ),
      /** Only a budget is asked about: it reads no group policy, so none is loaded. */
      input.targetKind === 'workspace_usage_limit'
        ? { entitled: false, group: null, grantItems: [], limit: null }
        : loadAccessRequestPolicy(executor, context, subjectUserId),
      executor
        .select({
          id: permissionAccessRequest.id,
          targetKey: permissionAccessRequest.targetKey,
          membershipId: permissionAccessRequest.membershipId,
          groupId: permissionAccessRequest.groupId,
          workspaceId: permissionAccessRequest.workspaceId,
        })
        .from(permissionAccessRequest)
        .where(
          and(
            eq(permissionAccessRequest.organizationId, organizationId),
            eq(permissionAccessRequest.requesterId, subjectUserId),
            or(
              eq(permissionAccessRequest.scopeKey, accessRequestScopeKey(input)),
              eq(permissionAccessRequest.scopeKey, memberLimitScopeKey(organizationId))
            ),
            eq(permissionAccessRequest.status, 'pending'),
            input.targetKey ? eq(permissionAccessRequest.targetKey, input.targetKey) : undefined
          )
        )
        .limit(ACCESS_REQUEST_MAX_PENDING),
    ])
    const search = input.search?.toLowerCase() ?? ''
    const targets = listAccessRequestTargets(catalog).filter((target) => {
      const description = describeAccessRequestTarget(target, catalog)
      return (
        description &&
        (description.scope === 'workspace-or-organization' || description.scope === input.kind) &&
        (!input.targetKind || input.targetKind === target.kind) &&
        (!input.targetKey || input.targetKey === getAccessRequestTargetKey(target)) &&
        (!search || description.label.toLowerCase().includes(search))
      )
    })
    const offset = input.offset ?? 0
    const pendingMemberLimit = pending.find((row) => row.targetKey === 'usage_limit:member')
    const memberLimitMembershipMatches = pendingMemberLimit
      ? await hasCurrentMemberLimitMembership(executor, context, subjectUserId, pendingMemberLimit)
      : false
    const pendingByTarget = new Map(
      pending
        .filter((row) =>
          row.targetKey === 'usage_limit:member'
            ? memberLimitMembershipMatches
            : row.targetKey !== WORKSPACE_BUDGET_TARGET_KEY &&
              row.membershipId === context.membershipId &&
              row.groupId === (policy.group?.permissionGroupId ?? null)
        )
        .map((row) => [row.targetKey, row.id])
    )
    /** A workspace shares one budget request among its admins, whoever filed it. */
    const pendingBudget =
      context.workspaceId && targets.some((target) => target.kind === 'workspace_usage_limit')
        ? await findLivePendingWorkspaceBudgetRequest(executor, organizationId, context.workspaceId)
        : undefined
    const entries: AccessRequestDiscovery['entries'] = []
    for (const target of targets) {
      const result = await evaluateAccessRequestTarget(
        executor,
        context,
        subjectUserId,
        input,
        target,
        catalog,
        policy,
        false
      )
      if (input.state && result.state !== input.state) continue
      entries.push({
        target,
        label: describeAccessRequestTarget(target, catalog)!.label,
        state: result.state,
        reason: result.reason,
        ...(target.kind === 'workspace_usage_limit'
          ? {
              pendingRequestId: pendingBudget?.id ?? null,
              pendingRequestByAnother: Boolean(
                pendingBudget && pendingBudget.requesterId !== subjectUserId
              ),
            }
          : {
              pendingRequestId: pendingByTarget.get(getAccessRequestTargetKey(target)) ?? null,
              pendingRequestByAnother: false,
            }),
      })
    }
    if (input.sortOrder) {
      const direction = input.sortOrder === 'asc' ? 1 : -1
      entries.sort(
        (left, right) =>
          direction *
          (compareStrings(left.label, right.label) ||
            compareStrings(
              getAccessRequestTargetKey(left.target),
              getAccessRequestTargetKey(right.target)
            ))
      )
    }
    const page = entries.slice(offset, offset + (input.limit ?? 50))
    return {
      enabled,
      organizationId,
      entries: page,
      total: entries.length,
      hasMore: offset + page.length < entries.length,
    }
  },
})

interface MutationResult {
  request: AccessRequestRecord
  changed: boolean
}

/** Who filed a request for someone else, named as at filing; null when the requester filed it. */
async function describeFiler(
  executor: DbOrTx,
  actor: AccessRequestActor,
  subjectUserId: string
): Promise<AccessRequestParty | null> {
  if (actor.kind === 'organization_api_key')
    return { kind: 'organization_api_key', id: actor.keyId, name: actor.keyName }
  if (actor.userId === subjectUserId) return null
  const [filer] = await executor
    .select({ name: user.name, email: user.email })
    .from(user)
    .where(eq(user.id, actor.userId))
    .limit(1)
  if (!filer) throw new OrchestrationError('not_found', 'Access request scope not found')
  return { kind: 'user', id: actor.userId, name: filer.name || filer.email }
}

export const createAccessRequest = defineAuthorizedAccessRequestUseCase({
  operation: accessRequestOperations.create,
  scope: (input: CreateAccessRequestInput) => input.scope,
  subject: (input) => ({
    field: 'requesterUserId',
    userId: input.requesterUserId,
    withContext: Boolean(input.context),
  }),
  prepare: ({ subjectUserId, context, input }) =>
    prepareAccessRequestPolicy(context, subjectUserId, input.target.kind),
  mutation: true,
  async execute({
    input,
    actor,
    subjectUserId,
    context,
    executor,
    prepared,
  }): Promise<MutationResult & { closedRequest?: AccessRequestRecord }> {
    const organizationId = requireOrganization(context.organizationId)
    await beginAccessRequestFiling(executor, organizationId)
    const catalog = prepared.catalog
    const target = validateAccessRequestTarget(input.target, catalog)
    if (!target)
      throw new OrchestrationError('validation', 'This item is unavailable for access requests')
    const targetKey = getAccessRequestTargetKey(target)
    const memberLimitMembership =
      target.kind === 'usage_limit'
        ? await loadAccessRequestMembership(
            executor,
            subjectUserId,
            { kind: 'organization', organizationId },
            organizationId
          )
        : null
    const requestMembershipId = memberLimitMembership?.membershipId ?? context.membershipId
    const requestWorkspaceId = memberLimitMembership ? null : context.workspaceId
    const scopeKey =
      target.kind === 'usage_limit'
        ? memberLimitScopeKey(organizationId)
        : accessRequestScopeKey(input.scope)
    /** A budget request reads no group policy: a workspace's admins may ask whatever governs them. */
    const budgetWorkspaceId = target.kind === 'workspace_usage_limit' ? context.workspaceId : null
    const currentPolicy = budgetWorkspaceId
      ? undefined
      : await loadAccessRequestPolicy(executor, context, subjectUserId, prepared.entitled)
    const policy = await evaluateAccessRequestTarget(
      executor,
      context,
      subjectUserId,
      input.scope,
      target,
      catalog,
      currentPolicy
    )
    const pending = await findPendingAccessRequest(executor, {
      organizationId,
      requesterId: budgetWorkspaceId ? undefined : subjectUserId,
      scopeKey,
      targetKey,
    })
    let pendingMembershipMatches =
      pending && budgetWorkspaceId
        ? await isStillWorkspaceAdminWhoFiled(executor, pending, budgetWorkspaceId)
        : pending?.membershipId === requestMembershipId
    if (
      pending &&
      target.kind === 'usage_limit' &&
      !memberLimitMembership &&
      pending.workspaceId &&
      pending.workspaceId !== requestWorkspaceId
    ) {
      const [origin] = await executor
        .select({ id: workspace.id })
        .from(workspace)
        .where(
          and(
            eq(workspace.id, pending.workspaceId),
            eq(workspace.organizationId, organizationId),
            isNull(workspace.archivedAt)
          )
        )
        .limit(1)
      const membership = origin
        ? await loadAccessRequestMembership(
            executor,
            subjectUserId,
            { kind: 'workspace', workspaceId: pending.workspaceId },
            organizationId
          )
        : null
      pendingMembershipMatches = membership?.membershipId === pending.membershipId
    }
    if (
      pending &&
      pendingMembershipMatches &&
      pending.groupId === (policy.group?.permissionGroupId ?? null) &&
      policy.state === 'requestable'
    )
      return { request: await presentAccessRequest(executor, pending), changed: false }
    let closedRequest: AccessRequestRecord | undefined
    if (pending) {
      const closed = await decideAccessRequest(executor, pending.id, {
        status: 'closed',
        decisionReason:
          policy.state === 'allowed'
            ? 'Access is already available.'
            : 'Membership or the governing policy changed after this request was created.',
      })
      if (policy.state === 'allowed')
        return { request: await presentAccessRequest(executor, closed), changed: true }
      closedRequest = await presentAccessRequest(executor, closed)
    }
    // Policy reasons speak to the member; someone filing for them gets a neutral refusal.
    const forMember = actingUserId(actor) !== subjectUserId
    if (policy.state !== 'requestable')
      throw new OrchestrationError(
        'conflict',
        !forMember
          ? (policy.reason ?? 'You already have access to this item')
          : policy.state === 'allowed'
            ? 'The member already has access to this item'
            : 'The member cannot request this item'
      )
    const filer = await describeFiler(executor, actor, subjectUserId)
    const budgetWorkspace = budgetWorkspaceId
      ? await loadWorkspaceScope(executor, budgetWorkspaceId, organizationId)
      : null
    const row = await insertAccessRequest(
      executor,
      {
        organizationId,
        requesterId: subjectUserId,
        workspaceId: requestWorkspaceId,
        scopeKey,
        targetKey,
        target,
        /** Workspace names have no length cap; a request's label does. */
        targetLabel: budgetWorkspace?.name
          ? `${truncateAtCodePoint(budgetWorkspace.name, 200)} credit budget`
          : describeAccessRequestTarget(target, catalog)!.label,
        membershipId: requestMembershipId,
        groupId: policy.group?.permissionGroupId ?? null,
        groupName: policy.group?.groupName ?? null,
        reason: input.reason ?? '',
        ...accessRequestFilingColumns(filer),
        requestContext: input.context ?? null,
      },
      forMember ? 'other' : 'self'
    )
    return { request: await presentAccessRequest(executor, row), changed: true, closedRequest }
  },
  projectAudit: ({ result }) =>
    result.changed
      ? [
          ...(result.closedRequest
            ? [
                {
                  action: AuditAction.PERMISSION_ACCESS_REQUEST_CLOSED,
                  resourceType: AuditResourceType.PERMISSION_ACCESS_REQUEST,
                  resourceId: result.closedRequest.id,
                  workspaceId: result.closedRequest.workspaceId,
                  metadata: { target: result.closedRequest.target },
                },
              ]
            : []),
          {
            action:
              result.request.status === 'closed'
                ? AuditAction.PERMISSION_ACCESS_REQUEST_CLOSED
                : AuditAction.PERMISSION_ACCESS_REQUEST_CREATED,
            resourceType: AuditResourceType.PERMISSION_ACCESS_REQUEST,
            resourceId: result.request.id,
            workspaceId: result.request.workspaceId,
            metadata: {
              target: result.request.target,
              requesterId: result.request.requester.id,
              filedBy: result.request.filedBy,
              requestContext: result.request.context,
            },
          },
        ]
      : [],
})

interface ListMineInput {
  paging?: AccessRequestPaging
  status?: AccessRequestStatus
  requestId?: string
  scope: AccessRequestScope
  limit: number
  offset: number
}
export const listMyAccessRequests = defineAuthorizedAccessRequestUseCase({
  operation: accessRequestOperations.listMine,
  scope: (input: ListMineInput) => input.scope,
  async execute({ input, subjectUserId, context, executor }) {
    if (!context.organizationId) return { requests: [], total: 0, hasMore: false }
    return listAccessRequestRecords(
      executor,
      and(
        eq(permissionAccessRequest.organizationId, context.organizationId),
        eq(permissionAccessRequest.requesterId, subjectUserId),
        input.requestId ? eq(permissionAccessRequest.id, input.requestId) : undefined,
        input.status ? eq(permissionAccessRequest.status, input.status) : undefined,
        or(
          eq(permissionAccessRequest.scopeKey, accessRequestScopeKey(input.scope)),
          eq(permissionAccessRequest.scopeKey, memberLimitScopeKey(context.organizationId))
        )
      )!,
      input.limit,
      input.offset,
      undefined,
      input.paging
    )
  },
})

interface CancelInput {
  scope: AccessRequestScope
  requestId: string
}
/** Refuses a caller who is no longer an admin of the workspace, read under their row locks. */
async function assertWorkspaceAdmin(
  executor: DbTransaction,
  userId: string,
  workspaceId: string,
  organizationId: string
): Promise<void> {
  const role = await resolveEffectiveWorkspacePermission(
    userId,
    workspaceId,
    organizationId,
    executor,
    { forUpdate: true }
  )
  if (role !== 'admin')
    throw new OrchestrationError(
      'forbidden',
      'Only an admin of the workspace can withdraw this invitation request'
    )
}

export const cancelAccessRequest = defineAuthorizedAccessRequestUseCase({
  operation: accessRequestOperations.cancel,
  scope: (input: CancelInput) => input.scope,
  mutation: true,
  async execute({ input, principal, actor, executor, context }): Promise<MutationResult> {
    const row = await loadStoredAccessRequest(
      executor,
      requireOrganization(context.organizationId),
      input.requestId,
      true
    )
    const callerUserId = actingUserId(actor)
    const filedForAnother =
      callerUserId !== null &&
      row.requesterId !== callerUserId &&
      row.filedByUserId === callerUserId
    if (
      (row.requesterId !== callerUserId && !filedForAnother) ||
      (row.scopeKey !== accessRequestScopeKey(input.scope) &&
        row.scopeKey !== memberLimitScopeKey(row.organizationId))
    )
      throw new OrchestrationError('not_found', 'Access request not found')
    /**
     * A filer cancels with the authority they filed with, which they may since have lost: an
     * inviter withdraws a membership request as an admin of its workspace, and anyone else with
     * the organization's.
     */
    const { workspaceId, organizationId } = row
    if (filedForAnother && row.targetKey === WORKSPACE_MEMBERSHIP_TARGET_KEY && workspaceId)
      await withRefusalAudit(
        {
          principal,
          operation: accessRequestOperations.cancel,
          target: { workspaceId, organizationId },
        },
        () => assertWorkspaceAdmin(executor, callerUserId, workspaceId, organizationId)
      )
    else if (filedForAnother)
      await withRefusalAudit(
        {
          principal,
          operation: accessRequestOperations.cancel,
          target: { workspaceId: null, organizationId },
        },
        () =>
          authorizeOrganizationAuthority(
            principal,
            fileForMemberOperation,
            { organizationId },
            { executor, forUpdate: true }
          )
      )
    if (row.status !== 'pending')
      return { request: await presentAccessRequest(executor, row), changed: false }
    const updated = await decideAccessRequest(executor, row.id, {
      status: 'cancelled',
      decider: actor,
    })
    return { request: await presentAccessRequest(executor, updated), changed: true }
  },
  projectAudit: ({ result }) =>
    result.changed
      ? [
          {
            action: AuditAction.PERMISSION_ACCESS_REQUEST_CANCELLED,
            resourceType: AuditResourceType.PERMISSION_ACCESS_REQUEST,
            resourceId: result.request.id,
            workspaceId: result.request.workspaceId,
            metadata: {
              requesterId: result.request.requester.id,
              filedBy: result.request.filedBy,
            },
          },
        ]
      : [],
})

/** A member's own requests, served to the workspace routes and to Chat acting for that member. */
export const workspaceAccessRequestUseCases = {
  discover: admitWorkspaceDelegation(discoverAccessRequests),
  create: admitWorkspaceDelegation(createAccessRequest),
  listMine: admitWorkspaceDelegation(listMyAccessRequests),
  cancel: admitWorkspaceDelegation(cancelAccessRequest),
} as const

interface OrganizationInput {
  organizationId: string
}
interface OrganizationListInput extends OrganizationInput {
  paging?: AccessRequestPaging
  limit: number
  offset: number
  status?: AccessRequestStatus
  search?: string
}
const organizationScope = (input: OrganizationInput): AccessRequestScope => ({
  kind: 'organization',
  organizationId: input.organizationId,
})

export const listOrganizationAccessRequests = defineAuthorizedAccessRequestAdministrationUseCase({
  operation: accessRequestOperations.listOrganization,
  scope: (input: OrganizationListInput) => organizationScope(input),
  execute: ({ input, executor }) =>
    listAccessRequestRecords(
      executor,
      and(
        eq(permissionAccessRequest.organizationId, input.organizationId),
        input.status ? eq(permissionAccessRequest.status, input.status) : undefined
      )!,
      input.limit,
      input.offset,
      input.search,
      input.paging
    ),
})

export const getAccessRequestSettings = defineAuthorizedAccessRequestAdministrationUseCase({
  operation: accessRequestOperations.getSettings,
  scope: organizationScope,
  execute: ({ input, executor }) => readAccessRequestSettings(input.organizationId, executor),
})

interface UpdateSettingsInput extends OrganizationInput, AccessRequestSettings {}
export const updateAccessRequestSettings = defineAuthorizedAccessRequestAdministrationUseCase({
  operation: accessRequestOperations.updateSettings,
  scope: (input: UpdateSettingsInput) => organizationScope(input),
  mutation: true,
  async execute({ input, actor, executor }): Promise<AccessRequestSettings> {
    const actorUserId = actingUserId(actor)
    await executor
      .insert(organizationAccessRequestSettings)
      .values({
        organizationId: input.organizationId,
        allowRequests: input.allowRequests,
        updatedBy: actorUserId,
      })
      .onConflictDoUpdate({
        target: organizationAccessRequestSettings.organizationId,
        set: {
          allowRequests: input.allowRequests,
          updatedBy: actorUserId,
          updatedAt: new Date(),
        },
      })
    return { allowRequests: input.allowRequests }
  },
  projectAudit: ({ input }) => [
    {
      action: AuditAction.PERMISSION_ACCESS_REQUEST_SETTINGS_CHANGED,
      resourceType: AuditResourceType.PERMISSION_ACCESS_REQUEST,
      resourceId: input.organizationId,
      metadata: { allowRequests: input.allowRequests },
    },
  ],
})
