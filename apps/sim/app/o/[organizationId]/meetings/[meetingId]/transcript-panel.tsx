'use client'

import { useEffect, useMemo, useState } from 'react'
import { Button, ChipInput, cn, toast, writeTextToClipboard } from '@sim/emcn'
import { Duplicate, Search, X } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { EmptyState } from '@/components/empty-state/empty-state'
import type { Meeting, TranscriptLine } from '@/lib/api/contracts/meetings'
import {
  type LiveTranscript,
  NOTHING_HEARD,
  withHeard,
} from '@/app/o/[organizationId]/meetings/[meetingId]/live-transcript'
import { SpeakerNameMenu } from '@/app/o/[organizationId]/meetings/[meetingId]/speaker-name-menu'
import {
  matchingRows,
  meetingVoices,
  speakerName,
  transcriptRows,
  transcriptText,
  type Voices,
} from '@/app/o/[organizationId]/meetings/[meetingId]/transcript'
import { TranscriptList } from '@/app/o/[organizationId]/meetings/[meetingId]/transcript-list'
import { LoadingStatus } from '@/app/o/[organizationId]/people/loading-status'
import { ResourceLoadError } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state'
import { isInProgress, useMeetingTranscript } from '@/hooks/queries/meetings'
import { useLoadMoreSentinel } from '@/hooks/use-load-more-sentinel'

const logger = createLogger('MeetingTranscript')

const UNAVAILABLE = {
  imported: 'This meeting was imported without a transcript',
  sharing_off: "Your organization doesn't share transcripts",
  retention: 'This transcript has been deleted',
} as const

const TRACKS = ['me', 'others'] as const

interface BeingSaidProps {
  partials: LiveTranscript['partials']
  voices: Voices
}

/** The words of a line that isn't finished yet. */
function BeingSaid({ partials, voices }: BeingSaidProps) {
  return TRACKS.map(
    (track) =>
      partials[track] && (
        <div key={track} className='flex gap-3 px-4 pt-2 pb-1'>
          <span aria-hidden className='w-14 shrink-0' />
          <div className='min-w-0 flex-1'>
            <p className='text-caption leading-5 text-[var(--text-muted)]'>
              {speakerName({ track, speakerLabel: null }, voices)}
            </p>
            <p className='text-sm leading-5 break-words text-[var(--text-muted)]'>
              {partials[track]}
            </p>
          </div>
        </div>
      )
  )
}

interface TranscriptPanelProps {
  organizationId: string
  meeting: Meeting
  /** The line a link asked for. */
  line: number | null
  onLineChange: (line: number) => void
  /** Absent where there is nothing to close it to. */
  onClose?: () => void
  /** What this Mac is hearing, where this is the meeting being recorded. */
  heard?: LiveTranscript
}

export function TranscriptPanel({
  organizationId,
  meeting,
  line,
  onLineChange,
  onClose,
  heard,
}: TranscriptPanelProps) {
  const transcript = useMeetingTranscript(organizationId, meeting)
  const { data, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage, refetch } = transcript
  const [search, setSearch] = useState('')
  const [copying, setCopying] = useState(false)

  const query = search.trim()
  const voices = useMemo(() => meetingVoices(meeting), [meeting])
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
        ? matchingRows(lines, voices, query)
        : transcriptRows(lines, voices, hasNextPage ? null : meeting.transcriptFullAtMs),
    [lines, voices, query, hasNextPage, meeting.transcriptFullAtMs]
  )

  const lastSeq = lines.at(-1)?.seq ?? -1
  const needsMore = live || query !== '' || (line !== null && line > lastSeq)
  const searching = query !== '' && hasNextPage && !isFetchNextPageError
  /** Why lines are missing from what is shown, as a failed check for changes to them is not. */
  const missingError =
    data === undefined || (isFetchNextPageError && (live || query !== '')) ? transcript.error : null
  const readMissing = () => void (data === undefined ? refetch() : fetchNextPage())
  useEffect(() => {
    if (needsMore && hasNextPage && !isFetching && !isFetchNextPageError) void fetchNextPage()
  }, [needsMore, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage])

  const loadMoreRef = useLoadMoreSentinel({
    onLoadMore: () => void fetchNextPage(),
    enabled: hasNextPage && !isFetching,
    waitForReentry: isFetchNextPageError,
  })

  const copy = async () => {
    setCopying(true)
    try {
      let result: Pick<typeof transcript, 'data' | 'hasNextPage' | 'error'> = transcript
      // With nothing read yet, the next page is the first.
      while (!result.data || result.hasNextPage) {
        result = await fetchNextPage()
        if (result.error) throw result.error
      }
      await writeTextToClipboard(
        transcriptText(
          withHeard(result.data?.pages.flatMap((page) => page.lines) ?? [], {
            lines: heardLines,
            speakers,
          }),
          voices,
          meeting.transcriptFullAtMs
        )
      )
      toast.success('Transcript copied')
    } catch (error) {
      logger.error('Failed to copy transcript', { error })
      toast.error("Couldn't copy the transcript")
    } finally {
      setCopying(false)
    }
  }

  /** Only the owner names the voices on the other people's track. */
  const renderSpeaker = meeting.isOwner
    ? (speaker: string, { track, speakerLabel }: TranscriptLine) =>
        track === 'others' && speakerLabel !== null ? (
          <SpeakerNameMenu
            organizationId={organizationId}
            meeting={meeting}
            label={speakerLabel}
            name={speaker}
            search={query}
          />
        ) : null
    : undefined

  const goToLine = (seq: number) => {
    setSearch('')
    onLineChange(seq)
  }

  const saying = TRACKS.some((track) => partials[track])
  // A live transcript shows once it is all here, and stays as more of it comes.
  const [caughtUp, setCaughtUp] = useState(!live)
  if (!caughtUp && !transcript.isPending && (!hasNextPage || isFetchNextPageError))
    setCaughtUp(true)
  const copyButton = lines.length > 0 && meeting.transcriptUnavailable === null && (
    <Button
      variant='quiet'
      size='icon'
      aria-label='Copy transcript'
      disabled={copying}
      onClick={() => void copy()}
    >
      <Duplicate className='size-[14px]' />
    </Button>
  )

  return (
    <aside
      aria-label='Transcript'
      className={cn(
        'flex min-h-0 flex-col',
        onClose
          ? 'w-[400px] shrink-0 border-[var(--border)] @max-3xl:w-full @3xl:border-l'
          : 'min-w-0 flex-1'
      )}
    >
      {onClose && (
        <div className='flex h-[44px] shrink-0 items-center gap-1 px-4'>
          <h2 className='min-w-0 flex-1 text-sm text-[var(--text-body)]'>Transcript</h2>
          {copyButton}
          <Button variant='quiet' size='icon' aria-label='Close transcript' onClick={onClose}>
            <X className='size-[14px]' />
          </Button>
        </div>
      )}
      {meeting.transcriptUnavailable ? (
        <EmptyState title={UNAVAILABLE[meeting.transcriptUnavailable]} />
      ) : !caughtUp ? (
        <LoadingStatus>Loading transcript…</LoadingStatus>
      ) : lines.length > 0 || saying ? (
        <>
          <div className='flex shrink-0 items-center gap-2 px-4 pb-2'>
            <ChipInput
              icon={Search}
              value={search}
              className='min-w-0 flex-1'
              placeholder='Search transcript...'
              aria-label='Search transcript'
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setSearch('')
              }}
            />
            {!onClose && copyButton}
          </div>
          {rows.length > 0 || query === '' ? (
            <TranscriptList
              rows={rows}
              search={query}
              line={line}
              onLineSelect={goToLine}
              loadMoreRef={loadMoreRef}
              isLoadingMore={transcript.isFetchingNextPage}
              complete={!hasNextPage}
              follow={live && query === ''}
              renderSpeaker={renderSpeaker}
            >
              {query === '' && <BeingSaid partials={partials} voices={voices} />}
            </TranscriptList>
          ) : searching ? (
            <LoadingStatus>Searching…</LoadingStatus>
          ) : (
            !missingError && <EmptyState title={`No results for “${query}”`} />
          )}
          {missingError && (
            <ResourceLoadError message={missingError.message} onRetry={readMissing} />
          )}
        </>
      ) : transcript.isPending ? (
        <LoadingStatus>Loading transcript…</LoadingStatus>
      ) : transcript.error ? (
        <ResourceLoadError message={transcript.error.message} onRetry={() => void refetch()} />
      ) : (
        <EmptyState
          title={
            isInProgress(meeting.status) ? 'Nothing transcribed yet' : 'Nothing was transcribed'
          }
        />
      )}
    </aside>
  )
}
