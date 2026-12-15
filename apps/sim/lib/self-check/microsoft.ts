import {
  getMicrosoftCloudProblem,
  getMicrosoftTenantProblem,
  hasEnvCapabilityValue,
} from '@sim/deployment-config/env-capabilities'
import { MICROSOFT_CLOUD_IDS } from '@sim/deployment-config/microsoft-clouds'
import { env } from '@/lib/core/config/env'
import {
  getDeploymentMicrosoftCloud,
  getDeploymentMicrosoftTenant,
  microsoftGraphUrl,
  microsoftLoginOrigin,
  microsoftOAuthEndpoints,
  readAadstsCode,
} from '@/lib/credentials/microsoft-endpoints'
import { type CheckOutcome, failedWith, timed } from '@/lib/self-check/outcome'
import type { SelfCheckResult } from '@/lib/self-check/types'

const MICROSOFT_TIMEOUT_MS = 5_000

/**
 * What to fix for the Entra errors a misconfigured deployment gets from an app-only sign-in, by
 * the setting at fault. `entraFailureMessage` words the same codes for a saved app credential.
 * @see https://learn.microsoft.com/en-us/entra/identity-platform/reference-error-codes
 */
const SIGN_IN_FIXES: Readonly<Record<number, string>> = {
  90002:
    'MICROSOFT_TENANT_ID is not a tenant in this Microsoft cloud: check it and MICROSOFT_CLOUD',
  700016:
    'MICROSOFT_CLIENT_ID is not an app in this tenant: check it, MICROSOFT_TENANT_ID and MICROSOFT_CLOUD',
  7000215: "MICROSOFT_CLIENT_SECRET is wrong: use the secret's Value, not its Secret ID",
  7000222: 'MICROSOFT_CLIENT_SECRET has expired: create a new one',
  7000112: 'the app registration is disabled in the tenant',
}

/**
 * Entra errors that leave member connections working, so the check warns instead of failing:
 * AADSTS53003 is a Conditional Access policy on app-only tokens, which Entra answers before it
 * judges the client ID and secret; AADSTS7000229 is an app with no service principal in the
 * tenant yet, which the first admin consent creates.
 */
const SIGN_IN_WARNINGS: Readonly<Record<number, string>> = {
  53003:
    'a Conditional Access policy blocks app-only sign-in, so MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET could not be checked',
  7000229:
    'the app has no service principal in the tenant yet: grant admin consent, which creates it',
}

/**
 * A request to Microsoft that failed before any answer. The cause goes to the app log; the report
 * names only which service and the setting that picks its host.
 */
function unreachable(service: string, error: unknown): CheckOutcome {
  failedWith('microsoft', error)
  return {
    status: 'fail',
    detail: `could not reach Microsoft ${service} for MICROSOFT_CLOUD=${getDeploymentMicrosoftCloud()}: allow outbound HTTPS to it; see app logs`,
  }
}

/** Any HTTP answer means the host is reachable; the body is never read. */
async function reach(url: string, service: string): Promise<CheckOutcome | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(MICROSOFT_TIMEOUT_MS) })
    await response.body?.cancel()
    return null
  } catch (error) {
    return unreachable(service, error)
  }
}

/**
 * Signs in as the app with the client-credentials grant, which checks the tenant, the cloud, the
 * client ID and the secret together. The token is discarded: it carries only the application
 * permissions the app was granted, and none are needed.
 */
async function signInAsApp(clientId: string, clientSecret: string): Promise<CheckOutcome | null> {
  let response: Response
  try {
    response = await fetch(microsoftOAuthEndpoints('organizations').tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: clientSecret,
        scope: microsoftGraphUrl('/.default'),
      }),
      // A secret must never follow a redirect off the Entra host.
      redirect: 'error',
      signal: AbortSignal.timeout(MICROSOFT_TIMEOUT_MS),
    })
  } catch (error) {
    return unreachable('sign-in', error)
  }
  if (response.ok) {
    await response.body?.cancel()
    return null
  }
  const aadsts = readAadstsCode(await response.json().catch(() => ({})))
  const warning = aadsts ? SIGN_IN_WARNINGS[aadsts] : undefined
  if (warning) return { status: 'warn', detail: `${warning} (AADSTS${aadsts})` }
  if (response.status >= 500) {
    return { status: 'fail', detail: `Microsoft sign-in is unavailable (HTTP ${response.status})` }
  }
  if (!aadsts) {
    return { status: 'fail', detail: `Microsoft refused the app sign-in (HTTP ${response.status})` }
  }
  return {
    status: 'fail',
    detail: `${SIGN_IN_FIXES[aadsts] ?? 'Microsoft refused the app sign-in'} (AADSTS${aadsts})`,
  }
}

/**
 * Checks the Microsoft app that member connections (Outlook, Teams, SharePoint and the rest) sign
 * in with, before anyone tries to connect: the cloud and tenant settings are valid, the app signs
 * in to its tenant, and Microsoft Graph is reachable. Without `MICROSOFT_TENANT_ID` (a
 * multi-tenant app) there is no tenant to sign in to, so only reachability is checked.
 */
export function checkMicrosoft(): Promise<SelfCheckResult> {
  return timed('microsoft', async () => {
    const hasClientId = hasEnvCapabilityValue(env, 'MICROSOFT_CLIENT_ID')
    const hasClientSecret = hasEnvCapabilityValue(env, 'MICROSOFT_CLIENT_SECRET')
    if (!hasClientId && !hasClientSecret) return { status: 'skip', detail: 'not configured' }
    if (!hasClientId || !hasClientSecret) {
      return {
        status: 'fail',
        detail: 'MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET must both be set',
      }
    }
    // The report never repeats the configured value, which may be a URL.
    if (getMicrosoftCloudProblem(env)) {
      return {
        status: 'fail',
        detail: `MICROSOFT_CLOUD must be one of ${MICROSOFT_CLOUD_IDS.join(', ')}`,
      }
    }
    const tenantProblem = getMicrosoftTenantProblem(env)
    if (tenantProblem) return { status: 'fail', detail: tenantProblem }

    const hasTenant = Boolean(getDeploymentMicrosoftTenant())
    const signIn = hasTenant
      ? await signInAsApp(env.MICROSOFT_CLIENT_ID ?? '', env.MICROSOFT_CLIENT_SECRET ?? '')
      : await reach(
          `${microsoftLoginOrigin()}/organizations/v2.0/.well-known/openid-configuration`,
          'sign-in'
        )
    if (signIn?.status === 'fail') return signIn
    const graph = await reach(microsoftGraphUrl('/v1.0/'), 'Graph')
    if (graph) return graph
    if (signIn) return signIn
    return {
      status: 'pass',
      detail: hasTenant
        ? 'the app signed in to its tenant and reached Microsoft Graph'
        : 'reached Microsoft sign-in and Graph; set MICROSOFT_TENANT_ID to also check the client ID and secret',
    }
  })
}
