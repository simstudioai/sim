import { z } from 'zod'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'

const params = z.object({ id: organizationIdSchema })

const transcriptSharing = z.boolean()
const consentReminder = z.boolean()
const transcriptRefinement = z.boolean()

/** An organization's meeting settings, as stored and as read. A key never saved has its default. */
export const meetingSettingsSchema = z.object({
  /** Whether people a meeting is shared with may read its transcript. */
  transcriptSharing: transcriptSharing.default(true),
  /** Whether the recorder asks people to tell the others before it starts. */
  consentReminder: consentReminder.default(true),
  /** Whether a meeting is transcribed again from its audio once it ends, for a more accurate transcript. */
  transcriptRefinement: transcriptRefinement.default(true),
})

const updateMeetingSettingsBodySchema = z
  .strictObject({ transcriptSharing, consentReminder, transcriptRefinement })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, 'Provide at least one setting')
export type UpdateMeetingSettingsBody = z.output<typeof updateMeetingSettingsBodySchema>

const response = {
  mode: 'json' as const,
  schema: z.object({ settings: meetingSettingsSchema }),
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
        consentReminder,
        /** Whether the recorder keeps the meeting's audio until it is transcribed again. */
        keepsAudio: z.boolean(),
      }),
    }),
  },
})
