'use client'

import type { ReactNode } from 'react'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { FileControlsSlot, useHasStartControls } from '@/components/file-viewer/file-controls'

interface FileControlBarProps {
  /** How the file is shown, which leads its own controls. */
  view?: ReactNode
  children?: ReactNode
}

/**
 * An open file's one control bar: on the left how it is shown, then the file's own controls (its
 * find, contents, pages, zoom, sheet), and `children`, what the page offers on it, on the right. It draws
 * nothing for a file with none of them.
 */
export function FileControlBar({ view, children }: FileControlBarProps) {
  const hasStart = useHasStartControls()
  if (!hasStart && !view && !children) return null
  return (
    <ControlBar
      start={
        (view || hasStart) && (
          <>
            {view}
            <FileControlsSlot side='start' />
          </>
        )
      }
    >
      {children}
    </ControlBar>
  )
}
