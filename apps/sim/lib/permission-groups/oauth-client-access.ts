import { db } from '@sim/db'
import { oauthClient } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import { getMcpOauthRedirectUrl } from '@/lib/mcp/oauth/redirect-url'
import { CAPABILITY_RULES, refuseCapability } from '@/lib/permission-groups/capabilities'
import {
  noteExemptionUse,
  type PermissionAccess,
} from '@/lib/permission-groups/exemption-use.server'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'

const logger = createLogger('OAuthClientAccess')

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
 * {@link isOAuthClientDenied} for a check that refuses: when only the person's exemption lets the
 * app through, that use is noted. Noting it needs a read of its own, which the caller neither waits
 * for nor fails with.
 */
export async function isOAuthClientRefused(
  { config, lifted }: PermissionAccess,
  clientId: string,
  executor?: DbOrTx
): Promise<boolean> {
  if (await isOAuthClientDenied(config, clientId, executor)) return true
  if (lifted) {
    void isOAuthClientDenied(lifted.config, clientId).then(
      (isDenied) => {
        if (isDenied) noteExemptionUse({ group: lifted, restriction: 'oauth_apps.client' })
      },
      (error) =>
        logger.error('Failed to read the app an exemption let through', { error, clientId })
    )
  }
  return false
}

/** Throws the `oauth_apps.client` refusal when {@link isOAuthClientRefused}. */
export async function assertOAuthClientAllowed(
  access: PermissionAccess,
  clientId: string,
  executor?: DbOrTx
): Promise<void> {
  if (await isOAuthClientRefused(access, clientId, executor)) refuseCapability('oauth_apps.client')
}
