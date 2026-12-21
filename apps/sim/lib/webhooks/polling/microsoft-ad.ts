import type { Logger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { getErrorMessage } from '@sim/utils/errors'
import { pollingIdempotency } from '@/lib/core/idempotency/service'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import {
  getProviderConfig,
  type PollingProviderHandler,
  type PollOutcome,
  type PollWebhookContext,
} from '@/lib/webhooks/polling/types'
import {
  isUncountedPollFailure,
  markWebhookFailed,
  markWebhookSuccess,
  PollFetchError,
  readPollRetryAfterMs,
  recordPollSourceFailure,
  resolveOAuthCredential,
  skipUncountedPollFailure,
  throwIfAdmissionRefused,
  updateWebhookProviderConfig,
} from '@/lib/webhooks/polling/utils'
import { processPolledWebhookEvent } from '@/lib/webhooks/processor'
import { assertGraphNextPageUrl, getGraphNextPageUrl } from '@/tools/sharepoint/utils'

const MAX_PAGES = 10
/** Stop reading pages once a poll has started this many runs; the rest wait for the next poll. */
const MAX_EVENTS_PER_POLL = 50
/** Graph expires a directory delta token after seven days, so an older one is not worth sending. */
const DELTA_TOKEN_MAX_AGE_MS = 6.5 * 24 * 60 * 60_000
/**
 * How far before the last time a poll caught up an object may have been created and still count as
 * `created`, to cover directory replication delay.
 */
const CREATED_WINDOW_MS = 24 * 60 * 60_000
/**
 * Bounds the stored config. A tenant that creates more objects than this within the window can see
 * one reported as created twice, which is better than a creation never being reported.
 */
const MAX_RECENTLY_CREATED = 5000

type WatchedResource = 'users' | 'groups'
type ChangeType = 'created' | 'updated' | 'deleted' | 'members_changed'

const SELECT_BY_RESOURCE: Record<WatchedResource, string> = {
  users:
    'id,displayName,givenName,surname,userPrincipalName,mail,jobTitle,department,companyName,officeLocation,employeeId,userType,accountEnabled,usageLocation,createdDateTime',
  groups:
    'id,displayName,description,mail,mailEnabled,securityEnabled,groupTypes,visibility,createdDateTime,members',
}

interface MicrosoftAdWebhookConfig {
  watchedResource?: string
  changeTypeFilter?: '' | ChangeType
  /** The `@odata.deltaLink` or `@odata.nextLink` the next poll reads. */
  deltaCursor?: string
  deltaCursorSavedAt?: string
  deltaResource?: WatchedResource
  watchingSince?: string
  /** When a poll last read every change there was. */
  caughtUpAt?: string
  /** Hashes of changes already delivered or filtered out from `deltaCursor`'s page, when it stopped midway. */
  handledFromCursor?: string[]
  /** Object ID → `createdDateTime` of objects already reported as created. */
  recentlyCreated?: Record<string, string>
}

interface DeltaEntry extends Record<string, unknown> {
  id: string
  createdDateTime?: string
  '@removed'?: { reason?: string }
  'members@delta'?: Array<{ id: string; '@removed'?: unknown }>
}

/** The cursor can no longer be read, so tracking has to restart from now. */
class DeltaCursorExpiredError extends Error {
  constructor() {
    super('Microsoft Graph delta token is no longer valid')
    this.name = 'DeltaCursorExpiredError'
  }
}

/** Polls Microsoft Graph delta queries for user and group changes in Microsoft Entra ID. */
export const microsoftAdPollingHandler: PollingProviderHandler = {
  provider: 'microsoft-ad',
  label: 'Microsoft Entra ID',

  async pollWebhook(ctx: PollWebhookContext): Promise<PollOutcome> {
    const { webhookData, requestId, logger } = ctx
    const webhookId = webhookData.id
    const pollStartedAt = Date.now()

    try {
      const accessToken = await resolveOAuthCredential(webhookData, 'microsoft-ad', requestId)
      const config = getProviderConfig<MicrosoftAdWebhookConfig>(webhookData.providerConfig)
      const resource: WatchedResource = config.watchedResource === 'groups' ? 'groups' : 'users'

      const cursorAge = pollStartedAt - Date.parse(config.deltaCursorSavedAt ?? '')
      const hasUsableCursor =
        config.deltaCursor &&
        config.deltaResource === resource &&
        cursorAge < DELTA_TOKEN_MAX_AGE_MS
      if (!hasUsableCursor) {
        if (config.deltaCursor) logger.warn('Delta cursor is too old or for another resource')
        await startFromNow(webhookId, accessToken, resource, pollStartedAt, logger)
        await markWebhookSuccess(webhookId, logger)
        return 'success'
      }

      const { processedCount, failedCount } = await processChanges(
        ctx,
        accessToken,
        resource,
        config,
        pollStartedAt
      )

      if (failedCount > 0) {
        await markWebhookFailed(webhookId, logger)
        logger.warn('Some directory changes failed to process', { processedCount, failedCount })
        return 'failure'
      }
      await markWebhookSuccess(webhookId, logger)
      if (processedCount > 0) logger.info('Processed directory changes', { processedCount })
      return 'success'
    } catch (error) {
      const skipped = skipUncountedPollFailure(error, logger, webhookId)
      if (skipped) return skipped
      if (error instanceof DeltaCursorExpiredError) {
        await updateWebhookProviderConfig(webhookId, { deltaCursor: undefined }, logger)
        await markWebhookSuccess(webhookId, logger)
        logger.warn('Delta token expired; tracking restarts from the next poll')
        return 'success'
      }
      await recordPollSourceFailure(
        webhookData,
        pollStartedAt,
        error,
        'Error polling Microsoft Entra ID',
        logger
      )
      return 'failure'
    }
  },
}

/** Saves a cursor for changes from now on, without reading what the directory already holds. */
async function startFromNow(
  webhookId: string,
  accessToken: string,
  resource: WatchedResource,
  now: number,
  logger: Logger
): Promise<void> {
  const url = microsoftGraphUrl(
    `/v1.0/${resource}/delta?$deltatoken=latest&$select=${SELECT_BY_RESOURCE[resource]}`
  )
  const { nextCursor } = await fetchDeltaPage(url, accessToken)
  const startedAt = new Date(now).toISOString()
  await updateWebhookProviderConfig(
    webhookId,
    {
      deltaCursor: nextCursor,
      deltaCursorSavedAt: startedAt,
      deltaResource: resource,
      watchingSince: startedAt,
      caughtUpAt: startedAt,
      recentlyCreated: {},
      handledFromCursor: undefined,
    },
    logger
  )
  logger.info('Started tracking directory changes', { resource })
}

async function fetchDeltaPage(
  url: string,
  accessToken: string
): Promise<{ entries: DeltaEntry[]; nextCursor: string; hasMore: boolean }> {
  const response = await outboundFetch(assertGraphNextPageUrl(url), {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  if (!response.ok) {
    const body = await response.text().catch(() => '')
    if (
      response.status === 410 ||
      (response.status < 500 && /resyncRequired|syncStateNotFound/i.test(body)) ||
      (response.status === 400 && /resync|syncState|deltaLink older|expired/i.test(body))
    ) {
      throw new DeltaCursorExpiredError()
    }
    throw new PollFetchError(
      `Microsoft Graph delta request failed (${response.status}): ${body.slice(0, 500)}`,
      response.status,
      readPollRetryAfterMs(response.headers.get('retry-after'), '')
    )
  }

  const data: Record<string, unknown> = await response.json()
  const nextLink = getGraphNextPageUrl(data)
  const deltaLink = data['@odata.deltaLink']
  const nextCursor = nextLink ?? (typeof deltaLink === 'string' ? deltaLink : undefined)
  if (!nextCursor) throw new Error('Microsoft Graph returned neither a nextLink nor a deltaLink')

  return {
    entries: Array.isArray(data.value) ? data.value : [],
    nextCursor,
    hasMore: nextLink !== undefined,
  }
}

/**
 * Reads pages from the saved cursor, moving it only past a page whose every change was delivered.
 * A page that partly failed is read again by the next poll, which skips the changes already
 * delivered from it, and counts as a failed poll so a change that
 * never succeeds turns the trigger off and tells its owner instead of stalling unnoticed.
 */
async function processChanges(
  ctx: PollWebhookContext,
  accessToken: string,
  resource: WatchedResource,
  config: MicrosoftAdWebhookConfig,
  now: number
): Promise<{ processedCount: number; failedCount: number }> {
  const { webhookData, logger } = ctx
  const createdSince = Math.max(
    Date.parse(config.watchingSince ?? '') || now,
    (Date.parse(config.caughtUpAt ?? '') || now) - CREATED_WINDOW_MS
  )
  const recentlyCreated = new Map(
    Object.entries(config.recentlyCreated ?? {}).filter(
      ([, createdAt]) => Date.parse(createdAt) >= createdSince
    )
  )
  const handled = new Set(config.handledFromCursor)
  let cursor = config.deltaCursor ?? ''
  let processedCount = 0
  let failedCount = 0

  for (let page = 0; page < MAX_PAGES; page++) {
    const { entries, nextCursor, hasMore } = await fetchDeltaPage(cursor, accessToken)
    const saveHandled = () =>
      updateWebhookProviderConfig(
        webhookData.id,
        {
          handledFromCursor: [...handled],
          recentlyCreated: newestCreations(recentlyCreated),
        },
        logger
      )

    for (const entry of entries) {
      const eventType = classifyChange(entry, createdSince, recentlyCreated)
      const entryHash = sha256Hex(`${cursor}:${JSON.stringify(entry)}`)
      if (!handled.has(entryHash) && matchesFilter(config.changeTypeFilter, eventType, entry)) {
        try {
          await deliverChange(ctx, resource, entry, eventType, entryHash)
          processedCount++
        } catch (error) {
          if (isUncountedPollFailure(error)) {
            if (handled.size > 0) await saveHandled()
            throw error
          }
          logger.error('Failed to process directory change', {
            objectId: entry.id,
            error: getErrorMessage(error),
          })
          failedCount++
          continue
        }
      }
      handled.add(entryHash)
      if (eventType === 'created' && entry.createdDateTime) {
        recentlyCreated.set(entry.id, entry.createdDateTime)
      }
    }
    if (failedCount > 0) {
      await saveHandled()
      break
    }

    cursor = nextCursor
    handled.clear()
    await updateWebhookProviderConfig(
      webhookData.id,
      {
        deltaCursor: cursor,
        deltaCursorSavedAt: new Date(now).toISOString(),
        ...(hasMore ? {} : { caughtUpAt: new Date(now).toISOString() }),
        recentlyCreated: newestCreations(recentlyCreated),
        handledFromCursor: undefined,
      },
      logger
    )
    if (!hasMore || processedCount >= MAX_EVENTS_PER_POLL) break
  }

  return { processedCount, failedCount }
}

function newestCreations(recentlyCreated: ReadonlyMap<string, string>): Record<string, string> {
  return Object.fromEntries(
    [...recentlyCreated]
      .sort(([, a], [, b]) => Date.parse(b) - Date.parse(a))
      .slice(0, MAX_RECENTLY_CREATED)
  )
}

/**
 * Graph's delta response does not say whether an object is new, so one counts as created the first
 * time it appears after being created while the trigger was watching.
 */
function classifyChange(
  entry: DeltaEntry,
  createdSince: number,
  recentlyCreated: ReadonlyMap<string, string>
): ChangeType {
  if (entry['@removed']) return 'deleted'
  const createdAt = Date.parse(entry.createdDateTime ?? '')
  if (createdAt >= createdSince && !recentlyCreated.has(entry.id)) return 'created'
  return entry['members@delta']?.length ? 'members_changed' : 'updated'
}

/** A group's entry can carry several changes at once, so it can match more than its `eventType`. */
function matchesFilter(
  filter: MicrosoftAdWebhookConfig['changeTypeFilter'],
  eventType: ChangeType,
  entry: DeltaEntry
): boolean {
  if (!filter || filter === eventType) return true
  if (eventType === 'deleted') return false
  if (filter === 'members_changed') return Boolean(entry['members@delta']?.length)
  return filter === 'updated' && eventType === 'members_changed'
}

async function deliverChange(
  ctx: PollWebhookContext,
  resource: WatchedResource,
  entry: DeltaEntry,
  eventType: ChangeType,
  entryHash: string
): Promise<void> {
  const { webhookData, workflowData, requestId } = ctx
  const idempotencyKey = `${webhookData.id}:${entryHash}`

  await pollingIdempotency.executeWithIdempotency('microsoft-ad', idempotencyKey, async () => {
    const result = await processPolledWebhookEvent(
      webhookData,
      workflowData,
      buildPayload(resource, entry, eventType),
      requestId
    )
    if (!result.success) {
      throwIfAdmissionRefused(result)
      throw new Error(`Webhook processing failed (${result.statusCode}): ${result.error}`)
    }
    return { processed: true }
  })
}

function buildPayload(resource: WatchedResource, entry: DeltaEntry, eventType: ChangeType) {
  const { '@removed': removed, 'members@delta': members = [], ...object } = entry
  const membership = {
    membersAdded: members.filter((member) => !member['@removed']).map((member) => member.id),
    membersRemoved: members.filter((member) => member['@removed']).map((member) => member.id),
  }
  return {
    eventType,
    resource,
    objectId: entry.id,
    permanentlyDeleted: removed?.reason === 'deleted',
    user: resource === 'users' ? object : null,
    group: resource === 'groups' ? { ...object, ...membership } : null,
    timestamp: new Date().toISOString(),
  }
}
