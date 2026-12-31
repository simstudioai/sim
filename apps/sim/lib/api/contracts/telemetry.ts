import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { REPORTABLE_ROUTE_FAMILIES } from '@/lib/telemetry/route-family'

/** Categories and actions Sim's browser code sends; together they make the span name. */
const TELEMETRY_CATEGORIES = ['performance', 'error'] as const
const TELEMETRY_ACTIONS = [
  'web_vital',
  'navigation',
  'unhandled_error',
  'unhandled_rejection',
] as const

/** The most events one batch fans out to, as many as the browser sends. */
const MAX_BATCH_EVENTS = 50

/** Labels Sim's browser code sends (FID from clients older than INP); they become part of span names. */
const TELEMETRY_LABELS = [
  'load',
  'push',
  'replace',
  'traverse',
  'LCP',
  'INP',
  'CLS',
  'FID',
] as const

/** Longest duration a span may claim, so a bad clock cannot stretch one across hours. */
const MAX_EVENT_DURATION_MS = 10 * 60 * 1000

/** The largest CLS or duration value accepted; real ones are far smaller. */
const MAX_EVENT_VALUE = MAX_EVENT_DURATION_MS

/**
 * One browser event. Every field is an enum or a bounded number except `message`, which the route
 * redacts before forwarding; unknown fields (such as the raw `url` older tabs send) are stripped.
 */
const telemetryEventSchema = z.object({
  category: z.enum(TELEMETRY_CATEGORIES),
  action: z.enum(TELEMETRY_ACTIONS),
  label: z.enum(TELEMETRY_LABELS).optional(),
  route: z.enum(REPORTABLE_ROUTE_FAMILIES).optional(),
  durationMs: z.number().finite().min(0).max(MAX_EVENT_DURATION_MS).optional(),
  value: z.number().finite().min(0).max(MAX_EVENT_VALUE).optional(),
  message: z.string().optional(),
})
export type TelemetryEvent = z.output<typeof telemetryEventSchema>

/** Events are checked one by one, so one rejected event is dropped instead of its whole batch. */
const telemetryBatchSchema = z.object({
  category: z.literal('batch'),
  action: z.literal('client_events'),
  events: z
    .array(z.unknown())
    .max(MAX_BATCH_EVENTS)
    .transform((events) =>
      events.flatMap((candidate) => {
        const event = telemetryEventSchema.safeParse(candidate)
        return event.success ? [event.data] : []
      })
    ),
})

export const telemetryContract = defineRouteContract({
  method: 'POST',
  path: '/api/telemetry',
  body: z.union([telemetryBatchSchema, telemetryEventSchema]),
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
      forwarded: z.boolean(),
    }),
  },
})
