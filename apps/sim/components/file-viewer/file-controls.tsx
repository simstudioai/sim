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
import styles from '@/components/file-viewer/file-controls.module.css'

/** `start` moves through the file and scales it; `end` acts on it, beside the host's own actions. */
type FileControlsSide = 'start' | 'end'

interface FileControlsHost {
  slots: Record<FileControlsSide, HTMLElement | null>
  setSlot: Record<FileControlsSide, (slot: HTMLElement | null) => void>
  hasStart: boolean
  /** Counts a set of start controls in; what it returns counts them out. */
  claimStart: () => () => void
}

const FileControlsContext = createContext<FileControlsHost | null>(null)

/**
 * Lets an open file put its own controls in its host's one control bar, so no viewer draws a toolbar
 * line of its own. A host wraps the viewer and the bar in this and places a {@link FileControlsSlot}
 * per side; under a host without one the controls are not drawn.
 */
export function FileControlsProvider({ children }: { children: ReactNode }) {
  const [start, setStart] = useState<HTMLElement | null>(null)
  const [end, setEnd] = useState<HTMLElement | null>(null)
  const [startCount, setStartCount] = useState(0)
  const claimStart = useCallback(() => {
    setStartCount((count) => count + 1)
    return () => setStartCount((count) => count - 1)
  }, [])
  const hasStart = startCount > 0
  const host = useMemo<FileControlsHost>(
    () => ({
      slots: { start, end },
      setSlot: { start: setStart, end: setEnd },
      hasStart,
      claimStart,
    }),
    [start, end, hasStart, claimStart]
  )
  return <FileControlsContext.Provider value={host}>{children}</FileControlsContext.Provider>
}

/** Whether the open file has controls for the bar's start, so a bar keeps no empty room there. */
export function useHasStartControls(): boolean {
  return useContext(FileControlsContext)?.hasStart ?? false
}

/** Where the open file's controls for one side go. They become the bar's own items. */
export function FileControlsSlot({ side }: { side: FileControlsSide }) {
  const host = useContext(FileControlsContext)
  return <div ref={host?.setSlot[side]} className={styles.slot} />
}

/** The open file's controls for one side of its host's control bar. */
export function FileControls({ side, children }: { side: FileControlsSide; children: ReactNode }) {
  const host = useContext(FileControlsContext)
  const claimStart = side === 'start' ? host?.claimStart : undefined
  useLayoutEffect(() => claimStart?.(), [claimStart])
  const slot = host?.slots[side]
  return slot ? createPortal(children, slot) : null
}
