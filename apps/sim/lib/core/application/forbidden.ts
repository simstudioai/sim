import { OrchestrationError } from '@/lib/core/orchestration/types'

/**
 * What a caller is told when it is not a member of an organization, or the organization does not
 * exist: one answer for both, so it never confirms an organization exists, while telling someone
 * signed in with the wrong account what to change.
 */
export const ORGANIZATION_NOT_FOUND_FOR_ACCOUNT =
  'Organization not found for this account. Switch to an account that belongs to the organization.'

/**
 * The closed set of machine-readable causes a `403` may carry in
 * `error.details.code`.
 *
 * A 403 tells a caller only that it was refused; the cause decides what it can
 * do about it. Raising a member's role, issuing a personal key instead of a
 * workspace-scoped one, re-pointing a workspace key, and buying an enterprise
 * plan are four different remedies that were previously distinguishable only by
 * matching on prose — which makes every message reword a silent client break.
 *
 * The set is closed and exhaustive over the refusals a caller can act on, for
 * two reasons. A union type makes an unlisted spelling a compile error rather
 * than a new undocumented value on the wire, and the OpenAPI details schema
 * publishes these same members as an enum.
 *
 * Deliberately absent: the cross-tenant refusals (`NoWorkspaceAccessError`,
 * `WorkspaceApiKeyScopeAuthorizationError`,
 * `DelegatedWorkspaceAuthorizationError`). Those are concealed as `404` by
 * `createV2ResourceConcealmentPolicy` precisely so a caller cannot learn that
 * the resource exists, and naming their cause would hand back the signal the
 * concealment withholds.
 */
export const FORBIDDEN_DETAIL_CODES = [
  /** The caller's workspace role is below the operation's `minimumRole`. */
  'INSUFFICIENT_WORKSPACE_ROLE',
  /** The workspace is retired and read-only; an organization admin can transfer or delete it. */
  'WORKSPACE_RETIRED',
  /** The workspace's organization has disabled personal API keys. */
  'PERSONAL_API_KEYS_DISABLED',
  /** The operation is not delegable to a workspace-scoped API key. */
  'WORKSPACE_KEY_OPERATION_NOT_PERMITTED',
  /** The operation does not accept this kind of principal at all. */
  'PRINCIPAL_KIND_NOT_PERMITTED',
  /** The caller is not a member of the organization it named. */
  'ORGANIZATION_MEMBERSHIP_REQUIRED',
  /** The caller is a member of the organization but not an admin or owner. */
  'ORGANIZATION_ADMIN_REQUIRED',
  /** The caller is a Search-only member of the organization; an admin can give them Platform access. */
  'PLATFORM_SEAT_REQUIRED',
  /** The organization has no usable enterprise subscription. */
  'ENTERPRISE_PLAN_REQUIRED',
  /** Single sign-on is switched off for this deployment. */
  'SSO_DISABLED',
  /** Verify DNS ownership before configuring a provider for this domain. */
  'SSO_DOMAIN_NOT_VERIFIED',
  /** The acting user has reached the configured identity-provider ceiling. */
  'SSO_PROVIDER_LIMIT_REACHED',
  /** The organization has no usable organization plan of any tier. */
  'ORGANIZATION_PLAN_REQUIRED',
  /** Audit logging is switched off for this deployment. */
  'AUDIT_LOGS_DISABLED',
  /** The organization or deployment has paused access requests. */
  'ACCESS_REQUESTS_DISABLED',
  /** Access requests need an organization-owned workspace. */
  'ACCESS_REQUEST_ORGANIZATION_REQUIRED',
  /** The caller holds workspace write but is not an editor of this skill. */
  'SKILL_EDITOR_ACCESS_REQUIRED',
  /** The caller holds workspace write but is not an admin of this secret. */
  'SECRET_ADMIN_ACCESS_REQUIRED',
  /** The workspace is already at its ceiling for this kind of resource. */
  'WORKSPACE_RESOURCE_LIMIT_REACHED',
  /** The workspace's organization does not permit public sharing. */
  'PUBLIC_SHARING_NOT_ALLOWED',
  /** The caller can reach the workspace but cannot administer this credential. */
  'CREDENTIAL_ADMIN_ACCESS_REQUIRED',
  /** The caller cannot use this credential in this workspace, or it does not exist there. */
  'CREDENTIAL_NOT_USABLE',
  /** The caller may use the credential but is not a member of its connection; they or its owner can add them. */
  'CONNECTION_MEMBERSHIP_REQUIRED',
  /** The MCP server URL is outside the allowed domains or resolves internally. */
  'MCP_SERVER_URL_NOT_ALLOWED',
  /** The workspace's plan does not include a capability the request depends on. */
  'WORKSPACE_PLAN_CAPABILITY_REQUIRED',
  /** The workspace's permission group does not allow this chat authentication mode. */
  'CHAT_AUTH_MODE_NOT_PERMITTED',
  /** The resource is owned by a knowledge base connector and cannot be edited directly. */
  'CONNECTOR_MANAGED_RESOURCE_READ_ONLY',
  /** The caller's permission group withholds a capability this operation needs. */
  'PERMISSION_GROUP_CAPABILITY_BLOCKED',
  /** The workspace does not permit the integration the request names. */
  'INTEGRATION_NOT_ALLOWED',
  /** The block type is in preview or switched off, so it cannot be placed. */
  'BLOCK_TYPE_NOT_AVAILABLE',
  /** The OAuth access token was not granted the scope this operation needs. */
  'INSUFFICIENT_SCOPE',
  /** The API key is read-only and the operation changes state; use a full-access key. */
  'READ_ONLY_API_KEY',
  /** The API key was created without the scope this operation needs; create one that has it. */
  'API_KEY_SCOPE_REQUIRED',
  /** The organization's identity provider owns this membership, so Sim will not change it. */
  'SCIM_MANAGED_MEMBERSHIP',
  /** The caller can open the resource, but its transcript is not available to them. */
  'TRANSCRIPT_UNAVAILABLE',
] as const

export type ForbiddenDetailCode = (typeof FORBIDDEN_DETAIL_CODES)[number]

/**
 * A `forbidden` orchestration failure that names its cause.
 *
 * Subclasses keep their own identity so `instanceof` checks that already
 * classify a refusal — concealment, for one — keep working unchanged; the code
 * rides alongside rather than replacing the message.
 */
export class ForbiddenOperationError extends OrchestrationError {
  constructor(
    readonly detailCode: ForbiddenDetailCode,
    message: string
  ) {
    super('forbidden', message)
    this.name = 'ForbiddenOperationError'
  }
}

/**
 * The `error.details` a refusal should be rendered with, or `undefined` when the
 * failure names no cause. Applied by the v2 error projection so a route never
 * has to remember to attach it.
 */
export function forbiddenErrorDetails(error: unknown): { code: ForbiddenDetailCode } | undefined {
  return error instanceof ForbiddenOperationError ? { code: error.detailCode } : undefined
}
