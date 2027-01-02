'use client'

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react'
import { createPortal } from 'react-dom'

interface FileControlsHost {
  slot: HTMLElement | null
  setSlot: (slot: HTMLElement | null) => void
  hasControls: boolean
  /** The slot starts the host's bar, so the first control's glyph sits on the content edge. */
  leadsBar: boolean
  /** Counts a set of controls in; what it returns counts them out. */
  claim: () => () => void
}

const FileControlsContext = createContext<FileControlsHost | null>(null)

interface FileControlsProviderProps {
  /** Whether the {@link FileControlsSlot} is the first thing in the host's bar. */
  leadsBar?: boolean
  children: ReactNode
}

/**
 * Lets an open file put its page and zoom controls in its host's bar instead of a toolbar line of
 * its own. A host wraps the viewer and its bar in this and places a {@link FileControlsSlot}; with
 * no host, a viewer keeps its own toolbar.
 */
export function FileControlsProvider({ leadsBar = false, children }: FileControlsProviderProps) {
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const [count, setCount] = useState(0)
  const claim = useCallback(() => {
    setCount((current) => current + 1)
    return () => setCount((current) => current - 1)
  }, [])
  const host = useMemo<FileControlsHost>(
    () => ({ slot, setSlot, hasControls: count > 0, leadsBar, claim }),
    [slot, count, leadsBar, claim]
  )
  return <FileControlsContext.Provider value={host}>{children}</FileControlsContext.Provider>
}

/** Whether the open file has controls for the host's bar, so the bar keeps no empty room. */
export function useHasFileControls(): boolean {
  return useContext(FileControlsContext)?.hasControls ?? false
}

/** The first control's `edge`: `'start'` when the slot starts its host's bar. */
export function useFileControlsEdge(): 'start' | undefined {
  return useContext(FileControlsContext)?.leadsBar ? 'start' : undefined
}

/** Whether a host bar takes the open file's controls. */
export function useFileControlsHosted(): boolean {
  return useContext(FileControlsContext) !== null
}

/** Where the open file's controls go in the host's bar. It adds no box of its own. */
export function FileControlsSlot() {
  const host = useContext(FileControlsContext)
  return <div ref={host?.setSlot} className='contents' />
}

interface FileControlsProps {
  children: ReactNode
}

/** The open file's controls, drawn in the host's {@link FileControlsSlot}. */
export function FileControls({ children }: FileControlsProps) {
  const host = useContext(FileControlsContext)
  const claim = host?.claim
  useLayoutEffect(() => claim?.(), [claim])
  return host?.slot ? createPortal(children, host.slot) : null
}
