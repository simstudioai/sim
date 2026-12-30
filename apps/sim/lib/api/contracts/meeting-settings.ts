import { MEETING_CALL_NOTICES } from '@sim/db/constants'
import { z } from 'zod'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'

const params = z.object({ id: organizationIdSchema })

const transcriptSharing = z.boolean()
const transcriptRefinement = z.boolean()

/**
 * What the recorder does before it starts, so the others in the call know: nothing (`off`), ask the
 * person recording to tell them (`remind`), or post a notice in the call's chat (`post`), asking the
 * person to tell them only where it could not.
 */
export const callNoticeSchema = z.enum(MEETING_CALL_NOTICES)
export type CallNotice = z.output<typeof callNoticeSchema>

/**
 * An organization's meeting settings, as read. `callNotice` is absent from a Sim before it, still
 * serving during a deploy or rolled back to; `consentReminder` then says it.
 */
const meetingSettingsSchema = z.object({
  /** Whether people a meeting is shared with may read its transcript. */
  transcriptSharing,
  callNotice: callNoticeSchema.optional(),
  /** @deprecated Read `callNotice`; for pages opened before it, as `callNotice !== 'off'`. */
  consentReminder: z.boolean(),
  /** Whether a meeting is transcribed again from its audio once it ends, for a more accurate transcript. */
  transcriptRefinement,
})

const updateMeetingSettingsBodySchema = z
  .strictObject({
    transcriptSharing,
    callNotice: callNoticeSchema,
    /**
     * @deprecated Send `callNotice`; from pages opened before it. Without `callNotice`, `false`
     * saves `off` and `true` saves `remind`.
     */
    consentReminder: z.boolean(),
    transcriptRefinement,
  })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, 'Provide at least one setting')
export type UpdateMeetingSettingsBody = z.output<typeof updateMeetingSettingsBodySchema>

const response = {
  mode: 'json' as const,
  schema: z.object({
    settings: meetingSettingsSchema,
    /**
     * Whether `post` may be chosen here; where it may not, a saved `post` reads as `remind`. Absent
     * from a Sim before it, where it may not.
     */
    canPostNotice: z.boolean().optional(),
  }),
}

export const getMeetingSettingsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/meeting-settings',
  params,
  response,
})

export const updateMeetingSettingsContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/organizations/[id]/meeting-settings',
  params,
  body: updateMeetingSettingsBodySchema,
  response,
})

/** For the recorder, before it starts: 403 when this person may not record. */
export const getMeetingRecordingPolicyContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/meetings/recording-policy',
  params,
  response: {
    mode: 'json',
    schema: z.object({
      policy: z.object({
        callNotice: callNoticeSchema,
        /** @deprecated Read `callNotice`; kept for desktop apps before it, as `callNotice !== 'off'`. */
        consentReminder: z.boolean(),
        /** Whether the recorder keeps the meeting's audio until it is transcribed again. */
        keepsAudio: z.boolean(),
      }),
    }),
  },
})
