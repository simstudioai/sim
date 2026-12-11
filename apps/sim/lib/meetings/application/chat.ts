import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { openMeetingChat as openChat } from '@/lib/meetings/chat'
import { requireMeetingsEnabled } from '@/lib/meetings/feature-flag'

/** The caller's own chat about one meeting, for anyone who may open the meeting. */
export const openMeetingChat = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.openChat,
  authorizeResource: ({ input }) => requireMeetingsEnabled(input.organizationId),
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<{ organizationId: string; meetingId: string }>) {
    return { chatId: await openChat(context, input.meetingId) }
  },
})
