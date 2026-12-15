import { db } from '@sim/db'
import { webhook } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { safeCompare } from '@sim/security/compare'
import { hmacSha256Hex } from '@sim/security/hmac'
import { toStringOrNull } from '@sim/utils/coerce'
import { getErrorMessage } from '@sim/utils/errors'
import { toRecord } from '@sim/utils/object'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { validateAirtableId } from '@/lib/core/security/input-validation'
import { getOAuthToken } from '@/lib/oauth/credential-service'
import { mergedProviderConfigSql } from '@/lib/webhooks/provider-config-merge'
import {
  getCredentialAccessToken,
  getNotificationUrl,
  getProviderConfig,
} from '@/lib/webhooks/provider-subscription-utils'
import { WebhookDeploymentConfigurationError } from '@/lib/webhooks/providers/errors'
import type {
  DeleteSubscriptionContext,
  FormatInputContext,
  RenewalContext,
  SubscriptionContext,
  SubscriptionResult,
  WebhookProviderHandler,
} from '@/lib/webhooks/providers/types'
import { createHmacVerifier, isProviderConfigFlagEnabled } from '@/lib/webhooks/providers/utils'

const logger = createLogger('WebhookProvider:Airtable')

const AIRTABLE_API_BASE = 'https://api.airtable.com/v0'

/** Safety cap on `/payloads` pages read for one ping (Airtable returns up to 50 per page). */
const MAX_PAYLOAD_PAGES = 10

/**
 * Airtable disables OAuth webhooks 7 days after the last refresh or payload listing. The renewal
 * cron runs every 12 hours, so refreshing inside a 72-hour window leaves several retries before
 * the webhook lapses even on a quiet table that never sends a ping.
 */
const AIRTABLE_REFRESH_WINDOW_MS = 72 * 60 * 60 * 1000

/**
 * `providerConfig` key holding the MAC secret Airtable returns once, at creation, as base64.
 * The name ends in `Secret` so log and error redaction treat the value as sensitive.
 */
const MAC_SECRET_KEY = 'macSecret'

type CellValues = Record<string, unknown>

interface AirtableChange {
  tableId: string
  recordId: string
  changeType: 'created' | 'updated'
  changedFields: CellValues
  previousFields?: CellValues
}

interface AirtableTableChanges {
  createdRecordsById?: Record<string, { cellValuesByFieldId?: CellValues }>
  changedRecordsById?: Record<
    string,
    {
      current?: { cellValuesByFieldId?: CellValues }
      previous?: { cellValuesByFieldId?: CellValues }
      unchanged?: { cellValuesByFieldId?: CellValues }
    }
  >
  destroyedRecordIds?: string[]
}

interface AirtableWebhookRegistration {
  externalId: string
  macSecret: string
  /** ISO time Airtable disables the webhook; null for webhooks that never expire. */
  expirationTime: string | null
}

/** The stored Airtable IDs, each null when missing or not a well-formed Airtable ID. */
function parseAirtableIds(config: Record<string, unknown>) {
  const parse = (value: unknown, prefix: 'app' | 'tbl' | 'ach', name: string) => {
    const id = toStringOrNull(value)
    return id && validateAirtableId(id, prefix, name).isValid ? id : null
  }
  return {
    baseId: parse(config.baseId, 'app', 'baseId'),
    tableId: parse(config.tableId, 'tbl', 'tableId'),
    externalId: parse(config.externalId, 'ach', 'webhookId'),
  }
}

/** Matches the row only while it still points at Airtable webhook `externalId`. */
function storesHook(externalId: string) {
  return sql`${webhook.providerConfig}::jsonb ->> 'externalId' = ${externalId}`
}

/**
 * Merge `updates` into the webhook's config if the row is still active and still points at
 * Airtable webhook `externalId`. Returns false when a redeploy, an undeploy, or another renewal
 * changed the row meanwhile; throws on a database error.
 */
async function saveForHook(
  webhookId: string,
  externalId: string,
  updates: Record<string, unknown>
): Promise<boolean> {
  const saved = await db
    .update(webhook)
    .set({ providerConfig: mergedProviderConfigSql(updates), updatedAt: new Date() })
    .where(
      and(
        eq(webhook.id, webhookId),
        eq(webhook.isActive, true),
        isNull(webhook.archivedAt),
        storesHook(externalId)
      )
    )
    .returning({ id: webhook.id })
  return saved.length > 0
}

/**
 * Advance the stored payload cursor of hook `externalId` from `expected` to `next`, but only if
 * no other delivery moved it first. Concurrent pings read the same cursor and list the same
 * payloads; whichever claims the cursor owns those payloads, and the loser must not run the
 * workflow on them again. A database error propagates so the job fails instead of skipping.
 */
async function claimAirtableCursor(
  webhookId: string,
  externalId: string,
  expected: number | null,
  next: number
): Promise<boolean> {
  const claimed = await db
    .update(webhook)
    .set({
      providerConfig: mergedProviderConfigSql({ externalWebhookCursor: next }),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(webhook.id, webhookId),
        storesHook(externalId),
        sql`COALESCE(${webhook.providerConfig}::jsonb ->> 'externalWebhookCursor', '') = ${expected === null ? '' : String(expected)}`
      )
    )
    .returning({ id: webhook.id })
  return claimed.length > 0
}

/** The stored payload cursor, while the row still points at Airtable webhook `externalId`. */
async function readAirtableCursor(
  webhookId: string,
  externalId: string
): Promise<{ found: false } | { found: true; cursor: number | null }> {
  const [row] = await db
    .select({ providerConfig: webhook.providerConfig })
    .from(webhook)
    .where(and(eq(webhook.id, webhookId), storesHook(externalId)))
    .limit(1)
  if (!row) return { found: false }
  return { found: true, cursor: toCursor(toRecord(row.providerConfig).externalWebhookCursor) }
}

/**
 * Airtable could not list a ping's payloads for now (429, 5xx, or a dropped connection) before
 * any were claimed. Its code is one the webhook job's setup boundary treats as retryable
 * infrastructure, so the job requeues the ping and releases its idempotency claim instead of
 * completing it as an empty batch that a redelivery would then be deduplicated against.
 */
class AirtablePayloadsUnavailableError extends Error {
  readonly code = 'SERVICE_OVERLOADED'

  constructor(cause: unknown) {
    super(typeof cause === 'string' ? cause : 'Airtable /payloads request failed', {
      cause: typeof cause === 'string' ? undefined : cause,
    })
    this.name = 'AirtablePayloadsUnavailableError'
  }
}

function toCursor(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null
}

/**
 * Whether the trigger asked for full record data. The switch stores `includeCellValues` as a
 * boolean; webhooks saved by the old modal config carry `includeCellValuesInFieldIds: 'all'`.
 */
function wantsAllCellValues(config: Record<string, unknown>): boolean {
  return (
    isProviderConfigFlagEnabled(config.includeCellValues) ||
    config.includeCellValuesInFieldIds === 'all'
  )
}

function airtableErrorMessage(body: unknown): string | null {
  const error = toRecord(body).error
  if (typeof error === 'string') return error
  return toStringOrNull(toRecord(error).message) ?? toStringOrNull(toRecord(error).type)
}

/**
 * Register a webhook watching one table's record data. Shared by deploy-time creation and the
 * renewal cron's recreate path so both send the same specification. Previous cell values are
 * always requested so updates can report `previousFields`.
 */
async function registerAirtableWebhook({
  baseId,
  tableId,
  includeCellValues,
  notificationUrl,
  accessToken,
  webhookId,
  requestId,
}: {
  baseId: string
  tableId: string
  includeCellValues: boolean
  notificationUrl: string
  accessToken: string
  webhookId: string
  requestId: string
}): Promise<AirtableWebhookRegistration> {
  const options = {
    filters: { dataTypes: ['tableData'], recordChangeScope: tableId },
    includes: {
      includePreviousCellValues: true,
      ...(includeCellValues ? { includeCellValuesInFieldIds: 'all' } : {}),
    },
  }

  const response = await outboundFetch(`${AIRTABLE_API_BASE}/bases/${baseId}/webhooks`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ notificationUrl, specification: { options } }),
  })

  const responseBody = await response.json().catch(() => null)
  const record = toRecord(responseBody)

  if (!response.ok || record.error) {
    const errorMessage = airtableErrorMessage(responseBody)
    logger.error('Failed to create Airtable webhook', {
      requestId,
      webhookId,
      status: response.status,
      message: errorMessage,
    })

    if (response.status === 404) {
      throw new Error(
        'Airtable base or table not found. Please verify that the Base ID and Table ID are correct and that you have access to them.'
      )
    }
    throw new Error(
      errorMessage
        ? `Airtable error: ${errorMessage}`
        : 'Failed to create webhook subscription in Airtable'
    )
  }

  const externalId = toStringOrNull(record.id)
  const macSecret = toStringOrNull(record.macSecretBase64)
  if (!externalId || !macSecret) {
    throw new Error('Airtable did not return a webhook ID and MAC secret')
  }

  return { externalId, macSecret, expirationTime: toStringOrNull(record.expirationTime) }
}

async function deleteAirtableWebhookById(
  baseId: string,
  externalId: string,
  accessToken: string
): Promise<Response> {
  return outboundFetch(`${AIRTABLE_API_BASE}/bases/${baseId}/webhooks/${externalId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  })
}

/**
 * Airtable signs each ping as `hmac-sha256=<hex>`: HMAC-SHA256 of the raw body keyed with the
 * base64-decoded MAC secret returned when the webhook was created.
 */
function validateAirtableMac(secret: string, signature: string, rawBody: string): boolean {
  const expected = `hmac-sha256=${hmacSha256Hex(rawBody, Buffer.from(secret, 'base64'))}`
  return safeCompare(signature, expected)
}

/**
 * Every Airtable hook is checked on every run, not only near its expiration: Airtable can switch
 * a live hook's notifications off at any time after repeated failed pings.
 */
function isAirtableRenewalDue(config: Record<string, unknown>): boolean {
  return Boolean(toStringOrNull(config.externalId))
}

type AirtableHookState =
  | { kind: 'live'; notificationsEnabled: boolean; expiresAt: number | null }
  | { kind: 'lapsed' }
  | { kind: 'unknown'; status: number }

/**
 * Look the hook up in the base's webhook list. `lapsed` when it is gone, disabled, or past its
 * expiration; `unknown` when the list cannot be read. A live hook without `expirationTime` never
 * expires (Airtable leaves it null for hooks made with user API keys).
 */
async function getAirtableHookState(
  baseId: string,
  externalId: string,
  accessToken: string
): Promise<AirtableHookState> {
  const response = await outboundFetch(`${AIRTABLE_API_BASE}/bases/${baseId}/webhooks`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  const webhooks = toRecord(await response.json().catch(() => null)).webhooks
  if (!response.ok || !Array.isArray(webhooks)) return { kind: 'unknown', status: response.status }

  const hook = webhooks.map(toRecord).find((entry) => entry.id === externalId)
  if (!hook || hook.isHookEnabled === false) return { kind: 'lapsed' }
  const parsedExpiry = Date.parse(String(hook.expirationTime ?? ''))
  const expiresAt = Number.isNaN(parsedExpiry) ? null : parsedExpiry
  if (expiresAt !== null && expiresAt <= Date.now()) return { kind: 'lapsed' }
  return { kind: 'live', notificationsEnabled: hook.areNotificationsEnabled !== false, expiresAt }
}

/**
 * Keep an Airtable webhook delivering. Each run reads the hook from the base's webhook list once:
 *
 * - Gone, disabled, or expired: recreate it.
 * - Notifications switched off (Airtable does this after repeated failed pings): switch them back
 *   on; a refused request counts as a failure.
 * - Expiring within 72 hours: refresh it, extending its life by 7 days. A refresh answered 404
 *   means the hook vanished since the list call, so it is recreated; 401/403 (lost access),
 *   429/5xx (retried next run), and other refusals keep the hook and count as a failure.
 *
 * Resolves true when the hook is delivering and will outlive the next run.
 */
async function renewAirtableWebhook({
  webhook: webhookRecord,
  requestId,
}: RenewalContext): Promise<boolean> {
  const config = webhookRecord.providerConfig
  const { baseId, externalId } = parseAirtableIds(config)
  const credentialId = toStringOrNull(config.credentialId)
  if (!baseId || !externalId || !credentialId) {
    logger.error('Airtable webhook has no valid base, webhook, or credential ID to renew', {
      requestId,
      webhookId: webhookRecord.id,
    })
    return false
  }

  const accessToken = await getCredentialAccessToken(credentialId, requestId)
  if (!accessToken) {
    logger.error('Failed to get access token for Airtable webhook', {
      requestId,
      webhookId: webhookRecord.id,
    })
    return false
  }

  const state = await getAirtableHookState(baseId, externalId, accessToken)
  if (state.kind === 'unknown') {
    logger.warn('Could not list Airtable webhooks', {
      requestId,
      webhookId: webhookRecord.id,
      status: state.status,
    })
    return false
  }
  if (state.kind === 'lapsed') {
    return recreateAirtableWebhook(webhookRecord, externalId, accessToken, requestId)
  }

  const hookUrl = `${AIRTABLE_API_BASE}/bases/${baseId}/webhooks/${externalId}`
  let delivering = true
  if (!state.notificationsEnabled) {
    const enabled = await outboundFetch(`${hookUrl}/enableNotifications`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enable: true }),
    })
    if (enabled.ok) {
      logger.warn('Re-enabled notifications for Airtable webhook', {
        requestId,
        webhookId: webhookRecord.id,
      })
    } else {
      logger.error('Failed to re-enable notifications for Airtable webhook', {
        requestId,
        webhookId: webhookRecord.id,
        status: enabled.status,
      })
      delivering = false
    }
  }

  if (state.expiresAt === null || state.expiresAt - Date.now() > AIRTABLE_REFRESH_WINDOW_MS) {
    return delivering
  }

  const response = await outboundFetch(`${hookUrl}/refresh`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  const body = await response.json().catch(() => null)
  const status = response.status
  const message = airtableErrorMessage(body)

  if (response.ok) {
    const expirationTime = toStringOrNull(toRecord(body).expirationTime)
    if (expirationTime) {
      await saveForHook(webhookRecord.id, externalId, { subscriptionExpiration: expirationTime })
    }
    logger.info('Refreshed Airtable webhook', {
      requestId,
      webhookId: webhookRecord.id,
      expirationTime,
    })
    return delivering
  }
  if (status === 404) {
    return recreateAirtableWebhook(webhookRecord, externalId, accessToken, requestId)
  }
  if (status === 429 || status >= 500) {
    logger.warn('Airtable webhook refresh failed; retrying next run', {
      requestId,
      webhookId: webhookRecord.id,
      status,
      message,
    })
  } else {
    logger.error('Airtable refused to refresh webhook', {
      requestId,
      webhookId: webhookRecord.id,
      status,
      message,
    })
  }
  return false
}

/**
 * Replace a lapsed hook: delete the old one first (best effort, freeing one of the integration's
 * two per-base slots), register a new one with the same specification, and reset the payload
 * cursor, which belonged to the old hook. The replacement is removed again if the row changed or
 * was retired meanwhile.
 */
async function recreateAirtableWebhook(
  webhookRecord: RenewalContext['webhook'],
  externalId: string,
  accessToken: string,
  requestId: string
): Promise<boolean> {
  const config = webhookRecord.providerConfig
  const { baseId, tableId } = parseAirtableIds(config)
  if (!baseId || !tableId) {
    logger.error('Lapsed Airtable webhook has no valid table ID', {
      requestId,
      webhookId: webhookRecord.id,
    })
    return false
  }

  // A lapsed hook still holds one of the integration's 2 per-base slots, so it must be gone
  // before a replacement is registered; a later run retries a delete Airtable refused.
  const deleted = await deleteAirtableWebhookById(baseId, externalId, accessToken).catch(
    (error: unknown) => {
      logger.warn('Failed to delete lapsed Airtable webhook before recreating it', {
        requestId,
        webhookId: webhookRecord.id,
        error: getErrorMessage(error),
      })
      return null
    }
  )
  if (!deleted || (!deleted.ok && deleted.status !== 404)) {
    if (deleted) {
      logger.warn('Airtable refused to delete the lapsed webhook; not recreating it', {
        requestId,
        webhookId: webhookRecord.id,
        status: deleted.status,
      })
    }
    return false
  }

  const registration = await registerAirtableWebhook({
    baseId,
    tableId,
    includeCellValues: wantsAllCellValues(config),
    notificationUrl: getNotificationUrl(webhookRecord),
    accessToken,
    webhookId: webhookRecord.id,
    requestId,
  }).catch((error: unknown) => {
    logger.error('Failed to recreate Airtable webhook', {
      requestId,
      webhookId: webhookRecord.id,
      error: getErrorMessage(error),
    })
    return null
  })
  if (!registration) return false

  // An unsaved replacement would hold one of the integration's two per-base slots forever.
  const removeReplacement = () =>
    deleteAirtableWebhookById(baseId, registration.externalId, accessToken).catch(() => undefined)

  let saved: boolean
  try {
    saved = await saveForHook(webhookRecord.id, externalId, {
      externalId: registration.externalId,
      [MAC_SECRET_KEY]: registration.macSecret,
      subscriptionExpiration: registration.expirationTime,
      externalWebhookCursor: null,
    })
  } catch (error) {
    await removeReplacement()
    throw error
  }
  if (!saved) {
    logger.warn(
      'Airtable webhook changed or was retired while being recreated; removed the replacement',
      {
        requestId,
        webhookId: webhookRecord.id,
        externalId: registration.externalId,
      }
    )
    await removeReplacement()
    return false
  }

  logger.warn('Recreated Airtable webhook; changes made while it was disabled were not delivered', {
    requestId,
    webhookId: webhookRecord.id,
    previousExternalId: externalId,
    externalId: registration.externalId,
  })
  return true
}

/**
 * List the payloads behind a ping and consolidate them per record. Each page's cursor is claimed
 * before its payloads are used, so overlapping pings never hand the same payloads to two runs; a
 * run that loses a claim resumes from the winner's cursor rather than stopping.
 * A claimed page is delivered at most once: if the run fails afterwards, its payloads are not
 * listed again.
 */
async function fetchAndProcessAirtablePayloads(
  webhookData: { id: string; providerConfig: unknown },
  workflowId: string,
  requestId: string
): Promise<Record<string, unknown> | undefined> {
  const config = toRecord(webhookData.providerConfig)
  const { baseId, externalId } = parseAirtableIds(config)
  if (!baseId || !externalId) {
    logger.error('Airtable webhook is missing its base or webhook ID', {
      requestId,
      webhookId: webhookData.id,
    })
    return
  }

  const credentialId = toStringOrNull(config.credentialId)
  if (!credentialId) {
    logger.error('Airtable webhook is missing its credential', {
      requestId,
      webhookId: webhookData.id,
    })
    return
  }

  const accessToken = await getCredentialAccessToken(credentialId, requestId)
  if (!accessToken) {
    logger.error('Failed to get access token for Airtable webhook', {
      requestId,
      webhookId: webhookData.id,
      credentialId,
    })
    return
  }

  const consolidatedChangesMap = new Map<string, AirtableChange>()
  const allPayloads: Record<string, unknown>[] = []
  let cursor = toCursor(config.externalWebhookCursor)
  let pagesRead = 0

  while (pagesRead < MAX_PAYLOAD_PAGES) {
    pagesRead++
    const url = new URL(`${AIRTABLE_API_BASE}/bases/${baseId}/webhooks/${externalId}/payloads`)
    if (cursor !== null) url.searchParams.set('cursor', String(cursor))

    let response: Response
    try {
      response = await outboundFetch(url.toString(), {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      })
    } catch (fetchError) {
      if (allPayloads.length === 0) throw new AirtablePayloadsUnavailableError(fetchError)
      logger.warn('Airtable payload listing failed; later payloads wait for the next ping', {
        requestId,
        webhookId: webhookData.id,
        page: pagesRead,
        error: getErrorMessage(fetchError),
      })
      break
    }
    const responseBody = toRecord(await response.json().catch(() => null))
    if (!response.ok || responseBody.error) {
      const transient = response.status === 429 || response.status >= 500
      if (transient && allPayloads.length === 0) {
        throw new AirtablePayloadsUnavailableError(`Airtable /payloads returned ${response.status}`)
      }
      logger.error('Airtable payload listing failed', {
        requestId,
        webhookId: webhookData.id,
        page: pagesRead,
        status: response.status,
        error: airtableErrorMessage(responseBody),
      })
      break
    }

    const nextCursor = toCursor(responseBody.cursor)
    if (nextCursor === null) {
      logger.warn('Invalid or missing Airtable cursor, stopping', {
        requestId,
        webhookId: webhookData.id,
      })
      break
    }
    // Airtable echoes the request cursor when there are no new payloads.
    if (nextCursor === cursor) break

    if (!(await claimAirtableCursor(webhookData.id, externalId, cursor, nextCursor))) {
      // Another delivery claimed part of this range. Resume from its cursor so payloads it did
      // not list (newer than its claim) are still delivered here, exactly once.
      const stored = await readAirtableCursor(webhookData.id, externalId)
      if (!stored.found) {
        logger.info('Airtable webhook was replaced while its payloads were listed', {
          requestId,
          webhookId: webhookData.id,
        })
        break
      }
      // A stored cursor this run can't claim from (not a number) would repeat the same listing.
      if (stored.cursor === cursor) break
      cursor = stored.cursor
      continue
    }
    cursor = nextCursor

    const payloads = Array.isArray(responseBody.payloads)
      ? (responseBody.payloads as Record<string, unknown>[])
      : []
    for (const payload of payloads) {
      allPayloads.push(payload)
      if (payload.error === true) {
        logger.warn('Airtable reported a webhook error payload; the webhook is disabled', {
          requestId,
          webhookId: webhookData.id,
          code: payload.code,
        })
        continue
      }
      consolidatePayload(payload, consolidatedChangesMap)
    }

    if (responseBody.mightHaveMore !== true) break
  }

  const airtableChanges = Array.from(consolidatedChangesMap.values())
  logger.info('Consolidated Airtable changes', {
    requestId,
    workflowId,
    changeCount: airtableChanges.length,
    pagesRead,
    rawPayloadCount: allPayloads.length,
  })

  // Error payloads ride along with real changes in `payloads`, but alone they start no run.
  if (!allPayloads.some((payload) => payload.error !== true)) return

  const latestPayload = allPayloads[allPayloads.length - 1]
  return {
    payloads: allPayloads,
    latestPayload,
    airtableChanges,
    webhook: {
      data: {
        provider: 'airtable',
        payload: latestPayload,
      },
    },
  }
}

function consolidatePayload(
  payload: Record<string, unknown>,
  consolidatedChangesMap: Map<string, AirtableChange>
): void {
  for (const [tableId, tableChangesUntyped] of Object.entries(
    toRecord(payload.changedTablesById)
  )) {
    const tableChanges = tableChangesUntyped as AirtableTableChanges

    for (const [recordId, recordData] of Object.entries(tableChanges.createdRecordsById ?? {})) {
      const existingChange = consolidatedChangesMap.get(recordId)
      if (existingChange) {
        existingChange.changedFields = {
          ...existingChange.changedFields,
          ...(recordData.cellValuesByFieldId || {}),
        }
      } else {
        consolidatedChangesMap.set(recordId, {
          tableId,
          recordId,
          changeType: 'created',
          changedFields: recordData.cellValuesByFieldId || {},
        })
      }
    }

    for (const [recordId, recordData] of Object.entries(tableChanges.changedRecordsById ?? {})) {
      const existingChange = consolidatedChangesMap.get(recordId)
      // With full record data on, Airtable sends the fields that did not change under `unchanged`.
      const recordFields = {
        ...(recordData.unchanged?.cellValuesByFieldId || {}),
        ...(recordData.current?.cellValuesByFieldId || {}),
      }

      if (existingChange) {
        existingChange.changedFields = { ...existingChange.changedFields, ...recordFields }
        // A record created and then edited in the same batch is reported as updated.
        existingChange.changeType = 'updated'
      } else {
        const newChange: AirtableChange = {
          tableId,
          recordId,
          changeType: 'updated',
          changedFields: recordFields,
        }
        if (recordData.previous?.cellValuesByFieldId) {
          newChange.previousFields = recordData.previous.cellValuesByFieldId
        }
        consolidatedChangesMap.set(recordId, newChange)
      }
    }
  }
}

export const airtableHandler: WebhookProviderHandler = {
  verifyAuth: createHmacVerifier({
    configKey: MAC_SECRET_KEY,
    headerName: 'X-Airtable-Content-MAC',
    validateFn: validateAirtableMac,
    providerLabel: 'Airtable',
  }),

  renewal: {
    isDue: isAirtableRenewalDue,
    renew: renewAirtableWebhook,
  },

  async createSubscription({
    webhook: webhookRecord,
    userId,
    requestId,
  }: SubscriptionContext): Promise<SubscriptionResult | undefined> {
    try {
      const config = getProviderConfig(webhookRecord)
      const credentialId = toStringOrNull(config.credentialId)
      const baseId = toStringOrNull(config.baseId)
      const tableId = toStringOrNull(config.tableId)

      if (!baseId || !tableId) {
        logger.warn('Missing baseId or tableId for Airtable webhook creation.', {
          requestId,
          webhookId: webhookRecord.id,
        })
        throw new WebhookDeploymentConfigurationError(
          'Base ID and Table ID are required to create Airtable webhook. Please provide valid Airtable base and table IDs.'
        )
      }

      const baseIdValidation = validateAirtableId(baseId, 'app', 'baseId')
      if (!baseIdValidation.isValid) {
        throw new WebhookDeploymentConfigurationError(baseIdValidation.error)
      }

      const tableIdValidation = validateAirtableId(tableId, 'tbl', 'tableId')
      if (!tableIdValidation.isValid) {
        throw new WebhookDeploymentConfigurationError(tableIdValidation.error)
      }

      const accessToken = credentialId
        ? await getCredentialAccessToken(credentialId, requestId)
        : await getOAuthToken(userId, 'airtable')
      if (!accessToken) {
        logger.warn('Could not get an Airtable access token to create the webhook', {
          requestId,
          webhookId: webhookRecord.id,
          userId,
        })
        throw new Error(
          'Airtable account connection required. Please connect your Airtable account in the trigger configuration and try again.'
        )
      }

      const registration = await registerAirtableWebhook({
        baseId,
        tableId,
        includeCellValues: wantsAllCellValues(config),
        notificationUrl: getNotificationUrl(webhookRecord),
        accessToken,
        webhookId: String(webhookRecord.id),
        requestId,
      })
      logger.info('Created Airtable webhook', {
        requestId,
        webhookId: webhookRecord.id,
        airtableWebhookId: registration.externalId,
      })
      return {
        providerConfigUpdates: {
          externalId: registration.externalId,
          [MAC_SECRET_KEY]: registration.macSecret,
          subscriptionExpiration: registration.expirationTime,
        },
      }
    } catch (error: unknown) {
      if (error instanceof WebhookDeploymentConfigurationError) throw error
      logger.error('Airtable webhook creation failed', {
        requestId,
        webhookId: webhookRecord.id,
        message: getErrorMessage(error),
      })
      throw error
    }
  },

  async deleteSubscription({
    webhook: webhookRecord,
    requestId,
    strict,
  }: DeleteSubscriptionContext): Promise<void> {
    try {
      const config = getProviderConfig(webhookRecord)
      const { baseId, externalId } = config as {
        baseId?: string
        externalId?: string
      }

      if (!baseId) {
        logger.warn('Missing baseId for Airtable webhook deletion', {
          requestId,
          webhookId: webhookRecord.id,
        })
        if (strict) throw new Error('Missing Airtable baseId for webhook deletion')
        return
      }

      const baseIdValidation = validateAirtableId(baseId, 'app', 'baseId')
      if (!baseIdValidation.isValid) {
        logger.warn('Invalid Airtable base ID format, skipping deletion', {
          requestId,
          webhookId: webhookRecord.id,
          baseId: baseId.substring(0, 20),
        })
        if (strict) throw new Error('Invalid Airtable baseId for webhook deletion')
        return
      }

      const credentialId = config.credentialId as string | undefined
      if (!credentialId) {
        logger.warn('Airtable webhook deletion is missing its credential', {
          requestId,
          webhookId: webhookRecord.id,
        })
        if (strict) throw new Error('Missing Airtable credentialId for webhook deletion')
        return
      }

      const accessToken = await getCredentialAccessToken(credentialId, requestId)
      if (!accessToken) {
        const message =
          'Could not retrieve Airtable access token. Cannot delete webhook in Airtable.'
        logger.warn(message, { requestId, webhookId: webhookRecord.id })
        if (strict) throw new Error(message)
        return
      }

      let resolvedExternalId: string | undefined = externalId
      let externalIdLookupFailed = false

      if (!resolvedExternalId && strict) {
        logger.warn(
          'Missing Airtable externalId during strict cleanup; skipping unsafe URL-based remote deletion',
          { requestId, webhookId: webhookRecord.id, baseId }
        )
        throw new Error('Missing Airtable externalId for strict cleanup')
      }

      if (!resolvedExternalId) {
        try {
          const expectedNotificationUrl = getNotificationUrl(webhookRecord)

          const listUrl = `${AIRTABLE_API_BASE}/bases/${baseId}/webhooks`
          const listResp = await outboundFetch(listUrl, {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          })
          const listBody = await listResp.json().catch(() => null)

          if (listResp.ok && listBody && Array.isArray(listBody.webhooks)) {
            const match = listBody.webhooks.find((w: Record<string, unknown>) => {
              const url: string | undefined = w?.notificationUrl as string | undefined
              if (!url) return false
              return (
                url === expectedNotificationUrl ||
                url.endsWith(`/api/webhooks/trigger/${webhookRecord.path}`)
              )
            })
            if (match?.id) {
              resolvedExternalId = match.id as string
              logger.info('Resolved Airtable externalId by listing webhooks', {
                requestId,
                baseId,
                externalId: resolvedExternalId,
              })
            } else {
              logger.warn('Could not resolve Airtable externalId from list', {
                requestId,
                baseId,
                expectedNotificationUrl,
              })
            }
          } else {
            externalIdLookupFailed = true
            logger.warn('Failed to list Airtable webhooks to resolve externalId', {
              requestId,
              baseId,
              status: listResp.status,
              body: listBody,
            })
          }
        } catch (e: unknown) {
          externalIdLookupFailed = true
          logger.warn('Error attempting to resolve Airtable externalId', {
            requestId,
            error: (e as Error)?.message,
          })
        }
      }

      if (!resolvedExternalId) {
        logger.info('Airtable externalId not found; skipping remote deletion', {
          requestId,
          baseId,
          confirmedAbsent: !externalIdLookupFailed,
        })
        if (strict && externalIdLookupFailed) {
          throw new Error('Could not resolve Airtable externalId for strict cleanup')
        }
        return
      }

      const webhookIdValidation = validateAirtableId(resolvedExternalId, 'ach', 'webhookId')
      if (!webhookIdValidation.isValid) {
        logger.warn('Invalid Airtable webhook ID format, skipping deletion', {
          requestId,
          webhookId: webhookRecord.id,
          externalId: resolvedExternalId.substring(0, 20),
        })
        if (strict) throw new Error('Invalid Airtable webhook ID for deletion')
        return
      }

      const airtableResponse = await deleteAirtableWebhookById(
        baseId,
        resolvedExternalId,
        accessToken
      )

      if (!airtableResponse.ok && airtableResponse.status !== 404) {
        let responseBody: unknown = null
        try {
          responseBody = await airtableResponse.json()
        } catch {}

        logger.warn('Failed to delete Airtable webhook', {
          requestId,
          baseId,
          externalId: resolvedExternalId,
          status: airtableResponse.status,
          response: responseBody,
        })
        if (strict) throw new Error(`Failed to delete Airtable webhook: ${airtableResponse.status}`)
      } else {
        logger.info('Successfully deleted Airtable webhook in Airtable', {
          requestId,
          baseId,
          externalId: resolvedExternalId,
          alreadyDeleted: airtableResponse.status === 404,
        })
      }
    } catch (error: unknown) {
      const err = error as Error
      logger.error('Error deleting Airtable webhook', {
        requestId,
        webhookId: webhookRecord.id,
        error: err.message,
        stack: err.stack,
      })
      if (strict) throw error
    }
  },

  /** Airtable retries a ping with the same body, so its webhook and timestamp identify it. */
  extractIdempotencyId(body: unknown) {
    const ping = toRecord(body)
    const airtableWebhookId = toStringOrNull(toRecord(ping.webhook).id)
    const timestamp = toStringOrNull(ping.timestamp)
    return airtableWebhookId && timestamp ? `airtable:${airtableWebhookId}:${timestamp}` : null
  },

  async formatInput({ webhook: webhookRecord, workflow, requestId }: FormatInputContext) {
    const airtableInput = await fetchAndProcessAirtablePayloads(
      { id: String(webhookRecord.id), providerConfig: webhookRecord.providerConfig },
      String(workflow.id),
      requestId
    )

    if (airtableInput) {
      return { input: airtableInput }
    }

    logger.info('No Airtable changes to process', { requestId })
    return { input: null, skip: { message: 'No Airtable changes to process' } }
  },
}
