'use client'

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import { registry } from '@sim/emcn/registry'
import { LoadMoreFooter } from '@sim/emcn/scroll-area/load-more-footer'
import { useScrollEdges } from '@sim/emcn/scroll-area/use-scroll-edges'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { PageColumn } from '@sim/emcn-platform/page-column'
import { escapeRegExp } from '@sim/utils/string'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ControlBar } from '@/app/(product)/_components/control-bar/control-bar'
import { VirtualSpacer } from '@/app/(product)/_components/workspace/resource-table/virtual-rows'
import { type TranscriptView, useTranscriptView } from '@/app/(product)/_lib/data/meetings'
import {
  dividerText,
  type LiveTranscript,
  lineKey,
  type Meeting,
  speakerName,
  TRANSCRIPT_UNAVAILABLE,
  type TranscriptRow,
} from '@/app/(product)/_lib/data/meetings-model'
import styles from '@/app/(product)/o/[organizationId]/meetings/_components/transcript/transcript.module.css'

/** A speaker's name over a line of what they said; a line alone is shorter. */
const ROW_ESTIMATE = registry.leadingSm + registry.leadingBase + registry.gapItem
const ROW_OVERSCAN = 8
/** Scrolling up by more than this stops following what is being said. */
const FOLLOW_SLACK = registry.sizeControl

interface HighlightProps {
  text: string
  search: string
}

/** The words of a line, with each search term it holds marked. */
function Highlight({ text, search }: HighlightProps) {
  const terms = search.split(/\s+/).filter(Boolean).map(escapeRegExp)
  if (!terms.length) return text
  const pattern = new RegExp(`(${terms.join('|')})`, 'gi')
  let offset = 0
  return text.split(pattern).map((part, index) => {
    const start = offset
    offset += part.length
    return index % 2 === 1 ? (
      <mark key={start} className={styles.match}>
        {part}
      </mark>
    ) : (
      part
    )
  })
}

interface TranscriptRowViewProps {
  row: TranscriptRow
  search: string
  selected: boolean
  onSelect: (seq: number) => void
}

function TranscriptRowView({ row, search, selected, onSelect }: TranscriptRowViewProps) {
  if (row.kind !== 'speech') return <p className={styles.divider}>{dividerText(row)}</p>
  const { line, speaker, time } = row
  return (
    <div
      className={styles.line}
      data-selected={selected || undefined}
      data-first={speaker ? '' : undefined}
    >
      <span className={styles.time}>
        <Button size='sm' aria-label={`Go to ${time}`} onClick={() => onSelect(line.seq)}>
          {time}
        </Button>
      </span>
      <div className={styles.words}>
        {speaker && <p className={styles.speaker}>{speaker}</p>}
        <p className={styles.text}>
          <Highlight text={line.text} search={search} />
        </p>
      </div>
    </div>
  )
}

interface TranscriptListProps {
  view: TranscriptView
  search: string
  /** The line to bring into view and mark. */
  line: number | null
  onLineSelect: (seq: number) => void
  /** Keeps to the latest line, until the reader scrolls up or picks a line to read another. */
  follow: boolean
}

/**
 * The transcript's rows, windowed in their own scroller, with what is being said after them. While
 * it follows, it stays on the latest line as lines arrive and as the room around it changes.
 */
function TranscriptList({ view, search, line, onLineSelect, follow }: TranscriptListProps) {
  const { rows, saying, microphone } = view
  const scroller = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges<HTMLDivElement>('vertical', { viewport: scroller })
  const [atLatest, setAtLatest] = useState(true)
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_ESTIMATE,
    overscan: ROW_OVERSCAN,
    getItemKey: (index) => rows[index]?.key ?? index,
    useFlushSync: false,
  })
  const selectedKey = line === null ? null : lineKey(line)
  const selectedIndex = useMemo(
    () => rows.findIndex(({ key }) => key === selectedKey),
    [rows, selectedKey]
  )
  /** The picked line the reader went back to the latest from; any other picked line holds. */
  const [releasedKey, setReleasedKey] = useState<string | null>(null)
  const held = selectedIndex >= 0 && releasedKey !== selectedKey
  const following = follow && atLatest && !held

  useEffect(() => {
    if (held) virtualizer.scrollToIndex(selectedIndex, { align: 'center' })
  }, [held, selectedIndex, virtualizer])

  // New lines, and anything taking room from the scroller, would push the latest out of view.
  useLayoutEffect(() => {
    const element = scroller.current
    if (!following || !element) return
    const pin = () => {
      element.scrollTop = element.scrollHeight
    }
    pin()
    const observer = new ResizeObserver(pin)
    observer.observe(element)
    if (element.firstElementChild) observer.observe(element.firstElementChild)
    return () => observer.disconnect()
  }, [following])

  /** The button goes once it is used, so a keyboard reader carries on from the list. */
  const jumpToLatest = (fromKeyboard: boolean) => {
    setReleasedKey(selectedKey)
    setAtLatest(true)
    if (fromKeyboard) scroller.current?.focus()
  }

  /** Choosing the line already chosen changes nothing to scroll for, so it is centered here. */
  const selectLine = (seq: number) => {
    setReleasedKey(null)
    if (seq === line && selectedIndex >= 0)
      virtualizer.scrollToIndex(selectedIndex, { align: 'center' })
    onLineSelect(seq)
  }

  const items = virtualizer.getVirtualItems()
  const spaceBefore = items[0]?.start ?? 0
  const spaceAfter = virtualizer.getTotalSize() - (items.at(-1)?.end ?? 0)

  return (
    <div className={styles.frame}>
      <div
        ref={edges}
        tabIndex={-1}
        className={styles.scroller}
        onScroll={(event) => {
          const { scrollHeight, clientHeight, scrollTop } = event.currentTarget
          setAtLatest(scrollHeight - clientHeight - scrollTop < FOLLOW_SLACK)
        }}
      >
        <PageColumn>
          <ol className={styles.rows}>
            <VirtualSpacer blockSize={spaceBefore} />
            {items.map((item) => {
              const row = rows[item.index]
              if (!row) return null
              return (
                <li
                  key={item.key}
                  ref={virtualizer.measureElement}
                  data-index={item.index}
                  aria-current={item.index === selectedIndex || undefined}
                >
                  <TranscriptRowView
                    row={row}
                    search={search}
                    selected={item.index === selectedIndex}
                    onSelect={selectLine}
                  />
                </li>
              )
            })}
            <VirtualSpacer blockSize={spaceAfter} />
          </ol>
          {saying.map(({ track, text }) => (
            <div key={track} className={styles.line} data-first='' data-saying=''>
              <span className={styles.time} />
              <div className={styles.words}>
                <p className={styles.speaker}>
                  {speakerName({ track, speakerLabel: null }, microphone)}
                </p>
                <p className={styles.text}>{text}</p>
              </div>
            </div>
          ))}
          <LoadMoreFooter state={view.loadMore} />
        </PageColumn>
      </div>
      {follow && !following && (
        <div className={styles.jump}>
          <Button
            variant='outline'
            iconLeft='I102'
            onClick={(event) => jumpToLatest(event.detail === 0)}
          >
            Jump to latest
          </Button>
        </div>
      )}
    </div>
  )
}

interface TranscriptProps {
  organizationId: string
  meeting: Meeting
  /** The line a link asked for. */
  line: number | null
  onLineChange: (line: number) => void
  /** What this Mac is hearing, where this is the meeting being recorded. */
  heard?: LiveTranscript
}

/**
 * A meeting's transcript: who said what and when, searchable for lines holding every word, with a
 * line's time as its link. A meeting this Mac is recording follows the latest line as it is heard.
 * Copy reads in the whole transcript first.
 */
export function Transcript({
  organizationId,
  meeting,
  line,
  onLineChange,
  heard,
}: TranscriptProps) {
  const [search, setSearch] = useState('')
  const query = search.trim()
  const view = useTranscriptView(organizationId, meeting, { heard, search, line })
  const clipboard = useClipboard()
  const [copyFailed, setCopyFailed] = useState(false)

  if (meeting.transcriptUnavailable)
    return <EmptyState title={TRANSCRIPT_UNAVAILABLE[meeting.transcriptUnavailable]} />
  if (!view.caughtUp) return null
  if (!view.hasLines && !view.saying.length) {
    if (view.status === 'pending') return null
    if (view.status === 'error')
      return (
        <FailureNotice message='The transcript could not be loaded.' onRetry={view.readMissing} />
      )
    return (
      <EmptyState
        title={view.inProgress ? 'Nothing transcribed yet' : 'Nothing was transcribed'}
      />
    )
  }

  const copy = async () => {
    setCopyFailed(!(await clipboard.copy({ prepare: view.readAllText })))
  }

  return (
    <div className={styles.transcript}>
      <PageColumn>
        <ControlBar
          search={
            <SearchField
              variant='quiet'
              label='Search transcript'
              placeholder='Search transcript…'
              value={search}
              onValueChange={setSearch}
            />
          }
        >
          <Button iconLeft='I006' onClick={() => void copy()}>
            {clipboard.copied ? 'Copied' : 'Copy transcript'}
          </Button>
        </ControlBar>
      </PageColumn>
      {copyFailed && (
        <FailureNotice message='The transcript could not be copied.' onRetry={() => void copy()} />
      )}
      {view.rows.length > 0 || query === '' ? (
        <TranscriptList
          view={view}
          search={query}
          line={line}
          onLineSelect={(seq) => {
            setSearch('')
            onLineChange(seq)
          }}
          follow={heard !== undefined && query === ''}
        />
      ) : (
        !view.searching && !view.missingMessage && <EmptyState title='No matching lines' />
      )}
      {view.missingMessage && (
        <FailureNotice message={view.missingMessage} onRetry={view.readMissing} />
      )}
    </div>
  )
}
