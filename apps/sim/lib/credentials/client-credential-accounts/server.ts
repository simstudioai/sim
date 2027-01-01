import {
  AUTODESK_SERVICE_ACCOUNT_PROVIDER_ID,
  BOX_SERVICE_ACCOUNT_PROVIDER_ID,
  CLIENT_CREDENTIAL_ACCOUNT_SECRET_TYPE,
  type ClientCredentialAccountProviderId,
  CROWDSTRIKE_SERVICE_ACCOUNT_PROVIDER_ID,
  DATADOG_SERVICE_ACCOUNT_PROVIDER_ID,
  DOCUSIGN_SERVICE_ACCOUNT_PROVIDER_ID,
  FIVETRAN_SERVICE_ACCOUNT_PROVIDER_ID,
  getClientCredentialAccountDescriptor,
  GREENHOUSE_SERVICE_ACCOUNT_PROVIDER_ID,
  HELPSCOUT_SERVICE_ACCOUNT_PROVIDER_ID,
  isClientCredentialAccountProviderId,
  JAMA_SERVICE_ACCOUNT_PROVIDER_ID,
  JAMF_SERVICE_ACCOUNT_PROVIDER_ID,
  LOOKER_SERVICE_ACCOUNT_PROVIDER_ID,
  NETSUITE_SERVICE_ACCOUNT_PROVIDER_ID,
  ORACLE_EPM_SERVICE_ACCOUNT_PROVIDER_ID,
  ORACLE_FUSION_SERVICE_ACCOUNT_PROVIDER_ID,
  ORACLE_P6_SERVICE_ACCOUNT_PROVIDER_ID,
  PALANTIR_FOUNDRY_SERVICE_ACCOUNT_PROVIDER_ID,
  partitionClientCredentialFields,
  PAYPAL_SERVICE_ACCOUNT_PROVIDER_ID,
  QUALYS_SERVICE_ACCOUNT_PROVIDER_ID,
  RAMP_SERVICE_ACCOUNT_PROVIDER_ID,
  SAILPOINT_SERVICE_ACCOUNT_PROVIDER_ID,
  SALESFORCE_SERVICE_ACCOUNT_PROVIDER_ID,
  TABLEAU_SERVICE_ACCOUNT_PROVIDER_ID,
  VANTA_SERVICE_ACCOUNT_PROVIDER_ID,
  ZENDESK_SERVICE_ACCOUNT_PROVIDER_ID,
  ZOHO_DESK_SERVICE_ACCOUNT_PROVIDER_ID,
  ZOOM_SERVICE_ACCOUNT_PROVIDER_ID,
  ZOOMINFO_SERVICE_ACCOUNT_PROVIDER_ID,
} from '@/lib/credentials/client-credential-accounts/descriptors'
import { mintAutodeskServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/autodesk'
import { mintBoxServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/box'
import { mintCrowdStrikeServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/crowdstrike'
import { mintDatadogServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/datadog'
import { mintDocuSignServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/docusign'
import { mintFivetranServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/fivetran'
import { mintGreenhouseServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/greenhouse'
import { mintHelpScoutServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/helpscout'
import { mintJamaServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/jama'
import { mintJamfServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/jamf'
import { mintLookerServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/looker'
import { mintNetSuiteServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/netsuite'
import { mintOracleEpmServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/oracle-epm'
import { mintOracleFusionServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/oracle-fusion'
import { mintOracleP6ServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/oracle-p6'
import { mintPalantirFoundryServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/palantir-foundry'
import { mintPaypalServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/paypal'
import { mintQualysServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/qualys'
import { mintRampServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/ramp'
import { mintSailPointServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/sailpoint'
import { mintSalesforceServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/salesforce'
import { mintTableauServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/tableau'
import { mintVantaServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/vanta'
import { mintZendeskServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/zendesk'
import { mintZohoDeskServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/zoho-desk'
import { mintZoomServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/zoom'
import { mintZoomInfoServiceAccountToken } from '@/lib/credentials/client-credential-accounts/minters/zoominfo'
import type { ServiceAccountPrincipal } from '@/lib/credentials/principal'

/** Credential fields normalized according to the provider descriptor; passwords retain exact bytes. */
export interface ClientCredentialAccountFields {
  clientId: string
  /** Certificate mapping identifier used as the JWT `kid` by NetSuite. */
  certificateId?: string
  /**
   * Absent when the provider authenticates with key material instead of a
   * shared secret (for example NetSuite or Salesforce JWT bearer).
   */
  clientSecret?: string
  /**
   * Provider-specific org identifier (Zoom Account ID, Box Enterprise ID,
   * Salesforce My Domain host, Zoho Desk organization ID, NetSuite SuiteTalk
   * origin, an Oracle EPM environment URL, a CrowdStrike member CID, or a
   * SailPoint tenant).
   */
  orgId: string
  /**
   * Optional provider region or deployment selector. A blank value keeps the
   * provider default; reconnect preserves the stored selection.
   */
  dataCenter?: string
  /** Provider permissions selected when connecting the application. */
  scope?: string
  /**
   * Which grant the provider's minter should use, for providers that offer
   * more than one. Only Salesforce does (`client_credentials` | `jwt_bearer`);
   * every other minter ignores it. Absent means the provider's default, which
   * is what credentials created before the field existed carry.
   */
  authMethod?: string
  /**
   * PEM private key signing the assertion for key-based providers and grants
   * (NetSuite or Salesforce JWT bearer). Mutually exclusive with
   * {@link clientSecret} in practice.
   */
  privateKey?: string
  /**
   * User a key-based grant authenticates as (Salesforce JWT username, DocuSign
   * user ID), or the agent email a Zendesk API token signs in with.
   */
  username?: string
  /** Long-lived API token for a provider's token sign-in branch (Zendesk API token). */
  apiToken?: string
}

/** Identity derived from a successful mint, used at connect time. */
export interface ClientCredentialAccountIdentity {
  /** Default display name when the user didn't provide one. */
  displayName: string
  /**
   * Identity the minted token acts as, or `null` when the provider exposes
   * none. Required (never optional) so a new minter cannot be written without
   * deciding. `verifyAndBuildServiceAccountSecret` mirrors it into both
   * `auditMetadata` and `storedMetadata`, so minters must not repeat it.
   */
  principal: ServiceAccountPrincipal | null
  /**
   * Non-secret identifiers recorded in the audit log that are NOT the
   * principal (e.g. the enterprise id behind a service-account user).
   */
  auditMetadata: Record<string, string>
  /**
   * Non-secret metadata persisted inside the encrypted blob alongside the
   * credentials (e.g. regional API host, granted scopes) for debugging.
   */
  storedMetadata?: Record<string, string>
}

/** Result of a successful client-credentials token mint. */
export interface ClientCredentialAccountMintResult {
  accessToken: string
  expiresInSeconds: number
  /**
   * Provider API destination the minted token must be used against (Salesforce,
   * NetSuite, Oracle EPM, or the DocuSign account's eSignature REST base),
   * forwarded to tools alongside the token.
   */
  instanceUrl?: string
  /**
   * Data-center-scoped REST API base the minted token must be used against
   * (Zoho Desk), forwarded to tools as their `apiDomain` param. Distinct from
   * {@link instanceUrl} because the two reach different tool params.
   */
  apiDomain?: string
  /**
   * The region, site, tenant, or account host the token is bound to (a
   * CrowdStrike cloud, Datadog site, SailPoint tenant API host, Zendesk
   * subdomain, or PayPal environment), forwarded to tools as the credential's `domain`, which fills the
   * tool param that picks the provider host.
   */
  domain?: string
  /**
   * Datadog only — the application key every Datadog read sends beside the API
   * key (`accessToken`). A secret, handled like the token.
   */
  applicationKey?: string
  /** Scopes granted to the app, when the provider reports them. */
  grantedScopes?: string[]
  /**
   * The account or database inside the provider instance the token is bound to (the
   * Oracle P6 database), forwarded to tools as the credential's `providerWorkspaceId`.
   */
  providerWorkspaceId?: string
  /**
   * `basic` when `accessToken` is an HTTP Basic credential rather than a bearer
   * token (a Zendesk API token sign-in). Absent means Bearer.
   */
  authStyle?: 'basic'
  identity?: ClientCredentialAccountIdentity
}

/** Options controlling how much work a mint performs. */
export interface ClientCredentialAccountMintOptions {
  /** Cancels provider token exchange when supported by the minter. */
  signal?: AbortSignal
  /**
   * Skips the best-effort identity lookup (extra provider round-trip on Box
   * and Salesforce). Execution-time token resolution discards `identity`, so
   * it passes `skipIdentity: true`; connect-time verification keeps the
   * lookup for the display name and audit metadata.
   */
  skipIdentity?: boolean
}

export type ClientCredentialAccountMinter = (
  fields: ClientCredentialAccountFields,
  options?: ClientCredentialAccountMintOptions
) => Promise<ClientCredentialAccountMintResult>

/**
 * Server-side minting registry for client-credential providers. Keys must stay
 * in lockstep with `CLIENT_CREDENTIAL_ACCOUNT_DESCRIPTORS` — a descriptor
 * without a minter fails loudly at create time. The same minter runs at
 * connect time (verification) and at execution time (token resolution).
 */
const CLIENT_CREDENTIAL_ACCOUNT_MINTERS: Record<
  ClientCredentialAccountProviderId,
  ClientCredentialAccountMinter
> = {
  [JAMA_SERVICE_ACCOUNT_PROVIDER_ID]: mintJamaServiceAccountToken,
  [JAMF_SERVICE_ACCOUNT_PROVIDER_ID]: mintJamfServiceAccountToken,
  [LOOKER_SERVICE_ACCOUNT_PROVIDER_ID]: mintLookerServiceAccountToken,
  [ZOOM_SERVICE_ACCOUNT_PROVIDER_ID]: mintZoomServiceAccountToken,
  [BOX_SERVICE_ACCOUNT_PROVIDER_ID]: mintBoxServiceAccountToken,
  [SALESFORCE_SERVICE_ACCOUNT_PROVIDER_ID]: mintSalesforceServiceAccountToken,
  [ZOHO_DESK_SERVICE_ACCOUNT_PROVIDER_ID]: mintZohoDeskServiceAccountToken,
  [NETSUITE_SERVICE_ACCOUNT_PROVIDER_ID]: mintNetSuiteServiceAccountToken,
  [RAMP_SERVICE_ACCOUNT_PROVIDER_ID]: mintRampServiceAccountToken,
  [VANTA_SERVICE_ACCOUNT_PROVIDER_ID]: mintVantaServiceAccountToken,
  [FIVETRAN_SERVICE_ACCOUNT_PROVIDER_ID]: mintFivetranServiceAccountToken,
  [ORACLE_FUSION_SERVICE_ACCOUNT_PROVIDER_ID]: mintOracleFusionServiceAccountToken,
  [ORACLE_EPM_SERVICE_ACCOUNT_PROVIDER_ID]: mintOracleEpmServiceAccountToken,
  [ORACLE_P6_SERVICE_ACCOUNT_PROVIDER_ID]: mintOracleP6ServiceAccountToken,
  [PALANTIR_FOUNDRY_SERVICE_ACCOUNT_PROVIDER_ID]: mintPalantirFoundryServiceAccountToken,
  [GREENHOUSE_SERVICE_ACCOUNT_PROVIDER_ID]: mintGreenhouseServiceAccountToken,
  [HELPSCOUT_SERVICE_ACCOUNT_PROVIDER_ID]: mintHelpScoutServiceAccountToken,
  [DOCUSIGN_SERVICE_ACCOUNT_PROVIDER_ID]: mintDocuSignServiceAccountToken,
  [CROWDSTRIKE_SERVICE_ACCOUNT_PROVIDER_ID]: mintCrowdStrikeServiceAccountToken,
  [DATADOG_SERVICE_ACCOUNT_PROVIDER_ID]: mintDatadogServiceAccountToken,
  [SAILPOINT_SERVICE_ACCOUNT_PROVIDER_ID]: mintSailPointServiceAccountToken,
  [ZOOMINFO_SERVICE_ACCOUNT_PROVIDER_ID]: mintZoomInfoServiceAccountToken,
  [ZENDESK_SERVICE_ACCOUNT_PROVIDER_ID]: mintZendeskServiceAccountToken,
  [AUTODESK_SERVICE_ACCOUNT_PROVIDER_ID]: mintAutodeskServiceAccountToken,
  [QUALYS_SERVICE_ACCOUNT_PROVIDER_ID]: mintQualysServiceAccountToken,
  [TABLEAU_SERVICE_ACCOUNT_PROVIDER_ID]: mintTableauServiceAccountToken,
  [PAYPAL_SERVICE_ACCOUNT_PROVIDER_ID]: mintPaypalServiceAccountToken,
}

export function getClientCredentialAccountMinter(
  providerId: string
): ClientCredentialAccountMinter | undefined {
  return isClientCredentialAccountProviderId(providerId)
    ? CLIENT_CREDENTIAL_ACCOUNT_MINTERS[providerId]
    : undefined
}

/**
 * Shape of the decrypted secret blob persisted for client-credential accounts.
 * `providerId` is stored inside the blob so a mismatched credential row fails
 * loudly at resolution time instead of minting against another provider.
 */
export interface ClientCredentialAccountSecretBlob {
  type: typeof CLIENT_CREDENTIAL_ACCOUNT_SECRET_TYPE
  providerId: string
  clientId: string
  certificateId?: string
  /** Absent on key-based credentials, which carry a {@link privateKey} instead. */
  clientSecret?: string
  orgId: string
  /** Optional region selector; absent on every credential created before it existed. */
  dataCenter?: string
  /** Provider permissions selected when connecting the application. */
  scope?: string
  /** Absent on every credential created before multi-grant support existed. */
  authMethod?: string
  privateKey?: string
  username?: string
  /** Present only on a Zendesk API-token credential. */
  apiToken?: string
  metadata?: Record<string, string>
}

export function parseClientCredentialAccountSecretBlob(
  decrypted: string,
  expectedProviderId: string
): ClientCredentialAccountSecretBlob {
  const malformed = new Error('Stored client-credential service-account secret is malformed')
  let parsed: ClientCredentialAccountSecretBlob
  try {
    parsed = JSON.parse(decrypted) as ClientCredentialAccountSecretBlob
  } catch {
    throw malformed
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw malformed
  }
  const descriptor = getClientCredentialAccountDescriptor(expectedProviderId)
  if (
    parsed.type !== CLIENT_CREDENTIAL_ACCOUNT_SECRET_TYPE ||
    parsed.providerId !== expectedProviderId ||
    !descriptor
  ) {
    throw malformed
  }
  const { required } = partitionClientCredentialFields(descriptor, parsed.authMethod)
  if (
    required.some((field) => {
      const value = parsed[field.id]
      return typeof value !== 'string' || !value.trim()
    })
  ) {
    throw malformed
  }
  return parsed
}
