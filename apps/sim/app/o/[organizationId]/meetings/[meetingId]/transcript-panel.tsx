'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  Button,
  cn,
  DetailsPanelHeader,
  EmptyLine,
  SearchField,
  toast,
  useCopyToClipboard,
} from '@sim/emcn'
import { Check, Duplicate } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { EmptyState } from '@/components/empty-state/empty-state'
import { QueryLoadError, ResourceLoadError, ResourceNoResults } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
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
import {
  TIMESTAMP_COLUMN,
  TranscriptList,
} from '@/app/o/[organizationId]/meetings/[meetingId]/transcript-list'
import { isInProgress, useMeetingTranscript } from '@/hooks/queries/meetings'
import { useLoadMoreSentinel } from '@/hooks/use-load-more-sentinel'

const logger = createLogger('MeetingTranscript')

const UNAVAILABLE = {
  imported: 'Imported without a transcript',
  sharing_off: "Your organization doesn't share transcripts",
  retention: 'Transcript deleted by your retention policy',
} as const

const TRACKS = ['me', 'others'] as const

/**
 * The transcript's inline gutter: in a side panel, the `DetailsPanelHeader` title's line (12px, 14px
 * on a touch phone); as a page's own column (the meeting window), the page header's 16px.
 */
const GUTTER_CLASS = { panel: 'px-3 max-md:pointer-coarse:px-3.5', page: 'px-4' } as const

interface BeingSaidProps {
  partials: LiveTranscript['partials']
  voices: Voices
  gutterClass: string
}

/** The words of a line that isn't finished yet. */
function BeingSaid({ partials, voices, gutterClass }: BeingSaidProps) {
  return TRACKS.map(
    (track) =>
      partials[track] && (
        <div key={track} className={cn('flex gap-3 pt-2 pb-1', gutterClass)}>
          <span aria-hidden className={TIMESTAMP_COLUMN} />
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
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = transcript
  const loadBlocked = isBlockingQueryError(transcript)
  const data = loadBlocked ? undefined : transcript.data
  const [search, setSearch] = useState('')
  const [copying, setCopying] = useState(false)
  const { copied, copy: copyText } = useCopyToClipboard()

  const query = search.trim()
  const voices = useMemo(() => meetingVoices(meeting), [meeting])
  const gutterClass = GUTTER_CLASS[onClose ? 'panel' : 'page']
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
  const missingError = isFetchNextPageError && (live || query !== '') ? transcript.error : null
  /** A failed re-read while recording is a check for changes, which runs again on its own. */
  const refetchError =
    loadBlocked || (!isFetchNextPageError && !isInProgress(meeting.status))
      ? transcript.error
      : null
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
      const written = await copyText(
        transcriptText(
          withHeard(result.data?.pages.flatMap((page) => page.lines) ?? [], {
            lines: heardLines,
            speakers,
          }),
          voices,
          meeting.transcriptFullAtMs
        )
      )
      if (!written) throw new Error('Clipboard write refused')
    } catch (error) {
      logger.error('Failed to copy transcript', { error })
      toast.error("Couldn't copy transcript")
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
  const copyLabel = copied ? 'Copied' : 'Copy transcript'
  const copyButton = lines.length > 0 && meeting.transcriptUnavailable === null && (
    <Button
      variant='quiet'
      size='icon'
      aria-label={copyLabel}
      disabled={copying}
      disabledReason='Copying transcript'
      onClick={() => void copy()}
    >
      {copied ? <Check className='size-4' /> : <Duplicate className='size-4' />}
    </Button>
  )

  return (
    <aside
      aria-label='Transcript'
      className={cn(
        'flex min-h-0 flex-col',
        onClose
          ? 'w-100 shrink-0 border-[var(--border)] @max-3xl:w-full @3xl:border-l'
          : 'min-w-0 flex-1'
      )}
    >
      {onClose && (
        <DetailsPanelHeader
          title='Transcript'
          onClose={onClose}
          closeLabel='Close transcript'
          actions={copyButton}
        />
      )}
      {refetchError && (
        <div className={gutterClass}>
          <QueryLoadError query={transcript} fallback="Couldn't load transcript" />
        </div>
      )}
      {meeting.transcriptUnavailable ? (
        <div className={gutterClass}>
          <EmptyState inset='none' title={UNAVAILABLE[meeting.transcriptUnavailable]} />
        </div>
      ) : !caughtUp ? (
        <LoadingStatus>Loading transcript…</LoadingStatus>
      ) : lines.length > 0 || saying ? (
        <>
          <div
            className={cn('flex shrink-0 items-center gap-2 pb-2', gutterClass, !onClose && 'pt-2')}
          >
            <SearchField
              value={search}
              className='min-w-0 flex-1'
              placeholder='Search transcript…'
              onChange={setSearch}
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
              gutterClass={gutterClass}
            >
              {query === '' && (
                <BeingSaid partials={partials} voices={voices} gutterClass={gutterClass} />
              )}
            </TranscriptList>
          ) : searching ? (
            <LoadingStatus>Searching…</LoadingStatus>
          ) : (
            !transcript.error && (
              <EmptyLine className={gutterClass}>
                <ResourceNoResults
                  noun='lines'
                  search={query}
                  filterCount={0}
                  onClear={() => setSearch('')}
                />
              </EmptyLine>
            )
          )}
          {missingError && (
            <div className={gutterClass}>
              <ResourceLoadError
                message={getUserFacingErrorMessage(missingError, "Couldn't load transcript")}
                onRetry={() => void fetchNextPage()}
                isRetrying={isFetching}
                inline
              />
            </div>
          )}
        </>
      ) : transcript.isPending ? (
        <LoadingStatus>Loading transcript…</LoadingStatus>
      ) : (
        !transcript.error && (
          <EmptyLine className={gutterClass}>
            {isInProgress(meeting.status) ? 'Nothing transcribed yet' : 'Nothing was transcribed'}
          </EmptyLine>
        )
      )}
    </aside>
  )
}
