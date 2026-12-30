import { permissionSatisfies, type PermissionType } from '@sim/platform-authz/predicates'
import {
  type AccessRequestCatalog,
  type AccessRequestScope,
  describeAccessGrantTarget,
  type StoredAccessRequestTarget,
} from '@/lib/access-requests/targets'

/**
 * Who a request asks for: the requester in the place they asked from, the requester in every
 * workspace, or the workspace they asked from, its automated runs included.
 */
export const ACCESS_REQUESTED_FOR = ['requester', 'requester_everywhere', 'workspace'] as const
export type AccessRequestedFor = (typeof ACCESS_REQUESTED_FOR)[number]

/** Who an approval gave access to; `group` is everyone the governing permission group covers. */
export const ACCESS_GRANTED_FOR = [...ACCESS_REQUESTED_FOR, 'group'] as const
export type AccessGrantedFor = (typeof ACCESS_GRANTED_FOR)[number]

/**
 * Whether approval gave access to someone other than the request asked for, wider or narrower, so
 * the requester is told.
 */
export function isApprovedWithChange(request: {
  requestedFor: AccessRequestedFor
  grantedFor: AccessGrantedFor | null
}): boolean {
  return request.grantedFor !== null && request.grantedFor !== request.requestedFor
}

/** Items a workflow block or agent uses, so both a person and an automated run can need them. */
const WORKFLOW_KINDS: ReadonlySet<string> = new Set(['integration', 'provider', 'model', 'tool'])
const WORKFLOW_FEATURES: ReadonlySet<string> = new Set([
  'disableMcpTools',
  'disableCustomTools',
  'disableSkills',
])

/**
 * Who can use an item once it is given:
 *
 * - `workspace_only`: only runs with no person behind them, so only a workspace can hold it.
 * - `workflow`: workflows and Chat, so a person and a workspace can each need it.
 * - `people`: something a person does in a workspace.
 * - `person_only`: something a person does outside any workspace.
 */
type AccessItemUse = 'workspace_only' | 'workflow' | 'people' | 'person_only'

function accessItemUse(
  target: StoredAccessRequestTarget,
  catalog: AccessRequestCatalog
): AccessItemUse {
  if (
    target.kind === 'usage_limit' ||
    target.kind === 'workspace_usage_limit' ||
    target.kind === 'workspace_membership'
  )
    return 'people'
  const description = describeAccessGrantTarget(target, catalog)
  if (description?.automatedRunsOnly) return 'workspace_only'
  if (description?.scope === 'organization') return 'person_only'
  if (target.kind === 'feature')
    return WORKFLOW_FEATURES.has(target.configKey) ? 'workflow' : 'people'
  return WORKFLOW_KINDS.has(target.kind) ? 'workflow' : 'people'
}

/** Whether only a workspace can use the item, so no request for it can be for a person. */
export function isWorkspaceOnlyTarget(
  target: StoredAccessRequestTarget,
  catalog: AccessRequestCatalog
): boolean {
  return accessItemUse(target, catalog) === 'workspace_only'
}

/** Who may be asked for in a place, whatever the requester's own role there. */
export function requestedForChoices(
  target: StoredAccessRequestTarget,
  catalog: AccessRequestCatalog,
  scope: AccessRequestScope['kind']
): readonly AccessRequestedFor[] {
  const use = accessItemUse(target, catalog)
  if (use === 'workspace_only') return ['workspace']
  if (use === 'workflow' && scope === 'workspace') return ['workspace', 'requester_everywhere']
  return ['requester']
}

/**
 * Whom a request is for when its caller does not say. A request stored before requests could be
 * for a workspace says `requester`, and reads as being for the workspace when only one can use it.
 */
export function effectiveRequestedFor(
  requestedFor: AccessRequestedFor | undefined,
  target: StoredAccessRequestTarget,
  catalog: AccessRequestCatalog
): AccessRequestedFor {
  if (isWorkspaceOnlyTarget(target, catalog)) return 'workspace'
  return requestedFor ?? 'requester'
}

/** Why this person cannot ask for `requestedFor` here, or null when they can. */
export function requestedForRefusal(
  requestedFor: AccessRequestedFor,
  requester: {
    role: PermissionType
    organizationMemberId: string | null
    workspaceId: string | null
  }
): string | null {
  if (requestedFor === 'workspace') {
    if (!requester.workspaceId) return 'Request this from the workspace that needs it.'
    if (!permissionSatisfies(requester.role, 'write'))
      return 'Ask someone who can edit this workspace to request this.'
  }
  if (requestedFor === 'requester_everywhere' && !requester.organizationMemberId)
    return 'Only organization members can request access for themselves in every workspace.'
  return null
}

/** The scope key of the open entry everyone asking for one workspace shares. */
export function workspaceEntryScopeKey(workspaceId: string): string {
  return `workspace:${workspaceId}:shared`
}

/** The scope key of a person's request for every workspace, wherever they file it from. */
export function everywhereScopeKey(organizationId: string): string {
  return `organization:${organizationId}:everywhere`
}
