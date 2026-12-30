'use client'

import { useSyncExternalStore } from 'react'
import { cn, PanelResizer } from '@sim/emcn'
import { useSidebarResize } from '@/app/workspace/[workspaceId]/w/components/sidebar/hooks'
import { SIDEBAR_WIDTH } from '@/stores/constants'
import { getMaxSidebarWidth } from '@/stores/sidebar/store'

const EDGE_CLASS = 'absolute top-0 right-0 bottom-0 z-20 hidden w-2 translate-x-1/2 md:block'

function subscribeToViewport(onChange: () => void) {
  window.addEventListener('resize', onChange)
  return () => window.removeEventListener('resize', onChange)
}

const readMaxWidth = () => Math.round(getMaxSidebarWidth(window.innerWidth))
const serverMaxWidth = () => SIDEBAR_WIDTH.MAX

interface SidebarEdgeProps {
  collapsed: boolean
  onExpand: () => void
}

/**
 * The right edge of the workspace and organization sidebars: a {@link PanelResizer} while open,
 * and while collapsed a pointer-only strip that expands it (the rail's Expand sidebar button is
 * the keyboard path). It owns the width subscription, so a committed width re-renders only this
 * edge, not the whole sidebar.
 */
export function SidebarEdge({ collapsed, onExpand }: SidebarEdgeProps) {
  const { handlePointerDown, handleStep, sidebarWidth } = useSidebarResize()
  const maxWidth = useSyncExternalStore(subscribeToViewport, readMaxWidth, serverMaxWidth)

  if (collapsed) {
    return <div aria-hidden className={cn(EDGE_CLASS, 'cursor-e-resize')} onClick={onExpand} />
  }
  return (
    <PanelResizer
      aria-label='Resize sidebar'
      value={sidebarWidth}
      aria-valuemin={SIDEBAR_WIDTH.MIN}
      aria-valuemax={maxWidth}
      onStep={handleStep}
      onPointerDown={handlePointerDown}
      className={EDGE_CLASS}
    />
  )
}
