import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts'
import { meetingParams, meetingResponse } from '@/lib/api/contracts/meetings'

const provider = z.enum(['google', 'microsoft'])
const identifier = z.string().min(1).max(1024)
const eventReferenceSchema = z.object({
  provider,
  calendarId: identifier,
  eventId: identifier,
})

const nearbyEventSchema = eventReferenceSchema.extend({
  /** The connected account whose calendar it is on. */
  account: z.string(),
  title: z.string().nullable(),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
})
export type NearbyCalendarEvent = z.output<typeof nearbyEventSchema>

export const listMeetingCalendarEventsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/meetings/[meetingId]/calendar-events',
  params: meetingParams,
  response: {
    mode: 'json',
    schema: z.object({
      /**
       * Every calendar the owner has connected, and whether it could be read: `reconnect` waits for
       * the owner, `unavailable` may pass. Empty when none is connected.
       */
      calendars: z.array(
        z.object({
          provider,
          account: z.string(),
          status: z.enum(['read', 'reconnect', 'unavailable']),
        })
      ),
      /** The events around the meeting, the likeliest first. */
      events: z.array(nearbyEventSchema),
    }),
  },
})

const calendarEventPath = '/api/organizations/[id]/meetings/[meetingId]/calendar-event'

export const linkMeetingCalendarEventContract = defineRouteContract({
  method: 'PUT',
  path: calendarEventPath,
  params: meetingParams,
  body: eventReferenceSchema,
  response: meetingResponse,
})

export const unlinkMeetingCalendarEventContract = defineRouteContract({
  method: 'DELETE',
  path: calendarEventPath,
  params: meetingParams,
  response: meetingResponse,
})
