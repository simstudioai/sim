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
import { readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import { getBambooHROrigin, parseBambooHRAccountId } from '@/lib/oauth/bamboohr'
import { refreshAccessTokenIfNeeded } from '@/lib/oauth/credential-service'
import {
  getCredentialOwner,
  getNotificationUrl,
  getProviderConfig,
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

interface BambooHRConnection {
  origin: string
  accessToken: string
}

interface BambooHRResult {
  ok: boolean
  status: number
  data: unknown
}

async function getConnection(
  config: Record<string, unknown>,
  requestId: string
): Promise<BambooHRConnection | null> {
  const credentialId = toStringOrNull(config.credentialId)
  const owner = credentialId ? await getCredentialOwner(credentialId, requestId) : null
  if (!owner) return null
  const [row] = await db
    .select({ providerAccountId: account.accountId })
    .from(account)
    .where(eq(account.id, owner.accountId))
    .limit(1)
  // Throws unless the account is a BambooHR one, so no other token can be sent to this host.
  const origin = getBambooHROrigin(parseBambooHRAccountId(row?.providerAccountId))
  const accessToken = await refreshAccessTokenIfNeeded(owner.accountId, owner.userId, requestId)
  return accessToken ? { origin, accessToken } : null
}

async function callBambooHR(
  { origin, accessToken }: BambooHRConnection,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: Record<string, unknown>
): Promise<BambooHRResult> {
  const response = await outboundFetch(`${origin}/api/v1/webhooks${path}`, {
    method,
    headers: bambooHRJsonHeaders({ accessToken }),
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const text = await readResponseTextWithLimit(response, {
    maxBytes: MAX_RESPONSE_BYTES,
    label: 'BambooHR webhook response',
  })
  let data: unknown = null
  try {
    data = JSON.parse(text)
  } catch {}
  return { ok: response.ok, status: response.status, data }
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
 * Names the registration in the URL, which identifies its webhook when it is deleted and keeps a
 * redeploy's new webhook distinct from the old one.
 */
function getSubscriptionUrl(webhook: Record<string, unknown>): string {
  const url = new URL(getNotificationUrl(webhook))
  url.searchParams.set('registration', String(webhook.id))
  return url.toString()
}

async function findWebhookIds(connection: BambooHRConnection, url: string): Promise<string[]> {
  const result = await callBambooHR(connection, 'GET', '')
  if (!result.ok) throw failure('lookup', result)
  return toArray(toRecord(result.data).webhooks)
    .map(toRecord)
    .filter((webhook) => webhook.url === url)
    .flatMap(({ id }) => bambooHRIdOrNull(id) ?? [])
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
  const byKey = new Map<string, string>()
  for (const field of toArray(toRecord(result.data).fields).map(toRecord)) {
    const id = bambooHRIdOrNull(field.id)
    const alias = toStringOrNull(field.alias)
    const reference = alias || id
    if (!reference) continue
    for (const key of [toStringOrNull(field.name), id, alias]) {
      if (key) byKey.set(key.toLowerCase(), reference)
    }
  }
  const unknown = wanted.filter((name) => !byKey.has(name.toLowerCase()))
  if (unknown.length > 0) {
    throw new WebhookDeploymentConfigurationError(
      `BambooHR cannot watch these fields with this account: ${unknown.join(', ')}`
    )
  }
  return [...new Set(wanted.flatMap((name) => byKey.get(name.toLowerCase()) ?? []))]
}

export const bamboohrHandler: WebhookProviderHandler = {
  /**
   * Verifies `X-BambooHR-Signature`, an HMAC-SHA256 over the raw body followed by
   * `X-BambooHR-Timestamp`. The timestamp's age is not checked: BambooHR retries for over an hour,
   * does not say whether a retry is stamped again, and never retries a refused delivery. A replay
   * carries the same event, which the idempotency key drops.
   */
  verifyAuth({ request, rawBody, requestId, providerConfig }: AuthContext): NextResponse | null {
    const secret = toStringOrNull(providerConfig.webhookSecret)
    const signature = request.headers.get('x-bamboohr-signature')
    const timestamp = request.headers.get('x-bamboohr-timestamp')
    if (
      secret &&
      signature &&
      timestamp &&
      safeCompare(hmacSha256Hex(`${rawBody}${timestamp}`, secret), signature)
    ) {
      return null
    }
    logger.warn('BambooHR signature verification failed', {
      requestId,
      hasSecret: Boolean(secret),
      hasSignature: Boolean(signature),
      hasTimestamp: Boolean(timestamp),
    })
    return new NextResponse('Unauthorized - Invalid BambooHR signature', { status: 401 })
  },

  matchEvent({ body, providerConfig }: EventMatchContext): boolean {
    const event = getBambooHRTriggerEvent(toStringOrNull(providerConfig.triggerId) ?? '')
    return event !== undefined && toRecord(body).type === event
  },

  /**
   * BambooHR sends no delivery ID. One edit can arrive as two updates, for standard and custom
   * fields, so the changed fields are part of the key.
   */
  extractIdempotencyId(body: unknown): string | null {
    const { type, timestamp, data } = toRecord(body)
    const { companyId, employeeId, changedFields } = toRecord(data)
    const company = bambooHRIdOrNull(companyId)
    const employee = bambooHRIdOrNull(employeeId)
    if (typeof type !== 'string' || typeof timestamp !== 'string' || !company || !employee) {
      return null
    }
    const fields = toArray(changedFields).map(String).sort(compareStrings)
    return JSON.stringify([type, company, employee, timestamp, fields])
  },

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
    const monitorFields =
      event === 'employee.updated'
        ? await resolveMonitorFields(connection, config.triggerMonitorFields)
        : undefined

    const url = getSubscriptionUrl(webhook)
    // Only an earlier attempt at this same registration can hold this URL, and its signing key
    // cannot be read back.
    for (const staleId of await findWebhookIds(connection, url)) {
      await removeWebhook(connection, staleId)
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
    return { providerConfigUpdates: { externalId, webhookSecret } }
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
      // Found by URL, never by the stored ID: IDs are only unique within a company, so after a
      // reconnect to another one the stored ID could name somebody else's webhook.
      const ids = await findWebhookIds(connection, getSubscriptionUrl(webhook))
      if (ids.length === 0) logger.warn('No BambooHR webhook to delete', { requestId })
      for (const id of ids) await removeWebhook(connection, id)
    } catch (error) {
      if (strict) throw error
      logger.warn('BambooHR webhook deletion failed', error, { requestId })
    }
  },
}
