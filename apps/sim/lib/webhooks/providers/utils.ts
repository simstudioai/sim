import type { Logger } from '@sim/logger'
import { createLogger } from '@sim/logger'
import { safeCompare } from '@sim/security/compare'
import { sha256Hex } from '@sim/security/hash'
import { verifyStandardWebhook } from '@sim/security/standard-webhooks'
import { NextResponse } from 'next/server'
import type { AuthContext, EventFilterContext } from '@/lib/webhooks/providers/types'

const logger = createLogger('WebhookProviderAuth')

/**
 * Deterministic JSON serialization with object keys sorted, so structurally
 * identical payloads produce identical output regardless of key order.
 */
function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(',')}]`
  }

  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, nested]) => `${JSON.stringify(key)}:${stableSerialize(nested)}`)
      .join(',')}}`
  }

  return JSON.stringify(value)
}

/**
 * Fallback idempotency fingerprint for payloads with no stable delivery id
 * or content timestamp to key on. A provider retry resends identical bytes,
 * so this hash is stable across retries of the same delivery while still
 * differentiating distinct events.
 */
export function buildFallbackDeliveryFingerprint(body: unknown): string {
  return sha256Hex(stableSerialize(body))
}

interface HmacVerifierOptions {
  configKey: string
  headerName: string
  validateFn: (secret: string, signature: string, rawBody: string) => boolean | Promise<boolean>
  providerLabel: string
  /**
   * When true, reject (401) if no secret is configured instead of skipping
   * verification. Use for providers where the secret is always present (e.g.
   * auto-registered webhooks) so a missing secret fails closed.
   */
  requireSecret?: boolean
}

interface StandardWebhookRequestOptions {
  request: Pick<Request, 'headers'>
  rawBody: string
  requestId: string
  secret: string
  providerLabel: string
  /** Header names the provider sends; see {@link verifyStandardWebhook}. */
  headerPrefix?: 'webhook' | 'svix'
}

/**
 * Verifies a Standard Webhooks (Svix-format) delivery and maps a failure to the provider's
 * 401: `Missing <label> signature headers` when a signature header is absent, otherwise
 * `Invalid <label> signature`. Returns `null` when the delivery verifies.
 */
export function verifyStandardWebhookRequest({
  request,
  rawBody,
  requestId,
  secret,
  providerLabel,
  headerPrefix,
}: StandardWebhookRequestOptions): NextResponse | null {
  const verification = verifyStandardWebhook({
    secret,
    rawBody,
    headers: request.headers,
    headerPrefix,
  })
  if (verification.valid) return null

  if (verification.reason === 'missing_headers') {
    logger.warn(`${providerLabel} webhook missing signature headers`, { requestId })
    return new NextResponse(`Unauthorized - Missing ${providerLabel} signature headers`, {
      status: 401,
    })
  }
  logger.warn(`${providerLabel} signature verification failed`, {
    requestId,
    reason: verification.reason,
  })
  return new NextResponse(`Unauthorized - Invalid ${providerLabel} signature`, { status: 401 })
}

/**
 * Factory that creates a `verifyAuth` implementation for HMAC-signature-based providers.
 * Covers the common pattern: get secret → check header → validate signature → return 401 or null.
 */
export function createHmacVerifier({
  configKey,
  headerName,
  validateFn,
  providerLabel,
  requireSecret = false,
}: HmacVerifierOptions) {
  return async ({
    request,
    rawBody,
    requestId,
    providerConfig,
  }: AuthContext): Promise<NextResponse | null> => {
    const secret = providerConfig[configKey] as string | undefined
    if (!secret) {
      if (requireSecret) {
        logger.warn(`${providerLabel} webhook secret not configured`, { requestId })
        return new NextResponse(`Unauthorized - Missing ${providerLabel} webhook secret`, {
          status: 401,
        })
      }
      return null
    }

    const signature = request.headers.get(headerName)
    if (!signature) {
      logger.warn(`${providerLabel} webhook missing signature header`, { requestId })
      return new NextResponse(`Unauthorized - Missing ${providerLabel} signature`, { status: 401 })
    }

    const isValid = await validateFn(secret, signature, rawBody)
    if (!isValid) {
      logger.warn(`${providerLabel} signature verification failed`, {
        requestId,
        signatureLength: signature.length,
        secretLength: secret.length,
      })
      return new NextResponse(`Unauthorized - Invalid ${providerLabel} signature`, { status: 401 })
    }

    return null
  }
}

/**
 * Read a boolean `providerConfig` flag written by a `switch` subBlock.
 *
 * The editor writes real booleans, but workflows authored through YAML or the Copilot can put
 * the string `'false'` there, which is truthy. Anything other than an explicit on-value reads as
 * off, so a flag that gates new behavior stays off for every webhook deployed before it existed.
 */
export function isProviderConfigFlagEnabled(value: unknown): boolean {
  return value === true || value === 'true'
}

/**
 * Whether a delivery's signed timestamp (epoch milliseconds) is within `toleranceMs` of now in
 * either direction, so a captured delivery cannot be replayed later. NaN is never fresh.
 */
export function isWithinSkew(timestampMs: number, toleranceMs = 5 * 60 * 1000): boolean {
  return Math.abs(Date.now() - timestampMs) <= toleranceMs
}

/**
 * Verify a bearer token or custom header token using timing-safe comparison.
 * Used by generic webhooks, Google Forms, and the default handler.
 */
export function verifyTokenAuth(
  request: Request,
  expectedToken: string,
  secretHeaderName?: string
): boolean {
  if (secretHeaderName) {
    const headerValue = request.headers.get(secretHeaderName.toLowerCase())
    return !!headerValue && safeCompare(headerValue, expectedToken)
  }

  const authHeader = request.headers.get('authorization')
  if (authHeader?.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.substring(7)
    return safeCompare(token, expectedToken)
  }

  return false
}

/**
 * Skip events whose `body.type` is not in the `providerConfig.eventTypes` allowlist.
 * Shared by providers that use a simple event-type filter (Stripe, Grain, etc.).
 */
export function skipByEventTypes(
  { webhook, body, requestId, providerConfig }: EventFilterContext,
  providerLabel: string,
  eventLogger: Logger
): boolean {
  const eventTypes = providerConfig.eventTypes
  if (!eventTypes || !Array.isArray(eventTypes) || eventTypes.length === 0) {
    return false
  }

  const eventType = (body as Record<string, unknown>)?.type as string | undefined
  if (eventType && !eventTypes.includes(eventType)) {
    eventLogger.info(
      `${providerLabel} event type '${eventType}' not in allowed list for webhook ${webhook.id as string}, skipping`,
      { requestId }
    )
    return true
  }

  return false
}
