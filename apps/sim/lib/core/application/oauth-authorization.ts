import {
  isReadOnlyApiKeyPrincipal,
  type PersonalApiKeyPrincipal,
  type Principal,
} from '@sim/auth/principal'
import {
  generalApiScope,
  isGeneralApiScope,
  PERSONAL_API_KEY_SCOPES,
  type PersonalApiKeyScope,
} from '@sim/db/personal-api-key-scopes'
import { READ_ONLY_API_KEY_DENIED } from '@/lib/api-key/policy-messages'
import {
  OAUTH_API_READ_SCOPE,
  OAUTH_API_WRITE_SCOPE,
  OAUTH_SEARCH_READ_SCOPE,
  type OAuthApiScope,
  oauthScopeSatisfies,
} from '@/lib/auth/oauth-provider'
import { delegatedApiScopes } from '@/lib/core/application/delegated-api-scopes'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import type { ApplicationOperation } from '@/lib/core/application/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'

export class InsufficientScopeError extends ForbiddenOperationError {
  constructor(readonly requiredScope: OAuthApiScope) {
    super('INSUFFICIENT_SCOPE', `This operation requires the ${requiredScope} scope`)
    this.name = 'InsufficientScopeError'
  }
}

/**
 * A read-only API key reached an operation its `api:read` grant does not cover.
 * Not an {@link InsufficientScopeError}: an API key cannot step up to another
 * scope, so the refusal must not carry an OAuth `insufficient_scope` challenge.
 */
export class ReadOnlyApiKeyError extends ForbiddenOperationError {
  constructor() {
    super('READ_ONLY_API_KEY', READ_ONLY_API_KEY_DENIED)
    this.name = 'ReadOnlyApiKeyError'
  }
}

/**
 * A personal API key reached an operation none of its scopes cover. Like
 * {@link ReadOnlyApiKeyError}, it carries no OAuth challenge: a key's scopes are
 * fixed when it is created.
 */
export class ApiKeyScopeError extends ForbiddenOperationError {
  constructor(required: readonly PersonalApiKeyScope[]) {
    super(
      'API_KEY_SCOPE_REQUIRED',
      `This API key does not have the ${required.join(' or ')} scope this operation needs. Create a key that includes it.`
    )
    this.name = 'ApiKeyScopeError'
  }
}

/** What a read-only workspace API key is granted: the operations an `api:read` OAuth token reaches. */
const READ_ONLY_API_KEY_SCOPES = [OAUTH_API_READ_SCOPE] as const

export class OAuthAccessTokenExpiredError extends OrchestrationError {
  constructor() {
    super('unauthorized', 'OAuth access token has expired')
    this.name = 'OAuthAccessTokenExpiredError'
  }
}

/**
 * Enforces the client's grant independently of workspace membership and HTTP method: an OAuth
 * token's scopes, a personal API key's own, a read-only workspace key's `api:read`, or those
 * {@link withDelegatedApiScopes} grants a delegated principal. A delegated principal may still reach
 * an operation that declares no scope, which is internal; a read-only key may not, since nothing says
 * that operation only reads.
 */
export function requireOAuthOperationScope(
  principal: Principal,
  operation: ApplicationOperation
): void {
  if (principal.kind === 'personal_api_key') {
    requirePersonalApiKeyScope(principal, operation)
    return
  }
  const granted = grantedApiScopes(principal)
  if (!granted) return
  if (isReadOnlyApiKeyPrincipal(principal)) {
    if (!operation.oauthScope || !oauthScopeSatisfies(granted, operation.oauthScope)) {
      throw new ReadOnlyApiKeyError()
    }
    return
  }
  if (principal.kind === 'oauth_access_token') {
    if (principal.expiresAt.getTime() <= Date.now()) throw new OAuthAccessTokenExpiredError()
    if (!operation.oauthScope) {
      throw new Error(`Operation ${operation.id} has no OAuth scope policy`)
    }
  }
  if (operation.oauthScope && !oauthScopeSatisfies(granted, operation.oauthScope)) {
    throw new InsufficientScopeError(operation.oauthScope)
  }
}

/** The scopes a personal key holds; see {@link PersonalApiKeyPrincipal.scopes} for an absent list. */
function heldPersonalApiKeyScopes({
  access,
  scopes,
}: PersonalApiKeyPrincipal): readonly PersonalApiKeyScope[] {
  return scopes ?? [generalApiScope(access)]
}

/** The scopes that admit a personal key to `operation`: its own list, or the General API scope it needs. */
function acceptedPersonalApiKeyScopes(
  operation: ApplicationOperation
): readonly PersonalApiKeyScope[] {
  if (operation.personalApiKeyScopes) return operation.personalApiKeyScopes
  return operation.oauthScope === OAUTH_API_READ_SCOPE ||
    operation.oauthScope === OAUTH_SEARCH_READ_SCOPE
    ? [OAUTH_API_READ_SCOPE]
    : [OAUTH_API_WRITE_SCOPE]
}

/** Whether `held` satisfies `scope`. `api:write` includes `api:read`; nothing else implies anything. */
function personalApiKeyScopeSatisfies(
  held: readonly PersonalApiKeyScope[],
  scope: PersonalApiKeyScope
): boolean {
  return (
    held.includes(scope) || (scope === OAUTH_API_READ_SCOPE && held.includes(OAUTH_API_WRITE_SCOPE))
  )
}

/** Whether any scope the key holds covers `operation`. */
export function admitsPersonalApiKey(
  principal: PersonalApiKeyPrincipal,
  operation: ApplicationOperation
): boolean {
  const held = heldPersonalApiKeyScopes(principal)
  return acceptedPersonalApiKeyScopes(operation).some((scope) =>
    personalApiKeyScopeSatisfies(held, scope)
  )
}

function requirePersonalApiKeyScope(
  principal: PersonalApiKeyPrincipal,
  operation: ApplicationOperation
): void {
  if (admitsPersonalApiKey(principal, operation)) return
  const held = heldPersonalApiKeyScopes(principal)
  const accepted = acceptedPersonalApiKeyScopes(operation)
  if (held.includes(OAUTH_API_READ_SCOPE) && accepted.includes(OAUTH_API_WRITE_SCOPE)) {
    throw new ReadOnlyApiKeyError()
  }
  throw new ApiKeyScopeError(accepted)
}

/**
 * Whether a personal key reaches `operation` only with a Search or Assistant scope, which an
 * organization grants to chosen people rather than through its rule for personal keys.
 */
export function usesSearchApi(operation: ApplicationOperation): boolean {
  return !acceptedPersonalApiKeyScopes(operation).some(isGeneralApiScope)
}

/**
 * Holds a change no scoped operation guards — an internal operation, or one authorized outside the
 * operation layer — to the current {@link withDelegatedApiScopes} grant. Outside a grant it allows.
 */
export function requireDelegatedApiScope(scope: OAuthApiScope): void {
  const granted = delegatedApiScopes()
  if (granted && !oauthScopeSatisfies(granted, scope)) throw new InsufficientScopeError(scope)
}

const API_SCOPES: readonly OAuthApiScope[] = [
  OAUTH_API_READ_SCOPE,
  OAUTH_API_WRITE_SCOPE,
  OAUTH_SEARCH_READ_SCOPE,
]

/**
 * The API scopes a credential can reach, as `/api/v2/meta` reports them: each scope
 * {@link requireOAuthOperationScope} would let it through, so `api:write` reports the
 * `api:read` it implies and either reports `search:read`. A credential no grant bounds,
 * such as a workspace write key, reaches every one. A personal key reports only its own scopes and
 * the `api:read` its `api:write` includes.
 */
export function credentialApiScopes(principal: Principal): (OAuthApiScope | PersonalApiKeyScope)[] {
  if (principal.kind === 'personal_api_key') {
    const held = heldPersonalApiKeyScopes(principal)
    return PERSONAL_API_KEY_SCOPES.filter((scope) => personalApiKeyScopeSatisfies(held, scope))
  }
  const granted = grantedApiScopes(principal)
  if (!granted) return [...API_SCOPES]
  return API_SCOPES.filter((scope) => oauthScopeSatisfies(granted, scope))
}

function grantedApiScopes(principal: Principal): readonly string[] | undefined {
  switch (principal.kind) {
    case 'oauth_access_token':
      return principal.scopes
    case 'workspace_api_key':
      return principal.access === 'read' ? READ_ONLY_API_KEY_SCOPES : undefined
    case 'delegated':
    case 'resource_delegated':
    case 'organization_delegated':
      return delegatedApiScopes()
    /** Bounded by its own organization scopes instead, which admission and the organization funnel check. */
    case 'organization_api_key':
      return undefined
    default:
      return undefined
  }
}
