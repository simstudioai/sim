import { db } from '@sim/db'
import { oauthClient } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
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
  return client.redirectUris.some((uri) => RULE.deniedBy(config, uri))
}

/** Throws the `oauth_apps.client` refusal when {@link isOAuthClientDenied}. */
export async function assertOAuthClientAllowed(
  config: PermissionGroupConfig | null,
  clientId: string,
  executor?: DbOrTx
): Promise<void> {
  if (await isOAuthClientDenied(config, clientId, executor)) refuseCapability('oauth_apps.client')
}
