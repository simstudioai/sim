import { AuditAction, AuditResourceType } from '@sim/audit'
import {
  organizationAccessRequestSettings,
  permissionAccessRequest,
  user,
  workspace,
} from '@sim/db/schema'
import { resolveEffectiveWorkspacePermission } from '@sim/platform-authz/workspace'
import { compareStrings, truncateAtCodePoint } from '@sim/utils/string'
import { and, asc, count, eq, inArray, isNull, ne, or, type SQL } from 'drizzle-orm'
import {
  type AccessRequestContext,
  isFiledMembership,
  loadAccessRequestMembership,
  organizationMembershipId,
} from '@/lib/access-requests/application/authorization'
import {
  admitWorkspaceDelegation,
  defineAuthorizedAccessRequestAdministrationUseCase,
  defineAuthorizedAccessRequestUseCase,
} from '@/lib/access-requests/application/authorized-use-case'
import {
  accessRequestOperations,
  fileForMemberOperation,
} from '@/lib/access-requests/application/operations'
import { prepareAccessRequestPolicy } from '@/lib/access-requests/application/prepare'
import { type AccessRequestActor, actingUserId } from '@/lib/access-requests/application/principal'
import { listAccessRequestTargets, loadAccessRequestCatalog } from '@/lib/access-requests/catalog'
import {
  ACCESS_REQUEST_MAX_JOINED,
  ACCESS_REQUEST_MAX_PENDING,
} from '@/lib/access-requests/constants'
import {
  accessRequestFilingColumns,
  accessRequestScopeKey,
  adoptWorkspaceOnlyRequests,
  beginAccessRequestFiling,
  decideAccessRequest,
  findLivePendingWorkspaceBudgetRequest,
  findPendingAccessRequest,
  insertAccessRequest,
  isStillWorkspaceAdminWhoFiled,
} from '@/lib/access-requests/filing'
import { evaluateAccessRequestTarget, loadAccessRequestPolicy } from '@/lib/access-requests/policy'
import {
  listAccessRequestRecords,
  loadStoredAccessRequest,
  pendingEntryCondition,
  presentAccessRequest,
  type StoredAccessRequest,
} from '@/lib/access-requests/repository'
import {
  type AccessRequestedFor,
  effectiveRequestedFor,
  everywhereScopeKey,
  isWorkspaceOnlyTarget,
  requestedForChoices,
  workspaceEntryScopeKey,
} from '@/lib/access-requests/requested-for'
import { isAccessRequestEnabled, readAccessRequestSettings } from '@/lib/access-requests/settings'
import {
  type AccessRequestScope,
  describeAccessRequestTarget,
  getAccessRequestTargetKey,
  validateAccessRequestTarget,
  WORKSPACE_BUDGET_TARGET_KEY,
  WORKSPACE_MEMBERSHIP_TARGET_KEY,
} from '@/lib/access-requests/targets'
import type {
  AccessRequestChoice,
  AccessRequestDiscovery,
  AccessRequestPaging,
  AccessRequestParty,
  AccessRequestRecord,
  AccessRequestSettings,
  AccessRequestStatus,
  CreateAccessRequestInput,
  DiscoverAccessRequestsInput,
} from '@/lib/access-requests/types'
import { loadWorkspaceScope } from '@/lib/access-requests/workspace-scope'
import { withRefusalAudit } from '@/lib/core/application/attempt-authorization'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { authorizeOrganizationAuthority } from '@/lib/core/application/organization-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'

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

/** The scope keys of the requests a person can hold in a scope, whomever they ask for. */
function ownScopeKeys(scope: AccessRequestScope, organizationId: string): string[] {
  return [
    accessRequestScopeKey(scope),
    memberLimitScopeKey(organizationId),
    everywhereScopeKey(organizationId),
    ...(scope.kind === 'workspace' ? [workspaceEntryScopeKey(scope.workspaceId)] : []),
  ]
}

function ownRequestsIn(scope: AccessRequestScope, organizationId: string): SQL {
  return inArray(permissionAccessRequest.scopeKey, ownScopeKeys(scope, organizationId))
}

/** Whether the workspace a request was filed from is still the organization's and not archived. */
async function isOriginActive(
  executor: DbOrTx,
  organizationId: string,
  workspaceId: string
): Promise<boolean> {
  const [origin] = await executor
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
  return Boolean(origin)
}

/**
 * Whether a person's open request for every workspace can still be decided: the workspace they
 * filed it from is active, they are still in it and in the organization, and the same group
 * governs them there.
 */
async function isEverywhereRequestCurrent(
  executor: DbOrTx,
  organizationId: string,
  pending: Pick<
    StoredAccessRequest,
    'requesterId' | 'workspaceId' | 'membershipId' | 'requestedFor' | 'groupId'
  >
): Promise<boolean> {
  if (!pending.workspaceId) return false
  if (!(await isOriginActive(executor, organizationId, pending.workspaceId))) return false
  const membership = await loadAccessRequestMembership(
    executor,
    pending.requesterId,
    { kind: 'workspace', workspaceId: pending.workspaceId },
    organizationId
  )
  if (!membership || !isFiledMembership(pending, membership)) return false
  const { group } = await loadAccessRequestPolicy(
    executor,
    { organizationId, workspaceId: pending.workspaceId, ...membership },
    pending.requesterId
  )
  return pending.groupId === (group?.permissionGroupId ?? null)
}

/**
 * The oldest open request someone else has for the workspace, for each of `targetKeys`. A request
 * for one of `workspaceOnlyKeys` is for the workspace however it was stored.
 */
async function loadOpenWorkspaceEntries(
  executor: DbOrTx,
  organizationId: string,
  workspaceId: string,
  subjectUserId: string,
  targetKeys: readonly string[],
  workspaceOnlyKeys: readonly string[]
) {
  return executor
    .selectDistinctOn([permissionAccessRequest.targetKey], {
      targetKey: permissionAccessRequest.targetKey,
      createdAt: permissionAccessRequest.createdAt,
      name: user.name,
      email: user.email,
    })
    .from(permissionAccessRequest)
    .innerJoin(user, eq(user.id, permissionAccessRequest.requesterId))
    .where(
      and(
        eq(permissionAccessRequest.organizationId, organizationId),
        eq(permissionAccessRequest.workspaceId, workspaceId),
        ne(permissionAccessRequest.requesterId, subjectUserId),
        inArray(permissionAccessRequest.scopeKey, [
          workspaceEntryScopeKey(workspaceId),
          accessRequestScopeKey({ kind: 'workspace', workspaceId }),
        ]),
        eq(permissionAccessRequest.status, 'pending'),
        inArray(permissionAccessRequest.targetKey, [...targetKeys]),
        or(
          eq(permissionAccessRequest.requestedFor, 'workspace'),
          inArray(permissionAccessRequest.targetKey, [...workspaceOnlyKeys])
        )
      )
    )
    .orderBy(
      asc(permissionAccessRequest.targetKey),
      asc(permissionAccessRequest.createdAt),
      asc(permissionAccessRequest.id)
    )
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
        ? {
            entitled: false,
            group: null,
            exempt: false,
            configs: null,
            everywhereKeys: [],
            limit: null,
          }
        : loadAccessRequestPolicy(executor, context, subjectUserId),
      executor
        .select({
          id: permissionAccessRequest.id,
          targetKey: permissionAccessRequest.targetKey,
          membershipId: permissionAccessRequest.membershipId,
          groupId: permissionAccessRequest.groupId,
          workspaceId: permissionAccessRequest.workspaceId,
          requesterId: permissionAccessRequest.requesterId,
          requestedFor: permissionAccessRequest.requestedFor,
        })
        .from(permissionAccessRequest)
        .where(
          and(
            eq(permissionAccessRequest.organizationId, organizationId),
            eq(permissionAccessRequest.requesterId, subjectUserId),
            ownRequestsIn(input, organizationId),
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
    const pendingFor = (targetKey: string, requestedFor: AccessRequestedFor) =>
      `${requestedFor}:${targetKey}`
    /** By item and whom it asks for, leaving out any its next filing would replace. */
    const pendingByChoice = new Map<string, string>()
    const everywhereCurrent = new Map<string, boolean>()
    for (const row of pending) {
      const origin = JSON.stringify([row.workspaceId, row.membershipId, row.groupId])
      const current =
        row.targetKey === 'usage_limit:member'
          ? memberLimitMembershipMatches
          : row.requestedFor === 'requester_everywhere'
            ? (everywhereCurrent.get(origin) ??
              (await isEverywhereRequestCurrent(executor, organizationId, row)))
            : row.targetKey !== WORKSPACE_BUDGET_TARGET_KEY &&
              row.membershipId === context.membershipId &&
              row.groupId === (policy.group?.permissionGroupId ?? null)
      if (row.requestedFor === 'requester_everywhere') everywhereCurrent.set(origin, current)
      if (current) pendingByChoice.set(pendingFor(row.targetKey, row.requestedFor), row.id)
    }
    /** A workspace shares one budget request among its admins, whoever filed it. */
    const pendingBudget =
      context.workspaceId && targets.some((target) => target.kind === 'workspace_usage_limit')
        ? await findLivePendingWorkspaceBudgetRequest(executor, organizationId, context.workspaceId)
        : undefined
    const entries: AccessRequestDiscovery['entries'] = []
    for (const target of targets) {
      const targetKey = getAccessRequestTargetKey(target)
      const workspaceOnly = isWorkspaceOnlyTarget(target, catalog)
      const evaluate = (requestedFor: AccessRequestedFor) =>
        evaluateAccessRequestTarget(
          executor,
          context,
          subjectUserId,
          input,
          target,
          catalog,
          requestedFor,
          policy,
          false
        )
      const pendingChoice = (requestedFor: AccessRequestedFor) =>
        pendingByChoice.get(pendingFor(targetKey, requestedFor)) ??
        (workspaceOnly ? pendingByChoice.get(pendingFor(targetKey, 'requester')) : undefined) ??
        null
      const defaultFor = effectiveRequestedFor(undefined, target, catalog)
      const result = await evaluate(defaultFor)
      const choices: AccessRequestChoice[] = []
      if (target.kind !== 'usage_limit' && target.kind !== 'workspace_usage_limit')
        for (const requestedFor of requestedForChoices(target, catalog, input.kind)) {
          const { state, reason } =
            requestedFor === defaultFor ? result : await evaluate(requestedFor)
          choices.push({
            requestedFor,
            state,
            reason:
              requestedFor === 'workspace' &&
              state === 'requestable' &&
              !workspaceOnly &&
              result.state === 'allowed'
                ? 'You can use this, but automated runs here can’t.'
                : reason,
            pendingRequestId: pendingChoice(requestedFor),
            openEntry: null,
          })
        }
      if (
        input.state &&
        result.state !== input.state &&
        !(input.matchChoices && choices.some((choice) => choice.state === input.state))
      )
        continue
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
              pendingRequestId:
                pendingChoice('requester') ??
                pendingChoice('workspace') ??
                pendingChoice('requester_everywhere'),
              pendingRequestByAnother: false,
            }),
        choices,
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
    /** Who asked, and when, is only for someone who could join them. */
    const joinable = new Map(
      (enabled ? page : []).flatMap(({ target, choices }) => {
        const choice = choices.find(
          ({ requestedFor, state }) => requestedFor === 'workspace' && state === 'requestable'
        )
        return choice ? [[getAccessRequestTargetKey(target), { target, choice }] as const] : []
      })
    )
    if (context.workspaceId && joinable.size > 0)
      for (const row of await loadOpenWorkspaceEntries(
        executor,
        organizationId,
        context.workspaceId,
        subjectUserId,
        [...joinable.keys()],
        [...joinable].flatMap(([key, { target }]) =>
          isWorkspaceOnlyTarget(target, catalog) ? [key] : []
        )
      )) {
        const entry = joinable.get(row.targetKey)
        if (entry)
          entry.choice.openEntry = {
            requestedBy: row.name || row.email,
            createdAt: row.createdAt.toISOString(),
          }
      }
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
    const requestedFor = effectiveRequestedFor(input.requestedFor, target, catalog)
    if (
      (input.requestedFor && input.requestedFor !== requestedFor) ||
      (requestedFor !== 'requester' &&
        !requestedForChoices(target, catalog, 'workspace').includes(requestedFor))
    )
      throw new OrchestrationError(
        'validation',
        requestedFor === 'workspace' && input.requestedFor !== 'workspace'
          ? 'Only automated runs use this item, so it can only be requested for the workspace'
          : 'This item can only be requested for the person who needs it'
      )
    const memberLimitMembership =
      target.kind === 'usage_limit'
        ? await loadAccessRequestMembership(
            executor,
            subjectUserId,
            { kind: 'organization', organizationId },
            organizationId
          )
        : null
    const requestMembershipId =
      memberLimitMembership?.membershipId ??
      (requestedFor === 'requester_everywhere' && context.organizationMemberId
        ? organizationMembershipId(context.organizationMemberId)
        : context.membershipId)
    const requestWorkspaceId = memberLimitMembership ? null : context.workspaceId
    const scopeKey =
      target.kind === 'usage_limit'
        ? memberLimitScopeKey(organizationId)
        : requestedFor === 'requester_everywhere'
          ? everywhereScopeKey(organizationId)
          : requestedFor === 'workspace' && context.workspaceId
            ? workspaceEntryScopeKey(context.workspaceId)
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
      requestedFor,
      currentPolicy
    )
    const workspaceEntry =
      requestedFor === 'workspace' && context.workspaceId
        ? { organizationId, workspaceId: context.workspaceId, targetKey }
        : null
    if (workspaceEntry && isWorkspaceOnlyTarget(target, catalog))
      await adoptWorkspaceOnlyRequests(executor, workspaceEntry)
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
      const membership = (await isOriginActive(executor, organizationId, pending.workspaceId))
        ? await loadAccessRequestMembership(
            executor,
            subjectUserId,
            { kind: 'workspace', workspaceId: pending.workspaceId },
            organizationId
          )
        : null
      pendingMembershipMatches = membership?.membershipId === pending.membershipId
    }
    if (pending && requestedFor === 'requester_everywhere')
      pendingMembershipMatches = await isEverywhereRequestCurrent(executor, organizationId, pending)
    /** One filed from another workspace is reviewed there, so nothing here can answer it. */
    const filedElsewhere =
      requestedFor === 'requester_everywhere' && pending?.workspaceId !== context.workspaceId
    if (
      pending &&
      pendingMembershipMatches &&
      (filedElsewhere ||
        (pending.groupId === (policy.group?.permissionGroupId ?? null) &&
          policy.state === 'requestable'))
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
    const [asking] = workspaceEntry
      ? await executor
          .select({ total: count() })
          .from(permissionAccessRequest)
          .where(pendingEntryCondition(workspaceEntry, false))
      : []
    const alreadyAsking = asking?.total ?? 0
    if (alreadyAsking >= ACCESS_REQUEST_MAX_JOINED)
      throw new OrchestrationError(
        'conflict',
        `${ACCESS_REQUEST_MAX_JOINED} people are already asking for this in the workspace`
      )
    const row = await insertAccessRequest(
      executor,
      {
        organizationId,
        requesterId: subjectUserId,
        workspaceId: requestWorkspaceId,
        requestedFor,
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
      forMember ? 'other' : 'self',
      alreadyAsking > 0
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
              requestedFor: result.request.requestedFor,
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
        ownRequestsIn(input.scope, context.organizationId)
      )!,
      { limit: input.limit, offset: input.offset, paging: input.paging }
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
      !ownScopeKeys(input.scope, row.organizationId).includes(row.scopeKey)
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
      {
        limit: input.limit,
        offset: input.offset,
        search: input.search,
        paging: input.paging,
        entries: true,
      }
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
