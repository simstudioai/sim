import { openMeetingChatContract } from '@/lib/api/contracts/meeting-chat'
import { meetingRoutePolicy } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { openMeetingChat } from '@/lib/meetings/application/chat'

export const POST = defineInternalJsonRoute({
  ...meetingRoutePolicy,
  contract: openMeetingChatContract,
  operation: openMeetingChat.operation,
  useCase: openMeetingChat,
  mapInput: ({ params }) => ({ organizationId: params.id, meetingId: params.meetingId }),
})
