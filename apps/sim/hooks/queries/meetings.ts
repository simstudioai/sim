import {
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  listMeetingSharesContract,
  resendMeetingShareEmailContract,
  shareMeetingContract,
  unshareMeetingContract,
} from '@/lib/api/contracts/meeting-shares'
import { retryMeetingSummaryContract } from '@/lib/api/contracts/meeting-summary'
import {
  deleteMeetingContract,
  getMeetingContract,
  listMeetingsContract,
  type Meeting,
  readMeetingTranscriptContract,
  restoreMeetingContract,
  updateMeetingContract,
} from '@/lib/api/contracts/meetings'

export type MeetingView = 'mine' | 'shared' | 'deleted'

const MEETINGS_STALE_TIME = 30 * 1000

/** An open page finds out this often that it may no longer show what it shows. */
const ACCESS_CHECK_MS = 60 * 1000
/** How often to look for news of a meeting that is recording or being summarized. */
const PROGRESS_MS = 5 * 1000
const LIST_PROGRESS_MS = 15 * 1000

const meetingKeys = {
  all: ['meetings'] as const,
  lists: (organizationId: string) => [...meetingKeys.all, organizationId, 'list'] as const,
  list: (organizationId: string, view: MeetingView) =>
    [...meetingKeys.lists(organizationId), view] as const,
  detail: (organizationId: string, meetingId: string) =>
    [...meetingKeys.all, organizationId, 'detail', meetingId] as const,
  meeting: (organizationId: string, meetingId: string) =>
    [...meetingKeys.detail(organizationId, meetingId), 'meeting'] as const,
  transcript: (organizationId: string, meetingId: string) =>
    [...meetingKeys.detail(organizationId, meetingId), 'transcript'] as const,
  shares: (organizationId: string, meetingId: string) =>
    [...meetingKeys.detail(organizationId, meetingId), 'shares'] as const,
}

/** Whether a meeting is about to change on its own: still recording, or being summarized. */
export function isInProgress(status: Meeting['status']): boolean {
  return status !== 'ready' && status !== 'failed'
}

/** Whether what has loaded of a transcript has any words in it. */
export function hasSpeech(transcript: ReturnType<typeof useMeetingTranscript>): boolean {
  return Boolean(
    transcript.data?.pages.some((page) => page.lines.some(({ kind }) => kind === 'speech'))
  )
}

/** Whether the server refused the reader, rather than failing to answer. */
export function isRefused(error: unknown): boolean {
  return isApiClientError(error) && (error.status === 403 || error.status === 404)
}

const retry = (failures: number, error: unknown) => !isRefused(error) && failures < 1

export function useMeetings(organizationId: string, view: MeetingView) {
  return useInfiniteQuery({
    queryKey: meetingKeys.list(organizationId, view),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      requestJson(listMeetingsContract, {
        params: { id: organizationId },
        query: { view, cursor: pageParam },
        signal,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    staleTime: MEETINGS_STALE_TIME,
    refetchInterval: ({ state }) =>
      view !== 'deleted' &&
      state.data?.pages.some((page) => page.meetings.some(({ status }) => isInProgress(status)))
        ? LIST_PROGRESS_MS
        : ACCESS_CHECK_MS,
    refetchOnWindowFocus: true,
    retryOnMount: true,
    retry,
  })
}

export function useMeeting(organizationId: string, meetingId: string) {
  return useQuery({
    queryKey: meetingKeys.meeting(organizationId, meetingId),
    queryFn: async ({ signal }) => {
      const { meeting } = await requestJson(getMeetingContract, {
        params: { id: organizationId, meetingId },
        signal,
      })
      return meeting
    },
    staleTime: MEETINGS_STALE_TIME,
    refetchInterval: ({ state }) =>
      state.data && isInProgress(state.data.status) ? PROGRESS_MS : ACCESS_CHECK_MS,
    refetchOnWindowFocus: true,
    retryOnMount: true,
    retry,
  })
}

/**
 * The transcript, a page at a time. While the meeting is in progress it keeps looking for new
 * lines, which go on arriving for a moment after recording stops.
 */
export function useMeetingTranscript(
  organizationId: string,
  meeting: Pick<Meeting, 'id' | 'status' | 'transcriptUnavailable'>,
  enabled = true
) {
  return useInfiniteQuery({
    queryKey: meetingKeys.transcript(organizationId, meeting.id),
    enabled: enabled && meeting.transcriptUnavailable === null,
    initialPageParam: undefined as number | undefined,
    queryFn: ({ signal, pageParam }) =>
      requestJson(readMeetingTranscriptContract, {
        params: { id: organizationId, meetingId: meeting.id },
        query: { afterSeq: pageParam },
        signal,
      }),
    getNextPageParam: (page) => page.nextAfterSeq ?? undefined,
    staleTime: MEETINGS_STALE_TIME,
    refetchInterval: isInProgress(meeting.status) ? PROGRESS_MS : false,
    retryOnMount: true,
    retry,
  })
}

/** A refused action often means access has ended, so it checks the meeting again at once. */
function recheckAccess(client: QueryClient, organizationId: string, meetingId: string) {
  return client.invalidateQueries({ queryKey: meetingKeys.meeting(organizationId, meetingId) })
}

export function useRenameMeeting(organizationId: string, meetingId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (title: string) =>
      requestJson(updateMeetingContract, {
        params: { id: organizationId, meetingId },
        body: { title },
      }),
    onSuccess: ({ meeting }) => {
      client.setQueryData(meetingKeys.meeting(organizationId, meetingId), meeting)
      void client.invalidateQueries({ queryKey: meetingKeys.lists(organizationId) })
    },
    onError: () => recheckAccess(client, organizationId, meetingId),
  })
}

export function useDeleteMeeting(organizationId: string, meetingId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      requestJson(deleteMeetingContract, { params: { id: organizationId, meetingId } }),
    onSuccess: () => client.invalidateQueries({ queryKey: meetingKeys.lists(organizationId) }),
    onError: () => recheckAccess(client, organizationId, meetingId),
  })
}

export function useRestoreMeeting(organizationId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (meetingId: string) =>
      requestJson(restoreMeetingContract, { params: { id: organizationId, meetingId } }),
    onSettled: () => client.invalidateQueries({ queryKey: meetingKeys.lists(organizationId) }),
  })
}

export function useRetryMeetingSummary(organizationId: string, meetingId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      requestJson(retryMeetingSummaryContract, { params: { id: organizationId, meetingId } }),
    onSuccess: ({ meeting }) => {
      client.setQueryData(meetingKeys.meeting(organizationId, meetingId), meeting)
      void client.invalidateQueries({ queryKey: meetingKeys.lists(organizationId) })
    },
    onError: () => recheckAccess(client, organizationId, meetingId),
  })
}

export function useMeetingShares(organizationId: string, meetingId: string, enabled: boolean) {
  return useQuery({
    queryKey: meetingKeys.shares(organizationId, meetingId),
    queryFn: async ({ signal }) => {
      const { people } = await requestJson(listMeetingSharesContract, {
        params: { id: organizationId, meetingId },
        signal,
      })
      return people
    },
    enabled,
    staleTime: MEETINGS_STALE_TIME,
    retryOnMount: true,
    retry,
  })
}

export function useShareMeeting(organizationId: string, meetingId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (userIds: string[]) =>
      requestJson(shareMeetingContract, {
        params: { id: organizationId, meetingId },
        body: { userIds },
      }),
    onSuccess: ({ people }) =>
      client.setQueryData(meetingKeys.shares(organizationId, meetingId), people),
    onError: () => recheckAccess(client, organizationId, meetingId),
  })
}

export function useUnshareMeeting(organizationId: string, meetingId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (userId: string) =>
      requestJson(unshareMeetingContract, { params: { id: organizationId, meetingId, userId } }),
    onError: () => recheckAccess(client, organizationId, meetingId),
    onSettled: () =>
      client.invalidateQueries({ queryKey: meetingKeys.shares(organizationId, meetingId) }),
  })
}

export function useResendMeetingShareEmail(organizationId: string, meetingId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (userId: string) =>
      requestJson(resendMeetingShareEmailContract, {
        params: { id: organizationId, meetingId, userId },
      }),
    onError: () =>
      client.invalidateQueries({ queryKey: meetingKeys.detail(organizationId, meetingId) }),
  })
}
