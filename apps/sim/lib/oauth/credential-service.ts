import { createHash, createHmac, createSign } from 'crypto'
import { AuditAction, AuditResourceType, recordAuditOnce } from '@sim/audit'
import { db } from '@sim/db'
import { account, credential } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getPostgresErrorCode, toError } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { withLeaderLock } from '@/lib/concurrency/leader-lock'
import { coalesceLocally } from '@/lib/concurrency/singleflight'
import { env } from '@/lib/core/config/env'
import { OutboundRoutingError } from '@/lib/core/network/routing'
import { isUnavailableFailure } from '@/lib/core/orchestration/types'
import { decryptSecret, decryptSecretJson, parseSecretJson } from '@/lib/core/security/encryption'
import { waitWithAbort } from '@/lib/core/utils/concurrency'
import { mintAtlassianServiceAccountToken } from '@/lib/credentials/atlassian-client-credentials'
import {
  isClientCredentialAccountProviderId,
  QUALYS_SERVICE_ACCOUNT_PROVIDER_ID,
  VANTA_SERVICE_ACCOUNT_PROVIDER_ID,
} from '@/lib/credentials/client-credential-accounts/descriptors'
import {
  getClientCredentialAccountMinter,
  parseClientCredentialAccountSecretBlob,
} from '@/lib/credentials/client-credential-accounts/server'
import { DATABASE_CONNECTION_DESCRIPTORS } from '@/lib/credentials/database-connections/descriptors'
import {
  GOOGLE_SERVICE_ACCOUNT_EXCLUDED_SCOPES,
  isGoogleWorkloadIdentitySecret,
} from '@/lib/credentials/google-workload-identity'
import { enqueueConnectionReconnectNotices } from '@/lib/credentials/reconnect-notice-queue'
import {
  assessTokenRequestFailure,
  requestTokenWithRetry,
  TOKEN_EXPIRY_MARGIN_MS,
  TOKEN_FAILURE_STREAK_RETENTION_MS,
  type TokenRequestFailureKind,
} from '@/lib/credentials/token-request-resilience'
import { getTokenClientCredentialMinter } from '@/lib/credentials/token-service-accounts/client-credentials'
import {
  type CLIENT_CREDENTIALS_AUTH_METHOD,
  getTokenServiceAccountDescriptor,
  getTokenServiceAccountDomainDefault,
  isTokenServiceAccountProviderId,
  SNOWFLAKE_SERVICE_ACCOUNT_PROVIDER_ID,
} from '@/lib/credentials/token-service-accounts/descriptors'
import { TokenServiceAccountValidationError } from '@/lib/credentials/token-service-accounts/errors'
import {
  parseStoredSecretMode,
  parseTokenServiceAccountSecret,
  type TokenServiceAccountClientCredentialBlob,
} from '@/lib/credentials/token-service-accounts/server'
import { CLEARED_REFRESH_REVOCATION, CredentialRevokedError } from '@/lib/oauth/credential-revoked'
import {
  parseGitHubInstallationBinding,
  resolveGitHubInstallationAccessToken,
} from '@/lib/oauth/github-installation'
import {
  GITHUB_INSTALLATION_PROVIDER_ID,
  type GitHubInstallationRepositoryScope,
} from '@/lib/oauth/github-installation-types'
import {
  exchangeGoogleServiceAccountJwt,
  GOOGLE_TOKEN_DIAGNOSTIC_ERROR_CODES,
} from '@/lib/oauth/google-service-account-transport'
import { isInstagramProvider, shouldProactivelyRefreshInstagramToken } from '@/lib/oauth/instagram'
import {
  getMicrosoftRefreshTokenExpiry,
  isMicrosoftProvider,
  PROACTIVE_REFRESH_THRESHOLD_DAYS,
} from '@/lib/oauth/microsoft'
import { TOKEN_REFRESH_TIMEOUT_MS } from '@/lib/oauth/oauth'
import { decryptQuickBooksOAuthClientConfig } from '@/lib/oauth/quickbooks-client-config'
import {
  clearOAuthRefreshDeadFlag,
  getOAuthRefreshCoordinationIdentity,
} from '@/lib/oauth/refresh-coordination'
import {
  isCredentialRevocationError,
  isTerminalRefreshError,
} from '@/lib/oauth/refresh-error-codes'
import { refreshOAuthToken } from '@/lib/oauth/refresh.server'
import {
  getShopifyRefreshScope,
  refreshShopifyInstallation,
} from '@/lib/oauth/shopify-installation'
import {
  extractSlackTeamId,
  fanOutSlackTokenChain,
  getFreshestSlackChain,
  hasSlackChainMoved,
  installationFilter,
  isSlackProvider,
} from '@/lib/oauth/slack'
import { slackBotCredentialVersion } from '@/lib/oauth/slack-bot-credential-version'
import { getRecentTerminalError, markCredentialDead } from '@/lib/oauth/terminal-errors'
import {
  ATLASSIAN_SERVICE_ACCOUNT_PROVIDER_ID,
  ATLASSIAN_SERVICE_ACCOUNT_SECRET_TYPE,
  AWS_SERVICE_ACCOUNT_PROVIDER_ID,
  DATABRICKS_SERVICE_ACCOUNT_PROVIDER_ID,
  GOOGLE_SERVICE_ACCOUNT_PROVIDER_ID,
  MICROSOFT_APP_SERVICE_ACCOUNT_PROVIDER_ID,
  OCI_API_KEY_SERVICE_ACCOUNT_PROVIDER_ID,
  ORACLE_DATABASE_SERVICE_ACCOUNT_PROVIDER_ID,
  SLACK_CUSTOM_BOT_PROVIDER_ID,
} from '@/lib/oauth/types'

const logger = createLogger('OAuthCredentialService')
const OAUTH_ACCESS_TOKEN_REFRESH_WINDOW_MS = 5 * 60 * 1000

export interface CredentialTokenResolutionOptions {
  /**
   * Selector execution may receive a credential/account id through a hidden
   * workspace environment reference. In that mode identifiers are omitted
   * from diagnostics. Refresh coordination identities are private in every
   * mode so selector and ordinary calls share the same locks and dead flags.
   */
  privacyMode?: 'selector'
  /** GitHub installation content tokens may only address one connector repository. */
  githubRepositoryScope?: GitHubInstallationRepositoryScope
  /**
   * The OAuth service the token is for, set only from server-side policy (a tool's validated
   * policy, a selector's or connector's own definition), never from the caller. A Microsoft app
   * credential mints for that service's resource and refuses any other; a keyless Google
   * credential refuses any service that is not a Google Cloud API.
   */
  service?: string
  /**
   * Cancels supported service-account token exchanges and retry waits, and stops this caller
   * waiting on an OAuth refresh without cancelling the refresh other callers share.
   */
  signal?: AbortSignal
  /**
   * Throw {@link CredentialRevokedError} instead of returning `null` when the provider revoked the
   * grant, for a caller that acts differently on a credential only its owner can restore.
   */
  throwIfRevoked?: boolean
}

function privateCredentialIdentity(namespace: string, value: string): string {
  return createHmac('sha256', env.ENCRYPTION_KEY)
    .update(namespace)
    .update('\0')
    .update(value)
    .digest('base64url')
}

export class ServiceAccountTokenError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly errorDescription: string,
    public readonly errorCode?: string
  ) {
    super(errorDescription)
    this.name = 'ServiceAccountTokenError'
  }
}

interface AccountInsertData {
  id: string
  userId: string
  providerId: string
  accountId: string
  accessToken: string
  scope: string
  createdAt: Date
  updatedAt: Date
  refreshToken?: string
  idToken?: string
  accessTokenExpiresAt?: Date
}

export interface ResolvedCredential {
  accountId: string
  workspaceId?: string
  organizationId?: string
  usedCredentialTable: boolean
  credentialType?: string
  credentialId?: string
  providerId?: string
}

/**
 * Resolves a credential ID to its underlying account ID.
 * If `credentialId` matches a `credential` row, returns its `accountId` and `workspaceId`.
 * For service_account credentials, returns credentialId and type instead of accountId.
 * Otherwise assumes `credentialId` is already a raw `account.id` (legacy).
 */
export async function resolveOAuthAccountId(
  credentialId: string
): Promise<ResolvedCredential | null> {
  const [credentialRow] = await db
    .select({
      id: credential.id,
      type: credential.type,
      accountId: credential.accountId,
      workspaceId: credential.workspaceId,
      organizationId: credential.organizationId,
      providerId: credential.providerId,
    })
    .from(credential)
    .where(eq(credential.id, credentialId))
    .limit(1)

  if (credentialRow) {
    if (credentialRow.type === 'service_account') {
      return {
        accountId: '',
        credentialId: credentialRow.id,
        credentialType: 'service_account',
        workspaceId: credentialRow.workspaceId ?? undefined,
        organizationId: credentialRow.organizationId ?? undefined,
        providerId: credentialRow.providerId ?? undefined,
        usedCredentialTable: true,
      }
    }

    if (credentialRow.type === 'managed_oauth') {
      return {
        accountId: '',
        credentialId: credentialRow.id,
        credentialType: 'managed_oauth',
        workspaceId: credentialRow.workspaceId ?? undefined,
        organizationId: credentialRow.organizationId ?? undefined,
        providerId: credentialRow.providerId ?? undefined,
        usedCredentialTable: true,
      }
    }

    if (credentialRow.type !== 'oauth' || !credentialRow.accountId) {
      return null
    }
    return {
      accountId: credentialRow.accountId,
      workspaceId: credentialRow.workspaceId ?? undefined,
      organizationId: credentialRow.organizationId ?? undefined,
      usedCredentialTable: true,
    }
  }

  return { accountId: credentialId, usedCredentialTable: false }
}

/**
 * The decrypted key of a live Google service-account credential. Reads running at once (one per
 * delegated subject) share one query and decrypt; a later read queries again, so it sees a
 * revocation recorded since. Sharing also bounds a hung read by the coalescing settle timeout.
 */
interface GoogleServiceAccountSecret {
  decrypted: string
  /** Changes whenever the stored secret is re-encrypted. */
  secretVersion: string
  owner: { workspaceId?: string; organizationId?: string }
}

function readGoogleServiceAccountKey(credentialId: string): Promise<GoogleServiceAccountSecret> {
  return coalesceLocally(`sa-key:${credentialId}`, async () => {
    const [credentialRow] = await db
      .select({
        workspaceId: credential.workspaceId,
        organizationId: credential.organizationId,
        type: credential.type,
        providerId: credential.providerId,
        revokedAt: credential.revokedAt,
        encryptedServiceAccountKey: credential.encryptedServiceAccountKey,
      })
      .from(credential)
      .where(eq(credential.id, credentialId))
      .limit(1)

    if (
      credentialRow?.type !== 'service_account' ||
      credentialRow.providerId !== GOOGLE_SERVICE_ACCOUNT_PROVIDER_ID ||
      credentialRow.revokedAt !== null ||
      !credentialRow.encryptedServiceAccountKey
    ) {
      throw new Error('Google service account credential is unavailable')
    }

    const { decrypted } = await decryptSecret(credentialRow.encryptedServiceAccountKey)
    return {
      decrypted,
      secretVersion: credentialRow.encryptedServiceAccountKey.slice(0, 32),
      owner: credentialRow.workspaceId
        ? { workspaceId: credentialRow.workspaceId }
        : { organizationId: credentialRow.organizationId ?? undefined },
    }
  })
}

/**
 * Generates a short-lived access token for a Google service account credential
 * using the two-legged OAuth JWT flow (RFC 7523).
 *
 * @param impersonateEmail - Optional. For a JSON key, the Google Workspace user a Workspace API
 *   call (Gmail, Drive, Calendar, etc.) acts as through domain-wide delegation. Not needed for
 *   project-scoped APIs like BigQuery or Vertex AI, where the service account authenticates with
 *   its own IAM permissions. A keyless credential with domain-wide delegation always acts as its
 *   stored Workspace user and accepts only that user here.
 */
export async function getServiceAccountToken(
  credentialId: string,
  scopes: string[],
  impersonateEmail?: string,
  options?: CredentialTokenResolutionOptions
): Promise<string> {
  options?.signal?.throwIfAborted()
  const { decrypted, secretVersion, owner } = await waitWithAbort(
    readGoogleServiceAccountKey(credentialId),
    options?.signal
  )
  const filteredScopes = scopes.filter((s) => !GOOGLE_SERVICE_ACCOUNT_EXCLUDED_SCOPES.has(s))

  if (isGoogleWorkloadIdentitySecret(decrypted)) {
    const { resolveGoogleWorkloadIdentityToken } =
      await import('@/lib/credentials/google-workload-identity.server')
    return waitWithAbort(
      resolveGoogleWorkloadIdentityToken({
        credentialId,
        decrypted,
        secretVersion,
        owner,
        scopes: filteredScopes,
        impersonateEmail,
        service: options?.service,
      }),
      options?.signal
    )
  }

  const keyData = parseSecretJson(decrypted) as {
    client_email: string
    private_key: string
    token_uri?: string
  }

  const now = Math.floor(Date.now() / 1000)
  const ALLOWED_TOKEN_URIS = new Set(['https://oauth2.googleapis.com/token'])
  const tokenUri =
    keyData.token_uri && ALLOWED_TOKEN_URIS.has(keyData.token_uri)
      ? keyData.token_uri
      : 'https://oauth2.googleapis.com/token'

  const header = { alg: 'RS256', typ: 'JWT' }
  const payload: Record<string, unknown> = {
    iss: keyData.client_email,
    scope: filteredScopes.join(' '),
    aud: tokenUri,
    iat: now,
    exp: now + 3600,
  }

  if (impersonateEmail) {
    payload.sub = impersonateEmail
  }

  logger.info(
    'Service account JWT payload',
    options?.privacyMode === 'selector'
      ? {
          hasIssuer: Boolean(keyData.client_email),
          hasSubject: Boolean(impersonateEmail),
          scopeCount: filteredScopes.length,
          hasAudience: Boolean(tokenUri),
        }
      : {
          iss: keyData.client_email,
          hasSubject: Boolean(impersonateEmail),
          scopes: filteredScopes.join(' '),
          aud: tokenUri,
          subject: impersonateEmail,
        }
  )

  const toBase64Url = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url')

  const signingInput = `${toBase64Url(header)}.${toBase64Url(payload)}`

  const signer = createSign('RSA-SHA256')
  signer.update(signingInput)
  const signature = signer.sign(keyData.private_key, 'base64url')

  const jwt = `${signingInput}.${signature}`

  const response = await exchangeGoogleServiceAccountJwt(tokenUri, jwt, options?.signal)

  if (!response.ok) {
    const errorBody = response.body
    let description = `Token exchange failed: ${response.status}`
    let errorCode: string | undefined
    if (options?.privacyMode !== 'selector') {
      try {
        const parsed: unknown = JSON.parse(errorBody)
        if (typeof parsed === 'object' && parsed !== null) {
          if ('error' in parsed && typeof parsed.error === 'string') {
            errorCode = parsed.error
          }
          if (
            'error_description' in parsed &&
            typeof parsed.error_description === 'string' &&
            parsed.error_description.length > 0
          ) {
            const raw = parsed.error_description
            if (raw.includes('SignatureException') || raw.includes('Invalid signature')) {
              description = 'Invalid account credentials.'
            } else {
              description = raw
            }
          }
        }
      } catch {
        /** Retain the status-based description when Google returns a non-JSON error. */
      }
    }
    logger.error('Service account token exchange failed', {
      status: response.status,
      ...(options?.privacyMode === 'selector'
        ? {}
        : {
            subject: impersonateEmail,
            scopes: filteredScopes,
            ...(errorCode && GOOGLE_TOKEN_DIAGNOSTIC_ERROR_CODES.has(errorCode)
              ? { errorCode }
              : {}),
          }),
    })
    throw new ServiceAccountTokenError(response.status, description, errorCode)
  }

  const tokenData = JSON.parse(response.body) as { access_token: string }
  return tokenData.access_token
}

export interface SlackBotCredentialSecrets {
  credentialVersion: string
  /** Required only when the bot receives Slack events; action-only bots may omit it. */
  signingSecret?: string
  botToken: string
  /** Present on newly connected bots; legacy backfills resolve it only when needed. */
  teamId?: string
  botUserId?: string
  teamName?: string
  /** Owning workspace — callers with a user/workflow context must verify it. */
  workspaceId: string | null
}

/**
 * Decrypt a reusable custom Slack bot credential — a `service_account` credential
 * with `providerId='slack-custom-bot'` whose encrypted blob holds the bring-your-own
 * app's bot token and, when configured for event ingestion, its signing secret.
 * Newly connected bots also hold derived team identity; legacy backfills may not.
 * Returns null if the id is not such a credential or the action-capable portion
 * of its blob is incomplete.
 *
 * @remarks Server-internal. The native custom ingest route authenticates each
 * request via the app's signing secret (not a user session), so this reader does
 * no per-user authorization; callers with a user context authorize separately.
 */
export async function getSlackBotCredential(
  credentialId: string
): Promise<SlackBotCredentialSecrets | null> {
  const [row] = await db
    .select({
      type: credential.type,
      providerId: credential.providerId,
      encryptedServiceAccountKey: credential.encryptedServiceAccountKey,
      workspaceId: credential.workspaceId,
      slackAppId: credential.slackAppId,
    })
    .from(credential)
    .where(eq(credential.id, credentialId))
    .limit(1)

  if (
    !row ||
    row.type !== 'service_account' ||
    row.providerId !== SLACK_CUSTOM_BOT_PROVIDER_ID ||
    !row.encryptedServiceAccountKey
  ) {
    return null
  }

  const blob = (await decryptSecretJson(
    row.encryptedServiceAccountKey
  )) as Partial<SlackBotCredentialSecrets>
  if (!blob.botToken) {
    return null
  }
  /** Only a bot on a Slack app configured by an enterprise feature needs it, so load it then. */
  const appConfiguration = row.slackAppId
    ? await (
        await import('@/ee/slack-search/lib/app-configuration')
      ).loadSlackAppConfiguration(row.slackAppId)
    : null
  if (row.slackAppId && !appConfiguration)
    throw new Error('Slack credential references a missing app configuration')
  const signingSecret = appConfiguration ? appConfiguration.signingSecret : blob.signingSecret
  return {
    credentialVersion: slackBotCredentialVersion(
      row.encryptedServiceAccountKey,
      appConfiguration?.app.revision
    ),
    ...(typeof signingSecret === 'string' && signingSecret ? { signingSecret } : {}),
    botToken: blob.botToken,
    ...(typeof blob.teamId === 'string' && blob.teamId ? { teamId: blob.teamId } : {}),
    ...(typeof blob.botUserId === 'string' && blob.botUserId ? { botUserId: blob.botUserId } : {}),
    ...(typeof blob.teamName === 'string' && blob.teamName ? { teamName: blob.teamName } : {}),
    workspaceId: row.workspaceId ?? null,
  }
}

interface AtlassianServiceAccountSecretBase {
  type: typeof ATLASSIAN_SERVICE_ACCOUNT_SECRET_TYPE
  domain: string
  cloudId: string
  atlassianAccountId?: string
}

/** A scoped API token, used as the bearer token as is. */
interface AtlassianServiceAccountTokenSecret extends AtlassianServiceAccountSecretBase {
  apiToken: string
}

/** An OAuth 2.0 credential, minted into a bearer token with the client-credentials grant. */
interface AtlassianServiceAccountClientSecret extends AtlassianServiceAccountSecretBase {
  authMethod: typeof CLIENT_CREDENTIALS_AUTH_METHOD
  clientId: string
  clientSecret: string
}

type AtlassianServiceAccountSecret =
  AtlassianServiceAccountTokenSecret | AtlassianServiceAccountClientSecret

function parseAtlassianServiceAccountSecret(decrypted: string): AtlassianServiceAccountSecret {
  const malformed = new Error('Stored Atlassian service account secret is malformed')
  const parsed = parseSecretJson(decrypted)
  if (
    !isRecordLike(parsed) ||
    parsed.type !== ATLASSIAN_SERVICE_ACCOUNT_SECRET_TYPE ||
    typeof parsed.cloudId !== 'string' ||
    !parsed.cloudId
  ) {
    throw malformed
  }
  const base: AtlassianServiceAccountSecretBase = {
    type: ATLASSIAN_SERVICE_ACCOUNT_SECRET_TYPE,
    domain: typeof parsed.domain === 'string' ? parsed.domain : '',
    cloudId: parsed.cloudId,
    ...(typeof parsed.atlassianAccountId === 'string'
      ? { atlassianAccountId: parsed.atlassianAccountId }
      : {}),
  }
  const mode = parseStoredSecretMode(parsed)
  if (!mode) throw malformed
  return { ...base, ...mode }
}

/**
 * Loads the decrypted Atlassian service account secret blob for a credential:
 * a scoped API token, or an OAuth 2.0 credential's client ID and secret.
 * Throws if the credential is missing or not an Atlassian service account.
 */
export async function getAtlassianServiceAccountSecret(
  credentialId: string
): Promise<AtlassianServiceAccountSecret> {
  const { decrypted } = await readStoredServiceAccountSecret(
    credentialId,
    'Atlassian service account secret not found'
  )
  return parseAtlassianServiceAccountSecret(decrypted)
}

/** A credential's encrypted service-account secret, read once along with its plaintext. */
interface StoredServiceAccountSecret {
  encryptedServiceAccountKey: string
  decrypted: string
}

async function readStoredServiceAccountSecret(
  credentialId: string,
  notFoundMessage: string
): Promise<StoredServiceAccountSecret> {
  const [credentialRow] = await db
    .select({ encryptedServiceAccountKey: credential.encryptedServiceAccountKey })
    .from(credential)
    .where(eq(credential.id, credentialId))
    .limit(1)

  if (!credentialRow?.encryptedServiceAccountKey) {
    throw new Error(notFoundMessage)
  }

  const { decrypted } = await decryptSecret(credentialRow.encryptedServiceAccountKey)
  return { encryptedServiceAccountKey: credentialRow.encryptedServiceAccountKey, decrypted }
}

/**
 * Result of resolving a `service_account` credential into a usable token. For
 * Atlassian and the token-paste providers, the stored token IS the access
 * token — no exchange or refresh is needed; Google mints a short-lived token
 * via the JWT-bearer flow instead.
 */
export interface ServiceAccountTokenResult {
  accessToken: string
  /** Atlassian only — the resolved Jira/Confluence cloud id. */
  cloudId?: string
  /** Atlassian and domain-scoped token providers (e.g. Shopify) — the site/store domain. */
  domain?: string
  providerWorkspaceId?: string
  /** Datadog only — the application key sent beside the API key (`accessToken`). */
  applicationKey?: string
  /** Salesforce or NetSuite — the provider origin the token must be used against. */
  instanceUrl?: string
  /**
   * Zoho Desk only — the data-center-scoped Desk REST base the token must be
   * used against, forwarded to tools as their `apiDomain` param.
   */
  apiDomain?: string
  /**
   * Set when the token must be sent in an `x-api-token` header instead of
   * `Authorization: Bearer` (e.g. Pipedrive personal API tokens), or is a
   * Sim-signed OIDC token a keyless Snowflake credential presents through
   * workload identity federation, or a JWT a key-pair Snowflake credential
   * signs with its private key, or `basic` for an HTTP Basic credential (a
   * Zendesk API token sign-in, or a Splunk username and password), or `bearer` for a token minted for a provider
   * whose pasted mode is not a bearer token (ServiceNow client credentials).
   * Absent means Bearer, except to tools whose pasted mode says otherwise;
   * OAuth credentials never carry it.
   */
  authStyle?:
    'x-api-token' | 'snowflake-workload-identity' | 'snowflake-key-pair' | 'basic' | 'bearer'
}

interface CachedClientCredentialToken {
  /** The minted token and the destination fields it is bound to, exactly as tools receive them. */
  token: ServiceAccountTokenResult
  mintedAtMs: number
  expiresAtMs: number
  /**
   * Fingerprint of the encrypted secret the token was minted from (see
   * {@link secretFingerprintOf}). A reconnect that re-points the credential at
   * different client credentials changes the ciphertext, so a mismatch means
   * the cached token belongs to the old app and must be re-minted.
   */
  secretFingerprint: string
}

/** A token minted from a stored secret, with how long it stays valid. */
interface MintedServiceAccountToken {
  token: ServiceAccountTokenResult
  expiresInSeconds: number
}

interface FailedClientCredentialMint {
  /** The error the failed mint threw, re-thrown to callers while memoized. */
  error: unknown
  kind: TokenRequestFailureKind
  /** Failures of this kind in a row; the next one of the same kind backs off longer. */
  consecutiveFailures: number
  secretFingerprint: string
  /** Until when the failure is replayed instead of minting again. */
  retryAtMs: number
  /** When the entry is dropped: after its replay, once a later failure can no longer extend the streak. */
  expiresAtMs: number
}

/**
 * Per-instance cache of minted client-credential access tokens (Zoom S2S,
 * Box CCG, Salesforce, NetSuite), keyed by credential id. Entries are
 * served while more than {@link CLIENT_CREDENTIAL_TOKEN_MIN_TTL_MS} of
 * validity remains, so a hot credential mints roughly once per token TTL
 * (~1h for Zoom/Box/NetSuite; Salesforce reports a conservative 10-minute TTL
 * because its responses never carry an expiry) per instance.
 *
 * Every resolution re-reads the credential row (a cheap indexed PK select —
 * the mint is the expensive part) and validates the cached entry's secret
 * fingerprint against the live ciphertext, so rotating or re-pointing a
 * credential takes effect on the next resolution on every instance, and a
 * credential that is re-resolved after deletion evicts its own entries. No
 * cross-instance lock is needed: mints are stateless and these providers allow
 * multiple concurrently valid tokens, so each instance minting its own token
 * is correct.
 *
 * A token inside its last {@link CLIENT_CREDENTIAL_TOKEN_MIN_TTL_MS} is refreshed
 * early, and a refresh that fails with an outage or throttling (not a refusal of
 * the credentials) keeps the still-valid token in service until
 * {@link TOKEN_EXPIRY_MARGIN_MS} before it expires, as MSAL, Azure.Core and
 * botocore do with a failed proactive refresh.
 *
 * Failed mints are never cached as tokens; instead they are replayed (see
 * {@link assessTokenRequestFailure}) so a hot workflow neither hammers the
 * provider's token endpoint with a revoked secret nor floods a struggling one:
 * a refusal for 30 s, a throttled answer as long as its `Retry-After` asks (at
 * most five minutes) or for 1 min growing to 5 min without one, and an outage
 * for 5 s growing to 30 s while it lasts. A quick outage is first retried once
 * inside the mint.
 *
 * Both maps are pruned of expired entries on each resolution
 * ({@link pruneExpiredClientCredentialCaches}), so their size is bounded by the
 * credentials resolved within the last token lifetime — entries for credentials
 * that are never resolved again do not accumulate indefinitely.
 */
const clientCredentialTokenCache = new Map<string, CachedClientCredentialToken>()
const clientCredentialMintFailureCache = new Map<string, FailedClientCredentialMint>()
const CLIENT_CREDENTIAL_TOKEN_MIN_TTL_MS = 5 * 60 * 1000

/** Drops fully-expired token and failure entries so the maps stay bounded. */
function pruneExpiredClientCredentialCaches(nowMs: number): void {
  for (const [id, entry] of clientCredentialTokenCache) {
    if (entry.expiresAtMs <= nowMs) clientCredentialTokenCache.delete(id)
  }
  for (const [id, entry] of clientCredentialMintFailureCache) {
    if (entry.expiresAtMs <= nowMs) clientCredentialMintFailureCache.delete(id)
  }
}

/**
 * Drops this instance's cached client-credential token once a provider has
 * refused it (a revoked API client, or a token minted before the client was
 * granted a scope), so the next resolution mints a replacement instead of
 * serving the refused token until it nears expiry. Matching on the token value
 * leaves alone a replacement another call has already minted. With
 * `minimumAgeMs`, a token minted more recently is kept: a refusal that may come
 * from the endpoint rather than the token then re-mints at most once per that
 * interval instead of once per call.
 */
export function forgetRejectedClientCredentialToken(
  accessToken: string,
  options: { minimumAgeMs?: number } = {}
): void {
  const mintedBeforeMs = Date.now() - (options.minimumAgeMs ?? 0)
  for (const [identity, entry] of clientCredentialTokenCache) {
    if (entry.token.accessToken === accessToken && entry.mintedAtMs <= mintedBeforeMs)
      clientCredentialTokenCache.delete(identity)
  }
}

/**
 * Rotation fingerprint for a stored encrypted secret: the ciphertext prefix
 * (IV + first blocks) is unique per encryption, so any re-encrypt — secret
 * rotation or re-pointing at a different app — changes it.
 */
function secretFingerprintOf(encryptedServiceAccountKey: string): string {
  return encryptedServiceAccountKey.slice(0, 32)
}

/**
 * Whether a `sharedToken` mint failed with a failure the coordinated layer remembers for every
 * worker. Only those are replayed here, for exactly as long as that layer still replays them; a
 * failure it does not remember (a lock timeout, a database error) may already be over for
 * another worker, so the next resolution asks again.
 */
function isCoordinatedReplay(error: unknown): boolean {
  return error instanceof TokenServiceAccountValidationError && error.replayForMs !== undefined
}

/**
 * Resolves a stored secret that mints short-lived tokens, read-through the
 * per-instance cache: re-reads the credential row, serves a cached token minted
 * from the same ciphertext while enough of it remains, replays a recent mint
 * failure, and otherwise decrypts and mints, falling back to the cached token
 * while it is still valid when the refresh fails with an outage and dropping it
 * when the refresh is refused, so no later outage serves it again. Wrapped in
 * `coalesceLocally` so concurrent block executions on one instance share a
 * single mint. `sharedToken` providers coordinate one token per application
 * themselves (including the in-request retry and the fallback), so their tokens
 * are never cached here and only a failure their own layer remembers is
 * replayed, for as long as it reports; a caller that already read the secret to choose its mode
 * passes it as `stored` rather than reading it twice.
 */
async function resolveMintedServiceAccountToken(
  credentialId: string,
  mint: (decrypted: string) => Promise<MintedServiceAccountToken>,
  options: CredentialTokenResolutionOptions | undefined,
  sharedToken: boolean,
  stored?: StoredServiceAccountSecret
): Promise<ServiceAccountTokenResult> {
  const signal = options?.signal
  signal?.throwIfAborted()
  const cacheIdentity =
    options?.privacyMode === 'selector'
      ? privateCredentialIdentity('selector-client-credential', credentialId)
      : credentialId
  const resolution = coalesceLocally(`ccsa:${cacheIdentity}`, async () => {
    pruneExpiredClientCredentialCaches(Date.now())
    const encryptedServiceAccountKey =
      stored?.encryptedServiceAccountKey ??
      (
        await db
          .select({ encryptedServiceAccountKey: credential.encryptedServiceAccountKey })
          .from(credential)
          .where(eq(credential.id, credentialId))
          .limit(1)
      )[0]?.encryptedServiceAccountKey
    if (!encryptedServiceAccountKey) {
      clientCredentialTokenCache.delete(cacheIdentity)
      clientCredentialMintFailureCache.delete(cacheIdentity)
      throw new Error('Client-credential service account secret not found')
    }
    const secretFingerprint = secretFingerprintOf(encryptedServiceAccountKey)

    const cachedEntry = sharedToken ? undefined : clientCredentialTokenCache.get(cacheIdentity)
    const cached = cachedEntry?.secretFingerprint === secretFingerprint ? cachedEntry : undefined
    if (cached && cached.expiresAtMs - Date.now() > CLIENT_CREDENTIAL_TOKEN_MIN_TTL_MS) {
      return { ...cached.token }
    }
    /**
     * The cached token while it is still the one in the cache (a provider may refuse it while a
     * refresh is in flight) and more than the expiry margin of it is left, checked at each use.
     */
    const stillValid = () =>
      cached &&
      clientCredentialTokenCache.get(cacheIdentity) === cached &&
      cached.expiresAtMs - Date.now() > TOKEN_EXPIRY_MARGIN_MS
        ? cached
        : undefined

    const failedEntry = clientCredentialMintFailureCache.get(cacheIdentity)
    const failed = failedEntry?.secretFingerprint === secretFingerprint ? failedEntry : undefined
    if (failed && Date.now() < failed.retryAtMs) {
      const fallback = failed.kind === 'permanent' ? undefined : stillValid()
      if (fallback) return { ...fallback.token }
      throw failed.error
    }

    try {
      const decrypted =
        stored?.decrypted ?? (await decryptSecret(encryptedServiceAccountKey)).decrypted
      const minted = sharedToken
        ? await mint(decrypted)
        : await requestTokenWithRetry(() => mint(decrypted))
      clientCredentialMintFailureCache.delete(cacheIdentity)
      if (!sharedToken)
        clientCredentialTokenCache.set(cacheIdentity, {
          token: minted.token,
          mintedAtMs: Date.now(),
          expiresAtMs: Date.now() + minted.expiresInSeconds * 1000,
          secretFingerprint,
        })
      return { ...minted.token }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error
      // Sim's egress route is down: nothing is known about the credential, so nothing is recorded.
      if (isUnavailableFailure(error)) throw error
      if (sharedToken && !isCoordinatedReplay(error)) {
        clientCredentialMintFailureCache.delete(cacheIdentity)
        throw error
      }
      const failure = assessTokenRequestFailure(error, failed)
      const retryAtMs = Date.now() + failure.replayMs
      clientCredentialMintFailureCache.set(cacheIdentity, {
        error: options?.privacyMode === 'selector' ? new Error('Credential mint failed') : error,
        kind: failure.kind,
        consecutiveFailures: failure.consecutiveFailures,
        secretFingerprint,
        retryAtMs,
        expiresAtMs: retryAtMs + TOKEN_FAILURE_STREAK_RETENTION_MS,
      })
      if (failure.kind === 'permanent') {
        clientCredentialTokenCache.delete(cacheIdentity)
        throw error
      }
      const fallback = stillValid()
      if (fallback) {
        logger.warn('Serving a still-valid client-credential token after its refresh failed', {
          ...(options?.privacyMode === 'selector' ? {} : { credentialId }),
          failure: failure.kind,
          retryInMs: failure.replayMs,
        })
        return { ...fallback.token }
      }
      throw error
    }
  })
  return waitWithAbort(resolution, signal)
}

/**
 * Resolves a client-credential service-account credential to a short-lived
 * access token: decrypts the stored credential material (client id + secret,
 * or the private key and run-as username for key-based grants) and mints via
 * the provider's registered minter, skipping the connect-time identity lookup.
 */
function resolveClientCredentialAccountToken(
  credentialId: string,
  providerId: string,
  options?: CredentialTokenResolutionOptions
): Promise<ServiceAccountTokenResult> {
  return resolveMintedServiceAccountToken(
    credentialId,
    async (decrypted) => {
      const blob = parseClientCredentialAccountSecretBlob(decrypted, providerId)
      const minter = getClientCredentialAccountMinter(providerId)
      if (!minter) {
        throw new Error(`No minter registered for service-account provider ${providerId}`)
      }
      const mint = await minter(
        {
          clientId: blob.clientId,
          clientSecret: blob.clientSecret,
          certificateId: blob.certificateId,
          orgId: blob.orgId,
          dataCenter: blob.dataCenter,
          scope: blob.scope,
          authMethod: blob.authMethod,
          privateKey: blob.privateKey,
          username: blob.username,
          apiToken: blob.apiToken,
        },
        { skipIdentity: true }
      )
      return {
        token: {
          accessToken: mint.accessToken,
          instanceUrl: mint.instanceUrl,
          apiDomain: mint.apiDomain,
          ...(mint.domain ? { domain: mint.domain } : {}),
          ...(mint.providerWorkspaceId ? { providerWorkspaceId: mint.providerWorkspaceId } : {}),
          ...(mint.applicationKey ? { applicationKey: mint.applicationKey } : {}),
          ...(mint.authStyle ? { authStyle: mint.authStyle } : {}),
        },
        expiresInSeconds: mint.expiresInSeconds,
      }
    },
    options,
    providerId === VANTA_SERVICE_ACCOUNT_PROVIDER_ID ||
      providerId === QUALYS_SERVICE_ACCOUNT_PROVIDER_ID
  )
}

/**
 * Resolves a token provider credential saved in client-credentials mode
 * (Shopify Dev Dashboard app, Linear OAuth app): mints with the stored client
 * ID and secret instead of returning a pasted token. The stored store domain
 * travels with the token exactly as it does for a pasted one. Every grant
 * shares one coordinated token per application, so none is cached per instance.
 */
function resolveTokenClientCredentialToken(
  credentialId: string,
  secret: TokenServiceAccountClientCredentialBlob,
  stored: StoredServiceAccountSecret,
  options?: CredentialTokenResolutionOptions
): Promise<ServiceAccountTokenResult> {
  const mint = getTokenClientCredentialMinter(secret.providerId)
  if (!mint) {
    return Promise.reject(
      new Error(
        `No client-credentials grant registered for service-account provider ${secret.providerId}`
      )
    )
  }
  const { clientId, clientSecret, domain } = secret
  const authStyle = getTokenServiceAccountDescriptor(secret.providerId)?.clientCredentials
    ?.authStyle
  return resolveMintedServiceAccountToken(
    credentialId,
    async () => {
      // The mint is shared by every coalesced caller, so no one caller's signal may cancel it.
      const minted = await mint({ clientId, clientSecret, domain })
      return {
        token: { accessToken: minted.accessToken, domain, ...(authStyle ? { authStyle } : {}) },
        expiresInSeconds: minted.expiresInSeconds,
      }
    },
    options,
    true,
    stored
  )
}

interface ServiceAccountTokenOptions extends CredentialTokenResolutionOptions {
  scopes?: string[]
  impersonateEmail?: string
}

type ServiceAccountTokenResolver = (
  credentialId: string,
  options: ServiceAccountTokenOptions
) => Promise<ServiceAccountTokenResult>

/**
 * Resolver registry for the bespoke service-account providers. Token-paste
 * providers (registered in `TOKEN_SERVICE_ACCOUNT_DESCRIPTORS`) resolve
 * generically: the stored token IS the access token.
 */
const SERVICE_ACCOUNT_TOKEN_RESOLVERS: Record<string, ServiceAccountTokenResolver> = {
  [AWS_SERVICE_ACCOUNT_PROVIDER_ID]: async (credentialId) => ({
    accessToken: credentialId,
  }),
  [MICROSOFT_APP_SERVICE_ACCOUNT_PROVIDER_ID]: async (credentialId, options) => {
    const { resolveMicrosoftAppCredentialToken } =
      await import('@/lib/credentials/microsoft-app-service-account.server')
    return resolveMicrosoftAppCredentialToken(credentialId, options.service, options.signal)
  },
  [DATABRICKS_SERVICE_ACCOUNT_PROVIDER_ID]: async (credentialId, options) => {
    const { resolveDatabricksCredentialToken } =
      await import('@/lib/credentials/databricks-service-account.server')
    return resolveDatabricksCredentialToken(credentialId, options.signal)
  },
  [ORACLE_DATABASE_SERVICE_ACCOUNT_PROVIDER_ID]: async (credentialId) => ({
    accessToken: credentialId,
  }),
  [OCI_API_KEY_SERVICE_ACCOUNT_PROVIDER_ID]: async (credentialId) => ({
    accessToken: credentialId,
  }),
  // A saved database connection is read inside the tool operation, bound to the run's owner.
  ...Object.fromEntries(
    Object.values(DATABASE_CONNECTION_DESCRIPTORS).map(({ providerId }) => [
      providerId,
      async (credentialId: string) => ({ accessToken: credentialId }),
    ])
  ),
  [GITHUB_INSTALLATION_PROVIDER_ID]: async (credentialId, { githubRepositoryScope }) => {
    if (!githubRepositoryScope)
      throw new Error('GitHub installation tokens require a source repository')
    const [row] = await db
      .select({
        type: credential.type,
        providerId: credential.providerId,
        encryptedServiceAccountKey: credential.encryptedServiceAccountKey,
        providerSubjectId: credential.providerSubjectId,
        providerTenantId: credential.providerTenantId,
        revokedAt: credential.revokedAt,
      })
      .from(credential)
      .where(eq(credential.id, credentialId))
      .limit(1)
    if (
      row?.type !== 'service_account' ||
      row.providerId !== GITHUB_INSTALLATION_PROVIDER_ID ||
      row.revokedAt ||
      !row.encryptedServiceAccountKey ||
      row.encryptedServiceAccountKey.length > 16_384
    ) {
      throw new Error('GitHub installation credential is unavailable')
    }
    const binding = parseGitHubInstallationBinding(
      await decryptSecretJson(row.encryptedServiceAccountKey)
    )
    if (
      row.providerSubjectId !== binding.installationId ||
      row.providerTenantId !== binding.accountId
    ) {
      throw new Error('GitHub installation credential identity does not match its binding')
    }
    return resolveGitHubInstallationAccessToken(binding, githubRepositoryScope)
  },
  [ATLASSIAN_SERVICE_ACCOUNT_PROVIDER_ID]: async (credentialId, options) => {
    const stored = await readStoredServiceAccountSecret(
      credentialId,
      'Atlassian service account secret not found'
    )
    const secret = parseAtlassianServiceAccountSecret(stored.decrypted)
    if (!('authMethod' in secret)) {
      return { accessToken: secret.apiToken, cloudId: secret.cloudId, domain: secret.domain }
    }
    const { clientId, clientSecret, cloudId, domain } = secret
    return resolveMintedServiceAccountToken(
      credentialId,
      async () => {
        const minted = await mintAtlassianServiceAccountToken(clientId, clientSecret)
        return {
          token: { accessToken: minted.accessToken, cloudId, domain },
          expiresInSeconds: minted.expiresInSeconds,
        }
      },
      options,
      true,
      stored
    )
  },
  [SLACK_CUSTOM_BOT_PROVIDER_ID]: async (credentialId) => {
    const botCredential = await getSlackBotCredential(credentialId)
    if (!botCredential) {
      throw new Error('Slack bot credential not found')
    }
    return { accessToken: botCredential.botToken }
  },
  [GOOGLE_SERVICE_ACCOUNT_PROVIDER_ID]: async (
    credentialId,
    { scopes, impersonateEmail, privacyMode, service, signal }
  ) => {
    if (!scopes?.length) {
      throw new Error('Scopes are required for service account credentials')
    }
    return {
      accessToken: await getServiceAccountToken(credentialId, scopes, impersonateEmail, {
        privacyMode,
        service,
        signal,
      }),
    }
  },
}

/**
 * Single dispatch point for turning a `service_account` credential into an
 * access token, keyed on `providerId`. Both `refreshAccessTokenIfNeeded` and
 * `resolveCredentialAccessToken` go through here, so a new service-account
 * provider is one registry entry and an unknown provider fails loudly instead
 * of silently attempting a Google JWT.
 */
export async function resolveServiceAccountToken(
  credentialId: string,
  providerId: string | null | undefined,
  scopes?: string[],
  impersonateEmail?: string,
  options?: CredentialTokenResolutionOptions
): Promise<ServiceAccountTokenResult> {
  if (providerId === SNOWFLAKE_SERVICE_ACCOUNT_PROVIDER_ID) {
    const { resolveSnowflakeCredentialToken } =
      await import('@/lib/credentials/snowflake-service-account.server')
    return resolveSnowflakeCredentialToken(credentialId)
  }
  if (providerId && isTokenServiceAccountProviderId(providerId)) {
    const stored = await readStoredServiceAccountSecret(
      credentialId,
      'Token service account secret not found'
    )
    const parsed = parseTokenServiceAccountSecret(stored.decrypted, providerId)
    // A credential saved before its provider gained a defaulted region or host stores none, and
    // resolves to that default: the host it has always used.
    const domain = parsed.domain || getTokenServiceAccountDomainDefault(providerId)
    const secret = domain === undefined ? parsed : { ...parsed, domain }
    if ('authMethod' in secret) {
      return resolveTokenClientCredentialToken(credentialId, secret, stored, options)
    }
    const descriptor = getTokenServiceAccountDescriptor(providerId)
    const descriptorAuthStyle = descriptor?.authStyle
    return {
      accessToken: secret.apiToken,
      domain: secret.domain,
      providerWorkspaceId: secret.providerWorkspaceId,
      ...(descriptor?.passwordWithUsername && secret.providerWorkspaceId
        ? { authStyle: 'basic' as const }
        : descriptorAuthStyle === 'x-api-token'
          ? { authStyle: descriptorAuthStyle }
          : {}),
    }
  }
  if (providerId && isClientCredentialAccountProviderId(providerId)) {
    return resolveClientCredentialAccountToken(credentialId, providerId, options)
  }
  const resolver =
    providerId && Object.hasOwn(SERVICE_ACCOUNT_TOKEN_RESOLVERS, providerId)
      ? SERVICE_ACCOUNT_TOKEN_RESOLVERS[providerId]
      : undefined
  if (!resolver) {
    throw new Error(`Unsupported service-account provider: ${providerId ?? 'unknown'}`)
  }
  return resolver(credentialId, { scopes, impersonateEmail, ...options })
}

/**
 * Safely inserts an account record, handling duplicate constraint violations gracefully.
 * If a duplicate is detected (unique constraint violation), logs a warning and returns success.
 */
export async function safeAccountInsert(
  data: AccountInsertData,
  context: { provider: string; identifier?: string }
): Promise<void> {
  try {
    await db.insert(account).values(data)
    logger.info(`Created new ${context.provider} account for user`, { userId: data.userId })
  } catch (error: any) {
    if (getPostgresErrorCode(error) === '23505') {
      logger.error(`Duplicate ${context.provider} account detected, credential already exists`, {
        userId: data.userId,
        identifier: context.identifier,
      })
    } else {
      throw error
    }
  }
}

/**
 * Get a credential by resolved account ID and verify it belongs to the user.
 */
async function getCredentialByAccountId(requestId: string, accountId: string, userId: string) {
  const credentials = await db
    .select()
    .from(account)
    .where(and(eq(account.id, accountId), eq(account.userId, userId)))
    .limit(1)

  if (!credentials.length) {
    logger.warn('Credential not found', { requestId })
    return undefined
  }

  return {
    ...credentials[0],
    resolvedCredentialId: accountId,
  }
}

/**
 * Get a credential by ID and verify it belongs to the user.
 */
export async function getCredential(requestId: string, credentialId: string, userId: string) {
  const resolved = await resolveOAuthAccountId(credentialId)
  if (!resolved) {
    logger.warn('Credential is not an OAuth credential', { requestId })
    return undefined
  }
  return getCredentialByAccountId(requestId, resolved.accountId, userId)
}

interface CoalescedRefreshOptions {
  accountId: string
  providerId: string
  refreshToken: string
  /** External provider account id (`account.accountId`), used to scope Slack refreshes per installation. */
  providerAccountId?: string | null
  oauthConfig?: string | null
  /** The account row the caller read: its tokens, recorded revocation, and version, read together. */
  chain?: StoredOAuthTokens
  requestId?: string
  userId?: string
  privacyMode?: 'selector'
}

const refreshRevocationColumns = {
  refreshRevokedAt: account.refreshRevokedAt,
  refreshRevokedCode: account.refreshRevokedCode,
  refreshRevokedTokenHash: account.refreshRevokedTokenHash,
}

/** An `account` row's refresh token with the revocation recorded against it. */
type RevocableChain = Pick<
  typeof account.$inferSelect,
  'refreshToken' | 'refreshRevokedAt' | 'refreshRevokedCode' | 'refreshRevokedTokenHash'
>

/**
 * How long a recorded revocation is trusted before one refresh re-probes the provider. A revoked
 * grant almost never comes back, but a few rejections clear without the owner reconnecting (a
 * Microsoft Conditional Access block an admin lifts), so a dead credential costs one provider call
 * a day instead of one per run, and still recovers on its own when the provider relents.
 */
const REVOKED_REFRESH_REPROBE_INTERVAL_MS = 24 * 60 * 60 * 1000

function refreshTokenFingerprint(refreshToken: string): string {
  return privateCredentialIdentity('oauth-revoked-refresh-token', refreshToken)
}

/**
 * The provider's revocation code when it was recorded against the refresh token stored now. A
 * marker left behind by an older chain fingerprints a token no longer stored, so a reconnect or a
 * rotation by any writer supersedes it without having to clear it.
 */
function recordedRevocationCode(chain: RevocableChain | null | undefined): string | null {
  if (!chain?.refreshToken || !chain.refreshRevokedCode || !chain.refreshRevokedTokenHash) {
    return null
  }
  return chain.refreshRevokedTokenHash === refreshTokenFingerprint(chain.refreshToken)
    ? chain.refreshRevokedCode
    : null
}

function isRevocationReprobeDue(chain: RevocableChain | null | undefined): boolean {
  const revokedAt = chain?.refreshRevokedAt
  return !revokedAt || Date.now() - revokedAt.getTime() >= REVOKED_REFRESH_REPROBE_INTERVAL_MS
}

/** What one coalesced refresh produced; `null` is a failure worth retrying later. */
type RefreshOutcome =
  | { kind: 'token'; accessToken: string }
  | { kind: 'revoked'; errorCode: string }
  | { kind: 'egress_unavailable'; error: OutboundRoutingError }

function tokenOutcome(accessToken: string | null): RefreshOutcome | null {
  return accessToken ? { kind: 'token', accessToken } : null
}

function revokedOutcome(errorCode: string | null): RefreshOutcome | null {
  return errorCode ? { kind: 'revoked', errorCode } : null
}

/** The rows holding one refresh chain: the account, or every row of a Slack installation. */
function chainRowsFilter(accountId: string, slackTeamId: string | null) {
  return slackTeamId ? installationFilter(slackTeamId) : eq(account.id, accountId)
}

/**
 * Records that the provider revoked `rejectedRefreshToken`, only on rows that still hold it and
 * that no writer touched since `chainVersion` was read: a refresh that lost a race to a reconnect
 * (which may keep the same refresh token) or a newer rotation matches nothing and cannot mark the
 * live chain revoked. Leaves `updated_at` alone, so it stays the chain version. Recording again
 * restarts the re-probe window. The owner's reconnect email is queued in the same transaction,
 * except on a re-probe of a revocation already announced.
 */
async function recordRefreshRevocation(
  scope: { accountId: string; slackTeamId: string | null },
  rejectedRefreshToken: string,
  errorCode: string,
  chainVersion: Date | undefined
): Promise<boolean> {
  const revokedTokenHash = refreshTokenFingerprint(rejectedRefreshToken)
  const newlyRevoked = await db.transaction(async (tx) => {
    const chain = await tx
      .select({
        id: account.id,
        refreshToken: account.refreshToken,
        notifiedHash: account.refreshRevokedNotifiedHash,
        recordedHash: account.refreshRevokedTokenHash,
      })
      .from(account)
      .where(
        and(
          chainRowsFilter(scope.accountId, scope.slackTeamId),
          // Raw sql params skip drizzle's column mapping, so the Date is serialized explicitly;
          // truncation keeps a version read back at millisecond precision comparable. A row that
          // vanished before it could be read has no version and matches nothing anyway.
          chainVersion
            ? sql`date_trunc('milliseconds', ${account.updatedAt}) <= ${chainVersion.toISOString()}`
            : undefined
        )
      )
      .orderBy(account.id)
      .for('no key update')
    const revoked = chain.filter((row) => row.refreshToken === rejectedRefreshToken)
    if (revoked.length === 0) return null

    await tx
      .update(account)
      .set({
        refreshRevokedAt: new Date(),
        refreshRevokedCode: errorCode,
        refreshRevokedTokenHash: revokedTokenHash,
      })
      .where(
        inArray(
          account.id,
          revoked.map((row) => row.id)
        )
      )
    await enqueueConnectionReconnectNotices(tx, {
      kind: 'account',
      ids: revoked.flatMap((row) => (row.notifiedHash === revokedTokenHash ? [] : [row.id])),
    })
    return revoked.flatMap((row) => (row.recordedHash === revokedTokenHash ? [] : [row.id]))
  })
  if (!newlyRevoked) return false
  /** Awaited: the revocation is recorded once, and a background run may end right after this fails. */
  if (newlyRevoked.length > 0) await auditRefreshFailures(newlyRevoked)
  return true
}

/** Records, wherever a credential uses one of these accounts, that it now needs reconnecting. */
async function auditRefreshFailures(accountIds: string[]): Promise<void> {
  try {
    const affected = await db
      .select({
        id: credential.id,
        displayName: credential.displayName,
        providerId: credential.providerId,
        workspaceId: credential.workspaceId,
        organizationId: credential.organizationId,
      })
      .from(credential)
      .where(inArray(credential.accountId, accountIds))
    await Promise.all(
      affected.map((row) =>
        recordAuditOnce(generateId(), {
          workspaceId: row.workspaceId,
          actorId: null,
          actorName: 'System',
          detached: true,
          action: AuditAction.CREDENTIAL_REFRESH_FAILED,
          resourceType: AuditResourceType.CREDENTIAL,
          resourceId: row.id,
          resourceName: row.displayName,
          description: `The provider refused to renew credential "${row.displayName}"`,
          metadata: {
            providerId: row.providerId,
            ...(row.organizationId ? { organizationId: row.organizationId } : {}),
          },
        })
      )
    )
  } catch (error) {
    logger.error('Failed to record credential refresh failures', { error: toError(error).message })
  }
}

/**
 * Leave time for request preparation and transit, including when reusing another worker's token.
 * Instagram instead uses its age-gated long-lived token refresh policy.
 */
function isOAuthAccessTokenExpiring(
  expiresAt: Date | null | undefined,
  providerId: string,
  now = new Date()
): boolean {
  const refreshWindowMs = isInstagramProvider(providerId) ? 0 : OAUTH_ACCESS_TOKEN_REFRESH_WINDOW_MS
  return expiresAt != null && expiresAt.getTime() <= now.getTime() + refreshWindowMs
}

/**
 * Where a provider can refresh ahead of expiry, a caller is served the stored token with this much
 * validity left or less while a background refresh replaces it. It starts above
 * {@link OAUTH_ACCESS_TOKEN_REFRESH_WINDOW_MS}, so a served token keeps the same headroom a caller
 * that waits for its refresh gets: callers that resolve once and reuse the token through a long
 * batch (the pollers) depend on it.
 */
const OAUTH_REFRESH_AHEAD_WINDOW_MS = 10 * 60 * 1000
/**
 * Spreads when credentials that expire together start refreshing ahead. Kept below the gap between
 * the two windows so every account still refreshes ahead before callers have to wait.
 */
const OAUTH_REFRESH_AHEAD_JITTER_MS = 60 * 1000

/**
 * A Google refresh does not rotate the refresh token, and Microsoft does not revoke the old one
 * when issuing a new one (learn.microsoft.com, "Refresh tokens in the Microsoft identity
 * platform"); serving the stored access token meanwhile relies on it staying valid until expiry.
 */
function refreshesAheadOfExpiry(providerId: string): boolean {
  return (
    providerId === 'google' || providerId.startsWith('google-') || isMicrosoftProvider(providerId)
  )
}

function refreshAheadJitterMs(accountId: string): number {
  return (
    createHash('sha256').update(accountId).digest().readUInt32BE(0) % OAUTH_REFRESH_AHEAD_JITTER_MS
  )
}

/** The stored token state of one OAuth account row that decides whether it refreshes. */
interface StoredOAuthTokens extends RevocableChain {
  accessToken: string | null
  accessTokenExpiresAt: Date | null
  refreshTokenExpiresAt?: Date | null
  updatedAt: Date
}

/**
 * How a caller gets a usable access token from what an account row stores:
 * - `fresh`: use the stored token (or report that none is stored).
 * - `unrefreshable`: the stored token expired and nothing can refresh it.
 * - `refresh-ahead`: use the still-valid stored token and refresh in the background.
 * - `refresh-or-reuse`: wait for a refresh the token's own validity does not need, keeping the
 *   stored token if it fails (Instagram long-lived renewal; Microsoft refresh-token aging
 *   refreshes ahead instead).
 * - `must-refresh`: wait for the refresh; the stored token cannot serve the request.
 */
type AccessTokenRefreshPlan =
  | { kind: 'fresh' }
  | { kind: 'unrefreshable' }
  | { kind: 'refresh-ahead' | 'refresh-or-reuse' | 'must-refresh'; refreshToken: string }

function planAccessTokenRefresh(
  accountId: string,
  providerId: string,
  stored: StoredOAuthTokens,
  now: Date
): AccessTokenRefreshPlan {
  const { accessToken, refreshToken, accessTokenExpiresAt, refreshTokenExpiresAt } = stored
  if (!refreshToken) {
    return accessTokenExpiresAt && accessTokenExpiresAt <= now
      ? { kind: 'unrefreshable' }
      : { kind: 'fresh' }
  }
  if (!accessToken) return { kind: 'must-refresh', refreshToken }
  if (accessTokenExpiresAt && isOAuthAccessTokenExpiring(accessTokenExpiresAt, providerId, now)) {
    return { kind: 'must-refresh', refreshToken }
  }
  const refreshesAhead = refreshesAheadOfExpiry(providerId)
  if (
    refreshesAhead &&
    accessTokenExpiresAt &&
    accessTokenExpiresAt.getTime() - now.getTime() <=
      OAUTH_REFRESH_AHEAD_WINDOW_MS - refreshAheadJitterMs(accountId)
  ) {
    return { kind: 'refresh-ahead', refreshToken }
  }
  /** Microsoft refresh tokens expire after 90 days without use. */
  const refreshTokenAging =
    isMicrosoftProvider(providerId) &&
    refreshTokenExpiresAt != null &&
    refreshTokenExpiresAt.getTime() <=
      now.getTime() + PROACTIVE_REFRESH_THRESHOLD_DAYS * 24 * 60 * 60 * 1000
  /** Instagram long-lived tokens can only be refreshed while still valid. */
  const instagramRenewal =
    isInstagramProvider(providerId) &&
    shouldProactivelyRefreshInstagramToken({
      accessTokenExpiresAt,
      updatedAt: stored.updatedAt,
      now,
    })
  if (refreshTokenAging || instagramRenewal) {
    return { kind: refreshesAhead ? 'refresh-ahead' : 'refresh-or-reuse', refreshToken }
  }
  return { kind: 'fresh' }
}

/**
 * Lock budgets sized past the provider call: the lease covers
 * {@link TOKEN_REFRESH_TIMEOUT_MS} plus headroom for the account read before it and
 * the rotated write after it, so a leader still talking to a slow provider keeps its
 * lease instead of letting a second leader start a competing rotation; and followers
 * poll for the lease's full lifetime, so a slow-but-successful refresh is observed
 * rather than reported as a failure. Both are latency knobs, not correctness
 * guarantees: a lease is only ever a lease, and chain integrity under lock expiry or
 * an unlocked writer is enforced at the write, which rotates a chain only from the
 * refresh token it started from (`ifChainUnchangedSince` for a Slack installation).
 */
const REFRESH_LOCK_HEADROOM_MS = 15_000
const REFRESH_LOCK_TTL_SEC = Math.ceil((TOKEN_REFRESH_TIMEOUT_MS + REFRESH_LOCK_HEADROOM_MS) / 1000)
const REFRESH_FOLLOWER_MAX_WAIT_MS = REFRESH_LOCK_TTL_SEC * 1000
/**
 * How long callers sharing one in-process refresh wait for it: a follower's full wait, then the
 * leader run it may take over when that wait ends with a lapsed lease (budgeted like any lease),
 * plus headroom for the lock round trips around them; so a follower concludes on its own, and a
 * leader hung in this process still fails its callers instead of wedging them.
 */
const REFRESH_SETTLE_TIMEOUT_MS =
  REFRESH_FOLLOWER_MAX_WAIT_MS + REFRESH_LOCK_TTL_SEC * 1000 + REFRESH_LOCK_HEADROOM_MS

/**
 * The raw scope one refresh coordinates on: the account row, or the installation for a Slack
 * bot token, whose sibling rows all hold one chain.
 */
function refreshCoordinationScope(
  accountId: string,
  providerId: string,
  providerAccountId: string | null | undefined,
  idToken?: string | null
): string {
  if (providerId === 'shopify' && idToken) return getShopifyRefreshScope(idToken)
  const slackTeamId = isSlackProvider(providerId) ? extractSlackTeamId(providerAccountId) : null
  return slackTeamId ? `slack:${slackTeamId}` : accountId
}

/** A terminal refresh rejection recorded for a credential's account. */
export interface CredentialTerminalRefreshError {
  errorCode: string
  /** The account's provider, which decides what some codes mean (see `isCredentialRevocationError`). */
  providerId: string
}

/**
 * The terminal error the refresh path last recorded for a credential's account, if any. A
 * revoked grant is recorded on the account row until its owner reconnects; a misconfigured app
 * registration flags the account in Redis for an hour so nothing retries it; a caller that finds no
 * token can read the flag to tell that outcome from a passing failure worth retrying, and
 * classify it with `isCredentialRevocationError` to tell whether only reauthorizing resolves it.
 */
export async function getCredentialTerminalRefreshError(
  credentialId: string
): Promise<CredentialTerminalRefreshError | null> {
  const resolved = await resolveOAuthAccountId(credentialId)
  if (!resolved || resolved.credentialType === 'service_account' || !resolved.accountId) return null
  const [row] = await db
    .select({
      providerId: account.providerId,
      providerAccountId: account.accountId,
      idToken: account.idToken,
      refreshToken: account.refreshToken,
      ...refreshRevocationColumns,
    })
    .from(account)
    .where(eq(account.id, resolved.accountId))
    .limit(1)
  if (!row) return null
  const recorded = recordedRevocationCode(row)
  if (recorded) return { errorCode: recorded, providerId: row.providerId }
  const errorCode = await getRecentTerminalError(
    getOAuthRefreshCoordinationIdentity(
      refreshCoordinationScope(
        resolved.accountId,
        row.providerId,
        row.providerAccountId,
        row.idToken
      )
    )
  )
  return errorCode ? { errorCode, providerId: row.providerId } : null
}

/**
 * Clears the revocation recorded on an account's own row after its owner reauthorized it. A
 * reauthorization can keep the old refresh token when the provider issues none, which the
 * revocation's token fingerprint cannot tell from no reauthorization at all. One conditional
 * statement with no Redis, so the sign-in path gains no dependency and most logins write nothing.
 */
export async function clearRecordedRevocation(accountId: string): Promise<void> {
  await db
    .update(account)
    .set(CLEARED_REFRESH_REVOCATION)
    .where(and(eq(account.id, accountId), isNotNull(account.refreshRevokedTokenHash)))
}

/**
 * Clears every refresh failure recorded against an account after its owner reauthorized it: the
 * revocation on its chain's rows (every row of a Slack installation) and the Redis terminal-error
 * flag.
 */
export async function clearOAuthRefreshFailure(accountId: string): Promise<void> {
  const [row] = await db
    .select({
      providerId: account.providerId,
      providerAccountId: account.accountId,
      idToken: account.idToken,
    })
    .from(account)
    .where(eq(account.id, accountId))
    .limit(1)
  if (!row) return
  const slackTeamId = isSlackProvider(row.providerId)
    ? extractSlackTeamId(row.providerAccountId)
    : null
  await Promise.all([
    slackTeamId
      ? db
          .update(account)
          .set(CLEARED_REFRESH_REVOCATION)
          .where(and(installationFilter(slackTeamId), isNotNull(account.refreshRevokedTokenHash)))
      : clearRecordedRevocation(accountId),
    clearOAuthRefreshDeadFlag(
      refreshCoordinationScope(accountId, row.providerId, row.providerAccountId, row.idToken)
    ),
  ])
}

interface StoredChain extends RevocableChain {
  accessToken: string | null
  accessTokenExpiresAt: Date | null
  updatedAt: Date
}

/**
 * Writes a refreshed chain only if the account still holds the refresh token the refresh started
 * from, compared as plaintext under a row lock. False when another writer rotated first or the
 * account is gone.
 */
async function rotateIfChainUnchanged(
  accountId: string,
  startedFrom: string,
  updateData: Record<string, unknown>
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ refreshToken: account.refreshToken })
      .from(account)
      .where(eq(account.id, accountId))
      .for('no key update')
    if (current?.refreshToken !== startedFrom) return false
    await tx.update(account).set(updateData).where(eq(account.id, accountId))
    return true
  })
}

/** The chain an account row holds now, or nothing when the account is gone. */
async function readStoredChain(accountId: string): Promise<StoredChain | undefined> {
  const [stored] = await db
    .select({
      accessToken: account.accessToken,
      accessTokenExpiresAt: account.accessTokenExpiresAt,
      refreshToken: account.refreshToken,
      updatedAt: account.updatedAt,
      ...refreshRevocationColumns,
    })
    .from(account)
    .where(eq(account.id, accountId))
    .limit(1)
  return stored
}

/**
 * The stored access token when it can still serve a request, as a follower would take it: a
 * chain another writer just rotated carries one, and a token that has already expired is no
 * answer at all.
 */
function usableStoredToken(stored: StoredChain, providerId: string): string | null {
  return stored.accessToken && !isOAuthAccessTokenExpiring(stored.accessTokenExpiresAt, providerId)
    ? stored.accessToken
    : null
}

async function performCoalescedRefresh({
  accountId,
  providerId,
  refreshToken,
  providerAccountId,
  oauthConfig,
  chain,
  requestId,
  userId,
  privacyMode,
}: CoalescedRefreshOptions): Promise<RefreshOutcome | null> {
  if (providerId === 'shopify') return tokenOutcome(await refreshShopifyInstallation(accountId))
  /**
   * Slack bot tokens are per-installation (team × app): every account row for
   * one team holds a copy of the same rotating chain, so refreshes are locked,
   * dead-flagged, and written per installation rather than per row.
   */
  const slackTeamId = isSlackProvider(providerId) ? extractSlackTeamId(providerAccountId) : null
  const scopeKey = getOAuthRefreshCoordinationIdentity(
    refreshCoordinationScope(accountId, providerId, providerAccountId)
  )

  const logContext = {
    ...(requestId ? { requestId } : {}),
    ...(privacyMode === 'selector' || !userId ? {} : { userId }),
    ...(privacyMode === 'selector' || !slackTeamId ? {} : { slackTeamId }),
    providerId,
    ...(privacyMode === 'selector' ? {} : { accountId }),
  }

  // A recorded revocation answers without the provider until the daily re-probe; the caller logs it.
  const recordedCode = recordedRevocationCode(chain)
  if (recordedCode && !isRevocationReprobeDue(chain)) return revokedOutcome(recordedCode)

  const deadCode = await getRecentTerminalError(scopeKey)
  if (deadCode) {
    logger.warn('Skipping refresh: credential recently failed', {
      ...logContext,
      errorCode: deadCode,
    })
    return null
  }

  const lockKey = `oauth:refresh:${scopeKey}`

  const refreshPromise = coalesceLocally(
    lockKey,
    () =>
      withLeaderLock<RefreshOutcome>({
        key: lockKey,
        ttlSec: REFRESH_LOCK_TTL_SEC,
        maxWaitMs: REFRESH_FOLLOWER_MAX_WAIT_MS,
        onLeader: async () => {
          try {
            /**
             * Reread under the lock: another process may have recorded a revocation or flagged the
             * credential dead after the caller read the row (a follower taking over the lock after
             * a failed leader released it sees only these), and the version guards the record
             * against a reconnect that lands while the provider call is in flight.
             */
            const current = await readStoredChain(accountId)
            const recordedMeanwhile = recordedRevocationCode(current)
            if (recordedMeanwhile && !isRevocationReprobeDue(current)) {
              return revokedOutcome(recordedMeanwhile)
            }
            if (await getRecentTerminalError(scopeKey)) return null
            /**
             * A writer that stored a new token after the caller's read (a refresh that finished just
             * before this one took the lock, or a reconnect) already answers it, so this refresh
             * would only spend a provider call. The token must still clear the headroom a waiting
             * caller is promised, and sit outside the refresh-ahead window so the next caller does
             * not start another refresh straight away.
             */
            const storedSinceRead =
              !slackTeamId &&
              !recordedMeanwhile &&
              current &&
              chain &&
              current.updatedAt > chain.updatedAt &&
              current.accessToken !== chain.accessToken &&
              !(
                refreshesAheadOfExpiry(providerId) &&
                current.accessTokenExpiresAt &&
                current.accessTokenExpiresAt.getTime() <= Date.now() + OAUTH_REFRESH_AHEAD_WINDOW_MS
              )
                ? usableStoredToken(current, providerId)
                : null
            if (storedSinceRead) {
              logger.info('Using the token stored since this caller read the account', logContext)
              return tokenOutcome(storedSinceRead)
            }
            let chainVersion = current?.updatedAt
            let refreshTokenToUse = refreshToken
            let slackChainVersion: Date | null = null
            if (slackTeamId) {
              const freshest = await getFreshestSlackChain(slackTeamId)
              if (!freshest) {
                throw new Error(
                  `No refresh-capable account row found for Slack installation ${slackTeamId}`
                )
              }
              slackChainVersion = freshest.chainVersion
              chainVersion = freshest.chainVersion
              if (
                freshest.accessToken &&
                freshest.accessTokenExpiresAt &&
                !isOAuthAccessTokenExpiring(freshest.accessTokenExpiresAt, providerId)
              ) {
                await fanOutSlackTokenChain(
                  slackTeamId,
                  {
                    accessToken: freshest.accessToken,
                    refreshToken: freshest.refreshToken,
                    accessTokenExpiresAt: freshest.accessTokenExpiresAt,
                  },
                  { ifChainUnchangedSince: freshest.chainVersion }
                )
                logger.info('Reused freshest Slack installation token', logContext)
                return tokenOutcome(freshest.accessToken)
              }
              refreshTokenToUse = freshest.refreshToken
            }

            let quickBooksClientConfig
            if (providerId === 'quickbooks') {
              if (!oauthConfig) {
                throw new Error('QuickBooks OAuth client configuration is missing')
              }
              quickBooksClientConfig = await decryptQuickBooksOAuthClientConfig(oauthConfig)
            }
            const result = await refreshOAuthToken(providerId, refreshTokenToUse, {
              clientOverride: quickBooksClientConfig,
              providerAccountId,
            })

            if (!result.ok) {
              const { errorCode } = result
              const revoked = isCredentialRevocationError(errorCode, providerId)
              if (!revoked) {
                logger.error('Failed to refresh token', {
                  ...logContext,
                  errorCode,
                  message: result.message,
                })
              }
              const chainScope = { accountId, slackTeamId }
              if (errorCode && isTerminalRefreshError(errorCode, providerId)) {
                // A refresh that lost a race with a concurrent connect or a newer
                // rotation fails with a revoked/rotated-out token even though the
                // account just got a live chain — recording it then would take
                // down a healthy credential.
                if (
                  slackChainVersion &&
                  (await hasSlackChainMoved(slackTeamId!, slackChainVersion))
                ) {
                  logger.info('Skipping dead flag: Slack chain moved during refresh', logContext)
                  return null
                }
                if (!slackTeamId) {
                  const stored = await readStoredChain(accountId)
                  if (stored && stored.refreshToken !== refreshToken) {
                    logger.info('Skipping dead flag: chain moved during refresh', logContext)
                    return tokenOutcome(usableStoredToken(stored, providerId))
                  }
                }
                if (!revoked) {
                  await markCredentialDead(scopeKey, errorCode)
                  return null
                }
                if (
                  !(await recordRefreshRevocation(
                    chainScope,
                    refreshTokenToUse,
                    errorCode,
                    chainVersion
                  ))
                ) {
                  logger.info('Skipping revocation record: chain moved during refresh', logContext)
                  return null
                }
                // Logged once per rejection; later runs short-circuited by the record stay silent.
                logger.warn('Provider revoked the refresh token; recorded until reconnect', {
                  ...logContext,
                  errorCode,
                })
                return revokedOutcome(errorCode)
              }
              // A re-probe that fails for a passing reason keeps the revocation, unless the chain moved.
              const stillRevoked =
                recordedCode !== null &&
                (await recordRefreshRevocation(
                  chainScope,
                  refreshTokenToUse,
                  recordedCode,
                  chainVersion
                ))
              return stillRevoked ? revokedOutcome(recordedCode) : null
            }

            const accessTokenExpiresAt = new Date(Date.now() + result.expiresIn * 1000)

            if (slackTeamId) {
              await fanOutSlackTokenChain(
                slackTeamId,
                {
                  accessToken: result.accessToken,
                  refreshToken: result.refreshToken || refreshTokenToUse,
                  accessTokenExpiresAt,
                },
                { ifChainUnchangedSince: slackChainVersion ?? undefined, freshlyIssued: true }
              )
            } else {
              const updateData: Record<string, unknown> = {
                accessToken: result.accessToken,
                accessTokenExpiresAt,
                ...CLEARED_REFRESH_REVOCATION,
                updatedAt: new Date(),
              }
              if (result.refreshToken && result.refreshToken !== refreshToken) {
                updateData.refreshToken = result.refreshToken
              }
              if (isMicrosoftProvider(providerId)) {
                updateData.refreshTokenExpiresAt = getMicrosoftRefreshTokenExpiry()
              }
              if (result.refreshTokenExpiresIn) {
                updateData.refreshTokenExpiresAt = new Date(
                  Date.now() + result.refreshTokenExpiresIn * 1000
                )
              }

              /**
               * The chain is rotated only from the refresh token this refresh started from.
               * A lease is not mutual exclusion: it can expire under a slow provider or a
               * paused process while the leader is still running, and an unconditional
               * write would then let this refresh overwrite a newer rotation with a chain
               * the provider has already retired, which the next refresh pays for as
               * `invalid_grant` and, under reuse detection, as a revoked grant. When no row
               * matches, another writer rotated first: its chain is the live one, so this
               * caller uses what is stored and never retries the provider.
               */
              const rotated = await rotateIfChainUnchanged(accountId, refreshToken, updateData)
              if (!rotated) {
                const stored = await readStoredChain(accountId)
                if (!stored) {
                  logger.warn('Rotation write found no account; the credential is gone', logContext)
                  return null
                }
                logger.warn(
                  'Rotation write lost to a newer chain; using the stored token',
                  logContext
                )
                return tokenOutcome(usableStoredToken(stored, providerId))
              }
            }

            logger.info('Successfully refreshed access token', logContext)
            return { kind: 'token', accessToken: result.accessToken }
          } catch (error) {
            if (error instanceof OutboundRoutingError) {
              logger.warn('Egress route unavailable for token refresh', {
                ...logContext,
                code: error.code,
              })
              return { kind: 'egress_unavailable', error }
            }
            logger.error('Refresh failed inside leader path', {
              ...logContext,
              ...(privacyMode === 'selector' ? {} : { error: toError(error).message }),
            })
            return revokedOutcome(recordedCode)
          }
        },
        onFollower: async () => {
          try {
            const [row] = await db
              .select({
                accessToken: account.accessToken,
                accessTokenExpiresAt: account.accessTokenExpiresAt,
                refreshToken: account.refreshToken,
                ...refreshRevocationColumns,
              })
              .from(account)
              .where(eq(account.id, accountId))
              .limit(1)
            if (
              row?.accessToken &&
              row.accessTokenExpiresAt &&
              !isOAuthAccessTokenExpiring(row.accessTokenExpiresAt, providerId)
            ) {
              logger.info('Got fresh access token from coalesced refresh', logContext)
              return { kind: 'token', accessToken: row.accessToken }
            }
            const revokedByLeader = recordedRevocationCode(row)
            return revokedByLeader && !isRevocationReprobeDue(row)
              ? revokedOutcome(revokedByLeader)
              : null
          } catch (error) {
            logger.warn('Follower DB read failed during refresh poll', {
              ...logContext,
              ...(privacyMode === 'selector' ? {} : { error: toError(error).message }),
            })
            return null
          }
        },
      }),
    REFRESH_SETTLE_TIMEOUT_MS
  )

  try {
    return await refreshPromise
  } catch (error) {
    logger.error('Coalesced refresh did not settle', {
      ...logContext,
      ...(privacyMode === 'selector' ? {} : { error: toError(error).message }),
    })
    return null
  }
}

/** Starts a refresh ahead of expiry; callers in the window share it through the refresh's own single-flight. */
function refreshInBackground(options: CoalescedRefreshOptions): void {
  logger.debug('Refreshing ahead of expiry; using the still-valid access token', {
    requestId: options.requestId,
  })
  // The refresh settles and logs its own failures; this catches only a setup error before it starts.
  performCoalescedRefresh(options).catch((error: unknown) => {
    logger.error('Background token refresh failed to start', {
      providerId: options.providerId,
      ...(options.privacyMode === 'selector' ? {} : { error: toError(error).message }),
    })
  })
}

type StoredAccessTokenResult =
  | { kind: 'unrefreshable' }
  | { kind: 'token'; accessToken: string | null; refreshed: boolean }
  | { kind: 'failed'; outcome: RefreshOutcome | null }

/**
 * The access token a caller can use now from what an account row stores, refreshing as
 * {@link planAccessTokenRefresh} decides. A refresh ahead of expiry runs detached on stored data
 * alone, never the caller's signal, so it outlives the request; if the process exits first, the
 * lock lease lapses and the next caller refreshes. `signal` stops only this caller's wait on a
 * refresh, which keeps running for every caller sharing it.
 */
async function resolveStoredAccessToken(
  stored: StoredOAuthTokens,
  refresh: Omit<CoalescedRefreshOptions, 'refreshToken' | 'chain'>,
  signal?: AbortSignal
): Promise<StoredAccessTokenResult> {
  const plan = planAccessTokenRefresh(refresh.accountId, refresh.providerId, stored, new Date())
  if (plan.kind === 'unrefreshable') return { kind: 'unrefreshable' }
  if (plan.kind === 'fresh') {
    return { kind: 'token', accessToken: stored.accessToken, refreshed: false }
  }
  const options: CoalescedRefreshOptions = {
    ...refresh,
    refreshToken: plan.refreshToken,
    chain: stored,
  }
  if (plan.kind === 'refresh-ahead') {
    refreshInBackground(options)
    return { kind: 'token', accessToken: stored.accessToken, refreshed: false }
  }
  const fresh = await waitWithAbort(performCoalescedRefresh(options), signal)
  if (fresh?.kind === 'token') {
    return { kind: 'token', accessToken: fresh.accessToken, refreshed: true }
  }
  if (plan.kind === 'refresh-or-reuse' && stored.accessToken) {
    logger.info('Refresh unavailable; reusing still-valid access token', {
      requestId: refresh.requestId,
    })
    return { kind: 'token', accessToken: stored.accessToken, refreshed: false }
  }
  // Sim's egress route is down: every caller surfaces it, never a missing or revoked token.
  if (fresh?.kind === 'egress_unavailable') throw fresh.error
  return { kind: 'failed', outcome: fresh }
}

export async function getOAuthToken(userId: string, providerId: string): Promise<string | null> {
  const connections = await db
    .select({
      id: account.id,
      providerAccountId: account.accountId,
      accessToken: account.accessToken,
      refreshToken: account.refreshToken,
      accessTokenExpiresAt: account.accessTokenExpiresAt,
      refreshTokenExpiresAt: account.refreshTokenExpiresAt,
      idToken: account.idToken,
      scope: account.scope,
      updatedAt: account.updatedAt,
      oauthConfig: account.oauthConfig,
      ...refreshRevocationColumns,
    })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, providerId)))
    .orderBy(desc(account.updatedAt))
    .limit(1)

  if (connections.length === 0) {
    logger.warn(`No OAuth token found for user ${userId}, provider ${providerId}`)
    return null
  }

  const credential = connections[0]
  const result = await resolveStoredAccessToken(credential, {
    accountId: credential.id,
    providerId,
    providerAccountId: credential.providerAccountId,
    oauthConfig: credential.oauthConfig,
    userId,
  })
  if (result.kind === 'unrefreshable') {
    logger.warn('OAuth access token expired and cannot be refreshed; reconnect the account')
    return null
  }
  if (result.kind === 'failed') return null
  if (!result.accessToken) {
    logger.warn(
      `Access token is null and no refresh attempted or available for user ${userId}, provider ${providerId}`
    )
    return null
  }
  if (!result.refreshed) {
    logger.info(`Found valid OAuth token for user ${userId}, provider ${providerId}`)
  }
  return result.accessToken
}

/**
 * Resolves a credential to its access token plus provider metadata
 * (`cloudId`/`domain`/`instanceUrl`/`authStyle`). Behaves exactly like
 * {@link refreshAccessTokenIfNeeded} but returns the full
 * {@link ServiceAccountTokenResult} so callers that build provider requests
 * directly (e.g. selector routes) can honor non-Bearer auth styles such as
 * Pipedrive's `x-api-token`. OAuth credentials resolve with `accessToken`
 * only.
 */
export async function resolveCredentialTokenBundle(
  credentialId: string,
  userId: string,
  requestId: string,
  scopes?: string[],
  impersonateEmail?: string,
  options?: CredentialTokenResolutionOptions
): Promise<ServiceAccountTokenResult | null> {
  const resolved = await resolveOAuthAccountId(credentialId)
  if (!resolved) {
    return null
  }

  if (resolved.credentialType === 'service_account' && resolved.credentialId) {
    logger.info('Using service account token for credential', { requestId })
    return resolveServiceAccountToken(
      resolved.credentialId,
      resolved.providerId,
      scopes,
      impersonateEmail,
      options
    )
  }

  // Use the already-resolved account ID to avoid a redundant resolveOAuthAccountId query
  const credential = await getCredentialByAccountId(requestId, resolved.accountId, userId)

  if (!credential) {
    return null
  }

  const result = await resolveStoredAccessToken(
    credential,
    {
      accountId: credential.resolvedCredentialId,
      providerId: credential.providerId,
      providerAccountId: credential.accountId,
      oauthConfig: credential.oauthConfig,
      requestId,
      userId: credential.userId,
      privacyMode: options?.privacyMode,
    },
    options?.signal
  )
  if (result.kind === 'unrefreshable') {
    logger.warn('OAuth access token expired and cannot be refreshed; reconnect the account')
    return null
  }
  if (result.kind === 'failed') {
    if (options?.throwIfRevoked && result.outcome?.kind === 'revoked') {
      throw revokedCredentialError(credential.providerId, result.outcome.errorCode)
    }
    return null
  }
  if (!result.accessToken) {
    // We have no access token and either no refresh token or not eligible to refresh
    logger.error('Missing access token for credential', { requestId })
    return null
  }
  if (!result.refreshed) logger.debug('Access token is valid for credential', { requestId })
  return { accessToken: result.accessToken }
}

/**
 * Refreshes an OAuth token if needed based on credential information.
 * Also handles service account credentials by generating a JWT-based token.
 * Thin string wrapper over {@link resolveCredentialTokenBundle}.
 * @param credentialId The ID of the credential to check and potentially refresh
 * @param userId The user ID who owns the credential (for security verification)
 * @param requestId Request ID for log correlation
 * @param scopes Optional scopes for service account token generation
 * @returns The valid access token or null if refresh fails
 */
export async function refreshAccessTokenIfNeeded(
  credentialId: string,
  userId: string,
  requestId: string,
  scopes?: string[],
  impersonateEmail?: string,
  options?: CredentialTokenResolutionOptions
): Promise<string | null> {
  const result = await resolveCredentialTokenBundle(
    credentialId,
    userId,
    requestId,
    scopes,
    impersonateEmail,
    options
  )
  return result?.accessToken ?? null
}

/**
 * Enhanced version that returns additional information about the refresh operation
 */
export async function refreshTokenIfNeeded(
  requestId: string,
  credential: any,
  credentialId: string
): Promise<{ accessToken: string; refreshed: boolean }> {
  const result = await resolveStoredAccessToken(credential, {
    accountId: credential.resolvedCredentialId ?? credentialId,
    providerId: credential.providerId,
    providerAccountId: credential.accountId,
    oauthConfig: credential.oauthConfig,
    requestId,
    userId: credential.userId,
  })
  if (result.kind === 'unrefreshable') {
    throw new Error('OAuth access token expired and cannot be refreshed; reconnect the account')
  }
  if (result.kind === 'token') {
    if (!result.refreshed) logger.debug('Access token is valid', { requestId })
    /** A row storing neither token returns its empty token as before; callers decide how to fail. */
    return {
      accessToken: result.accessToken ?? credential.accessToken,
      refreshed: result.refreshed,
    }
  }
  if (result.outcome?.kind === 'revoked') {
    throw revokedCredentialError(credential.providerId, result.outcome.errorCode)
  }
  throw new Error('Failed to refresh token')
}

function revokedCredentialError(providerId: string, errorCode: string): CredentialRevokedError {
  return new CredentialRevokedError(
    `The ${providerId} credential was revoked by the provider (${errorCode}). Reconnect it to continue.`,
    { providerId, errorCode }
  )
}
