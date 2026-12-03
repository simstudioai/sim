import { createHash } from 'node:crypto'
import { interruptibleSleep } from '@sim/utils/helpers'
import { z } from 'zod'
import { env } from '@/lib/core/config/env'
import { getRedisClient } from '@/lib/core/config/redis'
import { currentOutboundOrganization } from '@/lib/core/network/context.server'
import { OutboundRoutingError, parseOutboundJson } from '@/lib/core/network/routing'
import { withinDeadline } from '@/lib/core/utils/deadline'

const policiesSchema = z
  .array(
    z.strictObject({
      organizationId: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[a-zA-Z0-9_-]+$/),
      origin: z
        .string()
        .max(2048)
        .url()
        .refine((value) => {
          try {
            const url = new URL(value)
            return (
              url.protocol === 'https:' && url.origin === value && !url.username && !url.password
            )
          } catch {
            return false
          }
        }),
      requestsPerMinute: z.number().int().min(1).max(60_000),
    })
  )
  .max(100)

const ADMIT = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
if now >= tonumber(ARGV[2]) then return -1 end
local last = tonumber(redis.call('GET', KEYS[1]))
local wait = last and math.max(0, last + tonumber(ARGV[1]) - now) or 0
if wait > 0 then return wait end
redis.call('SET', KEYS[1], now, 'PX', 120000)
return 0
`

/** A shared operating budget is exhausted; callers must not retry outside this admission gate. */
export class OutboundAdmissionError extends Error {
  readonly retryable = false
  constructor(
    readonly retryAfterMs: number,
    readonly status: 429 | 503 = 429
  ) {
    super(
      status === 429
        ? 'The connection is busy. Try again shortly.'
        : 'Connection request admission is temporarily unavailable.'
    )
    this.name = 'OutboundAdmissionError'
  }
}

/** Opt-in per-organization, per-origin pacing across sources, credentials and application processes. */
export async function waitForOutboundAdmission(url: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  if (env.OUTBOUND_REQUEST_LIMITS === undefined) return
  const parsed = policiesSchema.safeParse(parseOutboundJson(env.OUTBOUND_REQUEST_LIMITS))
  if (!parsed.success) throw new OutboundRoutingError('INVALID_CONFIGURATION')
  const unique = new Set<string>()
  for (const policy of parsed.data) {
    const key = JSON.stringify([policy.organizationId, policy.origin])
    if (unique.has(key)) throw new OutboundRoutingError('INVALID_CONFIGURATION')
    unique.add(key)
  }
  const origin = new URL(url).origin
  const organizationId = currentOutboundOrganization()
  if (organizationId === undefined && parsed.data.some((entry) => entry.origin === origin))
    throw new OutboundRoutingError('MISSING_SCOPE')
  const policy = parsed.data.find(
    (entry) => entry.organizationId === organizationId && entry.origin === origin
  )
  if (!policy) return
  const key = `outbound:admission:${createHash('sha256')
    .update(JSON.stringify([organizationId, origin]))
    .digest('hex')}`
  const interval = Math.ceil(60_000 / policy.requestsPerMinute)
  const deadlineAt = Date.now() + 60_000
  for (;;) {
    signal?.throwIfAborted()
    const wait = await withinDeadline(
      async (operationSignal) => {
        const result = await getRedisClient().eval(ADMIT, 1, key, interval, deadlineAt)
        operationSignal.throwIfAborted()
        if (typeof result !== 'number' || !Number.isSafeInteger(result) || result < -1)
          throw new Error('Outbound admission storage returned an invalid response')
        return result
      },
      Math.min(deadlineAt, Date.now() + 5000),
      signal
    ).catch(() => {
      signal?.throwIfAborted()
      throw new OutboundAdmissionError(1000, 503)
    })
    signal?.throwIfAborted()
    if (Date.now() >= deadlineAt || wait < 0 || wait >= deadlineAt - Date.now())
      throw new OutboundAdmissionError(Math.max(1000, wait))
    if (wait === 0) return
    await interruptibleSleep(wait, signal)
  }
}
