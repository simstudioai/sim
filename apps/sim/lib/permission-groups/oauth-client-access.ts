import { db } from '@sim/db'
import { oauthClient } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import { SIM_CLI_CLIENT_ID } from '@/lib/auth/oauth-provider'
import type { DbOrTx } from '@/lib/db/types'
import { getMcpOauthRedirectUrl } from '@/lib/mcp/oauth/redirect-url'
import {
  CAPABILITY_RULES,
  capabilityDeniedBy,
  refuseCapability,
} from '@/lib/permission-groups/capabilities'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'

const RULE = CAPABILITY_RULES['oauth_apps.client']

/**
 * Whether `config` refuses the OAuth app `clientId`, judged by every callback it
 * registered and the name it registered.
 *
 * Reads the client only when the group restricts apps, so an organization
 * without the policy pays nothing per request. The Sim CLI is judged like any
 * other app, as a command-line app, on top of `cli.use`: it is a public client
 * with loopback callbacks, so any local program can present its client id. A
 * client with no row or no callbacks is refused while a restriction is set,
 * since nothing about it can be allowed.
 *
 * Sim's own MCP callback passes any list that allows at least one app: it is
 * where Sim receives the code when a workspace connects an MCP server Sim
 * hosts, such as Sim Search, so no outside app receives a code sent there. The
 * member who starts that sign-in can still read the code, as with any allowed
 * web callback, so an empty list, which allows no app, refuses it too.
 */
export async function isOAuthClientDenied(
  config: PermissionGroupConfig | null,
  clientId: string,
  executor: DbOrTx = db
): Promise<boolean> {
  if (!config || config.allowedOAuthApps === null) return false
  return oauthClientDeniedBy(config, await loadOAuthClientRegistration(clientId, executor))
}

/** What an OAuth client registered that its allow-list decision reads. */
interface OAuthClientRegistration {
  clientId: string
  redirectUris: string[]
  name: string | null
}

/** What `clientId` registered, `null` when there is no such client. */
export async function loadOAuthClientRegistration(
  clientId: string,
  executor: DbOrTx = db
): Promise<OAuthClientRegistration | null> {
  const [client] = await executor
    .select({
      clientId: oauthClient.clientId,
      redirectUris: oauthClient.redirectUris,
      name: oauthClient.name,
    })
    .from(oauthClient)
    .where(eq(oauthClient.clientId, clientId))
    .limit(1)
  return client ?? null
}

/** {@link isOAuthClientDenied} for a client whose registration is already loaded. */
export function oauthClientDeniedBy(
  config: PermissionGroupConfig | null,
  client: OAuthClientRegistration | null
): boolean {
  if (!config || config.allowedOAuthApps === null) return false
  if (!client?.redirectUris.length) return true
  const ownCallback = config.allowedOAuthApps.length > 0 ? getMcpOauthRedirectUrl() : null
  return client.redirectUris.some(
    (redirectUri) =>
      redirectUri !== ownCallback &&
      RULE.deniedBy(config, { redirectUri, clientId: client.clientId, clientName: client.name })
  )
}

/**
 * Refuses an OAuth token of the app `clientId` under `config`: when the group withholds connected
 * apps, then CLI use for a token the Sim CLI holds, then this app. Every surface that admits OAuth
 * tokens asks on each request, because a consent already on file skips the consent page and a
 * refresh token keeps minting access tokens for a month: withdrawing any of the three has to stop
 * the credential in use, not only the next grant.
 *
 * permission-group-enforced: oauth_apps.use, cli.use, oauth_apps.client — one rule for every request made with an OAuth token.
 */
export async function requireOAuthAppAllowed(
  config: PermissionGroupConfig | null,
  clientId: string,
  executor?: DbOrTx
): Promise<void> {
  if (capabilityDeniedBy('oauth_apps.use', config)) refuseCapability('oauth_apps.use')
  if (clientId === SIM_CLI_CLIENT_ID && capabilityDeniedBy('cli.use', config))
    refuseCapability('cli.use')
  if (await isOAuthClientDenied(config, clientId, executor)) refuseCapability('oauth_apps.client')
}
