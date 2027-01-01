'use client'

import { type ReactNode, useCallback, useEffect, useMemo, useRef } from 'react'
import {
  Button,
  chipActiveSurfaceClass,
  cn,
  scrollFadeAttributes,
  scrollFadeClass,
  Spinner,
  useScrollEdges,
} from '@sim/emcn'
import { formatElapsed } from '@sim/utils/formatting'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { TranscriptLine } from '@/lib/api/contracts/meetings'
import {
  lineKey,
  type TranscriptRow,
} from '@/app/o/[organizationId]/meetings/[meetingId]/transcript'
import { SearchHighlight } from '@/app/workspace/[workspaceId]/components/search-highlight/search-highlight'
import { JumpToLatest } from '@/app/workspace/[workspaceId]/home/components/mothership-chat/components'
import { useAutoScroll } from '@/hooks/use-auto-scroll'

/** The timestamp column, which a line still being spoken also leaves blank at the same width. */
export const TIMESTAMP_COLUMN = 'w-14 shrink-0'

const ROW_HEIGHT_ESTIMATE = 64
const ROW_OVERSCAN = 8

function dividerText(row: Exclude<TranscriptRow, { kind: 'speech' }>): string {
  switch (row.kind) {
    case 'resumed':
      return 'Resumed'
    case 'gap':
      return `Not transcribed, ${formatElapsed(row.line.startMs)} to ${formatElapsed(row.line.endMs)}`
    case 'full':
      return `Transcript limit reached at ${formatElapsed(row.atMs)}`
  }
}

/** Draws a speaker's name as something the reader can act on; null where it is only read. */
type RenderSpeaker = (speaker: string, line: TranscriptLine) => ReactNode

interface TranscriptRowContentProps {
  row: TranscriptRow
  search: string
  selected: boolean
  onSelect: (seq: number) => void
  renderSpeaker?: RenderSpeaker
  gutterClass: string
}

function TranscriptRowContent({
  row,
  search,
  selected,
  onSelect,
  renderSpeaker,
  gutterClass,
}: TranscriptRowContentProps) {
  if (row.kind !== 'speech')
    return (
      <div
        className={cn(
          'flex items-center gap-3 py-3 text-caption text-[var(--text-muted)]',
          gutterClass
        )}
      >
        <span aria-hidden className='flex-1 border-t border-[var(--border)]' />
        {dividerText(row)}
        <span aria-hidden className='flex-1 border-t border-[var(--border)]' />
      </div>
    )
  const { line, speaker } = row
  const time = formatElapsed(line.startMs)
  return (
    <div
      className={cn(
        'flex gap-3 pb-1',
        gutterClass,
        speaker ? 'pt-2' : 'pt-0',
        selected && chipActiveSurfaceClass
      )}
    >
      <Button
        variant='ghost'
        className={cn(
          TIMESTAMP_COLUMN,
          'h-5 justify-start self-start p-0 text-caption leading-5 whitespace-nowrap tabular-nums focus-visible:underline'
        )}
        aria-label={`Go to ${time}`}
        onClick={() => onSelect(line.seq)}
      >
        {time}
      </Button>
      <div className='min-w-0 flex-1'>
        {speaker && (
          <div className='flex text-caption leading-5 text-[var(--text-muted)]'>
            {renderSpeaker?.(speaker, line) ??
              (search ? <SearchHighlight text={speaker} searchQuery={search} /> : speaker)}
          </div>
        )}
        <p className='text-sm leading-5 break-words text-[var(--text-primary)]'>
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
  /** Whether every row is here; until then screen readers are told the total is unknown. */
  complete: boolean
  /** Keeps to the latest line, until the reader scrolls up to read another. */
  follow?: boolean
  renderSpeaker?: RenderSpeaker
  /** The inline padding that puts each row's text on the surface's content line. */
  gutterClass: string
  /** What is being said after the last line. */
  children?: ReactNode
}

export function TranscriptList({
  rows,
  search,
  line,
  onLineSelect,
  loadMoreRef,
  isLoadingMore,
  complete,
  follow = false,
  renderSpeaker,
  gutterClass,
  children,
}: TranscriptListProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges(scrollRef)
  const { ref: autoScrollRef, follow: startFollowing, release, isAtLatest } = useAutoScroll(follow)
  const setScroller = useCallback(
    (element: HTMLDivElement | null) => {
      scrollRef.current = element
      autoScrollRef(element)
    },
    [autoScrollRef]
  )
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

  const rowCount = useRef(rows.length)
  rowCount.current = rows.length
  const jumpToLatest = useCallback(() => {
    if (rowCount.current > 0) virtualizer.scrollToIndex(rowCount.current - 1, { align: 'end' })
    startFollowing()
  }, [virtualizer, startFollowing])
  /** The button goes once it is pressed, so focus from the keyboard moves on to the list. */
  const jumpFrom = (fromKeyboard: boolean) => {
    jumpToLatest()
    if (fromKeyboard) scrollRef.current?.focus()
  }

  const centerSelected = useCallback(() => {
    release()
    virtualizer.scrollToIndex(selectedIndex, { align: 'center' })
  }, [release, virtualizer, selectedIndex])

  useEffect(() => {
    if (selectedIndex >= 0) centerSelected()
    else if (follow) jumpToLatest()
  }, [selectedIndex, follow, centerSelected, jumpToLatest])

  /** Choosing the line already chosen changes nothing to scroll for, so it is centered here. */
  const selectLine = (seq: number) => {
    if (seq === line && selectedIndex >= 0) centerSelected()
    onLineSelect(seq)
  }

  /** Something appearing beside the list takes room from its end, which is where the reader is. */
  useEffect(() => {
    const scroller = scrollRef.current
    if (!follow || !scroller) return
    let atLatest = isAtLatest()
    const onScroll = () => {
      atLatest = isAtLatest()
    }
    const observer = new ResizeObserver(() => {
      if (atLatest) jumpToLatest()
    })
    scroller.addEventListener('scroll', onScroll, { passive: true })
    observer.observe(scroller)
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      observer.disconnect()
    }
  }, [follow, isAtLatest, jumpToLatest])

  return (
    <>
      <div
        ref={setScroller}
        tabIndex={-1}
        className={cn(
          scrollFadeClass,
          'min-h-0 flex-1 overflow-y-auto outline-none [overflow-anchor:none]'
        )}
        {...scrollFadeAttributes(edges)}
      >
        <div ref={contentRef}>
          <div role='list' className='relative' style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => (
              <div
                key={item.key}
                ref={virtualizer.measureElement}
                data-index={item.index}
                role='listitem'
                aria-setsize={complete ? rows.length : -1}
                aria-posinset={item.index + 1}
                aria-current={item.index === selectedIndex || undefined}
                className='absolute inset-x-0 top-0'
                style={{ transform: `translateY(${item.start}px)` }}
              >
                <TranscriptRowContent
                  row={rows[item.index]}
                  search={search}
                  selected={item.index === selectedIndex}
                  onSelect={selectLine}
                  renderSpeaker={renderSpeaker}
                  gutterClass={gutterClass}
                />
              </div>
            ))}
          </div>
          {children}
          <div ref={loadMoreRef} className='flex min-h-px items-center justify-center'>
            {isLoadingMore && <Spinner className='my-3' />}
          </div>
        </div>
      </div>
      <JumpToLatest
        chatId={undefined}
        scrollElementRef={scrollRef}
        contentRef={contentRef}
        enabled={follow}
        isAtLatest={isAtLatest}
        onJump={jumpFrom}
      />
    </>
  )
}
