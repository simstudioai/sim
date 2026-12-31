import { db } from '@sim/db'
import { account } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { safeCompare } from '@sim/security/compare'
import { hmacSha256Hex } from '@sim/security/hmac'
import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { compareStrings } from '@sim/utils/string'
import { eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { readResponseTextWithLimit, tryParseJson } from '@/lib/core/utils/stream-limits'
import { BAMBOOHR_SERVICE_ACCOUNT_PROVIDER_ID } from '@/lib/credentials/token-service-accounts/descriptors'
import { getBambooHROrigin, parseBambooHRAccountId } from '@/lib/oauth/bamboohr'
import { refreshAccessTokenIfNeeded, resolveOAuthAccountId } from '@/lib/oauth/credential-service'
import {
  getNotificationUrl,
  getProviderConfig,
  getServiceAccountCredential,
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
import { bambooHRIdOrNull, bambooHRJsonHeaders, parseBambooHRNames } from '@/tools/bamboohr/utils'
import { getBambooHRTriggerEvent } from '@/triggers/bamboohr/utils'

const logger = createLogger('WebhookProvider:BambooHR')

const REQUEST_TIMEOUT_MS = 15_000
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000

interface BambooHRConnection {
  origin: string
  accessToken: string
  /** `service_account` for an API key, which signs in with HTTP Basic instead of a bearer token. */
  credentialType?: 'service_account'
}

interface BambooHRResult {
  ok: boolean
  status: number
  data: unknown
}

/** Resolves the trigger's BambooHR account, or null when none is selected. */
async function getConnection(
  config: Record<string, unknown>,
  requestId: string
): Promise<BambooHRConnection | null> {
  const credentialId = toStringOrNull(config.credentialId)
  if (!credentialId) return null
  const apiKey = await getServiceAccountCredential(
    credentialId,
    BAMBOOHR_SERVICE_ACCOUNT_PROVIDER_ID
  )
  if (apiKey) {
    // Throws unless the stored domain is a company domain, so the key reaches no other host.
    const origin = getBambooHROrigin(apiKey.domain ?? '')
    return { origin, accessToken: apiKey.accessToken, credentialType: 'service_account' }
  }
  const accountId = (await resolveOAuthAccountId(credentialId))?.accountId
  const [owner] = accountId
    ? await db
        .select({ userId: account.userId, providerAccountId: account.accountId })
        .from(account)
        .where(eq(account.id, accountId))
        .limit(1)
    : []
  if (!accountId || !owner?.userId) {
    logger.warn('BambooHR credential has no connected account', { requestId, credentialId })
    return null
  }
  // Throws unless the account is a BambooHR one, so no other token can be sent to this host.
  const origin = getBambooHROrigin(parseBambooHRAccountId(owner.providerAccountId))
  const accessToken = await refreshAccessTokenIfNeeded(accountId, owner.userId, requestId)
  // A token request that fails for a passing reason lands here too, so this stays retryable.
  if (!accessToken) {
    throw new Error('BambooHR sign-in failed. Try again, or reconnect the BambooHR account.')
  }
  return { origin, accessToken }
}

async function callBambooHR(
  { origin, accessToken, credentialType }: BambooHRConnection,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: Record<string, unknown>
): Promise<BambooHRResult> {
  const response = await outboundFetch(`${origin}/api/v1/webhooks${path}`, {
    method,
    headers: bambooHRJsonHeaders({ accessToken, credentialType }),
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const text = await readResponseTextWithLimit(response, {
    maxBytes: MAX_RESPONSE_BYTES,
    label: 'BambooHR webhook response',
    // BambooHR documents some refusals as having no body; their status must still be reported.
    allowNoBodyFallback: true,
  })
  return { ok: response.ok, status: response.status, data: tryParseJson(text, null) }
}

/** A refusal the user can fix stops the deployment; anything else is worth retrying. */
function failure(action: string, { status }: BambooHRResult): Error {
  const message = `BambooHR webhook ${action} failed (HTTP ${status}).`
  if (status === 429 || status >= 500) return new Error(message)
  const hint =
    status === 401 || status === 403
      ? ' Check that the connected BambooHR user may manage webhooks and can see every watched field.'
      : ''
  return new WebhookDeploymentConfigurationError(`${message}${hint}`)
}

/**
 * Names the registration in the URL, so a deployment that is retried can find the webhook its
 * first attempt created.
 */
function getSubscriptionUrl(webhook: Record<string, unknown>): string {
  const url = new URL(getNotificationUrl(webhook))
  url.searchParams.set('registration', String(webhook.id))
  return url.toString()
}

/** The webhooks the connected user owns, which are the only ones BambooHR lets them delete. */
async function listWebhooks(
  connection: BambooHRConnection
): Promise<{ id: string; url: string | null }[]> {
  const result = await callBambooHR(connection, 'GET', '')
  if (!result.ok) throw failure('lookup', result)
  return toArray(toRecord(result.data).webhooks)
    .map(toRecord)
    .flatMap(({ id, url }) => {
      const webhookId = bambooHRIdOrNull(id)
      return webhookId ? { id: webhookId, url: toStringOrNull(url) } : []
    })
}

async function removeWebhook(connection: BambooHRConnection, id: string): Promise<void> {
  const result = await callBambooHR(connection, 'DELETE', `/${encodeURIComponent(id)}`)
  if (!result.ok && result.status !== 404) throw failure('deletion', result)
}

/** Matches what the user typed against BambooHR's field names, aliases, and IDs. */
async function resolveMonitorFields(
  connection: BambooHRConnection,
  typed: unknown
): Promise<string[]> {
  const wanted = parseBambooHRNames(typed)
  if (wanted.length === 0) {
    throw new WebhookDeploymentConfigurationError('Enter at least one BambooHR field to watch.')
  }
  const result = await callBambooHR(connection, 'GET', '/monitor_fields')
  if (!result.ok) throw failure('field lookup', result)
  const fields = toArray(toRecord(result.data).fields)
    .map(toRecord)
    .flatMap(({ id, alias, name }) => {
      const fieldId = bambooHRIdOrNull(id)
      return fieldId
        ? { id: fieldId, alias: toStringOrNull(alias), name: toStringOrNull(name) }
        : []
    })
  const references = wanted.map((name) => {
    const key = name.toLowerCase()
    // IDs and aliases are unique; two fields can share a display name.
    const exact =
      fields.find((field) => field.id === name) ??
      fields.find((field) => field.alias?.toLowerCase() === key)
    const matches = exact ? [exact] : fields.filter((field) => field.name?.toLowerCase() === key)
    if (matches.length !== 1) {
      throw new WebhookDeploymentConfigurationError(
        matches.length === 0
          ? `BambooHR cannot watch "${name}" with this account.`
          : `BambooHR has several fields named "${name}". Enter one of their IDs: ${matches.map(({ id }) => id).join(', ')}`
      )
    }
    return matches[0].alias || matches[0].id
  })
  return [...new Set(references)]
}

/**
 * Reads `X-BambooHR-Timestamp` as epoch milliseconds. BambooHR calls it "the timestamp when the
 * request was sent" without naming a format, so Unix seconds, Unix milliseconds, and ISO 8601 are
 * all read. One that cannot be read is NaN, which no freshness check accepts.
 */
function parseBambooHRTimestamp(timestamp: string): number {
  const text = timestamp.trim()
  const numeric = /^\d+(\.\d+)?$/.test(text) ? Number(text) : null
  return numeric === null ? Date.parse(text) : numeric < 1e12 ? numeric * 1000 : numeric
}

/**
 * Identifies an event, since BambooHR sends no delivery ID. One edit can arrive as two updates,
 * for standard and custom fields, so the changed fields are part of the key.
 */
function getEventKey(body: unknown): string | null {
  const { type, timestamp, data } = toRecord(body)
  const { companyId, employeeId, changedFields } = toRecord(data)
  const company = bambooHRIdOrNull(companyId)
  const employee = bambooHRIdOrNull(employeeId)
  if (typeof type !== 'string' || typeof timestamp !== 'string' || !company || !employee) {
    return null
  }
  const fields = toArray(changedFields).map(String).sort(compareStrings)
  return JSON.stringify([type, company, employee, timestamp, fields])
}

export const bamboohrHandler: WebhookProviderHandler = {
  /**
   * Verifies `X-BambooHR-Signature`, an HMAC-SHA256 over the raw body followed by
   * `X-BambooHR-Timestamp`, and refuses a timestamp more than five minutes from now, so a captured
   * delivery cannot be replayed once its event is no longer remembered. The timestamp marks when
   * the request was sent, so each of BambooHR's retries carries its own.
   */
  verifyAuth({ request, rawBody, requestId, providerConfig }: AuthContext): NextResponse | null {
    const secret = toStringOrNull(providerConfig.webhookSecret)
    const signature = request.headers.get('x-bamboohr-signature')
    const timestamp = request.headers.get('x-bamboohr-timestamp')
    if (
      !secret ||
      !signature ||
      !timestamp ||
      !safeCompare(hmacSha256Hex(`${rawBody}${timestamp}`, secret), signature)
    ) {
      logger.warn('BambooHR signature verification failed', {
        requestId,
        hasSecret: Boolean(secret),
        hasSignature: Boolean(signature),
        hasTimestamp: Boolean(timestamp),
      })
      return new NextResponse('Unauthorized - Invalid BambooHR signature', { status: 401 })
    }
    // Negated so an unparseable (NaN) timestamp is refused too.
    if (!(Math.abs(Date.now() - parseBambooHRTimestamp(timestamp)) <= TIMESTAMP_TOLERANCE_MS)) {
      logger.warn('BambooHR webhook timestamp outside the allowed window', { requestId, timestamp })
      return new NextResponse('Unauthorized - Stale BambooHR timestamp', { status: 401 })
    }
    return null
  },

  matchEvent({ body, providerConfig }: EventMatchContext): boolean {
    const event = getBambooHRTriggerEvent(toStringOrNull(providerConfig.triggerId) ?? '')
    return event !== undefined && toRecord(body).type === event
  },

  /** Set so the key comes from the signed body; other delivery headers are not signed. */
  enrichHeaders({ body }, headers) {
    const key = getEventKey(body)
    if (key) headers['x-sim-idempotency-key'] = key
  },

  extractIdempotencyId: getEventKey,

  async formatInput({ body }: FormatInputContext): Promise<FormatInputResult> {
    const payload = toRecord(body)
    const data = toRecord(payload.data)
    return {
      input: {
        eventType: toStringOrNull(payload.type),
        timestamp: toStringOrNull(payload.timestamp),
        companyId: bambooHRIdOrNull(data.companyId),
        employeeId: bambooHRIdOrNull(data.employeeId),
        changedFields: toArray(data.changedFields).map(String),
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
    const event = getBambooHRTriggerEvent(triggerId)
    if (!event) {
      throw new WebhookDeploymentConfigurationError(`Unknown BambooHR trigger: ${triggerId}`)
    }
    const connection = await getConnection(config, requestId)
    if (!connection) {
      throw new WebhookDeploymentConfigurationError(
        'Connect a BambooHR account in the trigger configuration and deploy again.'
      )
    }
    // An earlier attempt at this candidate may have created its webhook without storing the signing
    // key, which cannot be read back. A live registration can share its URL, so only a candidate
    // is cleared.
    const [fieldLookup, listing] = await Promise.allSettled([
      event === 'employee.updated'
        ? resolveMonitorFields(connection, config.triggerMonitorFields)
        : undefined,
      webhook.registrationStatus === 'candidate' ? listWebhooks(connection) : [],
    ])
    // The field lookup's refusal is reported first, whichever request finished first.
    if (fieldLookup.status === 'rejected') throw fieldLookup.reason
    if (listing.status === 'rejected') throw listing.reason
    const monitorFields = fieldLookup.value

    const url = getSubscriptionUrl(webhook)
    for (const existing of listing.value) {
      if (existing.url === url) await removeWebhook(connection, existing.id)
    }
    const result = await callBambooHR(connection, 'POST', '', {
      name: `Sim ${event}`,
      url,
      format: 'json',
      events: [event],
      ...(monitorFields ? { monitorFields } : {}),
    })
    if (!result.ok) throw failure('creation', result)

    const created = toRecord(result.data)
    const externalId = bambooHRIdOrNull(created.id)
    const webhookSecret = toStringOrNull(created.privateKey)
    if (!externalId || !webhookSecret) {
      throw new Error('BambooHR created the webhook but returned no ID or private key')
    }
    logger.info('Created BambooHR webhook', { requestId, externalId, event })
    return { providerConfigUpdates: { externalId, webhookSecret, apiDomain: connection.origin } }
  },

  async deleteSubscription({
    webhook,
    requestId,
    strict,
  }: DeleteSubscriptionContext): Promise<void> {
    const config = getProviderConfig(webhook)
    try {
      const connection = await getConnection(config, requestId)
      if (!connection) throw new Error('Missing BambooHR account for webhook deletion')
      const externalId = toStringOrNull(config.externalId)
      // Webhook IDs are only unique within a company, so one stored for another company could name
      // a webhook Sim did not create.
      const isSameCompany = !externalId || config.apiDomain === connection.origin
      const url = getSubscriptionUrl(webhook)
      const owned = isSameCompany ? await listWebhooks(connection) : []
      const targets = owned.filter((existing) =>
        externalId ? existing.id === externalId : existing.url === url
      )
      if (externalId && targets.length === 0) {
        // Already deleted, or made by a user or company this account no longer is. Failing here
        // could never succeed, and would block the rest of the cleanup.
        logger.warn('The connected BambooHR account has no such webhook to delete', {
          requestId,
          externalId,
          isSameCompany,
        })
      }
      for (const { id } of targets) await removeWebhook(connection, id)
    } catch (error) {
      if (strict) throw error
      logger.warn('BambooHR webhook deletion failed', error, { requestId })
    }
  },
}
