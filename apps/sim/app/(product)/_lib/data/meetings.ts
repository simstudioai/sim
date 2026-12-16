'use client'

import { useEffect, useEffectEvent, useMemo, useReducer, useRef, useState } from 'react'
import {
  type DesktopMeetingActionResult,
  type DesktopMeetingRecording,
  MEETING_REFUSALS,
  type SimMeetingWindowApi,
} from '@sim/desktop-bridge'
import { getErrorMessage } from '@sim/utils/errors'
import { formatOffset } from '@sim/utils/formatting'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { explainNoRecorder, getMeetingRecorder, getMeetingWindow } from '@/lib/desktop/meetings'
import { MEETING_SHARE_BATCH_MAX, MEETING_TITLE_MAX_LENGTH } from '@/lib/meetings/constants'
import { toast } from '@/lib/toast/sink'
import { useLiveChatRuntime } from '@/app/(product)/_lib/data/chat'
import { useLiveComposer } from '@/app/(product)/_lib/data/chat-composer'
import {
  hear,
  type LiveTranscript,
  type MeetingListItem,
  matchingRows,
  meetingPaths,
  microphoneName,
  NO_RECORDER,
  NOTHING_HEARD,
  recordingPhase,
  TRACKS,
  transcriptRows,
  transcriptText,
  withHeard,
} from '@/app/(product)/_lib/data/meetings-model'
import type { ChatRuntime } from '@/app/(product)/_lib/data/models/chat'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import { loadMoreOf, queryView } from '@/app/(product)/_lib/shared/query-view'
import { useMeetingChat } from '@/hooks/queries/meeting-chat'
import { useRecordingPolicy } from '@/hooks/queries/meeting-recording'
import {
  hasSpeech,
  isInProgress,
  isRecording,
  isRefused,
  type MeetingView,
  useDeleteMeeting,
  useMeeting,
  useMeetingShares,
  useMeetings,
  useMeetingTranscript,
  useRenameMeeting,
  useResendMeetingShareEmail,
  useRestoreMeeting,
  useRetryMeetingSummary,
  useShareMeeting,
  useUnshareMeeting,
} from '@/hooks/queries/meetings'
import { useOrganizationRoster } from '@/hooks/queries/organization'

const SECOND_MS = 1_000
const CATCH_ME_UP = 'Catch me up on the last 2 minutes.'

/** Whether the viewer may ask Sim about a meeting: chat on, and Sim Search scoped to them. */
export function useCanAskAboutMeetings(): boolean {
  const { mothershipAvailable, searchAccess } = useOrganization()
  return mothershipAvailable && searchAccess.memberScoped
}

/**
 * The meetings in one of the list's views, a page at a time. A refusal (meeting notes turned off
 * for the viewer) takes away what was listed and is never retried; any other failed refresh keeps
 * what was listed.
 */
export function useMeetingsList(organizationId: string, view: MeetingView) {
  const query = useMeetings(organizationId, view)
  const { status, retry } = queryView(query)
  const refused = isRefused(query.error)
  const pages = refused ? undefined : query.data?.pages
  const meetings = useMemo(() => pages?.flatMap((page) => page.meetings) ?? [], [pages])
  return {
    meetings,
    refused,
    status,
    retry,
    retrying: query.isRefetching,
    loadMore: loadMoreOf(query, 'More meetings could not be loaded.'),
  }
}

/** Whether a listed meeting can be deleted from the list: the viewer's own, once it stopped. */
export function canDeleteListed(view: MeetingView, meeting: Pick<MeetingListItem, 'status'>) {
  return view === 'mine' && !isRecording(meeting.status)
}

/** What a meetings list does to its rows: restore one from Recently deleted, or delete one. */
export function useMeetingListActions(organizationId: string) {
  const restore = useRestoreMeeting(organizationId)
  const remove = useDeleteMeeting(organizationId)
  return {
    restoringId: restore.isPending ? restore.variables : undefined,
    restore: (meetingId: string) =>
      restore.mutate(meetingId, {
        onError: (error) =>
          toast.error(getErrorMessage(error, 'The meeting could not be restored')),
      }),
    remove: (meetingId: string) => remove.mutateAsync(meetingId),
  }
}

/**
 * The meeting this Mac is recording, or the last one it recorded; null when there is none or this
 * is no such Mac, and undefined until that is known.
 */
export function useRecording(): DesktopMeetingRecording | null | undefined {
  const [recording, setRecording] = useState<DesktopMeetingRecording | null>()

  useEffect(() => {
    const recorder = getMeetingRecorder()
    if (!recorder) {
      setRecording(null)
      return
    }
    let told = false
    let disposed = false
    const unsubscribe = recorder.onRecording((next) => {
      told = true
      setRecording(next)
    })
    // What is sent meanwhile is newer than the answer.
    void recorder.getRecording().then((current) => {
      if (!told && !disposed) setRecording(current)
    })
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [])

  const resumableUntil = recording?.resumableUntil
  useEffect(() => {
    if (!resumableUntil) return
    const timer = setTimeout(
      () => setRecording((current) => current && { ...current, resumableUntil: null }),
      Math.max(0, Date.parse(resumableUntil) - Date.now())
    )
    return () => clearTimeout(timer)
  }, [resumableUntil])

  return recording
}

/** How far into the meeting it is, `4:07`, which goes on counting through a pause. */
export function useElapsed(recording: DesktopMeetingRecording): string {
  const { elapsedMs } = recording
  const counting = recordingPhase(recording).elapsed === 'running'
  const [anchor, setAnchor] = useState({ elapsedMs, at: 0 })
  const [now, setNow] = useState(0)

  useEffect(() => {
    const at = performance.now()
    setAnchor({ elapsedMs, at })
    setNow(at)
    if (!counting) return
    const timer = setInterval(() => setNow(performance.now()), SECOND_MS)
    return () => clearInterval(timer)
  }, [elapsedMs, counting])

  return formatOffset(anchor.elapsedMs + (now - anchor.at))
}

/** Tells the person why Sim Desktop would not do what they asked, if it would not. */
export function explainRefusal(result: DesktopMeetingActionResult): void {
  const message = result.ok ? undefined : MEETING_REFUSALS[result.reason]
  if (message) toast.error(message)
}

/**
 * Recording an organization's meetings on this Mac. `start` must be called straight from a click:
 * Sim Desktop refuses it without one. It reminds people to tell the others itself. On a page with no
 * recorder, Record says where meetings are recorded instead.
 */
export function useRecordMeeting(organizationId: string) {
  const recording = useRecording()
  const policy = useRecordingPolicy(organizationId)
  const [elsewhere, setElsewhere] = useState(false)
  const recorder = getMeetingRecorder()

  const start = async (takeover = false) => {
    if (!recorder) {
      const reason = explainNoRecorder()
      toast.info(NO_RECORDER[reason], {
        action:
          reason === 'browser'
            ? {
                label: 'Download',
                onClick: () => window.location.assign('/api/desktop/update/download'),
              }
            : undefined,
      })
      return
    }
    const result = await recorder.start({ organizationId, takeover })
    if (!result.ok && result.reason === 'recording_elsewhere') {
      setElsewhere(true)
      return
    }
    setElsewhere(false)
    if (!result.ok && result.reason === 'already_recording') return recorder.openWindow()
    explainRefusal(result)
  }

  return {
    /** A meeting is being recorded on this Mac, so the page offers to show it instead. */
    recording: Boolean(
      recorder && (recording?.phase === 'recording' || recording?.phase === 'paused')
    ),
    /** Why Record is off, when this person may not record here. */
    blockedReason: policy.data?.canRecord === false ? MEETING_REFUSALS.access_removed : undefined,
    start,
    openRecording: () => void recorder?.openWindow(),
    /** Recording here would end the one on another Mac, so it asks first. */
    elsewhere,
    closeElsewhere: () => setElsewhere(false),
  }
}

/**
 * Goes on recording a meeting this Mac lately stopped; null when it cannot. It must be called
 * straight from a click, as {@link useRecordMeeting}'s `start` must.
 */
export function useResumeMeeting(meetingId: string): (() => Promise<void>) | null {
  const recording = useRecording()
  const recorder = getMeetingRecorder()
  if (!recorder || recording?.meetingId !== meetingId || recording.resumableUntil === null)
    return null
  return async () => explainRefusal(await recorder.resume())
}

/** A meeting's own read. A failed check keeps what was shown; a refusal takes it away. */
export function useMeetingRecord(organizationId: string, meetingId: string) {
  const query = useMeeting(organizationId, meetingId)
  const refused = isRefused(query.error)
  return {
    meeting: refused ? undefined : query.data,
    refused,
    /** The reader had it open when access ended, rather than following a link they never could. */
    lostAccess: refused && query.data !== undefined,
    error: !refused && !query.data ? query.error : null,
    retry: () => void query.refetch(),
    retrying: query.isRefetching,
  }
}

/** What the reader may do to a meeting: its owner renames it, and deletes or shares it once stopped. */
export function meetingPermissions(meeting: Meeting) {
  const stopped = !isRecording(meeting.status)
  return {
    rename: meeting.isOwner,
    remove: meeting.isOwner && stopped,
    share: meeting.isOwner && stopped,
  }
}

/** What the owner can do to a meeting: rename it, delete it, and ask for its summary again. */
export function useMeetingActions(organizationId: string, meetingId: string) {
  const rename = useRenameMeeting(organizationId, meetingId)
  const remove = useDeleteMeeting(organizationId)
  const retry = useRetryMeetingSummary(organizationId, meetingId)
  return {
    rename: (title: string) => rename.mutateAsync(title),
    remove: () => remove.mutateAsync(meetingId),
    retrySummary: () =>
      retry.mutate(undefined, {
        onError: (error) =>
          toast.error(getErrorMessage(error, 'The summary could not be requested')),
      }),
    retryingSummary: retry.isPending,
    titleMaxLength: MEETING_TITLE_MAX_LENGTH,
  }
}

/**
 * Whether a finished meeting without a summary should open on its transcript: one too short to
 * summarize still has words in it. Read only for such a meeting.
 */
export function useOpensOnTranscript(organizationId: string, meeting: Meeting): boolean {
  const unsummarized = meeting.status === 'ready' && !meeting.summary
  const transcript = useMeetingTranscript(organizationId, meeting, unsummarized)
  return unsummarized && hasSpeech(transcript)
}

/** Why a finished meeting has no summary: nobody spoke, or they said too little to summarize. */
export function useMissingSummaryReason(
  organizationId: string,
  meeting: Meeting
): 'too_short' | 'nothing_transcribed' | 'none' | null {
  const transcript = useMeetingTranscript(organizationId, meeting, meeting.status === 'ready')
  if (transcript.isLoading) return null
  if (hasSpeech(transcript)) return 'too_short'
  return transcript.isSuccess && !transcript.hasNextPage ? 'nothing_transcribed' : 'none'
}

/** What this Mac hears of a meeting, as it hears it. */
export function useLiveTranscript(meetingId: string): LiveTranscript {
  const [heard, dispatch] = useReducer(hear, NOTHING_HEARD)
  useEffect(
    () =>
      getMeetingRecorder()?.onTranscript((event) => {
        if (event.meetingId === meetingId) dispatch(event)
      }),
    [meetingId]
  )
  return heard
}

interface TranscriptOptions {
  /** What this Mac is hearing, where this is the meeting being recorded. */
  heard?: LiveTranscript
  search: string
  /** The line a link asked for. */
  line: number | null
}

/**
 * A meeting's transcript as the reader sees it: the stored lines with what this Mac heard since,
 * the rows a search keeps, and every page read in when a search, a linked line or a live meeting
 * needs what is not loaded yet.
 */
export function useTranscriptView(
  organizationId: string,
  meeting: Meeting,
  { heard, search, line }: TranscriptOptions
) {
  const transcript = useMeetingTranscript(organizationId, meeting)
  const { data, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage, refetch } = transcript
  const query = search.trim()
  const microphone = microphoneName(meeting)
  const live = heard !== undefined
  const stored = useMemo(() => data?.pages.flatMap((page) => page.lines) ?? [], [data])
  const { lines: heardLines, speakers, partials } = heard ?? NOTHING_HEARD
  const lines = useMemo(
    () => withHeard(stored, { lines: heardLines, speakers }),
    [stored, heardLines, speakers]
  )
  const rows = useMemo(
    () =>
      query
        ? matchingRows(lines, microphone, query)
        : transcriptRows(lines, microphone, hasNextPage ? null : meeting.transcriptFullAtMs),
    [lines, microphone, query, hasNextPage, meeting.transcriptFullAtMs]
  )

  /** What is being said right now, on each track, while no search narrows the rows. */
  const saying = useMemo(
    () =>
      query
        ? []
        : TRACKS.flatMap((track) => {
            const text = partials[track]
            return text ? [{ track, text }] : []
          }),
    [query, partials]
  )

  const lastSeq = lines.at(-1)?.seq ?? -1
  const needsMore = live || query !== '' || (line !== null && line > lastSeq)
  useEffect(() => {
    if (needsMore && hasNextPage && !isFetching && !isFetchNextPageError) void fetchNextPage()
  }, [needsMore, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage])

  // A live transcript shows once it is all here, and stays as more of it comes.
  const [caughtUp, setCaughtUp] = useState(!live)
  if (!caughtUp && !transcript.isPending && (!hasNextPage || isFetchNextPageError))
    setCaughtUp(true)

  /** Lines missing from what is shown, as a failed check for changes to them is not. */
  const missing =
    data === undefined || (isFetchNextPageError && (live || query !== '')) ? transcript.error : null

  /** Every line, read in first, as text to copy. */
  const readAllText = async () => {
    let result: Pick<typeof transcript, 'data' | 'hasNextPage' | 'error'> = transcript
    // With nothing read yet, the next page is the first.
    while (!result.data || result.hasNextPage) {
      result = await fetchNextPage()
      if (result.error) throw result.error
    }
    return transcriptText(
      withHeard(result.data?.pages.flatMap((page) => page.lines) ?? [], {
        lines: heardLines,
        speakers,
      }),
      microphone,
      meeting.transcriptFullAtMs
    )
  }

  return {
    rows,
    microphone,
    saying,
    hasLines: lines.length > 0,
    caughtUp,
    status: queryView(transcript).status,
    searching: query !== '' && hasNextPage && !isFetchNextPageError,
    missingMessage: missing ? 'Part of the transcript could not be loaded.' : null,
    readMissing: () => void (data === undefined ? refetch() : fetchNextPage()),
    loadMore: loadMoreOf(transcript, 'More of the transcript could not be loaded.'),
    inProgress: isInProgress(meeting.status),
    readAllText,
  }
}

export type TranscriptView = ReturnType<typeof useTranscriptView>

/** Who a meeting is shared with, the people it could be shared with, and sharing it. */
export function useMeetingSharing(organizationId: string, meeting: Meeting, open: boolean) {
  const roster = useOrganizationRoster(open ? organizationId : null)
  const shares = useMeetingShares(organizationId, meeting.id, open)
  const share = useShareMeeting(organizationId, meeting.id)
  const unshare = useUnshareMeeting(organizationId, meeting.id)
  const resend = useResendMeetingShareEmail(organizationId, meeting.id)
  const [emailFailedFor, setEmailFailedFor] = useState<ReadonlySet<string>>(new Set())

  const people = shares.data ?? []
  const hasAccess = new Set([meeting.owner.id, ...people.map(({ userId }) => userId)])
  const candidates = (roster.data?.members ?? []).filter(
    ({ userId, suspendedAt }) => !suspendedAt && !hasAccess.has(userId)
  )

  const forget = (userIds: readonly string[], failed: readonly string[] = []) =>
    setEmailFailedFor((current) => {
      const next = new Set(current)
      for (const userId of userIds) next.delete(userId)
      for (const userId of failed) next.add(userId)
      return next
    })

  return {
    people,
    candidates,
    loading: roster.isLoading || shares.isLoading,
    readError: roster.error || shares.error ? 'People could not be loaded.' : undefined,
    batchMax: MEETING_SHARE_BATCH_MAX,
    emailFailedFor,
    /**
     * Shares with everyone chosen and resolves to whether every email went out; rejects with the
     * server's reason.
     */
    add: async (userIds: string[]) => {
      const { emailFailedFor: failed } = await share.mutateAsync(userIds)
      forget(userIds, failed)
      if (failed.length === 0) toast.success('Meeting shared')
      return failed.length === 0
    },
    removingId: unshare.isPending ? unshare.variables : undefined,
    remove: (userId: string) =>
      unshare.mutate(userId, {
        onError: (error) => toast.error(getErrorMessage(error, 'Access could not be removed')),
      }),
    resendingId: resend.isPending ? resend.variables : undefined,
    resend: (userId: string) =>
      resend.mutate(userId, {
        onSuccess: ({ sent }) => {
          if (sent) forget([userId])
          else toast.error('The email didn’t send')
        },
        onError: (error) => toast.error(getErrorMessage(error, 'The email didn’t send')),
      }),
  }
}

/** The reader's own chat about a meeting, made the first time it is opened. */
export function useMeetingChatId(organizationId: string, meetingId: string) {
  const chat = useMeetingChat(organizationId, meetingId)
  return { chatId: chat.data, status: queryView(chat).status, retry: () => void chat.refetch() }
}

interface MeetingAskOptions {
  meeting: Meeting
  chatId: string
  /** An answer is complete. */
  onAnswer?: () => void
  /** Sim's pages open in a window of their own, as the floating meeting window needs. */
  opensOutside?: boolean
}

/**
 * The product chat over a meeting's own chat. While the meeting is being recorded on this Mac, a
 * question waits until what is being said right now is stored, so the answer covers it too.
 */
export function useMeetingAsk({ meeting, chatId, onAnswer, opensOutside }: MeetingAskOptions) {
  const paths = meetingPaths(useOrganization(), meeting.id)
  const { runtime } = useLiveChatRuntime({
    opened: { id: chatId },
    requestMode: 'assistant',
    embedded: { returnTo: paths.tab('ask'), opensOutside },
  })
  const composer = useLiveComposer({ draftKey: chatId, requestMode: 'assistant', chatId })
  const live = isRecording(meeting.status)
  const answering = runtime.status === 'sending' || runtime.status === 'reconnecting'
  /** What is being said right now is being stored, before the question goes. */
  const [flushing, setFlushing] = useState(false)

  const answered = useEffectEvent(() => onAnswer?.())
  const wasAnswering = useRef(false)
  useEffect(() => {
    if (wasAnswering.current && !answering) answered()
    wasAnswering.current = answering
  }, [answering])

  const flushThen = async (ask: () => void) => {
    setFlushing(true)
    await getMeetingRecorder()
      ?.flush()
      .catch(() => undefined)
    setFlushing(false)
    ask()
  }

  /**
   * The checks run before the flush, as the runtime's do: `send` answers at once whether the
   * draft went, and a draft cleared for a send that then fails would be lost.
   */
  const asking: ChatRuntime = {
    ...runtime,
    send: (draft) => {
      if (!live) return runtime.send(draft)
      if (flushing) return false
      if (draft.attachments.some((attachment) => attachment.uploading)) return false
      if (!draft.text && !draft.attachments.length) return false
      void flushThen(() => runtime.send(draft))
      return undefined
    },
  }

  return {
    runtime: asking,
    composer,
    meetingPath: paths.meeting,
    /** A live meeting offers a summary of what was just said. */
    catchUp: live ? () => void flushThen(() => runtime.sendText(CATCH_ME_UP)) : undefined,
    running: answering || flushing,
  }
}

/** The floating window's own controls, where Sim Desktop opened this page as one. */
export function useMeetingWindowBridge(): SimMeetingWindowApi | null | undefined {
  const [bridge, setBridge] = useState<SimMeetingWindowApi | null>()
  useEffect(() => setBridge(getMeetingWindow() ?? null), [])
  return bridge
}

/** Whether the floating window sits docked to the screen's right edge. */
export function useWindowDock(bridge: SimMeetingWindowApi) {
  const [docked, setDocked] = useState(false)
  useEffect(() => {
    void bridge.isDocked().then(setDocked)
  }, [bridge])
  return {
    docked,
    toggle: () => {
      bridge.setDocked(!docked)
      setDocked(!docked)
    },
  }
}
