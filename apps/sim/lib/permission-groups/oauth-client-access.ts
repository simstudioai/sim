import { db } from '@sim/db'
import { oauthClient } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import { getMcpOauthRedirectUrl } from '@/lib/mcp/oauth/client-metadata'
import { CAPABILITY_RULES, refuseCapability } from '@/lib/permission-groups/capabilities'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'

const RULE = CAPABILITY_RULES['oauth_apps.client']

/**
 * Whether `config` refuses the OAuth app `clientId`, judged by every callback it
 * registered.
 *
 * Reads the client only when the group restricts apps, so an organization
 * without the policy pays nothing per request. The Sim CLI is judged like any
 * other app, as a command-line app, on top of `cli.use`: it is a public client
 * with loopback callbacks, so any local program can present its client id. A
 * client with no row or no callbacks is refused while a restriction is set,
 * since nothing about it can be allowed.
 *
 * Sim's own MCP callback is never judged: it is where Sim receives the code
 * when a workspace connects an MCP server hosted by Sim, such as Sim Search.
 * Only Sim can redeem a code sent there, so the list, which governs outside
 * apps, has nothing to decide about it.
 */
export async function isOAuthClientDenied(
  config: PermissionGroupConfig | null,
  clientId: string,
  executor: DbOrTx = db
): Promise<boolean> {
  if (!config) return false
  if (config.allowedOAuthApps === null) return false
  const [client] = await executor
    .select({ redirectUris: oauthClient.redirectUris })
    .from(oauthClient)
    .where(eq(oauthClient.clientId, clientId))
    .limit(1)
  if (!client?.redirectUris.length) return true
  const ownCallback = getMcpOauthRedirectUrl()
  return client.redirectUris.some((uri) => uri !== ownCallback && RULE.deniedBy(config, uri))
}

/** Throws the `oauth_apps.client` refusal when {@link isOAuthClientDenied}. */
export async function assertOAuthClientAllowed(
  config: PermissionGroupConfig | null,
  clientId: string,
  executor?: DbOrTx
): Promise<void> {
  if (await isOAuthClientDenied(config, clientId, executor)) refuseCapability('oauth_apps.client')
}
