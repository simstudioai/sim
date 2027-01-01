import type { ReactNode } from 'react'

/**
 * Stable identifier for the Atlassian service account provider. Used as the
 * `providerId` on credential rows and as the `serviceAccountProviderId` on
 * Jira/Confluence service configs.
 */
export const ATLASSIAN_SERVICE_ACCOUNT_PROVIDER_ID = 'atlassian-service-account' as const

/**
 * Stable identifier for a Google service account credential (JSON key → JWT
 * token exchange). Used as the `providerId` on credential rows and the
 * `serviceAccountProviderId` on Google service configs.
 */
export const GOOGLE_SERVICE_ACCOUNT_PROVIDER_ID = 'google-service-account' as const

/** Stable identifier for an OCI API-key user-principal credential. */
export const OCI_API_KEY_SERVICE_ACCOUNT_PROVIDER_ID = 'oci-api-key-service-account' as const

/** Discriminator stored inside the encrypted OCI API signing-key secret blob. */
export const OCI_API_KEY_SERVICE_ACCOUNT_SECRET_TYPE = 'oci_api_signing_key_v1' as const

/** Registered credential-family owner for OCI API-key credentials. */
export const OCI_SERVICE_ID = 'oci' as const satisfies OAuthService

/**
 * Discriminator stored inside the encrypted Atlassian service account secret blob.
 */
export const ATLASSIAN_SERVICE_ACCOUNT_SECRET_TYPE = 'atlassian_service_account' as const

/**
 * Stable identifier for a reusable custom Slack bot credential — a
 * `service_account`-type credential whose encrypted blob holds the bring-your-own
 * app's signing secret + bot token + derived team_id/bot_user_id. Used as the
 * `providerId` on credential rows and the `serviceAccountProviderId` on the Slack
 * service config, so it folds into the same Slack credential dropdown.
 */
export const SLACK_CUSTOM_BOT_PROVIDER_ID = 'slack-custom-bot' as const

/** Discriminator stored inside the encrypted Slack custom bot secret blob. */
export const SLACK_CUSTOM_BOT_SECRET_TYPE = 'slack_custom_bot' as const

export const ORACLE_DATABASE_SERVICE_ACCOUNT_PROVIDER_ID = 'oracledb-service-account' as const

/** Saved PostgreSQL connection (host, port, database, user, password, SSL mode). */
export const POSTGRESQL_SERVICE_ACCOUNT_PROVIDER_ID = 'postgresql-service-account' as const

/** Saved MySQL connection (host, port, database, user, password, SSL mode). */
export const MYSQL_SERVICE_ACCOUNT_PROVIDER_ID = 'mysql-service-account' as const

/** Saved Microsoft SQL Server connection (host, port, database, login, password, TLS settings). */
export const MSSQL_SERVICE_ACCOUNT_PROVIDER_ID = 'mssql-service-account' as const

/** Saved AWS identity (access keys, an assumed role, or a keyless OIDC role) shared by every AWS block. */
export const AWS_SERVICE_ACCOUNT_PROVIDER_ID = 'aws-service-account' as const

/** Saved Databricks connection (PAT, service-principal secret, or keyless OIDC federation). */
export const DATABRICKS_SERVICE_ACCOUNT_PROVIDER_ID = 'databricks-service-account' as const

/**
 * Saved Microsoft Entra app-only credential (client secret, certificate, or keyless federated
 * credential), shared by the Microsoft services whose tools run without a signed-in user.
 */
export const MICROSOFT_APP_SERVICE_ACCOUNT_PROVIDER_ID = 'microsoft-app-service-account' as const

export type OAuthProvider =
  | 'todoist'
  | 'figma'
  | 'klaviyo'
  | 'qdrant'
  | 'iru'
  | 'miro'
  | 'expensify'
  | 'railway'
  | 'cbinsights'
  | 'splunk'
  | 'kalshi'
  | 'duo'
  | 'amplitude'
  | 'aws'
  | 'databricks'
  | 'oracledb'
  | 'postgresql'
  | 'mysql'
  | 'mssql'
  | 'oracle-epm'
  | 'oracle-fusion'
  | 'oracle-p6'
  | 'palantir-foundry'
  | 'github-repositories'
  | 'greenhouse'
  | 'github-app-installation'
  | 'google'
  | 'google-email'
  | 'google-drive'
  | 'google-docs'
  | 'google-sheets'
  | 'google-calendar'
  | 'google-contacts'
  | 'google-ads'
  | 'google-bigquery'
  | 'google-tasks'
  | 'google-vault'
  | 'google-forms'
  | 'google-groups'
  | 'google-meet'
  | 'google-workspace-admin'
  | 'google-chat'
  | 'vertex-ai'
  | 'x'
  | 'tiktok'
  | 'confluence'
  | 'airtable'
  | 'bitbucket'
  | 'notion'
  | 'jira'
  | 'atlassian-service-account'
  | 'box'
  | 'dropbox'
  | 'microsoft'
  | 'microsoft-ad'
  | 'microsoft-dataverse'
  | 'microsoft-excel'
  | 'microsoft-intune'
  | 'microsoft-onenote'
  | 'microsoft-planner'
  | 'microsoft-powerbi'
  | 'azure-data-explorer'
  | 'microsoft-teams'
  | 'microsoft-word'
  | 'outlook'
  | 'onedrive'
  | 'sharepoint'
  | 'clickup'
  | 'linear'
  | 'slack'
  | 'reddit'
  | 'trello'
  | 'wealthbox'
  | 'webflow'
  | 'asana'
  | 'attio'
  | 'pipedrive'
  | 'quickbooks'
  | 'ramp'
  | 'helpscout'
  | 'autodesk'
  | 'fivetran'
  | 'zoominfo'
  | 'sailpoint'
  | 'datadog'
  | 'crowdstrike'
  | 'vanta'
  | 'qualys'
  | 'paypal'
  | 'hubspot'
  | 'harmonic'
  | 'monaco'
  | 'roam'
  | 'coda'
  | 'gauge'
  | 'higgsfield'
  | 'thrive'
  | 'planetscale'
  | 'gong'
  | 'servicenow'
  | 'supabase'
  | 'infisical'
  | 'okta'
  | 'jumpcloud'
  | 'devin'
  | 'emailbison'
  | 'upstash'
  | 'algolia'
  | 'twilio'
  | 'azure_devops'
  | 'plane'
  | 'jotform'
  | 'mailgun'
  | 'logfire'
  | 'new_relic'
  | 'dynatrace'
  | 'tinybird'
  | 'convex'
  | 'jupyter'
  | 'grafana'
  | 'gitlab'
  | 'whatsapp'
  | 'netlify'
  | 'vercel'
  | 'typeform'
  | 'telegram'
  | 'stripe'
  | 'sentry'
  | 'rootly'
  | 'resend'
  | 'pagerduty'
  | 'lemlist'
  | 'granola'
  | 'grain'
  | 'fathom'
  | 'checkr'
  | 'calendly'
  | 'ashby'
  | 'flint'
  | 'reducto'
  | 'quiver'
  | 'pulse'
  | 'intercom'
  | 'fireflies'
  | 'freshdesk'
  | 'freshsales'
  | 'freshservice'
  | 'extend'
  | 'dub'
  | 'cursor'
  | 'discord'
  | 'zep'
  | 'zendesk'
  | 'mem0'
  | 'youtube'
  | 'youcom'
  | 'uptimerobot'
  | 'trigger_dev'
  | 'tailscale'
  | 'square'
  | 'sportmonks'
  | 'smartlead'
  | 'sixtyfour'
  | 'similarweb'
  | 'sendgrid'
  | 'rocketlane'
  | 'rippling'
  | 'rb2b'
  | 'quartr'
  | 'profound'
  | 'persona'
  | 'otter'
  | 'mailchimp'
  | 'luma'
  | 'loops'
  | 'linq'
  | 'launchdarkly'
  | 'langsmith'
  | 'instantly'
  | 'incidentio'
  | 'huggingface'
  | 'hex'
  | 'gamma'
  | 'enrich'
  | 'elevenlabs'
  | 'daytona'
  | 'crunchbase'
  | 'cloudflare'
  | 'clerk'
  | 'circleback'
  | 'buffer'
  | 'browser_use'
  | 'brightdata'
  | 'brex'
  | 'brevo'
  | 'apollo'
  | 'apify'
  | 'ahrefs'
  | 'agentphone'
  | 'agentmail'
  | 'affinity'
  | 'tavily'
  | 'salesforce'
  | 'linkedin'
  | 'instagram'
  | 'bamboohr'
  | 'shopify'
  | 'zoom'
  | 'wordpress'
  | 'spotify'
  | 'calcom'
  | 'docusign'
  | 'manageengine-sdp'
  | 'zoho-desk'

export type OAuthService =
  | 'todoist'
  | 'figma'
  | 'klaviyo'
  | 'qdrant'
  | 'iru'
  | 'miro'
  | 'expensify'
  | 'railway'
  | 'cbinsights'
  | 'splunk'
  | 'kalshi'
  | 'duo'
  | 'amplitude'
  | 'aws'
  | 'databricks'
  | 'jama'
  | 'jamf'
  | 'looker'
  | 'flow'
  | 'oracledb'
  | 'postgresql'
  | 'mysql'
  | 'mssql'
  | 'oracle-epm'
  | 'oracle-fusion'
  | 'oracle-p6'
  | 'palantir-foundry'
  | 'oci'
  | 'github-repositories'
  | 'greenhouse'
  | 'google'
  | 'google-email'
  | 'google-drive'
  | 'google-docs'
  | 'google-sheets'
  | 'google-calendar'
  | 'google-contacts'
  | 'google-ads'
  | 'google-bigquery'
  | 'google-tasks'
  | 'google-vault'
  | 'google-forms'
  | 'google-groups'
  | 'google-meet'
  | 'google-workspace-admin'
  | 'google-chat'
  | 'vertex-ai'
  | 'x'
  | 'tiktok'
  | 'confluence'
  | 'airtable'
  | 'bitbucket'
  | 'notion'
  | 'jira'
  | 'atlassian-service-account'
  | 'box'
  | 'dropbox'
  | 'microsoft-ad'
  | 'microsoft-dataverse'
  | 'microsoft-excel'
  | 'microsoft-intune'
  | 'microsoft-onenote'
  | 'microsoft-teams'
  | 'microsoft-planner'
  | 'microsoft-powerbi'
  | 'azure-data-explorer'
  | 'microsoft-word'
  | 'sharepoint'
  | 'outlook'
  | 'clickup'
  | 'linear'
  | 'slack'
  | 'reddit'
  | 'wealthbox'
  | 'onedrive'
  | 'webflow'
  | 'trello'
  | 'asana'
  | 'attio'
  | 'pipedrive'
  | 'quickbooks'
  | 'ramp'
  | 'helpscout'
  | 'autodesk'
  | 'fivetran'
  | 'zoominfo'
  | 'sailpoint'
  | 'datadog'
  | 'crowdstrike'
  | 'vanta'
  | 'qualys'
  | 'tableau'
  | 'paypal'
  | 'hubspot'
  | 'harmonic'
  | 'monaco'
  | 'roam'
  | 'coda'
  | 'gauge'
  | 'higgsfield'
  | 'thrive'
  | 'planetscale'
  | 'gong'
  | 'servicenow'
  | 'supabase'
  | 'infisical'
  | 'okta'
  | 'jumpcloud'
  | 'devin'
  | 'emailbison'
  | 'upstash'
  | 'algolia'
  | 'twilio'
  | 'azure_devops'
  | 'plane'
  | 'jotform'
  | 'mailgun'
  | 'logfire'
  | 'new_relic'
  | 'dynatrace'
  | 'tinybird'
  | 'convex'
  | 'jupyter'
  | 'grafana'
  | 'github-token'
  | 'gitlab'
  | 'whatsapp'
  | 'netlify'
  | 'vercel'
  | 'typeform'
  | 'telegram'
  | 'stripe'
  | 'sentry'
  | 'rootly'
  | 'resend'
  | 'pagerduty'
  | 'lemlist'
  | 'granola'
  | 'grain'
  | 'fathom'
  | 'checkr'
  | 'calendly'
  | 'ashby'
  | 'flint'
  | 'reducto'
  | 'quiver'
  | 'pulse'
  | 'intercom'
  | 'fireflies'
  | 'freshdesk'
  | 'freshsales'
  | 'freshservice'
  | 'extend'
  | 'dub'
  | 'cursor'
  | 'discord'
  | 'zep'
  | 'zendesk'
  | 'mem0'
  | 'youtube'
  | 'youcom'
  | 'uptimerobot'
  | 'trigger_dev'
  | 'tailscale'
  | 'square'
  | 'sportmonks'
  | 'smartlead'
  | 'sixtyfour'
  | 'similarweb'
  | 'sendgrid'
  | 'rocketlane'
  | 'rippling'
  | 'rb2b'
  | 'quartr'
  | 'profound'
  | 'persona'
  | 'otter'
  | 'mailchimp'
  | 'luma'
  | 'loops'
  | 'linq'
  | 'launchdarkly'
  | 'langsmith'
  | 'instantly'
  | 'incidentio'
  | 'huggingface'
  | 'hex'
  | 'gamma'
  | 'enrich'
  | 'elevenlabs'
  | 'daytona'
  | 'crunchbase'
  | 'cloudflare'
  | 'clerk'
  | 'circleback'
  | 'buffer'
  | 'browser_use'
  | 'brightdata'
  | 'brex'
  | 'brevo'
  | 'apollo'
  | 'apify'
  | 'ahrefs'
  | 'agentphone'
  | 'agentmail'
  | 'affinity'
  | 'tavily'
  | 'salesforce'
  | 'linkedin'
  | 'instagram'
  | 'bamboohr'
  | 'shopify'
  | 'zoom'
  | 'wordpress'
  | 'spotify'
  | 'calcom'
  | 'docusign'
  | 'github'
  | 'monday'
  | 'manageengine-sdp'
  | 'zoho-desk'
  | 'snowflake'
  | 'netsuite'
  | 'claude-platform'

export interface OAuthProviderConfig {
  name: string
  icon: (props: { className?: string }) => ReactNode
  services: Record<string, OAuthServiceConfig>
  defaultService: string
}

export type OAuthAuthType = 'oauth' | 'service_account'

interface OAuthClientConfigurationField {
  id: 'clientId' | 'clientSecret' | 'environment' | 'webhookVerifierToken'
  label: string
  placeholder: string
  secret: boolean
  options?: readonly { value: string; label: string }[]
  hint?: string
}

export interface OAuthServiceConfig {
  name: string
  description: string
  providerId: string
  icon: (props: { className?: string }) => ReactNode
  baseProviderIcon: (props: { className?: string }) => ReactNode
  scopes: string[]
  /** Operation fallback scopes; consent may request additional capabilities used by explicit tools. */
  defaultToolScopes?: string[]
  /**
   * Scopes only some tools need. Consent requests the ones also listed in `scopes`, but a
   * connection without them stays valid, so adding one never asks connected accounts to reconnect.
   */
  optionalScopes?: string[]
  authType?: OAuthAuthType
  serviceAccountProviderId?: string
  /**
   * Further OAuth provider ids whose credentials authenticate this same
   * service. Used when one integration is reachable through more than one
   * authorization server and Better Auth therefore needs a separate static
   * provider registration for each — Salesforce production
   * (`login.salesforce.com`) versus sandbox (`test.salesforce.com`).
   *
   * Credentials stored under any of these ids resolve to this service, so they
   * appear in the same block credential picker and group under the same
   * integration. Distinct from {@link serviceAccountProviderId}, which is the
   * one non-OAuth credential family the service accepts.
   */
  additionalProviderIds?: readonly string[]
  /**
   * Labels for the connect modal's authorization-server picker, keyed by
   * provider id and including the primary {@link providerId}. Required
   * whenever {@link additionalProviderIds} is set — without it the picker has
   * nothing to render and the alternate server is unreachable from the UI.
   */
  providerIdLabels?: Readonly<Record<string, string>>
  /**
   * One-line guidance under the authorization-server picker. Earns its place
   * because picking the wrong server fails as an ordinary bad-password error,
   * which does not hint that the environment was the problem.
   */
  providerIdPickerHint?: string
  /** Write-only OAuth app fields a user must supply before provider authorization starts. */
  clientConfiguration?: {
    fields: readonly OAuthClientConfigurationField[]
    redirectPath?: `/${string}`
  }
}

/**
 * Service metadata without React components - safe for server-side use
 */
export interface OAuthServiceMetadata {
  serviceId: string
  providerId: string
  serviceAccountProviderId?: string
  additionalProviderIds?: readonly string[]
  name: string
  description: string
  baseProvider: string
  clientConfiguration?: OAuthServiceConfig['clientConfiguration']
  authType: OAuthAuthType
}

export interface Credential {
  id: string
  name: string
  provider: OAuthProvider
  type?: 'oauth' | 'service_account' | 'managed_oauth'
  serviceId?: string
  lastUsed?: string
  isDefault?: boolean
  scopes?: string[]
}

export interface ProviderConfig {
  baseProvider: string
  featureType: string
}
