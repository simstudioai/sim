import { sha256Hex } from '@sim/security/hash'
import { toNumberOrNull } from '@sim/utils/coerce'
import {
  acquireProviderCapacity,
  type ProviderCapacityLease,
} from '@/lib/core/rate-limiter/provider-capacity'
import { ProviderCapacityDeferredError } from '@/lib/core/rate-limiter/provider-capacity-error'
import {
  ManagedOAuthCredentialError,
  resolveManagedOAuthToken,
} from '@/lib/credentials/managed-oauth'
import { subjectTokenTenant } from '@/lib/knowledge/access/tokens'
import {
  type SourceBudget,
  SourceCallError,
  type SourceProvider,
  type SourceSession,
} from '@/lib/mothership/sources/types'

const CALL_TIMEOUT_MS = 60_000
/** How long one call waits its turn before its worker moves on to other work. */
const ADMISSION_WAIT_MS = 10_000
/** The least a provider is left alone after it refuses a call without saying for how long. */
const RATE_LIMIT_BACKOFF_MS = 30_000
const MAX_CONCURRENT_CALLS = 4

/** Connections that will not work again until their owner authorizes them again. */
const DISCONNECTED = new Set([
  'MANAGED_CREDENTIAL_NOT_FOUND',
  'MANAGED_CREDENTIAL_REVOKED',
  'MANAGED_CREDENTIAL_NEEDS_REAUTH',
  'MANAGED_CREDENTIAL_INSUFFICIENT_SCOPE',
])

/** An answer from a provider that did not give what was asked for. */
interface ProviderRefusal {
  status?: number
  message: string
  data?: unknown
  retryAfterMs?: number
  rateLimitReason?: string
}

const RATE_LIMITED = /rate.?limit|abuse detection|too many requests/i
/** How providers word a refusal for a scope the connection was not granted. */
const SCOPE_MISSING =
  /insufficient[\s_-]*(?:authentication[\s_-]*)?scopes?|scope[\s_-]*insufficient|missing[\s_-]*scope|scope does not match/i

/** The longest a provider's word to wait is kept to, so a strange answer cannot park a source. */
const MAX_PROVIDER_WAIT_MS = 6 * 60 * 60_000

/**
 * What a provider's refusal says. Some answer 403, and Linear 400, to a caller over its limit, so
 * that is ruled out before either counts as evidence that the account cannot see the item.
 */
export function refused(
  { status, message, data, retryAfterMs, rateLimitReason }: ProviderRefusal,
  goneMessage?: RegExp
): SourceCallError {
  const said = `${message} ${JSON.stringify(data ?? '')}`
  if (status === 429 || retryAfterMs !== undefined || RATE_LIMITED.test(said))
    return new SourceCallError('rate_limited', message, {
      retryAfterMs:
        retryAfterMs === undefined ? undefined : Math.min(retryAfterMs, MAX_PROVIDER_WAIT_MS),
      rateLimitReason,
    })
  /** A connection missing a scope is reconnected, not taken as unable to see one item. */
  if (status === 401 || (status === 403 && SCOPE_MISSING.test(said)))
    return new SourceCallError('unauthorized', message)
  if (status === 403 || status === 404 || status === 410 || goneMessage?.test(message))
    return new SourceCallError('gone', message)
  return new SourceCallError('failed', message, { status })
}

export interface SourceAccountConnection {
  organizationId: string
  userId: string
  credentialId: string
  accountToken: string
}

/** Opens an account's connection, or throws `unauthorized` when its owner has to reconnect it. */
export async function openSourceSession(
  provider: SourceProvider,
  account: SourceAccountConnection,
  signal?: AbortSignal
): Promise<SourceSession> {
  let accessToken: string
  try {
    const token = await resolveManagedOAuthToken({
      credentialId: account.credentialId,
      organizationId: account.organizationId,
      expectedProviderId: provider.credentialProviderId,
      requiredScopes: [...(provider.requiredScopes ?? [])],
    })
    accessToken = token.accessToken
  } catch (error) {
    if (!(error instanceof ManagedOAuthCredentialError)) throw error
    throw new SourceCallError(
      DISCONNECTED.has(error.code) ? 'unauthorized' : 'failed',
      error.message
    )
  }
  const ownTenant = subjectTokenTenant(account.accountToken)

  const admit = async (budget: SourceBudget, tenant: string, deadlineAt: number) => {
    const payer = { app: 'app', tenant, account: account.accountToken }[budget.scope]
    try {
      return await acquireProviderCapacity({
        /** An app's allowance is the same one whichever of its products a call is for. */
        providerId:
          budget.scope === 'app'
            ? `source-${budget.name}`
            : `source-${provider.key}-${budget.name}`,
        scope: sha256Hex(payer),
        pages: 1,
        config: {
          requestsPerMinute: budget.requestsPerMinute,
          pagesPerMinute: budget.requestsPerMinute,
          initialPageTokens: budget.requestsPerMinute,
          maxConcurrent: MAX_CONCURRENT_CALLS,
          recoveryIntervalMs: 60_000,
          minimumScale: 0.1,
          rateLimitBackoffMs: RATE_LIMIT_BACKOFF_MS,
        },
        deadlineAt,
        maxWaitMs: ADMISSION_WAIT_MS,
        signal,
      })
    } catch (error) {
      if (!(error instanceof ProviderCapacityDeferredError)) throw error
      throw new SourceCallError('rate_limited', error.message, {
        retryAfterMs: error.retryAfterMs,
      })
    }
  }

  return {
    accessToken,
    tenant: ownTenant,
    async call(toolId, params, tenant = ownTenant) {
      if (!provider.tools.includes(toolId))
        throw new Error(`The ${provider.name} source may not call ${toolId}`)
      const deadlineAt = Date.now() + ADMISSION_WAIT_MS + CALL_TIMEOUT_MS
      const leases: Array<{ budget: SourceBudget; lease: ProviderCapacityLease }> = []
      let failure: SourceCallError | undefined
      let succeeded = false
      try {
        for (const budget of provider.budgets)
          leases.push({ budget, lease: await admit(budget, tenant, deadlineAt) })
        const { executeTool } = await import('@/tools')
        const { success, output, error, retryAfterMs, rateLimitReason } = await executeTool(
          toolId,
          { ...params, accessToken, apiKey: accessToken },
          {
            skipPostProcess: true,
            signal: AbortSignal.any([
              AbortSignal.timeout(CALL_TIMEOUT_MS),
              ...(signal ? [signal] : []),
            ]),
            operationContext: {
              workflowId: '',
              organizationId: account.organizationId,
              userId: account.userId,
              organizationSourceRead: true,
            },
          }
        )
        signal?.throwIfAborted()
        succeeded = success
        if (success) return output
        failure = refused(
          {
            status: toNumberOrNull(output.status) ?? undefined,
            message: error ?? 'The provider did not answer',
            data: output.data,
            retryAfterMs,
            rateLimitReason,
          },
          provider.goneMessage
        )
        throw failure
      } finally {
        const outcomeOf = ({ overLimit }: SourceBudget) =>
          succeeded
            ? 'success'
            : failure?.kind === 'rate_limited' &&
                (!overLimit || overLimit.test(failure.rateLimitReason ?? ''))
              ? 'rate_limit'
              : 'failure'
        await Promise.allSettled(
          leases.map(({ budget, lease }) => lease.settle(outcomeOf(budget), failure?.retryAfterMs))
        )
      }
    },
  }
}
