'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  ChipInput,
  cn,
  scrollFadeAttributes,
  scrollFadeClass,
  toast,
  useScrollEdges,
  writeTextToClipboard,
} from '@sim/emcn'
import { Duplicate, Loader, Search, X } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { useVirtualizer } from '@tanstack/react-virtual'
import { EmptyState } from '@/components/empty-state/empty-state'
import type { Meeting, TranscriptLine } from '@/lib/api/contracts/meetings'
import { formatOffset } from '@/app/o/[organizationId]/meetings/format'
import { LoadingStatus } from '@/app/o/[organizationId]/people/loading-status'
import { ResourceLoadError } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state'
import { SearchHighlight } from '@/app/workspace/[workspaceId]/components/search-highlight/search-highlight'
import { isInProgress, useMeetingTranscript } from '@/hooks/queries/meetings'
import { useLoadMoreSentinel } from '@/hooks/use-load-more-sentinel'

const logger = createLogger('MeetingTranscript')

const ROW_HEIGHT_ESTIMATE = 64
const ROW_OVERSCAN = 8

const UNAVAILABLE = {
  sharing_off: "Your organization doesn't share transcripts",
  retention: 'This transcript has been deleted',
} as const

const TRACK_NAMES = { me: 'Me', others: 'Others' } as const

function speakerName({ track, speakerLabel }: TranscriptLine): string {
  return speakerLabel ?? TRACK_NAMES[track]
}

type TranscriptRow =
  | { kind: 'resumed'; key: string }
  | { kind: 'gap'; key: string; line: TranscriptLine }
  /** `speaker` is null when the same voice is still talking. */
  | { kind: 'speech'; key: string; line: TranscriptLine; speaker: string | null }

/** The whole transcript as it is read, with where it was resumed and who is speaking. */
function transcriptRows(lines: readonly TranscriptLine[]): TranscriptRow[] {
  const rows: TranscriptRow[] = []
  let capture = lines[0]?.capture
  let speaking: string | null = null
  for (const line of lines) {
    if (line.capture !== capture) {
      rows.push({ kind: 'resumed', key: `resumed-${line.capture}` })
      capture = line.capture
      speaking = null
    }
    const key = `line-${line.seq}`
    if (line.kind === 'gap') {
      rows.push({ kind: 'gap', key, line })
      speaking = null
      continue
    }
    const speaker = speakerName(line)
    rows.push({ kind: 'speech', key, line, speaker: speaker === speaking ? null : speaker })
    speaking = speaker
  }
  return rows
}

/** Only the lines with every word of the search. */
function matchingRows(lines: readonly TranscriptLine[], terms: readonly string[]): TranscriptRow[] {
  return lines.flatMap((line) => {
    const text = line.text.toLowerCase()
    return line.kind === 'speech' && terms.every((term) => text.includes(term))
      ? [{ kind: 'speech' as const, key: `line-${line.seq}`, line, speaker: speakerName(line) }]
      : []
  })
}

function transcriptText(lines: readonly TranscriptLine[]): string {
  return lines
    .map((line) =>
      line.kind === 'gap'
        ? `[${formatOffset(line.startMs)}] (not transcribed)`
        : `[${formatOffset(line.startMs)}] ${speakerName(line)}: ${line.text}`
    )
    .join('\n')
}

interface TranscriptRowContentProps {
  row: TranscriptRow
  search: string
  selected: boolean
  onSelect: (seq: number) => void
}

function TranscriptRowContent({ row, search, selected, onSelect }: TranscriptRowContentProps) {
  if (row.kind !== 'speech')
    return (
      <div className='flex items-center gap-3 px-4 py-3 text-[var(--text-muted)] text-caption'>
        <span aria-hidden className='flex-1 border-[var(--border)] border-t' />
        {row.kind === 'resumed'
          ? 'Resumed'
          : `Not transcribed, ${formatOffset(row.line.startMs)} to ${formatOffset(row.line.endMs)}`}
        <span aria-hidden className='flex-1 border-[var(--border)] border-t' />
      </div>
    )
  const { line, speaker } = row
  const time = formatOffset(line.startMs)
  return (
    <div
      className={cn(
        'flex gap-3 px-4 pb-1',
        speaker ? 'pt-2' : 'pt-0',
        selected && 'bg-[var(--surface-active)]'
      )}
    >
      <Button
        variant='ghost-secondary'
        className='w-12 shrink-0 justify-start self-start p-0 text-caption tabular-nums leading-5 focus-visible:underline'
        aria-label={`Go to ${time}`}
        onClick={() => onSelect(line.seq)}
      >
        {time}
      </Button>
      <div className='min-w-0 flex-1'>
        {speaker && <p className='text-[var(--text-muted)] text-caption leading-5'>{speaker}</p>}
        <p className='break-words text-[var(--text-body)] text-sm leading-5'>
          {search ? <SearchHighlight text={line.text} searchQuery={search} /> : line.text}
        </p>
      </div>
    </div>
  )
}

interface TranscriptListProps {
  rows: readonly TranscriptRow[]
  search: string
  /** The line to bring into view and mark. */
  line: number | null
  onLineSelect: (seq: number) => void
  loadMoreRef: (sentinel: HTMLDivElement | null) => void
  isLoadingMore: boolean
}

function TranscriptList({
  rows,
  search,
  line,
  onLineSelect,
  loadMoreRef,
  isLoadingMore,
}: TranscriptListProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges(scrollRef)
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT_ESTIMATE,
    overscan: ROW_OVERSCAN,
    getItemKey: (index) => rows[index].key,
  })
  const selectedKey = line === null ? null : `line-${line}`
  const selectedIndex = useMemo(
    () => rows.findIndex(({ key }) => key === selectedKey),
    [rows, selectedKey]
  )

  useEffect(() => {
    if (selectedIndex >= 0) virtualizer.scrollToIndex(selectedIndex, { align: 'center' })
  }, [selectedIndex, virtualizer])

  return (
    <div
      ref={scrollRef}
      className={cn(scrollFadeClass, 'min-h-0 flex-1 overflow-y-auto')}
      {...scrollFadeAttributes(edges)}
    >
      <div role='list' className='relative' style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => (
          <div
            key={item.key}
            ref={virtualizer.measureElement}
            data-index={item.index}
            role='listitem'
            aria-current={item.index === selectedIndex || undefined}
            className='absolute inset-x-0 top-0'
            style={{ transform: `translateY(${item.start}px)` }}
          >
            <TranscriptRowContent
              row={rows[item.index]}
              search={search}
              selected={item.index === selectedIndex}
              onSelect={onLineSelect}
            />
          </div>
        ))}
      </div>
      <div ref={loadMoreRef} className='flex min-h-px items-center justify-center'>
        {isLoadingMore && <Loader className='my-3 size-[16px]' animate />}
      </div>
    </div>
  )
}

interface TranscriptPanelProps {
  organizationId: string
  meeting: Meeting
  /** The line a link asked for. */
  line: number | null
  onLineChange: (line: number) => void
  onClose: () => void
}

export function TranscriptPanel({
  organizationId,
  meeting,
  line,
  onLineChange,
  onClose,
}: TranscriptPanelProps) {
  const transcript = useMeetingTranscript(organizationId, meeting)
  const { data, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = transcript
  const [search, setSearch] = useState('')
  const [copying, setCopying] = useState(false)

  const query = search.trim()
  const lines = useMemo(() => data?.pages.flatMap((page) => page.lines) ?? [], [data])
  const rows = useMemo(
    () => (query ? matchingRows(lines, query.toLowerCase().split(/\s+/)) : transcriptRows(lines)),
    [lines, query]
  )

  const lastSeq = lines.at(-1)?.seq ?? -1
  const needsMore = query !== '' || (line !== null && line > lastSeq)
  const searching = query !== '' && hasNextPage && !isFetchNextPageError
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
      while (result.hasNextPage) {
        result = await fetchNextPage()
        if (result.error) throw result.error
      }
      await writeTextToClipboard(
        transcriptText(result.data?.pages.flatMap((page) => page.lines) ?? [])
      )
      toast.success('Transcript copied')
    } catch (error) {
      logger.error('Failed to copy transcript', { error })
      toast.error("Couldn't copy the transcript")
    } finally {
      setCopying(false)
    }
  }

  const goToLine = (seq: number) => {
    setSearch('')
    onLineChange(seq)
  }

  const available = meeting.transcriptUnavailable === null

  return (
    <aside
      aria-label='Transcript'
      className='flex min-h-0 @max-3xl:w-full w-[400px] shrink-0 flex-col border-[var(--border)] @3xl:border-l'
    >
      <div className='flex h-[44px] shrink-0 items-center gap-1 px-4'>
        <h2 className='min-w-0 flex-1 text-[var(--text-body)] text-sm'>Transcript</h2>
        {available && lines.length > 0 && (
          <Button
            variant='quiet'
            size='icon'
            aria-label='Copy transcript'
            disabled={copying}
            onClick={() => void copy()}
          >
            <Duplicate className='size-[14px]' />
          </Button>
        )}
        <Button variant='quiet' size='icon' aria-label='Close transcript' onClick={onClose}>
          <X className='size-[14px]' />
        </Button>
      </div>
      {meeting.transcriptUnavailable ? (
        <EmptyState title={UNAVAILABLE[meeting.transcriptUnavailable]} />
      ) : lines.length > 0 ? (
        <>
          <div className='shrink-0 px-4 pb-2'>
            <ChipInput
              icon={Search}
              value={search}
              placeholder='Search transcript...'
              aria-label='Search transcript'
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setSearch('')
              }}
            />
          </div>
          {rows.length > 0 ? (
            <TranscriptList
              rows={rows}
              search={query}
              line={line}
              onLineSelect={goToLine}
              loadMoreRef={loadMoreRef}
              isLoadingMore={transcript.isFetchingNextPage}
            />
          ) : searching ? (
            <LoadingStatus>Searching…</LoadingStatus>
          ) : (
            <EmptyState title={`No results for “${query}”`} />
          )}
        </>
      ) : transcript.isPending ? (
        <LoadingStatus>Loading transcript…</LoadingStatus>
      ) : transcript.error ? (
        <ResourceLoadError
          message={transcript.error.message}
          onRetry={() => void transcript.refetch()}
        />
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
