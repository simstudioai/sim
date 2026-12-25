import {
  type DelegatedPrincipal,
  type OAuthAccessTokenPrincipal,
  type PersonalApiKeyPrincipal,
  type Principal,
  resolvePrincipalExecutionActorUserId,
  resolvePrincipalSubject,
} from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  permissionSatisfies,
  type PermissionType,
  resolveEffectiveWorkspaceAccess,
} from '@sim/platform-authz/workspace'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { requireOAuthOperationScope } from '@/lib/core/application/oauth-authorization'
import {
  refuseOrganizationApiKey,
  requireOrganizationApiKeyScope,
} from '@/lib/core/application/organization-api-key-authorization'
import { readOrganizationRole } from '@/lib/core/application/organization-role'
import { assertWorkspaceInvocationScope } from '@/lib/core/application/workspace-invocation-scope'
import type {
  PrincipalForOperation,
  WorkspaceOperation,
} from '@/lib/core/application/workspace-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import {
  assertWorkspaceCapability,
  capabilityDeniedBy,
} from '@/lib/permission-groups/capability-assertions'
import { resolvePermissionGroupConfig } from '@/lib/permission-groups/config-scope.server'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import {
  type ActingSubject,
  NO_PERSON,
  type PersonSubject,
  principalSubject,
} from '@/lib/permission-groups/governed-subject'
import { requireOAuthAppAllowed } from '@/lib/permission-groups/oauth-client-access'
import {
  getEntitledOrganizationPermissionConfig,
  isOrganizationPermissionRegimeActive,
} from '@/lib/permission-groups/resolve.server'
import { isWorkspaceRetired, WORKSPACE_RETIRED_MESSAGE } from '@/lib/workspaces/retirement/state'

/**
 * The person acting for `principal`, whose grants may count toward its workspace's group, or
 * `null` when no person acts.
 *
 * Never whatever user id is nearest, which is usually a bystander: a workspace key's creator, or
 * the billing owner an attribution helper substituted. A check that gates on the group uses
 * {@link workspaceCapabilitySubject}, which also holds an API key to its workspace's group.
 *
 * Mirrors {@link authorizeWorkspaceOperation}, including its executor exemption: a run carries
 * the role of whoever triggered it but not their capabilities.
 */
export function capabilityGovernedPrincipalUserId(principal: Principal): string | null {
  switch (principal.kind) {
    case 'session':
    case 'personal_api_key':
    case 'oauth_access_token':
      return principal.userId
    case 'workspace_api_key':
    case 'system':
    case 'credential_group_enrollment':
    case 'scim_connection':
    case 'organization_api_key':
    case 'slack_installation':
    case 'slack_app':
    case 'admin':
      return null
    case 'resource_delegated':
    case 'organization_delegated':
      return principal.subjectUserId
    case 'delegated': {
      if (principal.serviceId === 'executor') return null
      const subject = resolvePrincipalSubject(principal)
      return subject?.kind === 'sim_user' ? subject.userId : null
    }
  }
}

/**
 * Who the workspace's group gates `principal` as, for a check that needs the resource in hand, or
 * `null` when no group applies. A workspace or organization API key acts as no person, so the
 * group gates it alone ({@link NO_PERSON}); otherwise {@link capabilityGovernedPrincipalUserId} as
 * {@link principalSubject} reads them, as {@link authorizeWorkspaceOperation} decides.
 */
export function workspaceCapabilitySubject(principal: Principal): ActingSubject | null {
  if (principal.kind === 'workspace_api_key' || principal.kind === 'organization_api_key')
    return NO_PERSON
  const userId = capabilityGovernedPrincipalUserId(principal)
  return userId === null ? null : principalSubject(principal, userId)
}

/**
 * Who the group gates what `principal` sets in motion as: the subject a table write records for the
 * cell runs it can start, and the one a use case rechecks a run's call against.
 * {@link capabilityGovernedPrincipalUserId} as {@link principalSubject} reads them, except that a
 * workflow run answers with its own gate subject (`ExecutorGovernedSubject` in
 * `@sim/auth/principal`), since what it starts has no gate of its own. A run bound without one is
 * decided about its actor, and refused when it has none.
 */
export function startedWorkSubject(principal: Principal): ActingSubject {
  if (principal.kind === 'delegated' && principal.serviceId === 'executor') {
    const governed = principal.delegationContext?.governedSubject
    if (governed) return governed.userId ? principalSubject(principal, governed.userId) : NO_PERSON
    const actorUserId = resolvePrincipalExecutionActorUserId(principal)
    if (!actorUserId) throw new ExecutorGateSubjectUnknownError()
    return principalSubject(principal, actorUserId)
  }
  const userId = capabilityGovernedPrincipalUserId(principal)
  return userId ? principalSubject(principal, userId) : NO_PERSON
}

/**
 * A workflow run's principal that carries neither its run's gate subject nor an actor. Refused
 * rather than treated as actorless, which would leave what it starts ungated.
 */
class ExecutorGateSubjectUnknownError extends OrchestrationError {
  constructor() {
    super('forbidden', 'This run does not say whose permission group governs it')
  }
}

export interface WorkspaceAuthorizationContext {
  workspaceId: string
  workspaceOrganizationId: string | null
  allowPersonalApiKeys: boolean
}

export interface WorkspaceDelegationPolicy<C extends WorkspaceAuthorizationContext> {
  audience: string
  isWithinScope(principal: DelegatedPrincipal, context: C): boolean
}

export interface WorkspaceAuthorizationOptions<C extends WorkspaceAuthorizationContext> {
  executor?: DbOrTx
  forUpdate?: boolean
  /**
   * Lets the check pass in a retired workspace, for the few changes that only take access away
   * (removing a member), which an admin must still be able to make there.
   */
  allowRetired?: boolean
  delegation?: WorkspaceDelegationPolicy<C>
}

export class InsufficientWorkspacePermissionsError extends ForbiddenOperationError {
  constructor() {
    super('INSUFFICIENT_WORKSPACE_ROLE', 'Insufficient workspace permissions')
    this.name = 'InsufficientWorkspacePermissionsError'
  }
}

/**
 * No reach into the workspace at all. Carries no `detailCode` on purpose: the v2
 * surface conceals this as a `404`, and a code would restate the resource's
 * existence that the concealment withholds. The message stays identical to
 * {@link InsufficientWorkspacePermissionsError} for the same reason.
 */
export class NoWorkspaceAccessError extends OrchestrationError {
  constructor() {
    super('forbidden', 'Insufficient workspace permissions')
    this.name = 'NoWorkspaceAccessError'
  }
}

/** The workspace is retired: it stays readable, and nothing in it can change. */
class WorkspaceRetiredError extends ForbiddenOperationError {
  constructor() {
    super('WORKSPACE_RETIRED', WORKSPACE_RETIRED_MESSAGE)
    this.name = 'WorkspaceRetiredError'
  }
}

export class PersonalApiKeysDisabledError extends ForbiddenOperationError {
  constructor() {
    super('PERSONAL_API_KEYS_DISABLED', 'Personal API keys are not allowed for this workspace')
    this.name = 'PersonalApiKeysDisabledError'
  }
}

export class WorkspaceApiKeyAuthorizationError extends ForbiddenOperationError {
  constructor() {
    super(
      'WORKSPACE_KEY_OPERATION_NOT_PERMITTED',
      'Workspace API key cannot perform this operation'
    )
    this.name = 'WorkspaceApiKeyAuthorizationError'
  }
}

/** Concealed as a `404`; see {@link NoWorkspaceAccessError} for why it has no code. */
export class WorkspaceApiKeyScopeAuthorizationError extends OrchestrationError {
  constructor() {
    super('forbidden', 'Workspace API key cannot access this workspace')
    this.name = 'WorkspaceApiKeyScopeAuthorizationError'
  }
}

/** Concealed as a `404`; see {@link NoWorkspaceAccessError} for why it has no code. */
export class DelegatedWorkspaceAuthorizationError extends OrchestrationError {
  constructor() {
    super('forbidden', 'Delegated workspace access is no longer valid')
    this.name = 'DelegatedWorkspaceAuthorizationError'
  }
}

export class PrincipalKindAuthorizationError extends ForbiddenOperationError {
  constructor(principalKind: Principal['kind'], operationId: string) {
    super(
      'PRINCIPAL_KIND_NOT_PERMITTED',
      `Principal kind ${principalKind} cannot perform operation ${operationId}`
    )
    this.name = 'PrincipalKindAuthorizationError'
  }
}

/**
 * Only a delegated principal can raise this, and no delegated principal reaches
 * `/api/v2` — the surface authenticates API keys only — so it carries no v2
 * `detailCode`.
 */
export class DelegatedServiceAuthorizationError extends OrchestrationError {
  constructor(serviceId: DelegatedPrincipal['serviceId'], operationId: string) {
    super('forbidden', `Delegated service ${serviceId} cannot perform operation ${operationId}`)
    this.name = 'DelegatedServiceAuthorizationError'
  }
}

export function requireAllowedWorkspacePrincipal<O extends WorkspaceOperation>(
  principal: Principal,
  operation: O
): asserts principal is PrincipalForOperation<O> {
  if (!operation.principalKinds.some((kind) => kind === principal.kind)) {
    /** An organization key the operation does not admit reads as a missing resource. */
    refuseOrganizationApiKey(principal)
    /**
     * A workspace key refused because the operation does not delegate to one is
     * the case {@link WorkspaceApiKeyAuthorizationError} exists to name, and the
     * one the `WORKSPACE_API_KEY_DENIED` OpenAPI sentence promises. It has to be
     * separated here rather than left to `authorizeWorkspaceOperation`: an
     * operation that denies workspace keys also omits `workspace_api_key` from
     * `principalKinds` — `defineWorkspaceOperation` enforces that the two agree
     * — so this guard always fires first and the later branch can never see such
     * a principal. Reported as the generic kind refusal, a client branching on
     * the published `WORKSPACE_KEY_OPERATION_NOT_PERMITTED` never matched.
     */
    if (principal.kind === 'workspace_api_key' && operation.workspaceApiKey === 'deny') {
      throw new WorkspaceApiKeyAuthorizationError()
    }
    throw new PrincipalKindAuthorizationError(principal.kind, operation.id)
  }
  if (principal.kind === 'organization_api_key') {
    requireOrganizationApiKeyScope(principal, operation)
    return
  }
  requireOAuthOperationScope(principal, operation)
  if (principal.kind !== 'delegated') return

  const delegatedServices = operation.delegatedServices
  if (!delegatedServices?.length) {
    throw new Error(`Operation ${operation.id} is missing its delegated service policy`)
  }
  if (!delegatedServices.some((serviceId) => serviceId === principal.serviceId)) {
    throw new DelegatedServiceAuthorizationError(principal.serviceId, operation.id)
  }
}

function requirePermission(
  permission: PermissionType | null,
  required: PermissionType
): asserts permission is PermissionType {
  if (permission === null) {
    throw new NoWorkspaceAccessError()
  }
  if (!permissionSatisfies(permission, required)) {
    throw new InsufficientWorkspacePermissionsError()
  }
}

/**
 * Refuses an operation whose capability the workspace's permission group withholds from
 * `subject`. A workspace or organization API key is {@link NO_PERSON}, held to the group alone.
 */
async function requireCapability(
  subject: ActingSubject,
  context: WorkspaceAuthorizationContext,
  operation: WorkspaceOperation,
  executor?: DbOrTx
): Promise<void> {
  const capability = operation.capability
  if (capability === 'none') return
  if (context.workspaceOrganizationId === null) return

  await assertWorkspaceCapability(
    subject,
    context.workspaceId,
    capability,
    { organizationId: context.workspaceOrganizationId },
    executor
  )
}

/**
 * Enforces credential-wide restrictions after current workspace membership is established.
 * Shared by the authorization funnel and workspace billing/chat reads. A read that names no
 * workspace uses `requireAccountCredentialAllowed` instead. `/api/v2/meta` runs neither: it answers
 * only with facts about the credential the caller already holds.
 */
export async function requireUserCredentialCapabilities(
  principal: PersonalApiKeyPrincipal | OAuthAccessTokenPrincipal,
  context: WorkspaceAuthorizationContext,
  executor?: DbOrTx
): Promise<void> {
  const { workspaceId, workspaceOrganizationId } = context
  if (workspaceOrganizationId === null) return
  /** Started now, so it reads while the workspace check below runs; awaited after it. */
  const owningOrganizationConfig =
    principal.kind === 'oauth_access_token'
      ? loadOwningOrganizationConfig(principal, workspaceOrganizationId, executor)
      : undefined
  owningOrganizationConfig?.catch(() => {})
  const config = await resolvePermissionGroupConfig(
    principalSubject(principal, principal.userId),
    workspaceId,
    workspaceOrganizationId,
    executor
  )
  if (principal.kind === 'personal_api_key') {
    if (capabilityDeniedBy('personal_api_key.use', config)) throw new PersonalApiKeysDisabledError()
    return
  }
  await requireOAuthAppAllowed(config, principal.clientId, executor)
  /**
   * The owning organization's account-level config on top of the workspace's own group: its default
   * group plus the member's grants that apply everywhere. That is what their sign-in and refresh
   * already decide, so an app that may not sign in may not call either. Both checks must pass, so
   * nobody gains access here.
   */
  const accountConfig = await owningOrganizationConfig
  if (accountConfig) await requireOAuthAppAllowed(accountConfig, principal.clientId, executor)
}

/**
 * What {@link authorizeWorkspaceOperation} refuses a personal API key or OAuth token with in
 * `context`, or `null` when the credential may proceed: the workspace's personal-key setting,
 * then the caller's permission group ({@link requireUserCredentialCapabilities}). For the surfaces
 * that authorize outside the funnel; call it after their own workspace role check, so a
 * non-member is not told how the workspace is configured. Returned rather than thrown so each
 * surface can render it in its own envelope.
 *
 * permission-group-enforced: personal_api_key.use, oauth_apps.use, cli.use, oauth_apps.client — the funnel's credential checks for surfaces outside it.
 */
export async function userCredentialRefusalError(
  principal: PersonalApiKeyPrincipal | OAuthAccessTokenPrincipal,
  context: WorkspaceAuthorizationContext,
  executor?: DbOrTx
): Promise<ForbiddenOperationError | null> {
  if (!context.allowPersonalApiKeys) return new PersonalApiKeysDisabledError()
  try {
    await requireUserCredentialCapabilities(principal, context, executor)
    return null
  } catch (error) {
    if (error instanceof ForbiddenOperationError) return error
    throw error
  }
}

/**
 * The account-level config of the organization that owns the workspace, for a caller who is its
 * member. `undefined` for anyone else, who signed in under their own organization's config and keeps
 * only the workspace group's check, and when permission groups don't govern the organization, whose
 * ungoverned config allows every app.
 * The regime is checked first, so an ungoverned organization costs one read per request.
 */
async function loadOwningOrganizationConfig(
  principal: OAuthAccessTokenPrincipal,
  organizationId: string,
  executor?: DbOrTx
): Promise<PermissionGroupConfig | null | undefined> {
  if (!(await isOrganizationPermissionRegimeActive(organizationId, executor))) return undefined
  if (!(await readOrganizationRole(principal.userId, organizationId, { executor })))
    return undefined
  return getEntitledOrganizationPermissionConfig(
    organizationId,
    principalSubject(principal, principal.userId),
    executor ?? db
  )
}

/**
 * The workspace role check, then the permission-group capability check.
 *
 * Capability comes second on purpose. `requirePermission` throws
 * {@link NoWorkspaceAccessError}, which the v2 surface conceals as a `404` so a
 * non-member cannot learn the resource exists; refusing on capability first
 * would tell a complete outsider which capabilities the organization withholds.
 * It is also the cheaper check, and it names the remedy a caller can act on —
 * raising a role, rather than chasing an admin about a group setting that is
 * not why they were refused.
 */
export async function requireCurrentHumanRole<C extends WorkspaceAuthorizationContext>(
  userId: string,
  context: C,
  required: PermissionType,
  options?: WorkspaceAuthorizationOptions<C>,
  /** Whether the check guards a change; defaults to anything stricter than `read`. */
  mutates: boolean = required !== 'read'
): Promise<PermissionType> {
  const { permission, retired } = await resolveEffectiveWorkspaceAccess(
    userId,
    context.workspaceId,
    context.workspaceOrganizationId,
    options?.executor,
    { forUpdate: options?.forUpdate }
  )
  requirePermission(permission, required)
  /** After the role check, so only someone who could otherwise act learns the workspace is retired. */
  if (retired && mutates && !options?.allowRetired) throw new WorkspaceRetiredError()
  return retired && !options?.allowRetired ? 'read' : permission
}

/**
 * Whether an operation changes anything. Most say so through a role stricter than `read`; a few
 * need only `read` and say so with `api:write`, the marker read-only API keys go by, or with
 * `mutates` when they admit no OAuth.
 */
function operationMutates(operation: WorkspaceOperation): boolean {
  return (
    operation.minimumRole !== 'read' ||
    operation.oauthScope === 'api:write' ||
    operation.mutates === true
  )
}

/** For principals with no person to resolve a role for: a retired workspace refuses every write. */
async function refuseRetiredWorkspaceWrite(
  workspaceId: string,
  operation: WorkspaceOperation,
  options?: { executor?: DbOrTx; allowRetired?: boolean }
): Promise<void> {
  if (options?.allowRetired || !operationMutates(operation)) return
  if (await isWorkspaceRetired(workspaceId, options?.executor)) {
    throw new WorkspaceRetiredError()
  }
}

/**
 * A use case's own escalation: refuses unless the person holds `required` in
 * the workspace right now. For an operation whose minimum role fits most of
 * its inputs but one variant needs more — a connector that crawls as every
 * enrolled member is an admin decision even though creating a connector is
 * not — so the operation keeps its role and the variant asserts its own.
 */
async function requireCurrentHumanAccess<C extends WorkspaceAuthorizationContext>(
  subject: PersonSubject,
  context: C,
  operation: WorkspaceOperation,
  options?: WorkspaceAuthorizationOptions<C>
): Promise<void> {
  await requireCurrentHumanRole(
    subject.userId,
    context,
    operation.minimumRole,
    options,
    operationMutates(operation)
  )
  await requireCapability(subject, context, operation, options?.executor)
}

export async function authorizeWorkspaceOperation<C extends WorkspaceAuthorizationContext>(
  principal: Principal,
  operation: WorkspaceOperation,
  context: C,
  options?: WorkspaceAuthorizationOptions<C>
): Promise<void> {
  requireAllowedWorkspacePrincipal(principal, operation)
  assertWorkspaceInvocationScope(context)

  switch (principal.kind) {
    case 'session':
      await requireCurrentHumanAccess(
        principalSubject(principal, principal.userId),
        context,
        operation,
        options
      )
      return
    case 'personal_api_key':
      /**
       * permission-group-enforced: personal_api_key.use — refuses a principal
       * kind rather than a capability of the resource, so it cannot ride on an
       * operation's `capability` the way the others do.
       *
       * The workspace column and the group key combine with AND, not override.
       * The column is the coarse switch every workspace has; the group key
       * narrows it further for one cohort inside an enterprise organization.
       * Either one saying no is a no.
       *
       * Both run AFTER the role check, for the reason {@link requireCurrentHumanRole}
       * gives: each answers with a `403` naming how the workspace or its
       * organization is configured, and running it ahead of the concealed
       * {@link NoWorkspaceAccessError} would hand that to a caller with no reach
       * into the workspace. The context is loaded before authorization, so a
       * `403` there would also tell a non-member that the resource it named
       * exists, where a missing one answers `404`.
       *
       * `requireCurrentHumanAccess` is unrolled below so the group's
       * personal-key refusal sits between the role check and the operation's own
       * capability: the remedies differ, and the narrower one is worth naming
       * first.
       */
      await requireCurrentHumanRole(
        principal.userId,
        context,
        operation.minimumRole,
        options,
        operationMutates(operation)
      )
      if (!context.allowPersonalApiKeys) {
        throw new PersonalApiKeysDisabledError()
      }
      await requireUserCredentialCapabilities(principal, context, options?.executor)
      await requireCapability(
        principalSubject(principal, principal.userId),
        context,
        operation,
        options?.executor
      )
      return
    /** OAuth scopes and expiry were checked before loading protected context. */
    case 'oauth_access_token': {
      await requireCurrentHumanRole(
        principal.userId,
        context,
        operation.minimumRole,
        options,
        operationMutates(operation)
      )
      if (!context.allowPersonalApiKeys) {
        throw new PersonalApiKeysDisabledError()
      }
      await requireUserCredentialCapabilities(principal, context, options?.executor)
      await requireCapability(
        principalSubject(principal, principal.userId),
        context,
        operation,
        options?.executor
      )
      return
    }
    /**
     * A workspace API key authorizes as the workspace, so it is held to the workspace's group,
     * which governs everything done there, and holds no one's grants. Never the key creator's:
     * that would apply a bystander's grants to every caller of a shared key and change with
     * their membership.
     */
    case 'workspace_api_key':
      if (principal.workspaceId !== context.workspaceId) {
        throw new WorkspaceApiKeyScopeAuthorizationError()
      }
      if (
        operation.workspaceApiKey !== 'allow' ||
        !permissionSatisfies('write', operation.minimumRole)
      ) {
        throw new WorkspaceApiKeyAuthorizationError()
      }
      await requireCapability(NO_PERSON, context, operation, options?.executor)
      await refuseRetiredWorkspaceWrite(context.workspaceId, operation, options)
      return
    /** The organization's own authority, in its own workspaces only, held to each one's group. */
    case 'organization_api_key':
      if (context.workspaceOrganizationId !== principal.organizationId) {
        throw new NoWorkspaceAccessError()
      }
      await requireCapability(NO_PERSON, context, operation, options?.executor)
      await refuseRetiredWorkspaceWrite(context.workspaceId, operation, options)
      return
    case 'resource_delegated':
    case 'organization_delegated':
      throw new PrincipalKindAuthorizationError(principal.kind, operation.id)
    case 'delegated': {
      const delegation = options?.delegation
      if (!delegation) {
        throw new Error(`Operation ${operation.id} requires an explicit delegation policy`)
      }
      if (
        principal.audience !== delegation.audience ||
        principal.expiresAt.getTime() <= Date.now() ||
        principal.workspaceId !== context.workspaceId ||
        !delegation.isWithinScope(principal, context)
      ) {
        throw new DelegatedWorkspaceAuthorizationError()
      }
      const subject = resolvePrincipalSubject(principal)
      if (subject?.kind === 'sim_user') {
        /**
         * A workflow run carries the role of whoever triggered it but not their
         * capabilities. A capability names what a *person* may reach in the
         * product — the Tables module, the Files module — while a run reaches
         * those same resources because a block in the graph does, and what a run
         * may do is governed separately by `assertPermissionsAllowed`, which
         * gates every block, tool and model against the group of whoever the run
         * resolved as its actor — for a manually triggered run, the triggering
         * member.
         *
         * Applying capabilities here would mean an admin ticking "hide Tables
         * from the sidebar" silently broke every workflow with a Table block for
         * that cohort — a runtime kill-switch behind a checkbox that promises to
         * hide a nav item. Copilot is deliberately not exempt: it acts as the
         * person, so it must not reach what the person may not.
         */
        if (principal.serviceId === 'executor') {
          await requireCurrentHumanRole(
            subject.userId,
            context,
            operation.minimumRole,
            options,
            operationMutates(operation)
          )
          return
        }
        await requireCurrentHumanAccess(
          principalSubject(principal, subject.userId),
          context,
          operation,
          options
        )
        return
      }
      if (
        principal.serviceId !== 'executor' ||
        principal.delegationContext?.currentWorkflow?.mode !== 'deployment'
      ) {
        throw new DelegatedWorkspaceAuthorizationError()
      }
      /**
       * The same reasoning with no subject at all: a deployed workflow acts on
       * the workspace's behalf rather than any one member's.
       *
       * The run's block, tool and model gates still hold it to the workspace's
       * group: an actorless run — a schedule, a webhook, a workspace-key call —
       * counts no one's grants, and the group governing a workspace is the same
       * whoever the run bills. Operation capabilities are not rechecked here.
       */
      await refuseRetiredWorkspaceWrite(context.workspaceId, operation, options)
      return
    }
  }
}
