import { useQuery } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import { openMeetingChatContract } from '@/lib/api/contracts/meeting-chat'

/** A person's chat about a meeting stays the same one. */
const MEETING_CHAT_STALE_TIME = Number.POSITIVE_INFINITY

const meetingChatKeys = {
  all: ['meeting-chat'] as const,
  chat: (organizationId: string, meetingId: string) =>
    [...meetingChatKeys.all, organizationId, meetingId] as const,
}

/** The reader's own chat about a meeting, made the first time it is opened. */
export function useMeetingChat(organizationId: string, meetingId: string) {
  return useQuery({
    queryKey: meetingChatKeys.chat(organizationId, meetingId),
    queryFn: async ({ signal }) => {
      const { chatId } = await requestJson(openMeetingChatContract, {
        params: { id: organizationId, meetingId },
        signal,
      })
      return chatId
    },
    staleTime: MEETING_CHAT_STALE_TIME,
    retryOnMount: true,
  })
}
