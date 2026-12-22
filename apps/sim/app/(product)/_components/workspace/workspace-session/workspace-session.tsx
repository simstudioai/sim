'use client'

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { PlatformMode } from '@/app/(product)/_lib/data/mode'

/**
 * What a reader changes in a workspace during one product session: how far each list was read.
 * Nothing leaves the browser tab, and a new fixture scenario starts a fresh session.
 */
function useSessionState() {
  const revealed = useRef<Map<string, number> | null>(null)
  revealed.current ??= new Map()
  const scrolled = useRef<Map<string, number> | null>(null)
  scrolled.current ??= new Map()
  /** The list most recently left, so a record's Back link restores only the list it came from. */
  const lastLeft = useRef<string | null>(null)
  /** Where Back, Forward or a record's Back link is returning, until that page restores its position. */
  const historyTarget = useRef<string | null>(null)
  /** The record a list scrolls to when the reader returns, after stepping records in its details. */
  const reveal = useRef<RevealTarget | null>(null)
  useEffect(() => {
    const onHistoryStep = () => {
      historyTarget.current = window.location.pathname
    }
    // For a destination rendered after the event; one rendered inside it is caught by `window.event`.
    window.addEventListener('popstate', onHistoryStep, { capture: true })
    return () => window.removeEventListener('popstate', onHistoryStep, { capture: true })
  }, [])
  return {
    scrolled: scrolled.current,
    lastLeft,
    historyTarget,
    reveal,
    revealed: revealed.current,
  }
}

interface RevealTarget {
  /** The list's path. */
  list: string
  recordId: string
  /** The record's row, once the returning list renders it. */
  row: HTMLElement | null
}

const Session = createContext<ReturnType<typeof useSessionState> | null>(null)

const DataMode = createContext<PlatformMode>('fixture')

interface WorkspaceSessionProps {
  /** Where this server's workspace data comes from, which decides the tabs it serves. */
  mode: PlatformMode
  children: ReactNode
}

export function WorkspaceSession({ mode, children }: WorkspaceSessionProps) {
  const state = useSessionState()
  return (
    <DataMode.Provider value={mode}>
      <Session.Provider value={state}>{children}</Session.Provider>
    </DataMode.Provider>
  )
}

/** Whether the workspace pages read example or live data on this server. */
export function useWorkspaceDataMode() {
  return useContext(DataMode)
}

function useSession() {
  const session = useContext(Session)
  if (!session) throw new Error('Workspace pages render inside the workspace layout')
  return session
}

/** How many records a paged list shows, remembered so Back returns to the same reading position. */
export function useRevealedCount(key: string, pageSize: number) {
  const { revealed } = useSession()
  const [count, setCount] = useState(() => revealed.get(key) ?? pageSize)
  const [shownKey, setShownKey] = useState(key)
  if (shownKey !== key) {
    setShownKey(key)
    setCount(revealed.get(key) ?? pageSize)
  }
  const more = useCallback(() => {
    setCount((current) => {
      const next = current + pageSize
      revealed.set(key, next)
      return next
    })
  }, [key, pageSize, revealed])
  return [count, more] as const
}

/**
 * A page's reading position in the shell's scroller: recorded while the page shows, restored when
 * Back, Forward or a link back returns to it. A new visit starts at the top. With `content`, the
 * page holds still and the scroller is the one its content brings, such as a bounded table's rows,
 * found once that content is ready.
 */
export function useScrollMemory<T extends HTMLElement>(content?: { ready: boolean }) {
  const { scrolled, historyTarget, lastLeft, reveal } = useSession()
  const node = useRef<T>(null)
  const within = content !== undefined
  const ready = content?.ready ?? true
  useLayoutEffect(() => {
    const path = window.location.pathname
    const scroller = '[data-scroll-axis="vertical"]'
    const viewport = within
      ? node.current?.querySelector<HTMLElement>(scroller)
      : node.current?.closest<HTMLElement>(scroller)
    if (!viewport || !ready) return
    const target = reveal.current?.list === path ? reveal.current : null
    if (target) reveal.current = null
    // The router renders a Back or Forward inside the popstate dispatch, before later listeners run.
    const traversal = window.event?.type === 'popstate'
    if (historyTarget.current === path || traversal) {
      historyTarget.current = null
      const top = scrolled.get(path) ?? 0
      // Tells the shell, whose reset runs after this, that the page places itself.
      viewport.dataset.restoredScroll = path
      // After the router's own scroll into view for a link, and before the first paint.
      requestAnimationFrame(() => {
        viewport.scrollTop = top
        target?.row?.scrollIntoView({ block: 'nearest' })
      })
    } else {
      scrolled.set(path, 0)
    }
    // Removed as the page leaves, so the scroller's clamp to the next page never overwrites it.
    const record = () => scrolled.set(path, viewport.scrollTop)
    viewport.addEventListener('scroll', record, { passive: true })
    return () => {
      viewport.removeEventListener('scroll', record)
      lastLeft.current = path
    }
  }, [historyTarget, lastLeft, reveal, scrolled, within, ready])
  return node
}

/**
 * For a record's details that step to other records in place: names the record the list reveals,
 * scrolled to the nearest edge, when the reader returns to it, so the list follows the selection
 * while ArrowUp and ArrowDown step runs.
 */
export function useRevealOnReturn() {
  const { reveal } = useSession()
  return useCallback(
    (recordId: string) => {
      const path = window.location.pathname
      reveal.current = { list: path.slice(0, path.lastIndexOf('/')), recordId, row: null }
    },
    [reveal]
  )
}

/**
 * The record this list reveals as the reader returns to it, read once as the list mounts, so a
 * windowed list keeps that row mounted for `useRevealRow` wherever it sits.
 */
export function useRevealedRecord() {
  const { reveal } = useSession()
  const [recordId] = useState(() => {
    const target = reveal.current
    if (!target || typeof window === 'undefined') return null
    return target.list === window.location.pathname ? target.recordId : null
  })
  return recordId
}

/** A list row's ref: the row a returning list reveals, when it is the record last stepped to. */
export function useRevealRow(recordId: string) {
  const { reveal } = useSession()
  return useCallback(
    (row: HTMLElement | null) => {
      const target = reveal.current
      if (target?.recordId === recordId && target.list === window.location.pathname)
        reveal.current = { ...target, row }
    },
    [reveal, recordId]
  )
}

/** A record's Back link: the list it came from restores its reading position, as Back does. */
export function useListReturn() {
  const { historyTarget, lastLeft } = useSession()
  return () => {
    const path = window.location.pathname
    const list = path.slice(0, path.lastIndexOf('/'))
    if (lastLeft.current === list) historyTarget.current = list
  }
}

function noSubscription() {
  return () => {}
}

/** The viewer's zone once hydrated; the server and the first client render agree on UTC. */
export function useViewerTimeZone() {
  return useSyncExternalStore(
    noSubscription,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    () => 'UTC'
  )
}
