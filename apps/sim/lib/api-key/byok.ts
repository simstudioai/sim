import { db } from '@sim/db'
import { organizationBYOKKeys, workspace, workspaceBYOKKeys } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getTransientDatabaseFailure } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { backoffWithJitter } from '@sim/utils/retry'
import { and, asc, eq, notExists } from 'drizzle-orm'
import { LRUCache } from 'lru-cache'
import { isOrganizationBYOKEntitledCached } from '@/lib/api-key/byok-entitlement'
import {
  HostedKeyRequiresPaidPlanError,
  mayUseHostedKey,
} from '@/lib/billing/core/hosted-key-access'
import type { UsageUpgradePayer } from '@/lib/billing/usage-upgrade'
import { getRotatingApiKey, hasRotatingApiKey } from '@/lib/core/config/api-keys'
import { env } from '@/lib/core/config/env'
import { isHosted } from '@/lib/core/config/env-flags'
import { hostedKeyPool } from '@/lib/core/config/key-pool'
import { redactDatabaseQueryError } from '@/lib/core/errors/database-query-error'
import { UserFailure } from '@/lib/core/errors/user-failure'
import { decryptSecret } from '@/lib/core/security/encryption'
import { withinDeadline } from '@/lib/core/utils/deadline'
import { BYOK_ONLY_PROVIDERS, isBYOKOnlyProvider, runsOnWorkspaceKey } from '@/providers/byok-only'
import { getHostedModels } from '@/providers/models'
import { PROVIDER_PLACEHOLDER_KEY } from '@/providers/utils'
import type { BYOKProviderId } from '@/tools/types'

const logger = createLogger('BYOKKeys')

const BYOK_LOOKUP_MAX_ATTEMPTS = 3
const BYOK_LOOKUP_TIMEOUT_MS = 5_000
const BYOK_LOOKUP_BACKOFF = { baseMs: 25, maxMs: 100 } as const

export interface BYOKKeyResult {
  apiKey: string
  isBYOK: true
  /**
   * Which pool the key came from. A workspace key and an inherited organization
   * key are indistinguishable to the caller otherwise, which makes "why did this
   * run use a key I never set on this workspace?" unanswerable from the logs.
   */
  scope: BYOKKeyScopeName
  /**
   * The server stored with the key's entry, for an endpoint provider (`litellm`); null for every
   * other provider. Untrusted: it must be validated and pinned before any connection.
   */
  baseUrl: string | null
}

export type BYOKKeyScopeName = 'workspace' | 'organization'

/**
 * Whose provider key a request ran on, which decides who a provider's rejection of it is
 * attributed to: Sim's hosted pool, a stored BYOK key (the workspace's or its organization's), a
 * key the caller passed (the block's API Key field), or the deployment's own (an env key, a
 * placeholder for credential-less providers).
 */
export type ProviderKeySource = 'hosted' | 'workspace' | 'caller' | 'deployment'

/**
 * Bounded so tenant-keyed cursors cannot accumulate for the life of the
 * process (one entry per workspace/organization × provider that ever rotated).
 * Evicting an idle pool's cursor just restarts its rotation at index 0, which
 * the per-instance, approximate-rotation contract already tolerates.
 */
const rotationCounters = new LRUCache<string, number>({ max: 10_000 })

interface EncryptedBYOKKey {
  id: string
  encryptedApiKey: string
  baseUrl: string | null
}

interface BYOKKeyScope {
  workspaceId?: string
  organizationId?: string
}

/**
 * Whose saved keys a lookup uses: a workspace, which inherits its organization's while it has none
 * of its own, or an organization alone, for work that belongs to no workspace.
 */
export type BYOKKeyOwner = string | { organizationId: string }

/**
 * Advances the per-process round-robin cursor for a rotation pool and returns
 * the next index. Counters are per server instance, which keeps rotation free
 * of database writes; aggregate load still spreads evenly across keys.
 */
function nextRotationIndex(poolKey: string, poolSize: number): number {
  const cursor = (rotationCounters.get(poolKey) ?? -1) + 1
  rotationCounters.set(poolKey, cursor)
  return cursor % poolSize
}

/**
 * Rotates through one already-selected key pool, skipping corrupt ciphertext.
 * Callers choose the pool before invoking this helper so a broken workspace
 * pool can never fall through to an organization pool.
 */
async function decryptBYOKPool(
  { keys, rotationPoolKey, scope, scopeName }: BYOKKeyPool,
  providerId: BYOKProviderId
): Promise<BYOKKeyResult> {
  const startIndex = nextRotationIndex(rotationPoolKey, keys.length)
  for (let offset = 0; offset < keys.length; offset++) {
    const key = keys[(startIndex + offset) % keys.length]
    try {
      const { decrypted } = await decryptSecret(key.encryptedApiKey)
      return { apiKey: decrypted, isBYOK: true, scope: scopeName, baseUrl: key.baseUrl }
    } catch {
      logger.error('Failed to decrypt BYOK key, skipping', { ...scope, providerId, keyId: key.id })
    }
  }

  throw new Error('Configured BYOK credentials are unavailable')
}

/**
 * Resolves the effective BYOK key for a workspace and provider. A nonempty
 * workspace pool is always exclusive. Only a successful zero-row workspace
 * lookup may inherit the live organization pool, which is entitlement-gated
 * before any organization key is rotated or decrypted.
 *
 * The key list is read fresh every call (not cached), which keeps revocation
 * immediate across ECS tasks. The organization *entitlement* is the one thing
 * that is cached, because this runs once per agent block and once per tool call
 * — see `isOrganizationBYOKEntitledCached` for why bounded staleness is safe on
 * a billing gate but not on key material.
 *
 * Only confirmed absence of an eligible key returns null. Lookup and decryption
 * failures reject; transient database reads retry within one deadline before any provider call.
 */
export async function getBYOKKey(
  owner: BYOKKeyOwner | undefined | null,
  providerId: BYOKProviderId,
  options: { signal?: AbortSignal } = {}
): Promise<BYOKKeyResult | null> {
  if (!owner) return null
  return withBYOKLookup(owner, providerId, options.signal, async (signal) => {
    const pool =
      typeof owner === 'string'
        ? await findBYOKKeyPool(owner, providerId, signal)
        : await findOrganizationKeyPool(owner.organizationId, providerId, signal)
    return pool ? decryptBYOKPool(pool, providerId) : null
  })
}

/**
 * Whether the workspace holds an eligible BYOK key for the provider, by the same rules as
 * {@link getBYOKKey}, without decrypting a key or advancing its pool's rotation.
 */
async function hasBYOKKey(
  workspaceId: string | undefined | null,
  providerId: BYOKProviderId,
  options: { signal?: AbortSignal } = {}
): Promise<boolean> {
  if (!workspaceId) return false
  return withBYOKLookup(
    workspaceId,
    providerId,
    options.signal,
    async (signal) => (await findBYOKKeyPool(workspaceId, providerId, signal)) !== null
  )
}

/** Runs one BYOK lookup under the shared deadline, retrying transient database reads. */
function withBYOKLookup<T>(
  owner: BYOKKeyOwner,
  providerId: BYOKProviderId,
  parentSignal: AbortSignal | undefined,
  lookup: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  return withinDeadline(
    async (signal) => {
      for (let attempt = 1; ; attempt++) {
        signal.throwIfAborted()
        try {
          const result = await lookup(signal)
          signal.throwIfAborted()
          return result
        } catch (error) {
          signal.throwIfAborted()
          const failureClass = getTransientDatabaseFailure(error)
          if (!failureClass || attempt >= BYOK_LOOKUP_MAX_ATTEMPTS) {
            throw redactDatabaseQueryError(error, 'BYOK credential lookup')
          }
          const delayMs = backoffWithJitter(attempt, null, BYOK_LOOKUP_BACKOFF)
          logger.warn('Retrying BYOK credential lookup', {
            owner,
            providerId,
            attempt,
            failureClass,
            delayMs,
          })
          await interruptibleSleep(delayMs, signal)
        }
      }
    },
    Date.now() + BYOK_LOOKUP_TIMEOUT_MS,
    parentSignal
  )
}

interface BYOKKeyPool {
  keys: EncryptedBYOKKey[]
  rotationPoolKey: string
  scope: BYOKKeyScope
  scopeName: BYOKKeyScopeName
}

/** Selects the one key pool a workspace's BYOK lookup may use, or null when none is eligible. */
async function findBYOKKeyPool(
  workspaceId: string,
  providerId: BYOKProviderId,
  signal: AbortSignal
): Promise<BYOKKeyPool | null> {
  const workspaceKeys = await db
    .select({
      id: workspaceBYOKKeys.id,
      encryptedApiKey: workspaceBYOKKeys.encryptedApiKey,
      baseUrl: workspaceBYOKKeys.baseUrl,
    })
    .from(workspaceBYOKKeys)
    .where(
      and(
        eq(workspaceBYOKKeys.workspaceId, workspaceId),
        eq(workspaceBYOKKeys.providerId, providerId)
      )
    )
    .orderBy(asc(workspaceBYOKKeys.createdAt), asc(workspaceBYOKKeys.id))

  signal.throwIfAborted()
  if (workspaceKeys.length) {
    return {
      keys: workspaceKeys,
      rotationPoolKey: `${workspaceId}:${providerId}`,
      scope: { workspaceId },
      scopeName: 'workspace',
    }
  }

  const organizationKeys = await db
    .select({
      organizationId: organizationBYOKKeys.organizationId,
      id: organizationBYOKKeys.id,
      encryptedApiKey: organizationBYOKKeys.encryptedApiKey,
      baseUrl: organizationBYOKKeys.baseUrl,
    })
    .from(workspace)
    .innerJoin(
      organizationBYOKKeys,
      eq(organizationBYOKKeys.organizationId, workspace.organizationId)
    )
    .where(
      and(
        eq(workspace.id, workspaceId),
        eq(organizationBYOKKeys.providerId, providerId),
        notExists(
          db
            .select({ id: workspaceBYOKKeys.id })
            .from(workspaceBYOKKeys)
            .where(
              and(
                eq(workspaceBYOKKeys.workspaceId, workspace.id),
                eq(workspaceBYOKKeys.providerId, providerId)
              )
            )
        )
      )
    )
    .orderBy(asc(organizationBYOKKeys.createdAt), asc(organizationBYOKKeys.id))

  signal.throwIfAborted()
  if (!organizationKeys.length) return null
  const { organizationId } = organizationKeys[0]
  const entitled = await isOrganizationBYOKEntitledCached(organizationId)
  signal.throwIfAborted()
  return entitled
    ? organizationPool(organizationId, organizationKeys, providerId, workspaceId)
    : null
}

/**
 * An organization's own key pool, for work that belongs to no workspace. Entitlement is checked
 * first, so an organization without BYOK costs no read of its keys.
 */
async function findOrganizationKeyPool(
  organizationId: string,
  providerId: BYOKProviderId,
  signal: AbortSignal
): Promise<BYOKKeyPool | null> {
  const entitled = await isOrganizationBYOKEntitledCached(organizationId)
  signal.throwIfAborted()
  if (!entitled) return null
  const keys = await db
    .select({
      id: organizationBYOKKeys.id,
      encryptedApiKey: organizationBYOKKeys.encryptedApiKey,
      baseUrl: organizationBYOKKeys.baseUrl,
    })
    .from(organizationBYOKKeys)
    .where(
      and(
        eq(organizationBYOKKeys.organizationId, organizationId),
        eq(organizationBYOKKeys.providerId, providerId)
      )
    )
    .orderBy(asc(organizationBYOKKeys.createdAt), asc(organizationBYOKKeys.id))
  signal.throwIfAborted()
  return keys.length ? organizationPool(organizationId, keys, providerId) : null
}

/** An entitled organization's keys as one pool, rotated together wherever they are used. */
function organizationPool(
  organizationId: string,
  keys: EncryptedBYOKKey[],
  providerId: BYOKProviderId,
  workspaceId?: string
): BYOKKeyPool {
  return {
    keys,
    rotationPoolKey: `organization:${organizationId}:${providerId}`,
    scope: { workspaceId, organizationId },
    scopeName: 'organization',
  }
}

/**
 * No key reached a model that needs one: the author can fix it, so it is a {@link UserFailure},
 * not a fault. It names the BYOK settings only where a workspace key would be used
 * ({@link runsOnWorkspaceKey}).
 */
export class MissingApiKeyError extends UserFailure {
  constructor(provider: string, model: string, providerName: string = provider) {
    const where = runsOnWorkspaceKey(provider, isHosted)
      ? "Add one under Settings → BYOK, or enter one in the block's API Key field."
      : "Enter one in the block's API Key field."
    super(`API key is required for ${providerName} ${model}. ${where}`)
    this.name = 'MissingApiKeyError'
  }
}

/**
 * Serves a catalogued hosted model: Sim's key from `keyPool` when the run's payer may use it
 * ({@link mayUseHostedKey}), otherwise the caller's own key. A caller's key is not Sim's, so it is
 * reported as `isBYOK` and its usage is never billed.
 */
async function resolveHostedModelKey(
  keyPool: string,
  model: string,
  keyOwner: BYOKKeyOwner | undefined | null,
  userProvidedKey: string | undefined,
  billingAttribution: UsageUpgradePayer | undefined
): Promise<{ apiKey: string; isBYOK: boolean; source: ProviderKeySource }> {
  const workspaceId = typeof keyOwner === 'string' ? keyOwner : null
  const hostedKeyAllowed = await mayUseHostedKey(workspaceId, billingAttribution).catch((error) => {
    if (userProvidedKey) return false
    throw error
  })
  if (!hostedKeyAllowed) {
    if (userProvidedKey) return { apiKey: userProvidedKey, isBYOK: true, source: 'caller' }
    throw new HostedKeyRequiresPaidPlanError(model)
  }
  try {
    return { apiKey: getRotatingApiKey(keyPool), isBYOK: false, source: 'hosted' }
  } catch {
    if (userProvidedKey) return { apiKey: userProvidedKey, isBYOK: true, source: 'caller' }
    throw new Error(`No API key available for ${keyPool} ${model}`)
  }
}

/**
 * Whether {@link getApiKeyWithBYOK} would find a key for a catalogued hosted model on hosted Sim,
 * with no caller key: Sim's key when the platform holds one for the provider and the payer may
 * use it, else the workspace's BYOK key for the provider. Answers without resolving the key, so
 * nothing is decrypted and no pool's rotation advances. Any other model, or a self-hosted
 * deployment, answers false.
 */
export async function hasHostedModelKey(
  provider: string,
  model: string,
  workspaceId: string,
  options: { billingAttribution?: UsageUpgradePayer; signal?: AbortSignal } = {}
): Promise<boolean> {
  if (!isHosted) return false
  if (!getHostedModels().some((hosted) => hosted.toLowerCase() === model.toLowerCase())) {
    return false
  }
  if (
    hasRotatingApiKey(hostedKeyPool(provider)) &&
    (await mayUseHostedKey(workspaceId, options.billingAttribution))
  ) {
    return true
  }
  return hasBYOKKey(workspaceId, provider as BYOKProviderId, { signal: options.signal })
}

/**
 * Resolves credentials for the provider already selected by model routing.
 * Discovery lists must not override that provider and select a different key pool.
 *
 * `scope` is present only when the key came from a stored BYOK pool; a
 * Sim-hosted, env, or caller-supplied key has no scope. Declared rather than
 * dropped so the returned type matches what a BYOK branch actually hands back.
 * `baseUrl` is the untrusted server stored with an endpoint provider's BYOK entry.
 */
export async function getApiKeyWithBYOK(
  provider: string,
  model: string,
  keyOwner: BYOKKeyOwner | undefined | null,
  userProvidedKey?: string,
  signal?: AbortSignal,
  billingAttribution?: UsageUpgradePayer
): Promise<{
  apiKey: string
  isBYOK: boolean
  source: ProviderKeySource
  scope?: BYOKKeyScopeName
  baseUrl?: string | null
}> {
  if (provider === 'ollama') {
    return { apiKey: 'empty', isBYOK: false, source: 'deployment' }
  }

  const callerOrDeployment: ProviderKeySource = userProvidedKey ? 'caller' : 'deployment'

  /**
   * The self-hosted providers' deployment keys (`VLLM_API_KEY`, `LITELLM_API_KEY`) are never
   * resolved here: only the provider client knows whether the request goes to the deployment's
   * own base URL, and it adds the key for that URL alone. An empty key means "none from the caller".
   */
  if (provider === 'vllm') {
    return { apiKey: userProvidedKey || '', isBYOK: false, source: callerOrDeployment }
  }

  /**
   * A workspace (or inherited organization) LiteLLM entry names its own server and takes
   * precedence over the deployment's `LITELLM_*` env.
   */
  if (provider === 'litellm') {
    const byokResult = await getBYOKKey(keyOwner, 'litellm', { signal })
    if (byokResult?.baseUrl) {
      logger.info('Using BYOK endpoint for LiteLLM', {
        model,
        keyOwner,
        scope: byokResult.scope,
      })
      return { ...byokResult, apiKey: byokResult.apiKey || 'empty', source: 'workspace' }
    }
    return { apiKey: userProvidedKey || '', isBYOK: false, source: callerOrDeployment }
  }

  if (provider === 'fireworks') {
    if (keyOwner) {
      const byokResult = await getBYOKKey(keyOwner, 'fireworks', { signal })
      if (byokResult) {
        logger.info('Using BYOK key for Fireworks', { model, keyOwner, scope: byokResult.scope })
        return { ...byokResult, source: 'workspace' }
      }
    }

    /**
     * On hosted Sim the platform Fireworks key backs the static hosted catalog
     * (a superset of the sim-auto pool) and nothing else, exactly as the
     * platform Anthropic and OpenAI keys back only their catalogued models. A
     * dynamic `fireworks/*` id a workspace configured itself carries no catalog
     * pricing, so `shouldBillModelUsage` would return false for it — serving it
     * on Sim's key would be unmetered inference.
     */
    if (isHosted) {
      const isModelHosted = getHostedModels().some((m) => m.toLowerCase() === model.toLowerCase())
      if (isModelHosted) {
        return resolveHostedModelKey(
          'fireworks',
          model,
          keyOwner,
          userProvidedKey,
          billingAttribution
        )
      }

      if (userProvidedKey) {
        return { apiKey: userProvidedKey, isBYOK: false, source: 'caller' }
      }
      throw new MissingApiKeyError('fireworks', model, 'Fireworks')
    }

    if (userProvidedKey) {
      return { apiKey: userProvidedKey, isBYOK: false, source: 'caller' }
    }
    if (env.FIREWORKS_API_KEY) {
      return { apiKey: env.FIREWORKS_API_KEY, isBYOK: false, source: 'deployment' }
    }
    throw new MissingApiKeyError('fireworks', model, 'Fireworks')
  }

  /**
   * Together AI and Baseten are BYOK-only on hosted Sim: none of their models is
   * hosted-billable, so `shouldBillModelUsage` is false for every one of them and
   * serving `TOGETHER_API_KEY` / `BASETEN_API_KEY` there would be unmetered
   * inference on Sim's account. Self-hosted, the env key is the operator's own.
   */
  if (provider === 'together') {
    if (keyOwner) {
      const byokResult = await getBYOKKey(keyOwner, 'together', { signal })
      if (byokResult) {
        logger.info('Using BYOK key for Together AI', {
          model,
          keyOwner,
          scope: byokResult.scope,
        })
        return { ...byokResult, source: 'workspace' }
      }
    }
    if (userProvidedKey) {
      return { apiKey: userProvidedKey, isBYOK: false, source: 'caller' }
    }
    if (!isHosted && env.TOGETHER_API_KEY) {
      return { apiKey: env.TOGETHER_API_KEY, isBYOK: false, source: 'deployment' }
    }
    throw new MissingApiKeyError('together', model, 'Together AI')
  }

  if (provider === 'baseten') {
    if (keyOwner) {
      const byokResult = await getBYOKKey(keyOwner, 'baseten', { signal })
      if (byokResult) {
        logger.info('Using BYOK key for Baseten', { model, keyOwner, scope: byokResult.scope })
        return { ...byokResult, source: 'workspace' }
      }
    }
    if (userProvidedKey) {
      return { apiKey: userProvidedKey, isBYOK: false, source: 'caller' }
    }
    if (!isHosted && env.BASETEN_API_KEY) {
      return { apiKey: env.BASETEN_API_KEY, isBYOK: false, source: 'deployment' }
    }
    throw new MissingApiKeyError('baseten', model, 'Baseten')
  }

  if (isBYOKOnlyProvider(provider)) {
    const byokResult = await getBYOKKey(keyOwner, provider, { signal })
    if (byokResult) {
      logger.info('Using BYOK key', { provider, model, keyOwner, scope: byokResult.scope })
      return { ...byokResult, source: 'workspace' }
    }
    if (userProvidedKey) return { apiKey: userProvidedKey, isBYOK: false, source: 'caller' }
    throw new MissingApiKeyError(provider, model, BYOK_ONLY_PROVIDERS[provider])
  }

  /**
   * Bedrock signs with AWS credentials the provider resolves itself: the block's access keys, a
   * saved AWS credential, or, self-hosted only, the deployment's own. Hosted Sim never lends its AWS
   * account, so there every Bedrock credential is the caller's.
   */
  if (provider === 'bedrock') {
    return {
      apiKey: PROVIDER_PLACEHOLDER_KEY,
      isBYOK: false,
      source: isHosted ? 'caller' : 'deployment',
    }
  }

  if (provider === 'azure-openai') {
    return {
      apiKey: userProvidedKey || env.AZURE_OPENAI_API_KEY || '',
      isBYOK: false,
      source: callerOrDeployment,
    }
  }

  if (provider === 'azure-anthropic') {
    return {
      apiKey: userProvidedKey || env.AZURE_ANTHROPIC_API_KEY || '',
      isBYOK: false,
      source: callerOrDeployment,
    }
  }

  const isOpenAIModel = provider === 'openai'
  const isClaudeModel = provider === 'anthropic'
  const isGeminiModel = provider === 'google'
  const isMistralModel = provider === 'mistral'
  const isZaiModel = provider === 'zai'
  const isXaiModel = provider === 'xai'
  const isKimiModel = provider === 'kimi'
  const isTypeSafeModel = provider === 'typesafe'

  const byokProviderId = isGeminiModel ? 'google' : (provider as BYOKProviderId)

  if (
    keyOwner &&
    (isOpenAIModel ||
      isClaudeModel ||
      isGeminiModel ||
      isMistralModel ||
      isZaiModel ||
      isXaiModel ||
      isKimiModel ||
      isTypeSafeModel)
  ) {
    const isModelHosted =
      isHosted && getHostedModels().some((m) => m.toLowerCase() === model.toLowerCase())

    logger.debug('BYOK check', { provider, model, keyOwner, isHosted, isModelHosted })

    if (!isHosted || isModelHosted || isMistralModel) {
      const byokResult = await getBYOKKey(keyOwner, byokProviderId, { signal })
      if (byokResult) {
        logger.info('Using BYOK key', { provider, model, keyOwner, scope: byokResult.scope })
        return { ...byokResult, source: 'workspace' }
      }
      logger.debug('No BYOK key found, falling back', { provider, model, keyOwner })

      if (isModelHosted) {
        return resolveHostedModelKey(
          hostedKeyPool(provider),
          model,
          keyOwner,
          userProvidedKey,
          billingAttribution
        )
      }
    }
  }

  if (!userProvidedKey) {
    logger.debug('BYOK not applicable, no user key provided', {
      provider,
      model,
      keyOwner,
      isHosted,
    })
    throw new MissingApiKeyError(provider, model)
  }

  return { apiKey: userProvidedKey, isBYOK: false, source: 'caller' }
}
