import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { type MeetingInput, requireEnabled } from '@/lib/meetings/application/inputs'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { openMeetingChat as openChat } from '@/lib/meetings/chat'

/** The caller's own chat about one meeting, for anyone who may open the meeting. */
export const openMeetingChat = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.openChat,
  authorizeResource: requireEnabled,
  async execute({ input, context }: OrganizationUseCaseContext<MeetingInput>) {
    return { chatId: await openChat(context, input.meetingId) }
  },
})
