import { useCallback, useEffect, useRef } from 'react'
import { type PanelResizerKey, stepPanelSize } from '@sim/emcn'
import { SIDEBAR_WIDTH } from '@/stores/constants'
import { getMaxSidebarWidth, useSidebarStore } from '@/stores/sidebar/store'

/**
 * Handles sidebar drag-resize with zero React renders during the drag.
 *
 * Architecture (confirmed industry best-practice for resize handles):
 *
 * pointerdown  → capture the pointer on the handle (so move/up keep arriving
 *                even when the cursor leaves the window or crosses an iframe)
 * pointermove  → write --sidebar-width to `.sidebar-shell-outer` (the element
 *                that sizes the rail) inside a requestAnimationFrame callback.
 *                Scoping the variable to that subtree keeps the style recalc
 *                local; writing it to `:root` instead forces a whole-document
 *                recalc (~150x slower on a large canvas).
 * pointerup    → cancel any pending RAF, tear down, persist final width to
 *                Zustand once (writes the authoritative `:root` value for
 *                on-demand readers), then drop the scoped override
 *
 * The drag is torn down by `pointerup`, `pointercancel`, or window `blur`, so an
 * interrupted gesture (release outside the window, alt-tab, context menu, the OS
 * stealing focus) can never leave the body cursor and selection lock stuck. A
 * single-flight guard prevents
 * stacking listeners across rapid presses, and unmounting mid-drag finalizes it
 * the same way a release does — persisting the last width and dropping the
 * scoped override — which matters because `.sidebar-shell-outer` lives in the
 * workspace chrome and outlives the sidebar, so a stranded override would
 * otherwise win over the committed `:root` value.
 */
export function useSidebarResize() {
  const sidebarWidth = useSidebarStore((s) => s.sidebarWidth)
  const setSidebarWidth = useSidebarStore((s) => s.setSidebarWidth)
  const teardownRef = useRef<(() => void) | null>(null)

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (teardownRef.current) return

      const handle = e.currentTarget
      const pointerId = e.pointerId
      const shell = document.querySelector<HTMLElement>('.sidebar-shell-outer')
      const target = shell ?? document.documentElement
      target.setAttribute('data-resizing', '')
      document.body.style.cursor = 'ew-resize'
      document.body.style.userSelect = 'none'
      handle.setPointerCapture?.(pointerId)

      let rafId: number | null = null
      let lastWidth: number | null = null

      const onPointerMove = (ev: PointerEvent) => {
        const max = getMaxSidebarWidth(window.innerWidth)
        const clamped = Math.min(Math.max(ev.clientX, SIDEBAR_WIDTH.MIN), max)
        lastWidth = clamped
        if (rafId !== null) cancelAnimationFrame(rafId)
        rafId = requestAnimationFrame(() => {
          target.style.setProperty('--sidebar-width', `${clamped}px`)
          rafId = null
        })
      }

      const cleanup = () => {
        if (rafId !== null) {
          cancelAnimationFrame(rafId)
          rafId = null
        }
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
        if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId)
        document.removeEventListener('pointermove', onPointerMove)
        document.removeEventListener('pointerup', endDrag)
        document.removeEventListener('pointercancel', endDrag)
        window.removeEventListener('blur', endDrag)
        teardownRef.current = null
      }

      function endDrag() {
        cleanup()
        if (lastWidth !== null) {
          setSidebarWidth(lastWidth)
          if (target !== document.documentElement) target.style.removeProperty('--sidebar-width')
        }
        target.removeAttribute('data-resizing')
      }

      teardownRef.current = endDrag
      document.addEventListener('pointermove', onPointerMove)
      document.addEventListener('pointerup', endDrag)
      document.addEventListener('pointercancel', endDrag)
      window.addEventListener('blur', endDrag)
    },
    [setSidebarWidth]
  )

  useEffect(() => () => teardownRef.current?.(), [])

  /** The edge handle's arrow and Home/End keys, clamped to the bounds a drag keeps. */
  const handleStep = useCallback(
    (key: PanelResizerKey) => {
      setSidebarWidth(
        stepPanelSize(key, useSidebarStore.getState().sidebarWidth, {
          min: SIDEBAR_WIDTH.MIN,
          max: getMaxSidebarWidth(window.innerWidth),
          grows: 'right',
        })
      )
    },
    [setSidebarWidth]
  )

  return { handlePointerDown, handleStep, sidebarWidth }
}
