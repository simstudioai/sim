import { createLogger } from '@sim/logger'
import { safeCompare } from '@sim/security/compare'
import { hmacSha256Hex } from '@sim/security/hmac'
import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { getErrorMessage } from '@sim/utils/errors'
import { toArray, toRecord } from '@sim/utils/object'
import { truncate } from '@sim/utils/string'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import { FAMULOR_SERVICE_ACCOUNT_PROVIDER_ID } from '@/lib/credentials/token-service-accounts/descriptors'
import {
  getNotificationUrl,
  getProviderConfig,
  getServiceAccountCredential,
} from '@/lib/webhooks/provider-subscription-utils'
import { WebhookDeploymentConfigurationError } from '@/lib/webhooks/providers/errors'
import type {
  DeleteSubscriptionContext,
  EventMatchContext,
  FormatInputContext,
  FormatInputResult,
  SubscriptionContext,
  SubscriptionResult,
  WebhookProviderHandler,
} from '@/lib/webhooks/providers/types'
import { createHmacVerifier } from '@/lib/webhooks/providers/utils'
import { famulorJsonHeaders, normalizeFamulorBaseUrl } from '@/tools/famulor/utils'

const logger = createLogger('WebhookProvider:Famulor')

const REQUEST_TIMEOUT_MS = 15_000
const MAX_RESPONSE_BYTES = 1024 * 1024
const MIN_SECRET_LENGTH = 16
const MAX_SECRET_LENGTH = 256

/** User-typed signing secret with surrounding whitespace removed. */
function normalizeFamulorSigningSecret(value: unknown): string {
  return toStringOrNull(value)?.trim() ?? ''
}

/** Verifies `X-Famulor-Signature: sha256=<hex>`, an HMAC-SHA256 of the raw request body. */
export function validateFamulorSignature(secret: string, signature: string, body: string): boolean {
  const trimmedSecret = secret.trim()
  if (!trimmedSecret || !signature || !body) return false
  const provided = signature.trim()
  if (!provided.startsWith('sha256=')) return false
  return safeCompare(hmacSha256Hex(body, trimmedSecret), provided.slice('sha256='.length))
}

interface FamulorCredential {
  accessToken: string
  baseUrl: string
}

async function getCredential(config: Record<string, unknown>): Promise<FamulorCredential | null> {
  const credentialId = toStringOrNull(config.credentialId)
  if (!credentialId) return null
  const credential = await getServiceAccountCredential(
    credentialId,
    FAMULOR_SERVICE_ACCOUNT_PROVIDER_ID
  )
  if (!credential) return null
  return {
    accessToken: credential.accessToken,
    baseUrl: normalizeFamulorBaseUrl(credential.domain),
  }
}

async function callFamulor(
  credential: FamulorCredential,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: Record<string, unknown>
) {
  const response = await outboundFetch(`${credential.baseUrl}${path}`, {
    method,
    headers: famulorJsonHeaders(credential.accessToken),
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const text = await readResponseTextWithLimit(response, {
    maxBytes: MAX_RESPONSE_BYTES,
    label: 'Famulor webhook response',
  })
  let parsed: Record<string, unknown> = {}
  try {
    parsed = toRecord(JSON.parse(text))
  } catch {}
  const error = toRecord(parsed.error)
  return {
    ok: response.ok,
    status: response.status,
    data: parsed.data,
    errorMessage: toStringOrNull(error.message),
  }
}

function describeFailure(action: string, result: { status: number; errorMessage: string | null }) {
  const detail = result.errorMessage ? `: ${truncate(result.errorMessage, 200)}` : ''
  return `Famulor webhook ${action} failed (HTTP ${result.status})${detail}`
}

async function findSubscriptionId(
  credential: FamulorCredential,
  url: string
): Promise<string | null> {
  const result = await callFamulor(credential, 'GET', '/webhooks?limit=200')
  if (!result.ok) throw new Error(describeFailure('lookup', result))
  const match = toArray(result.data)
    .map(toRecord)
    .find((subscription) => subscription.url === url)
  return toStringOrNull(match?.id)
}

async function removeSubscription(credential: FamulorCredential, id: string): Promise<void> {
  const result = await callFamulor(credential, 'DELETE', `/webhooks/${encodeURIComponent(id)}`)
  if (!result.ok && result.status !== 404) throw new Error(describeFailure('deletion', result))
}

export const famulorHandler: WebhookProviderHandler = {
  verifyAuth: createHmacVerifier({
    configKey: 'webhookSecret',
    headerName: 'X-Famulor-Signature',
    validateFn: validateFamulorSignature,
    providerLabel: 'Famulor',
    requireSecret: true,
  }),

  matchEvent({ body }: EventMatchContext): boolean {
    return toRecord(body).event === 'call.completed'
  },

  extractIdempotencyId(body: unknown): string | null {
    const payload = toRecord(body)
    const callId = toStringOrNull(toRecord(payload.data).call_id)
    const event = toStringOrNull(payload.event)
    return callId && event ? `${event}:${callId}` : null
  },

  async formatInput({ body }: FormatInputContext): Promise<FormatInputResult> {
    const payload = toRecord(body)
    const data = toRecord(payload.data)
    return {
      input: {
        event: toStringOrNull(payload.event),
        timestamp: toStringOrNull(payload.timestamp),
        callId: toStringOrNull(data.call_id),
        assistantId: toStringOrNull(data.assistant_id),
        tenantId: toStringOrNull(data.tenant_id),
        direction: toStringOrNull(data.direction),
        status: toStringOrNull(data.status),
        durationSec: toNumberOrNull(data.duration_sec),
        transcript: data.transcript ?? null,
        collected: data.collected ?? null,
        variables: data.variables ?? null,
        inputVariables: data.input_variables ?? null,
        analysis: data.analysis ?? null,
        qaScorecard: data.qa_scorecard ?? null,
        failure: data.failure ?? null,
        data,
      },
    }
  },

  /**
   * Famulor never issues the signing secret: the user types it even when Sim registers the
   * webhook. Returning false keeps `webhookSecret` in registration identity so a secret-only
   * redeploy recreates the subscription instead of reusing the old secret.
   */
  createsSubscription(): boolean {
    return false
  },

  async prepareDeploymentConfig({ providerConfig }) {
    const secret = normalizeFamulorSigningSecret(providerConfig.webhookSecret)
    if (!secret || secret === providerConfig.webhookSecret) return {}
    return { providerConfigUpdates: { webhookSecret: secret } }
  },

  async createSubscription({
    webhook,
    requestId,
  }: SubscriptionContext): Promise<SubscriptionResult | undefined> {
    const config = getProviderConfig(webhook)
    if (!toStringOrNull(config.credentialId)) return undefined

    const secret = normalizeFamulorSigningSecret(config.webhookSecret)
    if (secret.length < MIN_SECRET_LENGTH || secret.length > MAX_SECRET_LENGTH) {
      throw new WebhookDeploymentConfigurationError(
        'Enter a Famulor signing secret of 16 to 256 characters.'
      )
    }
    const credential = await getCredential(config)
    if (!credential) {
      throw new WebhookDeploymentConfigurationError(
        'Select a saved Famulor API key in the trigger configuration and deploy again.'
      )
    }

    const url = getNotificationUrl(webhook)
    const create = () =>
      callFamulor(credential, 'POST', '/webhooks', {
        url,
        events: ['call.completed'],
        secret,
      })

    let result = await create()
    if (result.status === 409) {
      const staleId = await findSubscriptionId(credential, url)
      if (staleId) {
        await removeSubscription(credential, staleId)
        result = await create()
      }
    }
    if (!result.ok) {
      const message = describeFailure('creation', result)
      if (result.status === 429 || result.status >= 500) throw new Error(message)
      throw new WebhookDeploymentConfigurationError(message)
    }
    const externalId = toStringOrNull(toRecord(result.data).id)
    if (!externalId) throw new Error('Famulor created the webhook subscription but returned no ID')
    logger.info('Created Famulor webhook subscription', { requestId, externalId })
    return { providerConfigUpdates: { externalId, webhookSecret: secret } }
  },

  async deleteSubscription({
    webhook,
    requestId,
    strict,
  }: DeleteSubscriptionContext): Promise<void> {
    const config = getProviderConfig(webhook)
    if (!toStringOrNull(config.credentialId)) return
    try {
      const credential = await getCredential(config)
      if (!credential) throw new Error('Missing Famulor API key for webhook deletion')
      const subscriptionId =
        toStringOrNull(config.externalId) ??
        (await findSubscriptionId(credential, getNotificationUrl(webhook)))
      if (subscriptionId) await removeSubscription(credential, subscriptionId)
    } catch (error) {
      if (strict) throw error
      logger.warn('Famulor webhook deletion failed', {
        requestId,
        error: getErrorMessage(error),
      })
    }
  },
}
