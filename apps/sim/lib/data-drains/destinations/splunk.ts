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
} from '@/lib/data-drains/destinations/splunk-config'
import { parseNdjsonObjects } from '@/lib/data-drains/destinations/utils'
import type { DrainDestination, SourceType } from '@/lib/data-drains/types'

const logger = createLogger('DataDrainSplunkDestination')

const MAX_ATTEMPTS = 4
const REQUEST_TIMEOUT_MS = 30_000
const MAX_RESPONSE_BYTES = 64 * 1024
/** Splunk Cloud Platform caps HEC request content at 1 MB; Splunk Enterprise defaults higher. */
const MAX_REQUEST_BYTES = 1_000_000
const MAX_ERROR_DETAIL_CHARS = 300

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

function createHecClient(config: SplunkConfig, credentials: SplunkCredentials) {
  const endpoint = splunkEventEndpoint(config.url)
  /**
   * One channel per session. HEC requires it when the token has indexer
   * acknowledgment enabled and ignores it otherwise.
   */
  const channel = generateId()
  const headers = {
    Authorization: `Splunk ${credentials.token}`,
    'Content-Type': 'application/json',
    'User-Agent': 'Sim-DataDrain/1.0',
    'X-Splunk-Request-Channel': channel,
  }
  let resolvedIP: string | undefined

  return {
    endpoint,
    async send(body: string, signal: AbortSignal): Promise<void> {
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
          response = await secureFetchWithPinnedIP(endpoint, resolvedIP, {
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
          const text = await response.text().catch(() => '')
          if (response.ok) return
          const detail = redactExactSensitiveValues(describeHecError(text), [credentials.token])
          lastError = new Error(`Splunk HEC responded with HTTP ${response.status}: ${detail}`)
          if (!isRetryableStatus(response.status)) throw lastError
          retryAfterMs = parseRetryAfter(response.headers.get('retry-after'))
        }
        if (attempt < MAX_ATTEMPTS) {
          await interruptibleSleep(backoffWithJitter(attempt, retryAfterMs), signal)
        }
      }
      throw lastError ?? new Error('Splunk HEC delivery failed after retries')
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
    await client.send(JSON.stringify(probe), signal)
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
