import type { Principal } from '@sim/auth/principal'
import type { OrganizationApiKeyScope } from '@sim/db/organization-api-key-scopes'
import type { PersonalApiKeyScope } from '@sim/db/personal-api-key-scopes'
import type { OAuthApiScope } from '@/lib/auth/oauth-provider'
import type { ContentDeliveryDeclaration } from '@/lib/core/application/content-delivery'
import { requireOAuthOperationScope } from '@/lib/core/application/oauth-authorization'
import type { OrchestrationRequestContext } from '@/lib/core/orchestration/types'
import {
  CAPABILITY_RULES,
  type StaticPermissionGroupCapability,
} from '@/lib/permission-groups/capabilities'

/**
 * A capability that governs the PRINCIPAL rather than any one operation.
 *
 * `personal_api_key.use` asks whether this caller may hold a personal API key
 * at all. It is answered once per request in the authorization funnel's
 * personal-key branch — and in `resolvePersonalKeyGroupRefusal` for v1, which
 * authorizes in its own middleware — for every operation alike, ahead of and
 * independently of whatever module capability the operation names.
 *
 * `oauth_apps.use` applies the same rule to OAuth credentials.
 *
 * Excluded from {@link OperationDeclarableCapability} because an operation that
 * named it would be wrong either way: withheld, it would double-apply a refusal
 * the funnel has already made in the caller's own words; and a session caller
 * holding no API key at all would be refused an ordinary operation over a
 * setting about credentials they are not using.
 */
type PrincipalWideCapability = 'personal_api_key.use' | 'oauth_apps.use'

/**
 * The capabilities an operation may name — every static rule except the
 * principal-wide ones, which no operation declares because the funnel asks them
 * for all operations at once.
 */
export type OperationDeclarableCapability = Exclude<
  StaticPermissionGroupCapability,
  PrincipalWideCapability
>

/** The runtime half of {@link PrincipalWideCapability}, for the builders' guard. */
const PRINCIPAL_WIDE_CAPABILITIES: readonly PrincipalWideCapability[] = [
  'personal_api_key.use',
  'oauth_apps.use',
]

export interface ApplicationOperation<Id extends string = string> {
  readonly id: Id
  /** Required by definitions that admit OAuth; independent of the user's membership role. */
  readonly oauthScope?: OAuthApiScope
  /**
   * Whether pages make this read as they load, so the audit log leaves out what a permission group
   * decides about it. Said only where its scope (`api:read`) or role (`read`) says otherwise:
   * `true` for a load they miss, `false` for a download or export someone asks for.
   */
  readonly pageRead?: boolean
  /**
   * The scopes that admit a personal API key, any one of which suffices. Absent, the operation is part
   * of the General API. Separate from `oauthScope`, whose `api:read` implies `search:read`.
   */
  readonly personalApiKeyScopes?: readonly PersonalApiKeyScope[]
  /**
   * The scope an organization API key needs for this operation. Required exactly
   * when `principalKinds` admits `organization_api_key`, the way `oauthScope` is
   * for OAuth: an operation opts in to organization keys one at a time.
   */
  readonly organizationApiKeyScope?: OrganizationApiKeyScope
  /**
   * The capability a permission group must not have withheld, or `'none'` when
   * no group governs this operation.
   *
   * `'none'` is spelled out rather than left as an omission, because an absent
   * field cannot be told apart from an unreviewed one — and unreviewed omission
   * is exactly how twelve config keys shipped with an admin checkbox and no
   * server gate.
   *
   * It lives on the base rather than on {@link WorkspaceOperation} because
   * requiring it only there is what let five OAuth-connection operations ship
   * with no capability at all: their domain minted them from a bare object
   * literal that satisfied `ApplicationOperation`, so neither the builder's
   * definition-time guard nor the type reached them. Declared here, an operation
   * that answers the question nowhere does not compile.
   *
   * The type is not the whole guarantee — `apps/sim/tsconfig.json` excludes test
   * files, so a fixture can still construct one — which is why
   * `defineWorkspaceOperation` and {@link defineOperation} keep runtime guards
   * and `check:permission-group-enforcement` keeps reading the source.
   */
  readonly capability: OperationDeclarableCapability | 'none'
  /**
   * Whether the result can carry content derived from a provenance-bearing store. Required on
   * every workspace operation Chat can reach (see {@link ContentDeliveryDeclaration}); a `sourced`
   * operation's use case classifies each item through `admitContent` before returning it to Chat.
   */
  readonly contentDelivery?: ContentDeliveryDeclaration
}

export type OAuthOperationPolicy<Kinds extends readonly string[]> =
  'oauth_access_token' extends Kinds[number]
    ? { readonly oauthScope: OAuthApiScope }
    : { readonly oauthScope?: never }

export type OrganizationApiKeyOperationPolicy<Kinds extends readonly string[]> =
  'organization_api_key' extends Kinds[number]
    ? { readonly organizationApiKeyScope: OrganizationApiKeyScope }
    : { readonly organizationApiKeyScope?: never }

/** Rejects an organization key admitted without its scope, or a scope with no key admitted. */
export function assertOperationOrganizationApiKeyPolicy(
  operation: ApplicationOperation & { readonly principalKinds: readonly string[] }
): void {
  if (
    operation.principalKinds.includes('organization_api_key') !==
    Boolean(operation.organizationApiKeyScope)
  ) {
    throw new Error(
      `Operation ${operation.id} must declare an organization API key scope exactly when it admits organization API keys`
    )
  }
}

/** Rejects missing scope policy at definition time, including dynamically composed policies. */
export function assertOperationOAuthPolicy(
  operation: ApplicationOperation & { readonly principalKinds: readonly string[] }
): void {
  const acceptsOAuth = operation.principalKinds.includes('oauth_access_token')
  if (acceptsOAuth) {
    if (
      operation.oauthScope === 'api:read' ||
      operation.oauthScope === 'api:write' ||
      operation.oauthScope === 'search:read'
    )
      return
    throw new Error(`Operation ${operation.id} must declare its OAuth scope`)
  }
  if (operation.oauthScope !== undefined) {
    throw new Error(`Operation ${operation.id} declares OAuth scope without admitting OAuth`)
  }
}

/**
 * Every principal kind an operation can name. `credential_group_enrollment`
 * authenticates one enrollment flow, while `system` is an infrastructure-owned
 * workflow execution identity; neither performs a semantic resource operation.
 *
 * `scim_connection` is excluded for a different reason: it is an organization's
 * identity provider, which provisions membership and never reads or writes a
 * workspace resource. Leaving it out makes that a compile-time fact — a
 * workspace operation cannot name it even by accident — and SCIM declares its
 * own operation type in `ee/scim/lib/application/operations.ts`, the way
 * organization BYOK does.
 *
 * `organization_api_key` is admitted: a workspace operation may name it, with
 * the `organizationApiKeyScope` it needs, and the key then acts with the
 * organization's derived authority over the organization's own workspaces — the
 * authority its owners and admins already hold over every one of them.
 */
export type PrincipalKind = Exclude<
  Principal['kind'],
  | 'credential_group_enrollment'
  | 'system'
  | 'scim_connection'
  | 'slack_installation'
  | 'slack_app'
  | 'admin'
>

/**
 * A principal kind a non-workspace operation may name. `delegated` is excluded
 * on purpose: a delegated principal is only meaningful alongside a
 * `delegatedServices` policy and the workspace, audience, and expiry re-checks
 * that {@link defineWorkspaceOperation} exists to carry. Organization and resource
 * delegation likewise require their own domain authorization policies, and an
 * organization API key needs the organization or workspace scope those
 * policies check.
 */
export type UndelegatedPrincipalKind = Exclude<
  PrincipalKind,
  'delegated' | 'organization_delegated' | 'resource_delegated' | 'organization_api_key'
>

/**
 * An operation with no workspace scope and therefore no role, whose whole
 * authorization story is which kinds of principal may perform it.
 *
 * Rare by design — `/api/v2/meta` is the only one, because its resource *is*
 * the credential the caller has already proved it holds. It exists so such an
 * operation still declares its policy as data rather than leaving it implicit
 * in whichever surface happens to call it.
 */
interface PrincipalScopedOperation<
  Id extends string = string,
  PrincipalKinds extends readonly UndelegatedPrincipalKind[] = readonly UndelegatedPrincipalKind[],
> extends ApplicationOperation<Id> {
  readonly principalKinds: PrincipalKinds
}

/**
 * Refuses a capability the registry does not know, and one whose rule needs a
 * request value the funnel never sees.
 *
 * Shared by every builder, because the guard has to hold wherever an operation
 * is minted: a domain builder that skipped it is how the hole opened last time.
 */
export function assertOperationCapability(operation: ApplicationOperation): void {
  if (operation.capability === undefined) {
    throw new Error(
      `Operation ${operation.id} declares no capability; name one, or 'none' with a reason`
    )
  }
  if (operation.capability === 'none') return
  if (PRINCIPAL_WIDE_CAPABILITIES.includes(operation.capability as PrincipalWideCapability)) {
    throw new Error(
      `Operation ${operation.id} declares principal-wide capability ${operation.capability}; the authorization funnel's personal-key branch already applies it to every operation`
    )
  }
  const rule = CAPABILITY_RULES[operation.capability]
  if (!rule) {
    throw new Error(`Operation ${operation.id} names unknown capability ${operation.capability}`)
  }
  if (rule.kind !== 'static') {
    throw new Error(
      `Operation ${operation.id} declares parameterized capability ${operation.capability}; assert it from the use case instead`
    )
  }
}

export function defineOperation<
  const Id extends string,
  const PrincipalKinds extends readonly UndelegatedPrincipalKind[],
>(
  operation: PrincipalScopedOperation<Id, PrincipalKinds> & OAuthOperationPolicy<PrincipalKinds>
): PrincipalScopedOperation<Id, PrincipalKinds> & OAuthOperationPolicy<PrincipalKinds> {
  if (operation.principalKinds.length === 0) {
    throw new Error(`Operation ${operation.id} must allow at least one principal kind`)
  }
  if (new Set(operation.principalKinds).size !== operation.principalKinds.length) {
    throw new Error(`Operation ${operation.id} declares duplicate principal kinds`)
  }
  assertOperationCapability(operation)
  assertOperationOAuthPolicy(operation)
  assertOperationOrganizationApiKeyPolicy(operation)
  Object.freeze(operation.principalKinds)
  Object.freeze(operation)
  return operation
}

/**
 * Narrows a principal to the kinds its operation names.
 *
 * A mismatch throws a plain invariant error, not a `forbidden` one, and the
 * distinction is deliberate: a principal-scoped operation is reachable from a
 * single authenticating surface whose adapter can only ever construct the kinds
 * the operation names, so a mismatch is a wiring bug rather than a refusal any
 * caller can provoke. Rendering it as a `403` would publish a wire status no
 * request can reach — and a codeless one, since the closed
 * `FORBIDDEN_DETAIL_CODES` vocabulary describes remedies a caller can act on.
 */
export function assertOperationPrincipal<O extends PrincipalScopedOperation>(
  principal: Principal,
  operation: O
): asserts principal is Extract<Principal, { kind: O['principalKinds'][number] }> {
  if (!operation.principalKinds.some((kind) => kind === principal.kind)) {
    throw new Error(
      `Operation ${operation.id} reached by principal kind ${principal.kind}, which its policy does not name`
    )
  }
  requireOAuthOperationScope(principal, operation)
}

export interface OperationUseCase<O extends ApplicationOperation, I, R> {
  readonly operation: O
  /** Static domain delegation audience; absent means this use case is not a private Copilot route. */
  readonly delegationAudience?: string
  execute(args: {
    principal: Principal
    input: I
    request?: OrchestrationRequestContext
  }): Promise<R>
  /**
   * Runs everything {@link execute} does up to and including resource
   * authorization, then stops — allowed-principal check, canonical load,
   * asserted-scope comparison, current workspace access check, resource access
   * check — but not the business transaction, the audit projection, or the
   * after-success effects.
   *
   * It exists for one caller: a surface that must answer *"would this principal
   * be allowed?"* without causing what the answer would cause. `HEAD` on a route
   * whose `GET` is not safe is that surface — see the `headSafe` option on the
   * v2 route builders for why answering it any earlier leaks an existence
   * oracle.
   *
   * Optional because most use cases have no such caller; the v2 builders reject
   * a `headSafe: false` route that omits it at definition time.
   */
  authorize?(args: {
    principal: Principal
    input: I
    request?: OrchestrationRequestContext
  }): Promise<void>
}

/**
 * An operation Chat can reach says whether it returns stored content; one it cannot reach says
 * nothing, so the field always means a reviewed answer. Test fixtures escape type-checking, so
 * this is enforced where operations are minted too.
 */
export function assertContentDeliveryDeclaration(
  operation: ApplicationOperation,
  delegatedServices: readonly string[]
): void {
  const admitsCopilot = delegatedServices.includes('copilot')
  if (
    admitsCopilot &&
    operation.contentDelivery !== 'sourced' &&
    operation.contentDelivery !== 'none'
  ) {
    throw new Error(
      `Operation ${operation.id} admits Copilot but does not declare contentDelivery; name 'sourced' or 'none'`
    )
  }
  if (!admitsCopilot && operation.contentDelivery !== undefined) {
    throw new Error(`Operation ${operation.id} declares contentDelivery without admitting Copilot`)
  }
}
