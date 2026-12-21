import { gzipSync } from 'node:zlib'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { isRecordLike } from '@sim/utils/object'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import { z } from 'zod'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { redactExactSensitiveValues } from '@/lib/core/security/redaction'
import { parseNdjsonObjects, rowEventTime } from '@/ee/data-drains/lib/destinations/utils'
import { fitRecord, jsonBytes } from '@/ee/data-drains/lib/reduced-record'
import type { DeliveryMetadata, DrainDestination } from '@/ee/data-drains/lib/types'

const logger = createLogger('DataDrainDatadogDestination')

const DATADOG_SITES = ['us1', 'us3', 'us5', 'eu1', 'ap1', 'ap2', 'gov'] as const

type DatadogSite = (typeof DATADOG_SITES)[number]

const SITE_HOSTS: Record<DatadogSite, string> = {
  us1: 'datadoghq.com',
  us3: 'us3.datadoghq.com',
  us5: 'us5.datadoghq.com',
  eu1: 'datadoghq.eu',
  ap1: 'ap1.datadoghq.com',
  ap2: 'ap2.datadoghq.com',
  gov: 'ddog-gov.com',
}

const MAX_ATTEMPTS = 4
const PER_ATTEMPT_TIMEOUT_MS = 30_000
const MAX_UNCOMPRESSED_BYTES = 5_000_000
const MAX_WIRE_BYTES = 6 * 1024 * 1024
const MAX_ENTRY_BYTES = 1_000_000
const MAX_ENTRIES_PER_REQUEST = 1000
const GZIP_THRESHOLD_BYTES = 1024
/**
 * Datadog rejects a log dated more than 18 hours ago, so an older event, as in a backfill, is sent
 * without a date and gets its intake time. The hour of margin covers a chunk's retries.
 */
const MAX_EVENT_AGE_MS = 17 * 60 * 60_000

/**
 * Datadog tag format: comma-separated `key:value` pairs. Each key must start
 * with a letter and contain only [A-Za-z0-9_:./-]. Validating here so the
 * `ddtags` header we emit can't be mangled by user-supplied free-form input.
 */
const DATADOG_TAG_PAIR_RE = /^[A-Za-z][A-Za-z0-9_./-]*:[^,\s][^,]*$/

const datadogConfigSchema = z.object({
  site: z.enum(DATADOG_SITES),
  service: z.string().min(1).max(100).optional(),
  tags: z
    .string()
    .min(1)
    .max(1024)
    .refine(
      (v) =>
        v
          .split(',')
          .map((t) => t.trim())
          .filter((t) => t.length > 0)
          .every((t) => DATADOG_TAG_PAIR_RE.test(t)),
      { message: 'tags must be comma-separated key:value pairs' }
    )
    .optional(),
})

const datadogCredentialsSchema = z.object({
  apiKey: z.string().min(1, 'apiKey is required'),
})

export type DatadogDestinationConfig = z.infer<typeof datadogConfigSchema>
export type DatadogDestinationCredentials = z.infer<typeof datadogCredentialsSchema>

interface DatadogLogEntry {
  ddsource: string
  service: string
  ddtags: string
  message: string
  [attribute: string]: unknown
}

function buildEndpoint(site: DatadogSite): string {
  return `https://http-intake.logs.${SITE_HOSTS[site]}/api/v2/logs`
}

/** Builds the log entry for one row, with everything but the row fixed for the chunk. */
function entryBuilder(config: DatadogDestinationConfig, metadata: DeliveryMetadata) {
  const ddtags = [
    `sim_drain_id:${metadata.drainId}`,
    `sim_run_id:${metadata.runId}`,
    `sim_source:${metadata.source}`,
    ...(config.tags ? [config.tags] : []),
  ].join(',')
  const service = config.service ?? 'sim'
  const oldestEventTime = Date.now() - MAX_EVENT_AGE_MS
  return (row: unknown): DatadogLogEntry => {
    const attrs = isRecordLike(row) ? row : {}
    const eventTime = rowEventTime(attrs, metadata.source)
    let message: string
    if (typeof row === 'string') {
      message = row
    } else if (typeof attrs.message === 'string') {
      message = attrs.message
    } else {
      message = JSON.stringify(row)
    }
    /**
     * Spread user attributes first, then force the reserved fields the drain
     * owns: `ddsource`, `service`, `ddtags`, and `message`. Per
     * https://docs.datadoghq.com/logs/log_configuration/pipelines/#service-and-source,
     * Datadog uses `service` + `ddsource` to pick the processing pipeline, so
     * letting a row field clobber them would silently re-route a drain.
     */
    return {
      ...attrs,
      ...(eventTime && eventTime.getTime() >= oldestEventTime
        ? { timestamp: eventTime.toISOString() }
        : {}),
      ddsource: 'sim',
      service,
      ddtags,
      message,
    }
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

interface PreparedBody {
  body: Uint8Array | string
  headers: Record<string, string>
  wireBytes: number
  rawBytes: number
}

interface PostInput {
  url: string
  prepared: PreparedBody
  signal: AbortSignal
}

function buildRequestBody(payload: string, apiKey: string): PreparedBody {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'DD-API-KEY': apiKey,
    Accept: 'application/json',
    'User-Agent': 'sim-data-drain/1.0',
  }
  const rawBytes = Buffer.byteLength(payload, 'utf8')
  if (rawBytes > GZIP_THRESHOLD_BYTES) {
    const compressed = gzipSync(payload)
    headers['Content-Encoding'] = 'gzip'
    const view = new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength)
    return { body: view, headers, wireBytes: view.byteLength, rawBytes }
  }
  return { body: payload, headers, wireBytes: rawBytes, rawBytes }
}

async function postWithRetries(input: PostInput): Promise<Response> {
  const { body, headers } = input.prepared
  const apiKey = headers['DD-API-KEY']
  let lastError: unknown
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (input.signal.aborted) throw input.signal.reason ?? new Error('Aborted')
    const perAttempt = AbortSignal.any([input.signal, AbortSignal.timeout(PER_ATTEMPT_TIMEOUT_MS)])
    let retryAfterMs: number | null = null
    let response: Response | undefined
    try {
      response = await outboundFetch(input.url, {
        method: 'POST',
        // double-cast-allowed: Uint8Array is a valid runtime BodyInit but the DOM lib types only enumerate Blob/FormData/string/etc.
        body: body as unknown as BodyInit,
        headers,
        signal: perAttempt,
      })
    } catch (error) {
      const message = redactExactSensitiveValues(toError(error).message, [apiKey])
      lastError = new Error(message)
      logger.debug('Datadog request failed', { attempt })
    }
    if (response) {
      if (response.ok) {
        /** Drain the success body so undici can return the socket to the keep-alive pool. Headers remain readable after consumption. */
        await response.text().catch(() => '')
        return response
      }
      if (!isRetryableStatus(response.status)) {
        const text = await response.text().catch(() => '')
        throw new Error(
          `Datadog responded with HTTP ${response.status}: ${redactExactSensitiveValues(text, [apiKey])}`
        )
      }
      lastError = new Error(`Datadog responded with HTTP ${response.status}`)
      retryAfterMs = parseRetryAfter(response.headers.get('retry-after'))
      /** Drain the retryable response body so undici can return the socket to the keep-alive pool. */
      await response.text().catch(() => '')
    }
    if (attempt < MAX_ATTEMPTS) {
      await interruptibleSleep(backoffWithJitter(attempt, retryAfterMs), input.signal)
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Datadog delivery failed after retries')
}

export const datadogDestination: DrainDestination<
  DatadogDestinationConfig,
  DatadogDestinationCredentials
> = {
  type: 'datadog',
  displayName: 'Datadog',
  configSchema: datadogConfigSchema,
  credentialsSchema: datadogCredentialsSchema,

  async test({ config, credentials, signal }) {
    const probe = [
      {
        ddsource: 'sim',
        service: config.service ?? 'sim',
        ddtags: `sim_probe:1${config.tags ? `,${config.tags}` : ''}`,
        message: 'sim-data-drain connection test',
      },
    ]
    await postWithRetries({
      url: buildEndpoint(config.site),
      prepared: buildRequestBody(JSON.stringify(probe), credentials.apiKey),
      signal,
    })
  },

  openSession({ config, credentials }) {
    const url = buildEndpoint(config.site)
    return {
      async deliver({ body, metadata, signal, acknowledge }) {
        const rows = parseNdjsonObjects(body)
        const buildEntry = entryBuilder(config, metadata)
        const serializedEntries = rows.map((row, index) => {
          const fitted = fitRecord(row, MAX_ENTRY_BYTES, (candidate) =>
            jsonBytes(buildEntry(candidate))
          )
          const json = JSON.stringify(buildEntry(fitted))
          const entryBytes = Buffer.byteLength(json, 'utf8')
          if (entryBytes > MAX_ENTRY_BYTES) {
            throw new Error(
              `Datadog entry at index ${index} is ${entryBytes} bytes, exceeds the ${MAX_ENTRY_BYTES}-byte per-entry limit`
            )
          }
          return { json, bytes: entryBytes }
        })
        let batch: string[] = []
        let batchBytes = 2
        let rawBytes = 0
        let wireBytes = 0
        const locatorPrefix = `datadog://${config.site}#${metadata.runId}-${metadata.sequence}`
        let locator = locatorPrefix
        let requests = 0
        const sendBatch = async () => {
          const prepared = buildRequestBody(`[${batch.join(',')}]`, credentials.apiKey)
          if (prepared.wireBytes > MAX_WIRE_BYTES) {
            throw new Error(
              `Datadog payload is ${prepared.wireBytes} bytes on the wire, exceeds the ${MAX_WIRE_BYTES}-byte defensive wire-size cap`
            )
          }
          const response = await postWithRetries({ url, prepared, signal })
          const requestId = response.headers.get('dd-request-id')
          locator = requestId ? `${locatorPrefix}@${requestId}` : `${locatorPrefix}-${requests}`
          await acknowledge?.({
            rowCount: batch.length,
            locator,
          })
          rawBytes += prepared.rawBytes
          wireBytes += prepared.wireBytes
          requests++
          batch = []
          batchBytes = 2
        }
        for (const entry of serializedEntries) {
          const addedBytes = entry.bytes + (batch.length > 0 ? 1 : 0)
          if (
            batch.length >= MAX_ENTRIES_PER_REQUEST ||
            batchBytes + addedBytes > MAX_UNCOMPRESSED_BYTES
          ) {
            await sendBatch()
          }
          batchBytes += entry.bytes + (batch.length > 0 ? 1 : 0)
          batch.push(entry.json)
        }
        if (batch.length > 0 || serializedEntries.length === 0) await sendBatch()
        logger.debug('Datadog chunk delivered', {
          site: config.site,
          rows: rows.length,
          requests,
          rawBytes,
          wireBytes,
        })
        return { locator }
      },
      async close() {},
    }
  },
}
