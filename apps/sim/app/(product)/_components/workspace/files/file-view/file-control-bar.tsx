'use client'

import type { ReactNode } from 'react'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { FileControlsSlot, useHasStartControls } from '@/components/file-viewer/file-controls'

/**
 * An open file's one control bar: the file's own controls (its pages, its zoom, its sheet) on the
 * left, and `children`, the page's actions, on the right. It draws nothing for a file with neither.
 */
export function FileControlBar({ children }: { children?: ReactNode }) {
  const hasStart = useHasStartControls()
  if (!hasStart && !children) return null
  return <ControlBar leading={hasStart && <FileControlsSlot side='start' />}>{children}</ControlBar>
}
