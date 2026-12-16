import { isValidTimezone } from '@sim/utils/timezone'
import { z } from 'zod'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { LIVE_SEARCH_PROVIDER_IDS } from '@/lib/sim-search/live/provider-catalog'

/** The most calendar days one read covers: Home's 90-day chart with room for its edges. */
export const SEARCH_ACTIVITY_MAX_DAYS = 92

const calendarDateSchema = z.iso.date({
  error: 'Expected a calendar date in YYYY-MM-DD form, such as 2026-08-01',
})

/**
 * An inclusive range of the viewer's calendar days. The billing-period presets the usage
 * summary takes have no meaning for one person's own activity, so the range is always explicit.
 */
const searchActivityQuerySchema = z.object({
  startDate: calendarDateSchema,
  endDate: calendarDateSchema,
  timezone: z
    .string()
    .min(1, 'timezone cannot be empty')
    .refine(isValidTimezone, 'Expected an IANA timezone such as America/Los_Angeles')
    .default('UTC')
    .describe('IANA timezone for calendar boundaries; defaults to UTC.'),
})
export type SearchActivityQuery = z.input<typeof searchActivityQuerySchema>

export const getSearchActivityContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/search/activity',
  params: z.object({ id: organizationIdSchema }),
  query: searchActivityQuerySchema,
  response: {
    mode: 'json',
    schema: z.object({
      /** Every day of the range in order, zero included. */
      series: z
        .array(z.object({ date: calendarDateSchema, searches: z.number().int().nonnegative() }))
        .max(SEARCH_ACTIVITY_MAX_DAYS),
    }),
  },
})

/** Where in the organization a person opened a Search result: its results or one of its chats. */
const searchOpenSurfaceSchema = z.enum(['search', 'assistant', 'agent'])
export type SearchOpenSurface = z.output<typeof searchOpenSurfaceSchema>

const recordSearchOpenBodySchema = z.object({
  connectorType: z.enum(LIVE_SEARCH_PROVIDER_IDS),
  surface: searchOpenSurfaceSchema,
})
export type RecordSearchOpenBody = z.input<typeof recordSearchOpenBodySchema>

export const recordSearchOpenContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/search/opens',
  params: z.object({ id: organizationIdSchema }),
  body: recordSearchOpenBodySchema,
  response: { mode: 'json', schema: z.object({ success: z.literal(true) }) },
})
