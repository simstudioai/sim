import type { ServiceAccountProviderId } from '@/components/integrations/connect-service-account-modal'
import {
  getClientCredentialAccountDescriptor,
  isClientCredentialAccountProviderId,
} from '@/lib/credentials/client-credential-accounts/descriptors'
import { isDatabaseConnectionProviderId } from '@/lib/credentials/database-connections/descriptors'
import {
  getTokenServiceAccountDescriptor,
  isTokenServiceAccountProviderId,
  SNOWFLAKE_SERVICE_ACCOUNT_PROVIDER_ID,
} from '@/lib/credentials/token-service-accounts/descriptors'
import {
  ATLASSIAN_SERVICE_ACCOUNT_PROVIDER_ID,
  AWS_SERVICE_ACCOUNT_PROVIDER_ID,
  DATABRICKS_SERVICE_ACCOUNT_PROVIDER_ID,
  GOOGLE_SERVICE_ACCOUNT_PROVIDER_ID,
  MICROSOFT_APP_SERVICE_ACCOUNT_PROVIDER_ID,
  OCI_API_KEY_SERVICE_ACCOUNT_PROVIDER_ID,
  ORACLE_DATABASE_SERVICE_ACCOUNT_PROVIDER_ID,
  SLACK_CUSTOM_BOT_PROVIDER_ID,
} from '@/lib/oauth/types'

/**
 * Narrows a runtime provider-id string to the {@link ServiceAccountProviderId}
 * union. Anything outside the union is unsupported by
 * `ConnectServiceAccountModal`.
 *
 * Lives here rather than beside the integration catalog so callers that only
 * need the predicate — not a slug — avoid pulling in `integrations.json` and
 * the `OAUTH_PROVIDERS` walk.
 */
export function asServiceAccountProviderId(
  value: string | undefined
): ServiceAccountProviderId | undefined {
  if (
    value === GOOGLE_SERVICE_ACCOUNT_PROVIDER_ID ||
    value === ATLASSIAN_SERVICE_ACCOUNT_PROVIDER_ID ||
    value === SLACK_CUSTOM_BOT_PROVIDER_ID ||
    value === OCI_API_KEY_SERVICE_ACCOUNT_PROVIDER_ID ||
    value === ORACLE_DATABASE_SERVICE_ACCOUNT_PROVIDER_ID ||
    value === AWS_SERVICE_ACCOUNT_PROVIDER_ID ||
    value === DATABRICKS_SERVICE_ACCOUNT_PROVIDER_ID ||
    value === MICROSOFT_APP_SERVICE_ACCOUNT_PROVIDER_ID ||
    isDatabaseConnectionProviderId(value) ||
    isTokenServiceAccountProviderId(value) ||
    isClientCredentialAccountProviderId(value)
  ) {
    return value
  }
  return undefined
}

/**
 * Whether a string is itself a service-account provider id
 * (`slack-custom-bot`, `notion-service-account`, …) rather than an OAuth
 * provider value.
 *
 * Note this asks what the id *is*, not whether the named integration happens
 * to offer a service-account flow: `slack` is an OAuth provider value and
 * returns false even though Slack also supports a custom bot.
 */
export function isServiceAccountProviderId(value: string): boolean {
  return asServiceAccountProviderId(value.toLowerCase().trim()) !== undefined
}

/**
 * The block type that owns a service-account provider's setup surface, or
 * `null` when it is independent of block visibility. Custom Slack bots belong
 * to `slack_v2`, so its kill switch is honored without making the released bot
 * flow depend on a preview reveal.
 */
export function getServiceAccountGatingBlockType(providerId: string): string | null {
  return providerId === SLACK_CUSTOM_BOT_PROVIDER_ID ? 'slack_v2' : null
}

/**
 * Vendor-accurate noun for the credential a service-account provider collects
 * ("private app token", "server-to-server app", …), for connect-control labels
 * and agent-facing discovery. Token-paste and client-credential providers name
 * their own; bespoke providers (Google JSON key, Atlassian token) fall back to
 * the generic "service account". Single source shared by the connect hook and
 * the VFS catalog so the wording can't drift.
 */
export function getServiceAccountConnectNoun(providerId: string): string {
  if (providerId === SLACK_CUSTOM_BOT_PROVIDER_ID) return 'custom bot'
  if (providerId === OCI_API_KEY_SERVICE_ACCOUNT_PROVIDER_ID) return 'API key'
  if (
    providerId === ORACLE_DATABASE_SERVICE_ACCOUNT_PROVIDER_ID ||
    isDatabaseConnectionProviderId(providerId)
  )
    return 'database connection'
  if (providerId === AWS_SERVICE_ACCOUNT_PROVIDER_ID) return 'AWS credential'
  if (providerId === DATABRICKS_SERVICE_ACCOUNT_PROVIDER_ID) return 'Databricks connection'
  if (providerId === MICROSOFT_APP_SERVICE_ACCOUNT_PROVIDER_ID) return 'Microsoft app credential'
  if (providerId === SNOWFLAKE_SERVICE_ACCOUNT_PROVIDER_ID) return 'Snowflake connection'
  const descriptor =
    getTokenServiceAccountDescriptor(providerId) ?? getClientCredentialAccountDescriptor(providerId)
  return descriptor?.connectNoun ?? 'service account'
}

/** These provider credentials represent individual members in organization Search. */
export const PERSONAL_ORGANIZATION_SERVICE_ACCOUNT_PROVIDER_IDS = [
  'jama-service-account',
  'flow-service-account',
] as const

export function isPersonalOrganizationServiceAccount(
  providerId: string | null | undefined
): boolean {
  return PERSONAL_ORGANIZATION_SERVICE_ACCOUNT_PROVIDER_IDS.some((id) => id === providerId)
}
