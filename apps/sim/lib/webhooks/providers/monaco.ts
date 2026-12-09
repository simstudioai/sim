import { createLogger } from '@sim/logger'
import { safeCompare } from '@sim/security/compare'
import { hmacSha256Hex } from '@sim/security/hmac'
import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { truncate } from '@sim/utils/string'
import { NextResponse } from 'next/server'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import { MONACO_SERVICE_ACCOUNT_PROVIDER_ID } from '@/lib/credentials/token-service-accounts/descriptors'
import {
  getNotificationUrl,
  getProviderConfig,
  getServiceAccountAccessToken,
} from '@/lib/webhooks/provider-subscription-utils'
import { WebhookDeploymentConfigurationError } from '@/lib/webhooks/providers/errors'
import type {
  AuthContext,
  DeleteSubscriptionContext,
  EventMatchContext,
  FormatInputContext,
  FormatInputResult,
  SubscriptionContext,
  SubscriptionResult,
  WebhookProviderHandler,
} from '@/lib/webhooks/providers/types'
import { MONACO_API_BASE, monacoHeaders, parseMonacoOptionalIdList } from '@/tools/monaco/utils'
import { getMonacoTriggerEvent } from '@/triggers/monaco/utils'

const logger = createLogger('WebhookProvider:Monaco')

const SUBSCRIPTIONS_URL = `${MONACO_API_BASE}/v1/webhooks/subscriptions`
const REQUEST_TIMEOUT_MS = 15_000
const MAX_RESPONSE_BYTES = 1024 * 1024
/** Tolerance Monaco recommends for the signed timestamp. */
const SIGNATURE_TOLERANCE_SECONDS = 5 * 60

interface MonacoResult {
  ok: boolean
  status: number
  data: unknown
  errorCode: string | null
  errorMessage: string | null
}

async function callMonaco(
  accessToken: string,
  method: 'GET' | 'POST' | 'DELETE',
  url: string,
  body?: Record<string, unknown>
): Promise<MonacoResult> {
  const response = await outboundFetch(url, {
    method,
    headers: monacoHeaders(accessToken),
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const text = await readResponseTextWithLimit(response, {
    maxBytes: MAX_RESPONSE_BYTES,
    label: 'Monaco webhook response',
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
    errorCode: toStringOrNull(error.code),
    errorMessage: toStringOrNull(error.message),
  }
}

function describeFailure(action: string, result: MonacoResult): string {
  const detail = result.errorMessage ? `: ${truncate(result.errorMessage, 200)}` : ''
  return `Monaco webhook ${action} failed (HTTP ${result.status})${detail}`
}

/**
 * Monaco allows one active subscription per URL, and a redeploy creates the new subscription
 * while the old one still serves the same path. Naming the registration in the query keeps the
 * two URLs distinct, and identifies a subscription whose ID was never stored.
 */
function getSubscriptionUrl(webhook: Record<string, unknown>): string {
  const url = new URL(getNotificationUrl(webhook))
  url.searchParams.set('registration', String(webhook.id))
  return url.toString()
}

async function findSubscriptionId(accessToken: string, url: string): Promise<string | null> {
  const result = await callMonaco(accessToken, 'GET', SUBSCRIPTIONS_URL)
  if (!result.ok) throw new Error(describeFailure('lookup', result))
  const match = toArray(result.data)
    .map(toRecord)
    .find((subscription) => subscription.url === url)
  return toStringOrNull(match?.id)
}

/** Deletes a subscription. Monaco reports one that is already gone as `not_found`. */
async function removeSubscription(accessToken: string, subscriptionId: string): Promise<void> {
  const result = await callMonaco(
    accessToken,
    'DELETE',
    `${SUBSCRIPTIONS_URL}/${encodeURIComponent(subscriptionId)}`
  )
  if (!result.ok && result.errorCode !== 'not_found') {
    throw new Error(describeFailure('deletion', result))
  }
}

async function getAccessToken(config: Record<string, unknown>): Promise<string | null> {
  const credentialId = toStringOrNull(config.credentialId)
  return credentialId
    ? getServiceAccountAccessToken(credentialId, MONACO_SERVICE_ACCOUNT_PROVIDER_ID)
    : null
}

function buildPredicate(
  event: string,
  config: Record<string, unknown>
): Record<string, string> | undefined {
  if (event.endsWith('.field_changed')) {
    const field = toStringOrNull(config.triggerField)?.trim()
    if (!field) throw new WebhookDeploymentConfigurationError('Enter the Monaco field to watch.')
    return { field }
  }
  if (event !== 'deal.stage_changed') return undefined
  const stage = toStringOrNull(config.triggerStage)?.trim()
  const pipelineId = toStringOrNull(config.triggerPipelineId)?.trim()
  if (!stage && !pipelineId) return undefined
  return {
    ...(stage ? { to_value: stage } : {}),
    ...(pipelineId ? { pipeline_id: pipelineId } : {}),
  }
}

/**
 * Verifies `X-Monaco-Signature: t=<seconds>,n=<nonce>,v1=<hex>`, an HMAC-SHA256 over
 * `<t>.<nonce>.<org id>.<raw body>`. A replay inside the tolerance carries the same event ID,
 * which the idempotency key already drops.
 */
function isValidMonacoSignature(
  secret: string,
  signature: string,
  orgId: string,
  rawBody: string
): boolean {
  const parts = new Map(
    signature.split(',').map((part): [string, string] => {
      const separator = part.indexOf('=')
      return [part.slice(0, separator).trim(), part.slice(separator + 1).trim()]
    })
  )
  const timestamp = parts.get('t')
  const nonce = parts.get('n')
  const digest = parts.get('v1')
  if (!timestamp || !nonce || !digest) return false

  const ageSeconds = Math.abs(Date.now() / 1000 - Number(timestamp))
  if (!(ageSeconds <= SIGNATURE_TOLERANCE_SECONDS)) return false

  return safeCompare(hmacSha256Hex(`${timestamp}.${nonce}.${orgId}.${rawBody}`, secret), digest)
}

export const monacoHandler: WebhookProviderHandler = {
  verifyAuth({ request, rawBody, requestId, providerConfig }: AuthContext): NextResponse | null {
    const secret = toStringOrNull(providerConfig.webhookSecret)
    const signature = request.headers.get('x-monaco-signature')
    const orgId = request.headers.get('x-monaco-org')
    if (secret && signature && orgId && isValidMonacoSignature(secret, signature, orgId, rawBody)) {
      return null
    }
    logger.warn('Monaco signature verification failed', {
      requestId,
      hasSecret: Boolean(secret),
      hasSignature: Boolean(signature),
      hasOrg: Boolean(orgId),
    })
    return new NextResponse('Unauthorized - Invalid Monaco signature', { status: 401 })
  },

  matchEvent({ body, providerConfig }: EventMatchContext): boolean {
    const event = getMonacoTriggerEvent(toStringOrNull(providerConfig.triggerId) ?? '')
    return event !== undefined && toRecord(body).event === event
  },

  extractIdempotencyId(body: unknown): string | null {
    return toStringOrNull(toRecord(body).id)
  },

  async formatInput({ body }: FormatInputContext): Promise<FormatInputResult> {
    const payload = toRecord(body)
    return {
      input: {
        eventId: toStringOrNull(payload.id),
        eventType: toStringOrNull(payload.event),
        version: toNumberOrNull(payload.version),
        occurredAt: toStringOrNull(payload.occurred_at),
        data: toRecord(payload.data),
        payload,
      },
    }
  },

  async createSubscription({
    webhook,
    requestId,
  }: SubscriptionContext): Promise<SubscriptionResult> {
    const config = getProviderConfig(webhook)
    const triggerId = toStringOrNull(config.triggerId) ?? ''
    const event = getMonacoTriggerEvent(triggerId)
    if (!event) {
      throw new WebhookDeploymentConfigurationError(`Unknown Monaco trigger: ${triggerId}`)
    }
    const predicate = buildPredicate(event, config)
    const customFieldIds = parseMonacoOptionalIdList(
      config.triggerCustomFieldIds,
      'Custom Field IDs'
    )
    const accessToken = await getAccessToken(config)
    if (!accessToken) {
      throw new WebhookDeploymentConfigurationError(
        'Select a saved Monaco API key in the trigger configuration and deploy again.'
      )
    }

    const url = getSubscriptionUrl(webhook)
    const create = () =>
      callMonaco(accessToken, 'POST', SUBSCRIPTIONS_URL, {
        url,
        triggers: [{ trigger_key: event, ...(predicate ? { predicate } : {}) }],
        ...(customFieldIds ? { custom_field_schema_ids: customFieldIds } : {}),
      })

    let result = await create()
    if (result.errorCode === 'duplicate_subscription_url') {
      // Only an earlier attempt at this same registration can hold this URL. Its secret was never
      // stored and cannot be read back, so replace it.
      const staleId = await findSubscriptionId(accessToken, url)
      if (staleId) await removeSubscription(accessToken, staleId)
      result = await create()
    }
    if (!result.ok) {
      const message = describeFailure('creation', result)
      if (result.status === 429 || result.status >= 500) throw new Error(message)
      throw new WebhookDeploymentConfigurationError(message)
    }

    const created = toRecord(result.data)
    const externalId = toStringOrNull(created.id)
    const webhookSecret = toStringOrNull(created.secret)
    if (!externalId || !webhookSecret) {
      throw new Error('Monaco created the webhook but returned no ID or signing secret')
    }
    logger.info('Created Monaco webhook', { requestId, externalId, event })
    return { providerConfigUpdates: { externalId, webhookSecret } }
  },

  async deleteSubscription({
    webhook,
    requestId,
    strict,
  }: DeleteSubscriptionContext): Promise<void> {
    const config = getProviderConfig(webhook)
    try {
      const accessToken = await getAccessToken(config)
      if (!accessToken) throw new Error('Missing Monaco API key for webhook deletion')
      const subscriptionId =
        toStringOrNull(config.externalId) ??
        (await findSubscriptionId(accessToken, getSubscriptionUrl(webhook)))
      if (subscriptionId) await removeSubscription(accessToken, subscriptionId)
    } catch (error) {
      if (strict) throw error
      logger.warn('Monaco webhook deletion failed', error, { requestId })
    }
  },
}
