import {
  getMeetingSettingsContract,
  updateMeetingSettingsContract,
} from '@/lib/api/contracts/meeting-settings'
import { meetingReadRoutePolicy, meetingRoutePolicy } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { getMeetingSettings, saveMeetingSettings } from '@/lib/meetings/application/settings'

export const GET = defineInternalJsonRoute({
  ...meetingReadRoutePolicy,
  contract: getMeetingSettingsContract,
  operation: getMeetingSettings.operation,
  useCase: getMeetingSettings,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  present: (settings) => ({ settings }),
})

export const PATCH = defineInternalJsonRoute({
  ...meetingRoutePolicy,
  contract: updateMeetingSettingsContract,
  operation: saveMeetingSettings.operation,
  useCase: saveMeetingSettings,
  mapInput: ({ params, body }) => ({ organizationId: params.id, patch: body }),
  present: ({ settings }) => ({ settings }),
})
