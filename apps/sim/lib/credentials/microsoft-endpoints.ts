import {
  getMicrosoftCloudProblem,
  getMicrosoftConfigurationProblem,
  getMicrosoftTenantProblem,
} from '@sim/deployment-config/env-capabilities'
import { MICROSOFT_CLOUDS, type MicrosoftCloudId } from '@sim/deployment-config/microsoft-clouds'
import { env } from '@/lib/core/config/env'

/**
 * The Microsoft endpoints a deployment's member connections use: the Microsoft cloud its tenant
 * lives in (`MICROSOFT_CLOUD`, `global` when unset) and, for a single-tenant Entra app, the tenant
 * to sign in to (`MICROSOFT_TENANT_ID`). With neither set, URLs use the global cloud and the
 * multi-tenant `/common` or `/organizations` authority. Both settings are validated by the rules
 * the integration catalog applies, in `@sim/deployment-config`.
 *
 * @see https://learn.microsoft.com/en-us/graph/deployments
 * @see https://learn.microsoft.com/en-us/entra/identity-platform/authentication-national-cloud
 */

/**
 * The Microsoft cloud this deployment's tenant lives in. Throws on a value Sim doesn't know; the
 * tenant setting is not consulted, since app credentials carry their own tenant.
 */
export function getDeploymentMicrosoftCloud(): MicrosoftCloudId {
  const problem = getMicrosoftCloudProblem(env)
  if (problem) throw new Error(problem)
  return (env.MICROSOFT_CLOUD?.trim() || 'global') as MicrosoftCloudId
}

/**
 * The tenant a single-tenant Entra app signs in to, or `undefined` when the deployment uses a
 * multi-tenant app. Throws on a value that is neither a tenant GUID nor a domain.
 */
export function getDeploymentMicrosoftTenant(): string | undefined {
  const problem = getMicrosoftTenantProblem(env)
  if (problem) throw new Error(problem)
  return env.MICROSOFT_TENANT_ID?.trim() || undefined
}

/**
 * Why the deployment's Microsoft settings are unusable, or `null` when they are valid. Sign-in
 * setup checks this so a mistyped cloud or tenant switches off Microsoft alone, not every other
 * sign-in method.
 */
export function microsoftConfigurationError(): string | null {
  return getMicrosoftConfigurationProblem(env)
}

/** The Entra sign-in origin of the deployment's cloud, such as `https://login.microsoftonline.us`. */
export function microsoftLoginOrigin(): string {
  return MICROSOFT_CLOUDS[getDeploymentMicrosoftCloud()].loginOrigin
}

/** The Microsoft Graph origin of the deployment's cloud, such as `https://graph.microsoft.us`. */
export function microsoftGraphOrigin(): string {
  return MICROSOFT_CLOUDS[getDeploymentMicrosoftCloud()].graphOrigin
}

/**
 * A Microsoft Graph URL in the deployment's cloud. `path` starts with the API version, such as
 * `/v1.0/me/messages`.
 */
export function microsoftGraphUrl(path: string): string {
  if (!path.startsWith('/')) {
    throw new Error(`Microsoft Graph paths start with "/": ${path}`)
  }
  return `${microsoftGraphOrigin()}${path}`
}

/**
 * Whether `url` is on the deployment's Microsoft Graph origin, the only host a Graph bearer token
 * may be sent to. An unparseable URL is not, and nothing is while the Microsoft settings are
 * invalid, so callers that only test a URL (such as another directory's paging) never throw.
 */
export function isMicrosoftGraphUrl(url: string | URL): boolean {
  if (microsoftConfigurationError() !== null) return false
  try {
    return new URL(url).origin === microsoftGraphOrigin()
  } catch {
    return false
  }
}

/**
 * The OAuth 2.0 v2 authorize and token URLs for member sign-in: at the configured tenant, or at
 * `fallback` (`common` or `organizations`, whichever authority the connection signs in at) for a
 * multi-tenant app.
 */
export function microsoftOAuthEndpoints(fallback: 'common' | 'organizations'): {
  authorizationUrl: string
  tokenUrl: string
} {
  const tenant = getDeploymentMicrosoftTenant()
  const authority = `${microsoftLoginOrigin()}/${tenant ? encodeURIComponent(tenant) : fallback}`
  return {
    authorizationUrl: `${authority}/oauth2/v2.0/authorize`,
    tokenUrl: `${authority}/oauth2/v2.0/token`,
  }
}

/**
 * The `iss` of a v2.0 ID token Entra issues to a user of tenant `tenantId` in the deployment's
 * cloud, as each cloud's OpenID configuration publishes it (`<login origin>/{tenantid}/v2.0`).
 */
export function microsoftIdTokenIssuer(tenantId: string): string {
  return `${microsoftLoginOrigin()}/${tenantId}/v2.0`
}

/** The signing keys of the deployment cloud's identity platform, for every tenant in it. */
export function microsoftJwksUrl(): string {
  return `${microsoftLoginOrigin()}/common/discovery/v2.0/keys`
}

/**
 * The OpenID Connect userinfo endpoint, served by the deployment cloud's Microsoft Graph, which
 * accepts only that cloud's access tokens.
 */
export function microsoftOidcUserInfoUrl(): string {
  return microsoftGraphUrl('/oidc/userinfo')
}

/**
 * Options for Better Auth's `microsoft` social provider that sign "Sign in with Microsoft" in at
 * the deployment's tenant, empty for a multi-tenant app so the provider keeps its `/common`
 * default. `null` outside the global cloud, where Sim offers no Microsoft sign-in: Better Auth's
 * stock profile lookup fetches the photo from the global Graph with the user's token on every
 * sign-in, which would send a national-cloud token out of its cloud, and Sim does not replace it.
 */
export function microsoftSignInProviderOptions(): { tenantId?: string } | null {
  if (microsoftConfigurationError() !== null) return null
  if (getDeploymentMicrosoftCloud() !== 'global') return null
  const tenant = getDeploymentMicrosoftTenant()
  return tenant ? { tenantId: tenant } : {}
}

/**
 * Tenants that are Microsoft's, not an organization's: the one Entra puts every personal account
 * in, and the domains those accounts use, with their country variants. The pattern covers more
 * countries than Microsoft uses, because missing one would admit every personal account. An
 * organization that owns such a domain names its tenant by GUID instead.
 */
const MICROSOFT_PERSONAL_ACCOUNTS_TENANT =
  /^(?:9188040d-6c67-4c5b-b112-36a304b66dad|(?:outlook|hotmail|live|msn|passport|windowslive)\.(?:com|[a-z]{2}|com?\.[a-z]{2}))$/i

/**
 * Whether only accounts of one organization's tenant, which the operator named, can sign in with
 * Microsoft. Personal accounts belong to nobody's tenant, and the shared authorities (`common`,
 * `organizations`, `consumers`) are not valid `MICROSOFT_TENANT_ID` values.
 */
export function isMicrosoftSignInLimitedToOwnTenant(): boolean {
  const tenant = microsoftSignInProviderOptions()?.tenantId
  return tenant !== undefined && !MICROSOFT_PERSONAL_ACCOUNTS_TENANT.test(tenant)
}

/** The `AADSTS` code of an Entra token-endpoint error response, when it carries one. */
export function readAadstsCode(payload: {
  error_codes?: unknown
  error_description?: unknown
}): number | undefined {
  if (Array.isArray(payload.error_codes) && typeof payload.error_codes[0] === 'number') {
    return payload.error_codes[0]
  }
  const match =
    typeof payload.error_description === 'string'
      ? /AADSTS(\d+)/.exec(payload.error_description)
      : null
  return match ? Number(match[1]) : undefined
}
