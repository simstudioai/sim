import { AuditAction, AuditResourceType } from '@sim/audit'
import {
  organizationAccessRequestSettings,
  permissionAccessRequest,
  user,
  workspace,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { compareStrings } from '@sim/utils/string'
import { and, count, eq, gte, isNull, or } from 'drizzle-orm'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { authorizeOrganizationAuthority } from '@/lib/core/application/organization-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import type { DbOrTx } from '@/lib/db/types'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'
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
import {
  ACCESS_REQUEST_MAX_DAILY_SUBMISSIONS,
  ACCESS_REQUEST_MAX_PENDING,
  ACCESS_REQUEST_SUBMISSION_WINDOW_MS,
} from '@/ee/access-requests/lib/constants'
import {
  PERMISSION_ACCESS_REQUEST_CREATED_EVENT,
  PERMISSION_ACCESS_REQUEST_DECIDED_EVENT,
} from '@/ee/access-requests/lib/notification-events'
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
import type { AccessRequestScope } from '@/ee/access-requests/lib/targets'
import {
  describeAccessRequestTarget,
  getAccessRequestTargetKey,
  validateAccessRequestTarget,
} from '@/ee/access-requests/lib/targets'
import type {
  AccessRequestDiscovery,
  AccessRequestFiler,
  AccessRequestPaging,
  AccessRequestRecord,
  AccessRequestSettings,
  AccessRequestStatus,
  CreateAccessRequestInput,
  DiscoverAccessRequestsInput,
} from '@/ee/access-requests/lib/types'

function requireOrganization(organizationId: string | null): string {
  if (!organizationId)
    throw new ForbiddenOperationError(
      'ACCESS_REQUEST_ORGANIZATION_REQUIRED',
      'Access requests require an organization-owned workspace'
    )
  return organizationId
}

function accessRequestScopeKey(scope: AccessRequestScope): string {
  return scope.kind === 'workspace'
    ? `workspace:${scope.workspaceId}`
    : `organization:${scope.organizationId}`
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
    const enabled = await isAccessRequestEnabled(organizationId, executor)
    const catalog = await loadAccessRequestCatalog(
      {
        userId: subjectUserId,
        organizationId,
        workspaceId: context.workspaceId,
      },
      input.targetKind
    )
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
    const policy = await loadAccessRequestPolicy(executor, context, subjectUserId)
    const pending = await executor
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
      .limit(ACCESS_REQUEST_MAX_PENDING)
    const pendingMemberLimit = pending.find((row) => row.targetKey === 'usage_limit:member')
    const memberLimitMembershipMatches = pendingMemberLimit
      ? await hasCurrentMemberLimitMembership(executor, context, subjectUserId, pendingMemberLimit)
      : false
    const pendingByTarget = new Map(
      pending
        .filter((row) =>
          row.targetKey === 'usage_limit:member'
            ? memberLimitMembershipMatches
            : row.membershipId === context.membershipId &&
              row.groupId === (policy.group?.permissionGroupId ?? null)
        )
        .map((row) => [row.targetKey, row.id])
    )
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
        pendingRequestId: pendingByTarget.get(getAccessRequestTargetKey(target)) ?? null,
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

function filingColumns(filer: AccessRequestFiler | null) {
  return {
    filedByKind: filer?.kind ?? null,
    filedByUserId: filer?.kind === 'user' ? filer.id : null,
    filedByApiKeyId: filer?.kind === 'organization_api_key' ? filer.id : null,
    filedByName: filer?.name ?? null,
  }
}

/** Who filed a request for someone else, named as at filing; null when the requester filed it. */
async function describeFiler(
  executor: DbOrTx,
  actor: AccessRequestActor,
  subjectUserId: string
): Promise<AccessRequestFiler | null> {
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
    if (!(await isAccessRequestEnabled(organizationId, executor)))
      throw new ForbiddenOperationError(
        'ACCESS_REQUESTS_DISABLED',
        'Access requests are turned off for this organization'
      )
    await acquirePermissionGroupOrgLock(executor, organizationId, {
      lockTimeoutAlreadyBounded: true,
    })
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
    const currentPolicy = await loadAccessRequestPolicy(
      executor,
      context,
      subjectUserId,
      prepared.entitled
    )
    const policy = await evaluateAccessRequestTarget(
      executor,
      context,
      subjectUserId,
      input.scope,
      target,
      catalog,
      currentPolicy
    )
    const [pending] = await executor
      .select()
      .from(permissionAccessRequest)
      .where(
        and(
          eq(permissionAccessRequest.organizationId, organizationId),
          eq(permissionAccessRequest.requesterId, subjectUserId),
          eq(permissionAccessRequest.scopeKey, scopeKey),
          eq(permissionAccessRequest.targetKey, targetKey),
          eq(permissionAccessRequest.status, 'pending')
        )
      )
      .limit(1)
    let pendingMembershipMatches = pending?.membershipId === requestMembershipId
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
      const [closed] = await executor
        .update(permissionAccessRequest)
        .set({
          status: 'closed',
          decisionReason:
            policy.state === 'allowed'
              ? 'Access is already available.'
              : 'Membership or the governing policy changed after this request was created.',
          decidedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(permissionAccessRequest.id, pending.id))
        .returning()
      await enqueueOutboxEvent(executor, PERMISSION_ACCESS_REQUEST_DECIDED_EVENT, {
        requestId: pending.id,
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
    const [outstanding] = await executor
      .select({ total: count() })
      .from(permissionAccessRequest)
      .where(
        and(
          eq(permissionAccessRequest.organizationId, organizationId),
          eq(permissionAccessRequest.requesterId, subjectUserId),
          eq(permissionAccessRequest.status, 'pending')
        )
      )
    if ((outstanding?.total ?? 0) >= ACCESS_REQUEST_MAX_PENDING)
      throw new OrchestrationError(
        'conflict',
        `${forMember ? 'The member has' : 'You have'} ${ACCESS_REQUEST_MAX_PENDING} pending requests. Cancel an existing request before sending another.`
      )
    const [daily] = await executor
      .select({ total: count() })
      .from(permissionAccessRequest)
      .where(
        and(
          eq(permissionAccessRequest.organizationId, organizationId),
          eq(permissionAccessRequest.requesterId, subjectUserId),
          gte(
            permissionAccessRequest.createdAt,
            new Date(Date.now() - ACCESS_REQUEST_SUBMISSION_WINDOW_MS)
          )
        )
      )
    if ((daily?.total ?? 0) >= ACCESS_REQUEST_MAX_DAILY_SUBMISSIONS)
      throw new OrchestrationError(
        'conflict',
        `${forMember ? 'The member has' : 'You have'} sent ${ACCESS_REQUEST_MAX_DAILY_SUBMISSIONS} requests in the last 24 hours. Try again later.`
      )
    const [row] = await executor
      .insert(permissionAccessRequest)
      .values({
        id: generateId(),
        organizationId,
        requesterId: subjectUserId,
        workspaceId: requestWorkspaceId,
        scopeKey,
        targetKey,
        target,
        targetLabel: describeAccessRequestTarget(target, catalog)!.label,
        membershipId: requestMembershipId,
        groupId: policy.group?.permissionGroupId ?? null,
        groupName: policy.group?.groupName ?? null,
        reason: input.reason ?? '',
        ...filingColumns(await describeFiler(executor, actor, subjectUserId)),
        requestContext: input.context ?? null,
      })
      .returning()
    await enqueueOutboxEvent(executor, PERMISSION_ACCESS_REQUEST_CREATED_EVENT, {
      requestId: row.id,
    })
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
    // A filer cancels with the organization's authority, which they may since have lost.
    if (filedForAnother)
      await authorizeOrganizationAuthority(
        principal,
        fileForMemberOperation,
        { organizationId: row.organizationId },
        { executor, forUpdate: true }
      )
    if (row.status !== 'pending')
      return { request: await presentAccessRequest(executor, row), changed: false }
    const [updated] = await executor
      .update(permissionAccessRequest)
      .set({
        status: 'cancelled',
        decidedBy: callerUserId,
        decidedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(permissionAccessRequest.id, row.id))
      .returning()
    await enqueueOutboxEvent(executor, PERMISSION_ACCESS_REQUEST_DECIDED_EVENT, {
      requestId: row.id,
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
