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
import type { Meeting } from '@/lib/api/contracts/meetings'
import { formatOffset } from '@/lib/meetings/offset'
import {
  lineKey,
  matchingRows,
  microphoneName,
  type TranscriptRow,
  transcriptRows,
  transcriptText,
} from '@/app/o/[organizationId]/meetings/[meetingId]/transcript'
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

function dividerText(row: Exclude<TranscriptRow, { kind: 'speech' }>): string {
  switch (row.kind) {
    case 'resumed':
      return 'Resumed'
    case 'gap':
      return `Not transcribed, ${formatOffset(row.line.startMs)} to ${formatOffset(row.line.endMs)}`
    case 'full':
      return `Transcript full, not kept after ${formatOffset(row.atMs)}`
  }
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
        {dividerText(row)}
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
  const selectedKey = line === null ? null : lineKey(line)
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
  const microphone = microphoneName(meeting)
  const lines = useMemo(() => data?.pages.flatMap((page) => page.lines) ?? [], [data])
  const rows = useMemo(
    () =>
      query
        ? matchingRows(lines, microphone, query)
        : transcriptRows(lines, microphone, hasNextPage ? null : meeting.transcriptFullAtMs),
    [lines, microphone, query, hasNextPage, meeting.transcriptFullAtMs]
  )

  const lastSeq = lines.at(-1)?.seq ?? -1
  const needsMore = query !== '' || (line !== null && line > lastSeq)
  const searching = query !== '' && hasNextPage && !isFetchNextPageError
  /** Why the search went no further than what is loaded. */
  const searchError = query !== '' && hasNextPage && isFetchNextPageError ? transcript.error : null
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
        transcriptText(
          result.data?.pages.flatMap((page) => page.lines) ?? [],
          microphone,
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
            !searchError && <EmptyState title={`No results for “${query}”`} />
          )}
          {searchError && (
            <ResourceLoadError message={searchError.message} onRetry={() => void fetchNextPage()} />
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
