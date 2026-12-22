'use client'

import { createContext, type ReactNode, useContext, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import styles from '@/components/file-viewer/file-controls.module.css'

/** `start` moves through the file and scales it; `end` acts on it, beside the host's own actions. */
type FileControlsSide = 'start' | 'end'

interface FileControlsHost {
  slots: Record<FileControlsSide, HTMLElement | null>
  setSlot: Record<FileControlsSide, (slot: HTMLElement | null) => void>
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
  const host = useMemo<FileControlsHost>(
    () => ({ slots: { start, end }, setSlot: { start: setStart, end: setEnd } }),
    [start, end]
  )
  return <FileControlsContext.Provider value={host}>{children}</FileControlsContext.Provider>
}

/** Where the open file's controls for one side go. They become the bar's own items. */
export function FileControlsSlot({ side }: { side: FileControlsSide }) {
  const host = useContext(FileControlsContext)
  return <div ref={host?.setSlot[side]} className={styles.slot} />
}

/** The open file's controls for one side of its host's control bar. */
export function FileControls({ side, children }: { side: FileControlsSide; children: ReactNode }) {
  const slot = useContext(FileControlsContext)?.slots[side]
  return slot ? createPortal(children, slot) : null
}
