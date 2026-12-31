import { chunkArray } from '@sim/utils/helpers'
import {
  type InfiniteData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import type { ContractJsonResponse } from '@/lib/api/contracts'
import {
  linkMeetingCalendarEventContract,
  listMeetingCalendarEventsContract,
  type NearbyCalendarEvent,
  unlinkMeetingCalendarEventContract,
} from '@/lib/api/contracts/meeting-calendar'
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
  nameMeetingSpeakerContract,
  readMeetingTranscriptContract,
  restoreMeetingContract,
  updateMeetingContract,
} from '@/lib/api/contracts/meetings'
import { MEETING_TRANSCRIPT_PAGE_SIZE } from '@/lib/meetings/constants'

export type MeetingView = 'mine' | 'shared' | 'deleted'

const MEETINGS_STALE_TIME = 30 * 1000
/** Read again whenever they are shown, since people leave to connect a calendar and come back. */
const CALENDAR_EVENTS_STALE_TIME = 0
/** Forgotten once out of sight, so an old answer never stands in for one that fails. */
const CALENDAR_EVENTS_GC_TIME = 0

/** An open page finds out this often that it may no longer show what it shows. */
const ACCESS_CHECK_MS = 60 * 1000
/** How often to look for news of a meeting that is recording or being summarized. */
const PROGRESS_MS = 5 * 1000
/**
 * How often to read again the transcript already shown, for the speakers' names, which arrive after
 * the words. Each read is every page: ten, for a three-hour meeting.
 */
const TRANSCRIPT_REFRESH_MS = 60 * 1000
const LIST_PROGRESS_MS = 15 * 1000

const meetingKeys = {
  all: ['meetings'] as const,
  lists: (organizationId: string) => [...meetingKeys.all, organizationId, 'list'] as const,
  list: (organizationId: string, view: MeetingView, search: string) =>
    [...meetingKeys.lists(organizationId), view, search] as const,
  detail: (organizationId: string, meetingId: string) =>
    [...meetingKeys.all, organizationId, 'detail', meetingId] as const,
  meeting: (organizationId: string, meetingId: string) =>
    [...meetingKeys.detail(organizationId, meetingId), 'meeting'] as const,
  /** Each revision is its own query, so lines replaced by a second transcription are read afresh. */
  transcript: (organizationId: string, meetingId: string, revision: number) =>
    [...meetingKeys.detail(organizationId, meetingId), 'transcript', revision] as const,
  transcriptNews: (organizationId: string, meetingId: string, revision: number) =>
    [...meetingKeys.detail(organizationId, meetingId), 'transcript-news', revision] as const,
  shares: (organizationId: string, meetingId: string) =>
    [...meetingKeys.detail(organizationId, meetingId), 'shares'] as const,
  calendarEvents: (organizationId: string, meetingId: string) =>
    [...meetingKeys.detail(organizationId, meetingId), 'calendar-events'] as const,
}

/** Whether a meeting is about to change on its own: still recording, or being summarized. */
export function isInProgress(status: Meeting['status']): boolean {
  return status !== 'ready' && status !== 'failed'
}

/** Whether a meeting is still going on, paused or not. */
export function isRecording(status: Meeting['status']): boolean {
  return status === 'recording' || status === 'paused'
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

const retry = (failures: number, error: Error) => !isRefused(error) && failures < 1

/** One view of the viewer's meetings, newest first; with a `search`, those whose title or summary holds it. */
export function useMeetings(
  organizationId: string,
  view: MeetingView,
  search = '',
  { enabled = true }: { enabled?: boolean } = {}
) {
  return useInfiniteQuery({
    queryKey: meetingKeys.list(organizationId, view, search),
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      requestJson(listMeetingsContract, {
        params: { id: organizationId },
        query: { view, search: search || undefined, cursor: pageParam },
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
    // A new search keeps the view's rows in place until its own arrive.
    placeholderData: (previous, query) =>
      query?.queryKey[1] === organizationId && query.queryKey[3] === view ? previous : undefined,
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

type MeetingList = InfiniteData<ContractJsonResponse<typeof listMeetingsContract>>
type ListedMeeting = MeetingList['pages'][number]['meetings'][number]

/** Changes a meeting's row in every cached list, so the list shows it before it is read again. */
function updateListedMeeting(
  client: QueryClient,
  organizationId: string,
  meetingId: string,
  change: (item: ListedMeeting) => ListedMeeting
) {
  client.setQueriesData<MeetingList>(
    { queryKey: meetingKeys.lists(organizationId) },
    (list) =>
      list && {
        ...list,
        pages: list.pages.map((page) => ({
          ...page,
          meetings: page.meetings.map((item) => (item.id === meetingId ? change(item) : item)),
        })),
      }
  )
}

type TranscriptPage = ContractJsonResponse<typeof readMeetingTranscriptContract>
type Transcript = InfiniteData<TranscriptPage, number | undefined>

function lastSeq(transcript: Transcript | undefined): number | undefined {
  return transcript?.pages.at(-1)?.lines.at(-1)?.seq
}

/** The transcript with the lines that follow it, in pages as the server cuts them. */
function withNewLines(transcript: Transcript, news: TranscriptPage): Transcript {
  const after = lastSeq(transcript) ?? -1
  const chunks = chunkArray(
    [
      ...transcript.pages.flatMap((page) => page.lines),
      ...news.lines.filter((line) => line.seq > after),
    ],
    MEETING_TRANSCRIPT_PAGE_SIZE
  )
  const pages = chunks.map((lines, index) => ({
    lines,
    nextAfterSeq: index < chunks.length - 1 ? (lines.at(-1)?.seq ?? null) : news.nextAfterSeq,
  }))
  return {
    pages,
    pageParams: [undefined, ...pages.slice(0, -1).map((page) => page.nextAfterSeq ?? undefined)],
  }
}

/**
 * Whether a transcript may still change: in progress, or so lately ended that the last speakers
 * may not have their names yet.
 */
function isTranscriptLive({ status, endedAt }: Pick<Meeting, 'status' | 'endedAt'>): boolean {
  return (
    isInProgress(status) ||
    (endedAt !== null && Date.now() - Date.parse(endedAt) < 2 * TRANSCRIPT_REFRESH_MS)
  )
}

/**
 * The transcript, a page at a time. While it may still change, what is loaded is kept up to date:
 * only the lines that follow it are asked for, and now and then all of it.
 */
export function useMeetingTranscript(
  organizationId: string,
  meeting: Pick<
    Meeting,
    'id' | 'status' | 'endedAt' | 'transcriptUnavailable' | 'transcriptRevision'
  >,
  enabled = true
) {
  const client = useQueryClient()
  const queryKey = meetingKeys.transcript(organizationId, meeting.id, meeting.transcriptRevision)
  const readable = enabled && meeting.transcriptUnavailable === null
  const read = async (afterSeq: number | undefined, signal: AbortSignal) => {
    try {
      return await requestJson(readMeetingTranscriptContract, {
        params: { id: organizationId, meetingId: meeting.id },
        query: { afterSeq },
        signal,
      })
    } catch (error) {
      // What was read before may no longer be shown either.
      if (isRefused(error) && client.getQueryData(queryKey) !== undefined) {
        void client.resetQueries({ queryKey, exact: true })
        void recheckAccess(client, organizationId, meeting.id)
      }
      throw error
    }
  }

  const transcript = useInfiniteQuery({
    queryKey,
    enabled: readable,
    initialPageParam: undefined as number | undefined,
    queryFn: ({ signal, pageParam }) => read(pageParam, signal),
    getNextPageParam: (page) => page.nextAfterSeq ?? undefined,
    staleTime: MEETINGS_STALE_TIME,
    retryOnMount: true,
    retry,
  })

  /** Its data is when all of the transcript was last read again. */
  const newsKey = meetingKeys.transcriptNews(organizationId, meeting.id, meeting.transcriptRevision)
  useQuery({
    queryKey: newsKey,
    enabled:
      readable &&
      isTranscriptLive(meeting) &&
      transcript.data !== undefined &&
      !transcript.hasNextPage,
    queryFn: async ({ signal }) => {
      const refreshedAt = client.getQueryData<number>(newsKey) ?? Date.now()
      if (Date.now() - refreshedAt >= TRANSCRIPT_REFRESH_MS) {
        await client.refetchQueries({ queryKey, exact: true })
        return Date.now()
      }
      const news = await read(lastSeq(client.getQueryData<Transcript>(queryKey)), signal)
      if (news.lines.length > 0) {
        client.setQueryData<Transcript>(queryKey, (shown) => shown && withNewLines(shown, news))
      }
      return refreshedAt
    },
    staleTime: PROGRESS_MS,
    refetchInterval: () => (isTranscriptLive(meeting) ? PROGRESS_MS : false),
    retry,
  })

  return transcript
}

/** A refused action often means access has ended, so it checks the meeting again at once. */
function recheckAccess(client: QueryClient, organizationId: string, meetingId: string) {
  return client.invalidateQueries({ queryKey: meetingKeys.meeting(organizationId, meetingId) })
}

/**
 * A change that answers with the meeting as it now is. The lists show its title, status and gist,
 * so they are read again.
 */
function useMeetingMutation<Variables>(
  organizationId: string,
  meetingId: string,
  change: (variables: Variables) => Promise<{ meeting: Meeting }>
) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: change,
    onSuccess: ({ meeting }) => {
      client.setQueryData(meetingKeys.meeting(organizationId, meetingId), meeting)
      void client.invalidateQueries({ queryKey: meetingKeys.lists(organizationId) })
    },
    onError: () => recheckAccess(client, organizationId, meetingId),
  })
}

/** Renames a meeting by id, so one hook serves the meeting page and the list's rows. */
export function useRenameMeeting(organizationId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ meetingId, title }: { meetingId: string; title: string }) =>
      requestJson(updateMeetingContract, {
        params: { id: organizationId, meetingId },
        body: { title },
      }),
    onSuccess: ({ meeting }, { meetingId }) => {
      client.setQueryData(meetingKeys.meeting(organizationId, meetingId), meeting)
      updateListedMeeting(client, organizationId, meetingId, (item) => ({
        ...item,
        title: meeting.title,
      }))
      void client.invalidateQueries({ queryKey: meetingKeys.lists(organizationId) })
    },
    onError: (_error, { meetingId }) => recheckAccess(client, organizationId, meetingId),
  })
}

/** Names a voice on the other people's track, or with `name` null takes back the name given it. */
export function useNameMeetingSpeaker(organizationId: string, meetingId: string) {
  return useMeetingMutation(
    organizationId,
    meetingId,
    (speaker: { label: string; name: string | null }) =>
      requestJson(nameMeetingSpeakerContract, {
        params: { id: organizationId, meetingId },
        body: speaker,
      })
  )
}

/**
 * Keeps what the owner just wrote in the copies of it shown elsewhere. The live editor is what saves
 * it, moments later, so reading it again at once could bring back the text from before.
 */
export function useKeepMeetingEdit(organizationId: string, meetingId: string) {
  const client = useQueryClient()
  return (edit: Partial<Pick<Meeting, 'notes' | 'summary'>>) => {
    client.setQueryData<Meeting>(
      meetingKeys.meeting(organizationId, meetingId),
      (meeting) => meeting && { ...meeting, ...edit }
    )
    const { summary } = edit
    if (!summary) return
    updateListedMeeting(client, organizationId, meetingId, (item) => ({
      ...item,
      gist: summary.gist,
    }))
  }
}

/** Reads a meeting again, after something said it may have changed. */
export function useRefreshMeeting(organizationId: string, meetingId: string) {
  const client = useQueryClient()
  return () => void recheckAccess(client, organizationId, meetingId)
}

export function useDeleteMeeting(organizationId: string, meetingId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      requestJson(deleteMeetingContract, { params: { id: organizationId, meetingId } }),
    onSuccess: () => {
      client.removeQueries({ queryKey: meetingKeys.detail(organizationId, meetingId) })
      client.setQueriesData<MeetingList>(
        { queryKey: meetingKeys.lists(organizationId) },
        (list) =>
          list && {
            ...list,
            pages: list.pages.map((page) => ({
              ...page,
              meetings: page.meetings.filter((item) => item.id !== meetingId),
            })),
          }
      )
      void client.invalidateQueries({ queryKey: meetingKeys.lists(organizationId) })
    },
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

/** Writes the summary again; `replaceEdits` writes over the one its owner edited. */
export function useRetryMeetingSummary(organizationId: string, meetingId: string) {
  return useMeetingMutation(organizationId, meetingId, (replaceEdits: boolean) =>
    requestJson(retryMeetingSummaryContract, {
      params: { id: organizationId, meetingId },
      body: { replaceEdits },
    })
  )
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
    onError: () => {
      void recheckAccess(client, organizationId, meetingId)
      void client.invalidateQueries({ queryKey: meetingKeys.shares(organizationId, meetingId) })
    },
  })
}

/** The events on the owner's calendars around a meeting, and how each calendar answered. */
export function useMeetingCalendarEvents(organizationId: string, meetingId: string) {
  return useQuery({
    queryKey: meetingKeys.calendarEvents(organizationId, meetingId),
    queryFn: ({ signal }) =>
      requestJson(listMeetingCalendarEventsContract, {
        params: { id: organizationId, meetingId },
        signal,
      }),
    staleTime: CALENDAR_EVENTS_STALE_TIME,
    gcTime: CALENDAR_EVENTS_GC_TIME,
    refetchOnWindowFocus: true,
    retryOnMount: true,
    retry,
  })
}

export function useLinkCalendarEvent(organizationId: string, meetingId: string) {
  return useMeetingMutation(
    organizationId,
    meetingId,
    ({ provider, calendarId, eventId }: NearbyCalendarEvent) =>
      requestJson(linkMeetingCalendarEventContract, {
        params: { id: organizationId, meetingId },
        body: { provider, calendarId, eventId },
      })
  )
}

export function useUnlinkCalendarEvent(organizationId: string, meetingId: string) {
  return useMeetingMutation(organizationId, meetingId, () =>
    requestJson(unlinkMeetingCalendarEventContract, { params: { id: organizationId, meetingId } })
  )
}
