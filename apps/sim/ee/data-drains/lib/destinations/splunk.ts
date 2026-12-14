import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import type { z } from 'zod'
import {
  secureFetchWithPinnedIP,
  validateUrlWithDNS,
} from '@/lib/core/security/input-validation.server'
import { redactExactSensitiveValues } from '@/lib/core/security/redaction'
import {
  splunkConfigSchema,
  splunkCredentialsSchema,
  splunkEventEndpoint,
} from '@/ee/data-drains/lib/destinations/splunk-config'
import { parseNdjsonObjects } from '@/ee/data-drains/lib/destinations/utils'
import type { DrainDestination, SourceType } from '@/ee/data-drains/lib/types'

const logger = createLogger('DataDrainSplunkDestination')

const MAX_ATTEMPTS = 4
const REQUEST_TIMEOUT_MS = 30_000
const MAX_RESPONSE_BYTES = 64 * 1024
/** Splunk Cloud Platform caps HEC request content at 1 MB; Splunk Enterprise defaults higher. */
const MAX_REQUEST_BYTES = 1_000_000
const MAX_ERROR_DETAIL_CHARS = 300
/** Longest wait between attempts; a longer `Retry-After` fails the run so the next one retries. */
const MAX_RETRY_DELAY_MS = 60_000
/** How long a batch may wait for indexer acknowledgment before the run fails and retries it. */
const ACK_TIMEOUT_MS = 120_000
const ACK_POLL_MAX_MS = 10_000

/** The serialized row field each source records its event time in. */
const EVENT_TIME_FIELD: Record<SourceType, string> = {
  workflow_logs: 'startedAt',
  job_logs: 'startedAt',
  audit_logs: 'createdAt',
  copilot_chats: 'createdAt',
  copilot_runs: 'startedAt',
}

type SplunkConfig = z.infer<typeof splunkConfigSchema>
type SplunkCredentials = z.infer<typeof splunkCredentialsSchema>

interface HecEvent {
  time: number
  source: string
  sourcetype: string
  index?: string
  event: Record<string, unknown>
  fields: Record<string, string>
}

/** HEC `time` is epoch seconds; falls back to the run start when a row lacks a parseable timestamp. */
function eventTime(row: Record<string, unknown>, source: SourceType, fallback: Date): number {
  const value = row[EVENT_TIME_FIELD[source]]
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return (Number.isNaN(ms) ? fallback.getTime() : ms) / 1000
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

/** HEC error bodies are `{"text": "...", "code": n}`; anything else is truncated verbatim. */
function describeHecError(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body)
    if (isRecordLike(parsed) && typeof parsed.text === 'string') {
      return typeof parsed.code === 'number' ? `${parsed.text} (code ${parsed.code})` : parsed.text
    }
  } catch {}
  return body.slice(0, MAX_ERROR_DETAIL_CHARS)
}

/**
 * The `ackId` HEC returns when the token has indexer acknowledgment enabled, or
 * null when it does not. A success body that is not an HEC JSON object throws,
 * so an unreadable reply can never be mistaken for one without acknowledgment.
 */
function parseAckId(body: string): number | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    parsed = undefined
  }
  if (!isRecordLike(parsed)) {
    throw new Error('Splunk HEC accepted the request but returned an unreadable response')
  }
  return typeof parsed.ackId === 'number' ? parsed.ackId : null
}

function isAcknowledged(body: string, ackId: number): boolean {
  try {
    const parsed: unknown = JSON.parse(body)
    return isRecordLike(parsed) && isRecordLike(parsed.acks) && parsed.acks[ackId] === true
  } catch {
    return false
  }
}

function createHecClient(config: SplunkConfig, credentials: SplunkCredentials) {
  const endpoint = splunkEventEndpoint(config.url)
  const ackEndpoint = endpoint.replace(/\/event$/, '/ack')
  /**
   * One channel per session. HEC requires it when the token has indexer
   * acknowledgment enabled, and ack IDs are scoped to it.
   */
  const channel = generateId()
  const headers = {
    Authorization: `Splunk ${credentials.token}`,
    'Content-Type': 'application/json',
    'User-Agent': 'Sim-DataDrain/1.0',
    'X-Splunk-Request-Channel': channel,
  }
  let resolvedIP: string | undefined

  /** POSTs to an HEC endpoint with retries and returns the success body. */
  async function post(url: string, body: string, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted()
    if (!resolvedIP) {
      const validation = await validateUrlWithDNS(endpoint, 'url', 'configuredEndpoint')
      if (!validation.isValid) throw new Error(validation.error)
      resolvedIP = validation.resolvedIP
    }
    let lastError: Error | undefined
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      signal.throwIfAborted()
      let retryAfterMs: number | null = null
      let response: Awaited<ReturnType<typeof secureFetchWithPinnedIP>> | undefined
      try {
        response = await secureFetchWithPinnedIP(url, resolvedIP, {
          profile: 'configuredEndpoint',
          method: 'POST',
          body,
          headers,
          signal,
          timeout: REQUEST_TIMEOUT_MS,
          maxResponseBytes: MAX_RESPONSE_BYTES,
          maxRedirects: 0,
        })
      } catch (error) {
        signal.throwIfAborted()
        lastError = new Error(
          `Splunk HEC request failed: ${redactExactSensitiveValues(toError(error).message, [credentials.token])}`
        )
        logger.debug('Splunk HEC request failed', { attempt })
      }
      if (response) {
        if (response.ok) return response.text()
        const text = await response.text().catch(() => '')
        const detail = redactExactSensitiveValues(describeHecError(text), [credentials.token])
        lastError = new Error(`Splunk HEC responded with HTTP ${response.status}: ${detail}`)
        if (!isRetryableStatus(response.status)) throw lastError
        retryAfterMs = parseRetryAfter(response.headers.get('retry-after'), Number.MAX_SAFE_INTEGER)
        if (retryAfterMs !== null && retryAfterMs > MAX_RETRY_DELAY_MS) {
          throw new Error(
            `Splunk HEC responded with HTTP ${response.status}; Retry-After exceeds the 60-second retry window. The next run retries this batch.`
          )
        }
      }
      if (attempt < MAX_ATTEMPTS) {
        await interruptibleSleep(
          backoffWithJitter(attempt, retryAfterMs, { maxMs: MAX_RETRY_DELAY_MS }),
          signal
        )
      }
    }
    throw lastError ?? new Error('Splunk HEC delivery failed after retries')
  }

  /** Polls `/services/collector/ack` until HEC confirms the batch was indexed. */
  async function waitForAck(ackId: number, signal: AbortSignal): Promise<void> {
    const deadline = Date.now() + ACK_TIMEOUT_MS
    for (let poll = 1; ; poll++) {
      await interruptibleSleep(Math.min(500 * 2 ** poll, ACK_POLL_MAX_MS), signal)
      const body = await post(ackEndpoint, JSON.stringify({ acks: [ackId] }), signal)
      if (isAcknowledged(body, ackId)) return
      if (Date.now() >= deadline) {
        throw new Error(
          `Splunk did not confirm indexing within ${ACK_TIMEOUT_MS / 1000} seconds; the next run retries this batch`
        )
      }
    }
  }

  /** Resolves once HEC accepts the events; returns the ack ID for ack-enabled tokens. */
  async function accept(body: string, signal: AbortSignal): Promise<number | null> {
    return parseAckId(await post(endpoint, body, signal))
  }

  return {
    endpoint,
    accept,
    /** Resolves once HEC accepts the batch and, for ack-enabled tokens, confirms it was indexed. */
    async send(body: string, signal: AbortSignal): Promise<void> {
      const ackId = await accept(body, signal)
      if (ackId !== null) await waitForAck(ackId, signal)
    },
  }
}

export const splunkDestination: DrainDestination<SplunkConfig, SplunkCredentials> = {
  type: 'splunk',
  displayName: 'Splunk',
  configSchema: splunkConfigSchema,
  credentialsSchema: splunkCredentialsSchema,

  async test({ config, credentials, signal }) {
    const client = createHecClient(config, credentials)
    const probe: HecEvent = {
      time: Date.now() / 1000,
      source: 'sim',
      sourcetype: config.sourcetype ?? 'sim:connection_test',
      ...(config.index ? { index: config.index } : {}),
      event: { sim: 'connection-test' },
      fields: { sim_probe: '1' },
    }
    await client.accept(JSON.stringify(probe), signal)
  },

  openSession({ config, credentials }) {
    const client = createHecClient(config, credentials)
    return {
      async deliver({ body, metadata, signal, acknowledge }) {
        const fields = {
          sim_drain_id: metadata.drainId,
          sim_run_id: metadata.runId,
          sim_source: metadata.source,
        }
        const sourcetype = config.sourcetype ?? `sim:${metadata.source}`
        const events = parseNdjsonObjects(body, { requireObject: true }).map((row, index) => {
          const event = row as Record<string, unknown>
          const hecEvent: HecEvent = {
            time: eventTime(event, metadata.source, metadata.runStartedAt),
            source: 'sim',
            sourcetype,
            ...(config.index ? { index: config.index } : {}),
            event,
            fields,
          }
          const json = JSON.stringify(hecEvent)
          const bytes = Buffer.byteLength(json, 'utf8')
          if (bytes > MAX_REQUEST_BYTES) {
            throw new Error(
              `Splunk event at index ${index} is ${bytes} bytes, exceeding the ${MAX_REQUEST_BYTES}-byte HEC request limit; use an object-storage drain for larger records`
            )
          }
          return { json, bytes }
        })

        let batch: string[] = []
        let batchBytes = 0
        let batchIndex = 0
        let locator = `${client.endpoint}#${metadata.runId}-${metadata.sequence}`
        const sendBatch = async () => {
          await client.send(batch.join('\n'), signal)
          locator = `${client.endpoint}#${metadata.runId}-${metadata.sequence}-${batchIndex}`
          await acknowledge?.({ locator, rowCount: batch.length })
          batch = []
          batchBytes = 0
          batchIndex++
        }
        for (const event of events) {
          const addedBytes = event.bytes + (batch.length > 0 ? 1 : 0)
          if (batch.length > 0 && batchBytes + addedBytes > MAX_REQUEST_BYTES) await sendBatch()
          batchBytes += event.bytes + (batch.length > 0 ? 1 : 0)
          batch.push(event.json)
        }
        if (batch.length > 0) await sendBatch()
        logger.debug('Splunk chunk delivered', { events: events.length, requests: batchIndex })
        return { locator }
      },
      async close() {},
    }
  },
}
