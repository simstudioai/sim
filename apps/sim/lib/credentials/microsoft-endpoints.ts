import { getErrorMessage } from '@sim/utils/errors'
import { env } from '@/lib/core/config/env'
import {
  MICROSOFT_CLOUD_IDS,
  MICROSOFT_CLOUDS,
  type MicrosoftCloudId,
} from '@/lib/credentials/microsoft-clouds'

/**
 * The Microsoft endpoints a deployment's member connections use: the Microsoft cloud its tenant
 * lives in (`MICROSOFT_CLOUD`, `global` when unset) and, for a single-tenant Entra app, the tenant
 * to sign in to (`MICROSOFT_TENANT_ID`). With neither set, URLs use the global cloud and the
 * multi-tenant `/common` or `/organizations` authority.
 *
 * @see https://learn.microsoft.com/en-us/graph/deployments
 * @see https://learn.microsoft.com/en-us/entra/identity-platform/authentication-national-cloud
 */

/** A tenant GUID, or a verified domain such as `contoso.onmicrosoft.com`. */
const TENANT_ID_PATTERN =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})$/i

/** The Microsoft cloud this deployment's tenant lives in. Throws on a value Sim doesn't know. */
export function getDeploymentMicrosoftCloud(): MicrosoftCloudId {
  const configured = env.MICROSOFT_CLOUD?.trim()
  if (!configured) return 'global'
  if (!(MICROSOFT_CLOUD_IDS as readonly string[]).includes(configured)) {
    throw new Error(
      `MICROSOFT_CLOUD must be one of ${MICROSOFT_CLOUD_IDS.join(', ')}; got "${configured}"`
    )
  }
  return configured as MicrosoftCloudId
}

/**
 * The tenant a single-tenant Entra app signs in to, or `undefined` when the deployment uses a
 * multi-tenant app. Throws on a value that is neither a tenant GUID nor a domain.
 */
function getDeploymentMicrosoftTenant(): string | undefined {
  const configured = env.MICROSOFT_TENANT_ID?.trim()
  if (!configured) return undefined
  if (!TENANT_ID_PATTERN.test(configured)) {
    throw new Error(
      'MICROSOFT_TENANT_ID must be a tenant ID (a GUID) or a verified domain such as contoso.onmicrosoft.com'
    )
  }
  return configured
}

/**
 * Why the deployment's Microsoft settings are unusable, or `null` when they are valid. Sign-in
 * setup checks this so a mistyped cloud or tenant switches off Microsoft alone, not every other
 * sign-in method.
 */
export function microsoftConfigurationError(): string | null {
  try {
    getDeploymentMicrosoftCloud()
    getDeploymentMicrosoftTenant()
    return null
  } catch (error) {
    return getErrorMessage(error)
  }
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
