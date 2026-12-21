import { recordMeetSpeakersContract } from '@/lib/api/contracts/meetings'
import { meetSpeakersRoutePolicy } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { recordMeetSpeakers } from '@/lib/meetings/application/use-cases'

export const POST = defineInternalJsonRoute({
  ...meetSpeakersRoutePolicy,
  contract: recordMeetSpeakersContract,
  operation: recordMeetSpeakers.operation,
  useCase: recordMeetSpeakers,
  mapInput: ({ body }) => body,
})
