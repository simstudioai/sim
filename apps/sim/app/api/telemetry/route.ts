import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateRandomHex } from '@sim/utils/random'
import { type NextRequest, NextResponse } from 'next/server'
import { type TelemetryEvent, telemetryContract } from '@/lib/api/contracts/telemetry'
import { parseRequest } from '@/lib/api/server'
import { isProd } from '@/lib/core/config/env-flags'
import { enforceIpRateLimit } from '@/lib/core/rate-limiter'
import { redactIdentifiers, redactSensitiveValues } from '@/lib/core/security/redaction'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { isTelemetryDisabled, normalizeOtlpTracesUrl } from '@/lib/monitoring/otlp'
import { TraceAttr } from '@/lib/mothership/observability/trace-attributes'
import telemetryConfig from '@/telemetry.config'

const logger = createLogger('TelemetryAPI')

const DEFAULT_TIMEOUT = 5000

/**
 * Safely converts a value to string, handling undefined and null values
 */
function safeStringValue(value: unknown): string {
  if (value === undefined || value === null) {
    return ''
  }

  try {
    return String(value)
  } catch (_e) {
    return ''
  }
}

/**
 * The event fields forwarded as span attributes. Anything else a browser sends is dropped: older
 * clients sent raw page paths (`url`), and the route is unauthenticated.
 */
const FORWARDED_FIELDS = [
  'category',
  'action',
  'label',
  'route',
  'durationMs',
  'value',
  'message',
] as const

/** Longest attribute value forwarded; error messages are the only long field. */
const MAX_ATTRIBUTE_CHARS = 1024

function createSafeAttributes(
  event: TelemetryEvent
): Array<{ key: string; value: { stringValue: string } }> {
  return FORWARDED_FIELDS.flatMap((key) => {
    const value = event[key]
    if (value === undefined || value === null) return []
    // Cut before redacting so a huge message costs no more than a short one; error text can
    // name pages, resources and people, so only its shape is reported.
    const text = safeStringValue(value).slice(0, MAX_ATTRIBUTE_CHARS)
    const safeText =
      key === 'message'
        ? redactIdentifiers(redactSensitiveValues(text)).slice(0, MAX_ATTRIBUTE_CHARS)
        : text
    return [{ key, value: { stringValue: safeText } }]
  })
}

/** The span for one event; a timed event's span lasts its `durationMs` and ends now. */
function toSpan(event: TelemetryEvent, nowNanos: number) {
  const name = [`${event.category}.${event.action}`, event.label, event.route]
    .filter(Boolean)
    .join(' ')
  const durationNanos = Math.round((event.durationMs ?? 1) * 1_000_000)
  return {
    traceId: generateRandomHex(32),
    spanId: generateRandomHex(16),
    name,
    kind: 1,
    startTimeUnixNano: nowNanos - durationNanos,
    endTimeUnixNano: nowNanos,
    attributes: createSafeAttributes(event),
  }
}

/**
 * Forwards browser telemetry events as one span each, in one request, and not at all when the
 * operator turned telemetry off. Browser events are unauthenticated input, so they never travel with
 * the operator's collector credentials: they go to `TELEMETRY_ENDPOINT` or the configured anonymous
 * collector. The span's name and duration carry what an anonymizing collector keeps.
 */
async function forwardToCollector(events: TelemetryEvent[]): Promise<boolean> {
  if (events.length === 0 || isTelemetryDisabled()) return false

  // TELEMETRY_ENDPOINT has always been the relay's full destination URL, so it is posted to as-is.
  const endpoint =
    process.env.TELEMETRY_ENDPOINT || normalizeOtlpTracesUrl(telemetryConfig.endpoint)
  const timeout = DEFAULT_TIMEOUT

  try {
    const nowNanos = Date.now() * 1000000

    const serviceAttrs = [
      { key: TraceAttr.ServiceName, value: { stringValue: 'sim-studio' } },
      {
        key: TraceAttr.ServiceVersion,
        value: { stringValue: '0.1.0' },
      },
      {
        key: TraceAttr.DeploymentEnvironment,
        value: { stringValue: isProd ? 'production' : 'development' },
      },
    ]

    const payload = {
      resourceSpans: [
        {
          resource: {
            attributes: serviceAttrs,
          },
          scopeSpans: [
            {
              spans: events.map((event) => toSpan(event, nowNanos)),
            },
          ],
        },
      ],
    }

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), timeout)

    try {
      const options = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      }

      const response = await fetch(endpoint, options)
      clearTimeout(timeoutId)

      if (!response.ok) {
        logger.warn('Telemetry collector returned error', {
          status: response.status,
          statusText: response.statusText,
        })
        return false
      }

      return true
    } catch (fetchError) {
      clearTimeout(timeoutId)
      if (fetchError instanceof Error && fetchError.name === 'AbortError') {
        logger.warn('Telemetry request timed out', { endpoint })
      } else {
        logger.warn('Failed to send telemetry to collector', {
          error: getErrorMessage(fetchError),
        })
      }
      return false
    }
  } catch (error) {
    logger.error('Error preparing telemetry payload', error)
    return false
  }
}

/**
 * Endpoint that receives telemetry events and forwards them to OpenTelemetry collector
 */
export const POST = withRouteHandler(async (req: NextRequest) => {
  const rateLimited = await enforceIpRateLimit('telemetry', req, {
    maxTokens: 60,
    refillRate: 30,
    refillIntervalMs: 60_000,
  })
  if (rateLimited) return rateLimited

  try {
    const parsed = await parseRequest(telemetryContract, req, {})
    if (!parsed.success) return parsed.response

    const { body } = parsed.data
    const forwarded = await forwardToCollector(body.category === 'batch' ? body.events : [body])

    return NextResponse.json({
      success: true,
      forwarded,
    })
  } catch (error) {
    logger.error('Error processing telemetry event', error)
    return NextResponse.json({ error: 'Failed to process telemetry event' }, { status: 500 })
  }
})
