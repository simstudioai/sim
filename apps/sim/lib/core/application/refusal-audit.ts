import { AuditAction, AuditResourceType, recordAccessDenied, servedRequest } from '@sim/audit'
import {
  type Principal,
  resolvePrincipalAuditAttribution,
  resolvePrincipalSubjectUserId,
} from '@sim/auth/principal'
import { db } from '@sim/db'
import { organization } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import { getMemberOrganizationId } from '@/lib/auth/security-policy'
import { type ForbiddenDetailCode, ForbiddenOperationError } from '@/lib/core/application/forbidden'
import type { ApplicationOperation } from '@/lib/core/application/operation'
import { OrganizationApiKeyNotPermittedError } from '@/lib/core/application/organization-api-key-authorization'
import { OrganizationMembershipNotFoundError } from '@/lib/core/application/organization-authorization'
import {
  DelegatedWorkspaceAuthorizationError,
  NoWorkspaceAccessError,
  WorkspaceApiKeyScopeAuthorizationError,
} from '@/lib/core/application/workspace-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const logger = createLogger('RefusalAudit')

/** Refusals that state a plan, a setting, or a resource's condition: anyone would get them. */
const NOT_ABOUT_THE_CALLER: ReadonlySet<ForbiddenDetailCode> = new Set<ForbiddenDetailCode>([
  'WORKSPACE_RETIRED',
  'ENTERPRISE_PLAN_REQUIRED',
  'ORGANIZATION_PLAN_REQUIRED',
  'WORKSPACE_PLAN_CAPABILITY_REQUIRED',
  'WORKSPACE_RESOURCE_LIMIT_REACHED',
  'SSO_DISABLED',
  'SSO_DOMAIN_NOT_VERIFIED',
  'SSO_PROVIDER_LIMIT_REACHED',
  'AUDIT_LOGS_DISABLED',
  'ACCESS_REQUESTS_DISABLED',
  'ACCESS_REQUEST_ORGANIZATION_REQUIRED',
  'CONNECTOR_MANAGED_RESOURCE_READ_ONLY',
  'SCIM_MANAGED_MEMBERSHIP',
  'TRANSCRIPT_UNAVAILABLE',
])

/** The tenant a refused caller reached for; a null workspace means the organization itself. */
export interface RefusalTarget {
  workspaceId: string | null
  organizationId: string | null
}

export interface OperationRefusal {
  error: unknown
  principal: Principal
  operation: ApplicationOperation
  /**
   * Absent when the credential was refused before any resource was looked up. The refusal is then
   * recorded for the organization or workspace the credential belongs to.
   */
  target?: RefusalTarget
}

/** Errors already recorded, so one crossing several nested use cases is recorded once. */
const recorded = new WeakSet<Error>()

/**
 * Records that authorization refused `principal`. Anything else (a missing resource, invalid
 * input, a plan limit) records nothing. Never throws, and settles after the caller is answered.
 */
export function recordOperationRefusal(refusal: OperationRefusal): void {
  const { error } = refusal
  if (!isRefusal(error) || recorded.has(error)) return
  if (isHiddenFeatureRead(refusal) || isUnsupportedForRun(refusal)) return
  recorded.add(error)
  void writeRefusal(refusal, error).catch((failure) => {
    logger.error('Failed to record a refused operation', {
      error: failure,
      operation: refusal.operation.id,
    })
  })
}

/**
 * Whether the app read something a permission group hides from the person using it. Pages ask for
 * tables, skills, and connections as they load, so opening one is not an attempt to reach them. A
 * write, and any read by a key or a connected app, is.
 */
function isHiddenFeatureRead({ error, principal, operation }: OperationRefusal): boolean {
  return (
    principal.kind === 'session' &&
    error instanceof ForbiddenOperationError &&
    error.detailCode === 'PERMISSION_GROUP_CAPABILITY_BLOCKED' &&
    !('mutates' in operation && operation.mutates) &&
    (operation.oauthScope === 'api:read' ||
      ('minimumRole' in operation && operation.minimumRole === 'read'))
  )
}

/**
 * Whether Sim, running a schedule, webhook, or chat nobody signed in for, asked something no such
 * run may ask. A block's file handling checks this way before it goes on without the file, so it
 * states what Sim supports and not that anyone tried to get in.
 */
function isUnsupportedForRun({ error, principal }: OperationRefusal): boolean {
  return (
    principal.kind === 'system' &&
    error instanceof ForbiddenOperationError &&
    error.detailCode === 'PRINCIPAL_KIND_NOT_PERMITTED'
  )
}

/** Refused for having no reach into the target at all, which most surfaces answer as a 404. */
function hasNoReach(error: OrchestrationError): boolean {
  return (
    error instanceof NoWorkspaceAccessError ||
    error instanceof WorkspaceApiKeyScopeAuthorizationError ||
    error instanceof DelegatedWorkspaceAuthorizationError ||
    error instanceof OrganizationMembershipNotFoundError ||
    error instanceof OrganizationApiKeyNotPermittedError
  )
}

function isRefusal(error: unknown): error is OrchestrationError {
  if (error instanceof ForbiddenOperationError) return !NOT_ABOUT_THE_CALLER.has(error.detailCode)
  return error instanceof OrchestrationError && (error.code === 'forbidden' || hasNoReach(error))
}

async function writeRefusal(
  { principal, operation, target }: OperationRefusal,
  error: OrchestrationError
): Promise<void> {
  const tenant = target ?? (await homeTenant(principal))
  if (!tenant) return
  /** A workspace outside any organization has no audit log to show the entry in. */
  if (target && target.organizationId === null) return

  /** Only members reach an organization itself; a workspace may admit people from outside it. */
  const isOutsider =
    target !== undefined &&
    (target.workspaceId === null || hasNoReach(error)) &&
    !(await belongsTo(principal, target))
  /** An outsider's organization id is only what they typed, so it may name no organization. */
  if (isOutsider && target?.workspaceId === null && !(await organizationExists(target))) return

  const reason =
    error instanceof ForbiddenOperationError
      ? error.detailCode
      : hasNoReach(error)
        ? 'NO_ACCESS'
        : 'FORBIDDEN'
  const caller = isOutsider
    ? { actorId: null, actor: { kind: principal.kind } }
    : namedCaller(principal)
  const { workspaceId, organizationId } = tenant
  recordAccessDenied({
    key: JSON.stringify([operation.id, reason, caller.actor]),
    params: {
      workspaceId,
      actorId: caller.actorId,
      ...('actorName' in caller ? { actorName: caller.actorName } : {}),
      action: AuditAction.ACCESS_DENIED,
      resourceType: workspaceId ? AuditResourceType.WORKSPACE : AuditResourceType.ORGANIZATION,
      resourceId: workspaceId ?? organizationId ?? undefined,
      description: isOutsider
        ? `Refused ${operation.id} to a caller from outside the organization`
        : `Refused ${operation.id}`,
      metadata: {
        ...(workspaceId ? {} : { organizationId }),
        operation: operation.id,
        reason,
        actor: caller.actor,
      },
      ...(isOutsider ? { request: servedRequest() } : {}),
    },
  })
}

/** The usual audit attribution, without the id minted for each delegated call. */
function namedCaller(principal: Principal): {
  actorId: string | null
  actorName?: string
  actor: object
} {
  const attribution = resolvePrincipalAuditAttribution(principal)
  const { actor } = attribution
  if (!('delegationId' in actor)) return attribution
  const { delegationId, ...sharedActor } = actor
  return { ...attribution, actor: sharedActor }
}

/** The workspace or organization that issued the credential, or that its user is a member of. */
async function homeTenant(principal: Principal): Promise<RefusalTarget | null> {
  if ('workspaceId' in principal && principal.workspaceId) {
    return { workspaceId: principal.workspaceId, organizationId: null }
  }
  const organizationId =
    'organizationId' in principal && principal.organizationId
      ? principal.organizationId
      : await getMemberOrganizationId(resolvePrincipalSubjectUserId(principal))
  return organizationId ? { workspaceId: null, organizationId } : null
}

/** Whether the target's own organization may be told who the caller is. */
async function belongsTo(principal: Principal, target: RefusalTarget): Promise<boolean> {
  const userId = resolvePrincipalSubjectUserId(principal)
  if (userId) return (await getMemberOrganizationId(userId)) === target.organizationId
  const home = await homeTenant(principal)
  if (!home) return false
  return home.workspaceId
    ? home.workspaceId === target.workspaceId
    : home.organizationId === target.organizationId
}

async function organizationExists({ organizationId }: RefusalTarget): Promise<boolean> {
  if (!organizationId) return false
  const [row] = await db
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1)
  return row !== undefined
}
