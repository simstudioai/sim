import { safeCompare } from '@sim/security/compare'
import { sha256Hex } from '@sim/security/hash'
import { generateId, isValidUuid } from '@sim/utils/id'
import { getRedisClient } from '@/lib/core/config/redis'
import { resourceScopeFields, resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { decryptSecret, encryptSecret } from '@/lib/core/security/encryption'
import {
  type ConnectReturnDestination,
  parseConnectReturnDestination,
} from '@/lib/credential-groups/connect-return'
import { assertCredentialGroupOAuthAttemptVersion } from '@/lib/credential-groups/oauth-attempt-version'
import {
  type CredentialGroupConnectionIntent,
  type CredentialGroupLinkOAuthOrigin,
  credentialGroupConnectionIntentSchema,
} from '@/lib/credential-groups/oauth-intent'
import {
  type CredentialGroupProvider,
  isCredentialGroupProvider,
} from '@/lib/credential-groups/providers'

/** Where a managed-enrollment OAuth attempt lands once the provider sends the person back. */
export type CredentialGroupOAuthOrigin =
  | CredentialGroupLinkOAuthOrigin
  | 'integrations'
  | 'github-installation'

/** How long a person has at the provider before the attempt expires. */
const OAUTH_ATTEMPT_TTL_MS = 30 * 60 * 1000
/**
 * How long an expired attempt is kept, only so its callback can still say where the person came
 * from (and offer Return to Slack) instead of a bare "expired".
 */
const EXPIRED_OAUTH_ATTEMPT_RETENTION_MS = 30 * 60 * 1000
const OAUTH_ATTEMPT_VERSION = 6 as const
const OAUTH_ATTEMPT_STATE_PREFIX = 'cg_'

const CONSUME_SCRIPT = `
local value = redis.call('GET', KEYS[1])
if not value then
  return nil
end
redis.call('DEL', KEYS[1])
return value
`

interface StoredCredentialGroupOAuthAttempt {
  version: typeof OAUTH_ATTEMPT_VERSION
  userId: string
  provider: CredentialGroupProvider
  workspaceId?: string
  organizationId?: string
  email: string
  enrollmentId: string
  credentialGroupId: string
  optionId: string
  authorizationAppId: string
  scopeVersion: number
  requiredScopes: string[]
  redirectUri: string
  completionRedirect?: boolean
  connectionIntent?: CredentialGroupConnectionIntent
  completionId?: string
  origin?: CredentialGroupOAuthOrigin
  returnTo?: ConnectReturnDestination
  nonceHash: string
  encryptedCodeVerifier?: string
  encryptedInvitationToken: string
  createdAt: number
}

export interface CredentialGroupOAuthAttempt {
  userId: string
  state: string
  provider: CredentialGroupProvider
  nonceHash: string
  workspaceId?: string
  organizationId?: string
  email: string
  enrollmentId: string
  credentialGroupId: string
  optionId: string
  authorizationAppId: string
  scopeVersion: number
  requiredScopes: string[]
  redirectUri: string
  completionRedirect?: boolean
  connectionIntent?: CredentialGroupConnectionIntent
  completionId?: string
  origin?: CredentialGroupOAuthOrigin
  returnTo?: ConnectReturnDestination
  codeVerifier?: string
  invitationToken: string
  createdAt: number
}

interface CreateCredentialGroupOAuthAttemptParams {
  userId: string
  provider: CredentialGroupProvider
  workspaceId?: string
  organizationId?: string
  email: string
  enrollmentId: string
  credentialGroupId: string
  optionId: string
  authorizationAppId: string
  scopeVersion: number
  requiredScopes: string[]
  redirectUri: string
  completionRedirect?: boolean
  connectionIntent?: CredentialGroupConnectionIntent
  completionId?: string
  origin?: CredentialGroupOAuthOrigin
  returnTo?: ConnectReturnDestination
  codeVerifier?: string
  invitationToken: string
}

function attemptKey(state: string): string {
  return `credential-group:oauth-attempt:${sha256Hex(state)}`
}

function isStoredAttempt(value: unknown): value is StoredCredentialGroupOAuthAttempt {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return (
    candidate.version === OAUTH_ATTEMPT_VERSION &&
    typeof candidate.userId === 'string' &&
    candidate.userId.length > 0 &&
    typeof candidate.provider === 'string' &&
    isCredentialGroupProvider(candidate.provider) &&
    ((typeof candidate.workspaceId === 'string' &&
      candidate.workspaceId.length > 0 &&
      candidate.organizationId === undefined) ||
      (candidate.version === OAUTH_ATTEMPT_VERSION &&
        candidate.workspaceId === undefined &&
        typeof candidate.organizationId === 'string' &&
        candidate.organizationId.length > 0)) &&
    typeof candidate.email === 'string' &&
    candidate.email.length >= 3 &&
    candidate.email.length <= 320 &&
    typeof candidate.enrollmentId === 'string' &&
    typeof candidate.credentialGroupId === 'string' &&
    typeof candidate.optionId === 'string' &&
    typeof candidate.authorizationAppId === 'string' &&
    typeof candidate.scopeVersion === 'number' &&
    Number.isInteger(candidate.scopeVersion) &&
    candidate.scopeVersion > 0 &&
    Array.isArray(candidate.requiredScopes) &&
    candidate.requiredScopes.every((scope) => typeof scope === 'string' && scope.length > 0) &&
    typeof candidate.redirectUri === 'string' &&
    (candidate.completionRedirect === undefined ||
      typeof candidate.completionRedirect === 'boolean') &&
    (candidate.completionId === undefined ||
      (candidate.completionRedirect === true &&
        typeof candidate.completionId === 'string' &&
        isValidUuid(candidate.completionId))) &&
    (candidate.connectionIntent === undefined ||
      credentialGroupConnectionIntentSchema.safeParse(candidate.connectionIntent).success) &&
    (candidate.origin === undefined ||
      candidate.origin === 'search' ||
      candidate.origin === 'accounts' ||
      candidate.origin === 'connect' ||
      candidate.origin === 'integrations' ||
      (candidate.origin === 'github-installation' &&
        candidate.provider === 'github-repositories' &&
        typeof candidate.organizationId === 'string' &&
        typeof candidate.completionId === 'string')) &&
    (candidate.returnTo === undefined ||
      parseConnectReturnDestination(candidate.returnTo) !== undefined) &&
    typeof candidate.nonceHash === 'string' &&
    (candidate.encryptedCodeVerifier === undefined ||
      typeof candidate.encryptedCodeVerifier === 'string') &&
    typeof candidate.encryptedInvitationToken === 'string' &&
    typeof candidate.createdAt === 'number'
  )
}

/** Creates a short-lived, one-time OAuth attempt. Only state and nonce leave the server. */
export async function createCredentialGroupOAuthAttempt(
  params: CreateCredentialGroupOAuthAttemptParams
): Promise<{ state: string; nonce: string }> {
  if (
    params.completionId !== undefined &&
    (!params.completionRedirect || !isValidUuid(params.completionId))
  ) {
    throw new Error('OAuth completion requires a valid correlation ID and completion redirect')
  }
  if (
    params.origin === 'github-installation' &&
    (params.provider !== 'github-repositories' || !params.organizationId || !params.completionId)
  ) {
    throw new Error('GitHub installation OAuth requires an organization-bound setup attempt')
  }
  if (params.connectionIntent) credentialGroupConnectionIntentSchema.parse(params.connectionIntent)
  const redis = getRedisClient()
  const state = `${OAUTH_ATTEMPT_STATE_PREFIX}${generateId()}`
  const nonce = generateId()
  const [encryptedCodeVerifier, encryptedInvitationToken] = await Promise.all([
    params.codeVerifier ? encryptSecret(params.codeVerifier) : undefined,
    encryptSecret(params.invitationToken),
  ])
  const attempt: StoredCredentialGroupOAuthAttempt = {
    version: OAUTH_ATTEMPT_VERSION,
    userId: params.userId,
    provider: params.provider,
    ...resourceScopeFields(resourceScopeFromOwner(params)),
    email: params.email,
    enrollmentId: params.enrollmentId,
    credentialGroupId: params.credentialGroupId,
    optionId: params.optionId,
    authorizationAppId: params.authorizationAppId,
    scopeVersion: params.scopeVersion,
    requiredScopes: params.requiredScopes,
    redirectUri: params.redirectUri,
    ...(params.completionRedirect ? { completionRedirect: true } : {}),
    ...(params.connectionIntent ? { connectionIntent: params.connectionIntent } : {}),
    ...(params.completionId ? { completionId: params.completionId } : {}),
    ...(params.origin ? { origin: params.origin } : {}),
    ...(params.returnTo ? { returnTo: params.returnTo } : {}),
    nonceHash: sha256Hex(nonce),
    ...(encryptedCodeVerifier ? { encryptedCodeVerifier: encryptedCodeVerifier.encrypted } : {}),
    encryptedInvitationToken: encryptedInvitationToken.encrypted,
    createdAt: Date.now(),
  }
  const stored = await redis.set(
    attemptKey(state),
    JSON.stringify(attempt),
    'PX',
    OAUTH_ATTEMPT_TTL_MS + EXPIRED_OAUTH_ATTEMPT_RETENTION_MS,
    'NX'
  )
  if (stored !== 'OK') throw new Error('Credential group OAuth state collision')
  return { state, nonce }
}

/** Identifies managed-enrollment callbacks before touching one-time Redis state. */
export function isCredentialGroupOAuthState(state: string): boolean {
  return state.startsWith(OAUTH_ATTEMPT_STATE_PREFIX)
}

/** An attempt the person took too long to finish; only where they came from is kept. */
interface ExpiredCredentialGroupOAuthAttempt {
  expired: true
  returnTo?: ConnectReturnDestination
}

/**
 * Atomically burns state before the single-use authorization code is exchanged. Null for state
 * that never existed or is long gone.
 */
export async function consumeCredentialGroupOAuthAttempt(
  state: string
): Promise<CredentialGroupOAuthAttempt | ExpiredCredentialGroupOAuthAttempt | null> {
  const redis = getRedisClient()
  const raw = await redis.eval(CONSUME_SCRIPT, 1, attemptKey(state))
  if (raw === null) return null
  if (typeof raw !== 'string') throw new Error('Credential group OAuth state is malformed')

  const parsed: unknown = JSON.parse(raw)
  assertCredentialGroupOAuthAttemptVersion(parsed, OAUTH_ATTEMPT_VERSION)
  if (!isStoredAttempt(parsed)) throw new Error('Credential group OAuth state is malformed')
  if (Date.now() - parsed.createdAt > OAUTH_ATTEMPT_TTL_MS)
    return { expired: true, ...(parsed.returnTo ? { returnTo: parsed.returnTo } : {}) }

  const [codeVerifier, invitationToken] = await Promise.all([
    parsed.encryptedCodeVerifier ? decryptSecret(parsed.encryptedCodeVerifier) : undefined,
    decryptSecret(parsed.encryptedInvitationToken),
  ])
  return {
    state,
    userId: parsed.userId,
    provider: parsed.provider,
    nonceHash: parsed.nonceHash,
    ...resourceScopeFields(resourceScopeFromOwner(parsed)),
    email: parsed.email,
    enrollmentId: parsed.enrollmentId,
    credentialGroupId: parsed.credentialGroupId,
    optionId: parsed.optionId,
    authorizationAppId: parsed.authorizationAppId,
    scopeVersion: parsed.scopeVersion,
    requiredScopes: parsed.requiredScopes,
    redirectUri: parsed.redirectUri,
    ...(parsed.completionRedirect ? { completionRedirect: true } : {}),
    ...(parsed.connectionIntent ? { connectionIntent: parsed.connectionIntent } : {}),
    ...(parsed.completionId ? { completionId: parsed.completionId } : {}),
    ...(parsed.origin ? { origin: parsed.origin } : {}),
    ...(parsed.returnTo ? { returnTo: parsed.returnTo } : {}),
    ...(codeVerifier ? { codeVerifier: codeVerifier.decrypted } : {}),
    invitationToken: invitationToken.decrypted,
    createdAt: parsed.createdAt,
  }
}

/** Compares a verified ID-token nonce with the hash retained in the OAuth attempt. */
export function credentialGroupOAuthNonceMatches(nonce: string, storedNonceHash: string): boolean {
  return safeCompare(sha256Hex(nonce), storedNonceHash)
}
