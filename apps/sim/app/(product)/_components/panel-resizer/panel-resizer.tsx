'use client'

import { type RefObject, useEffect, useRef } from 'react'
import styles from '@/app/(product)/_components/panel-resizer/panel-resizer.module.css'

/** The widest a panel may grow, as a multiple of its default width (docs/platform-brief.md L645). */
const MAX_RATIO = 1.5
const KEY_STEP = 16

/** Where a width lands when the panel's own inline size is not what lays it out. */
interface PanelLayout {
  apply: (width: number) => void
  reset: () => void
}

interface PanelResizerProps {
  /** Names the edge for assistive technology, such as "Resize sidebar". */
  label: string
  /** The width is remembered per browser under this key. */
  storageKey: string
  /** The panel being resized; the width it first lays out at is its minimum. */
  panel: () => HTMLElement | null
  /** The panel's side the edge sits on: a sidebar's end, a right panel's start. */
  side: 'start' | 'end'
  /** Lays a width out elsewhere, such as the shell's sidebar column; the panel's inline size otherwise. */
  layout?: PanelLayout
}

interface ResizeState {
  panel: () => HTMLElement | null
  layout?: PanelLayout
  handle: RefObject<HTMLDivElement | null>
  /** The panel's default width, measured before any stored width applies. */
  min: number
}

function readStored(key: string) {
  try {
    const stored = Number(window.localStorage.getItem(key))
    return Number.isFinite(stored) && stored > 0 ? stored : null
  } catch {
    return null
  }
}

function store(key: string, width: number) {
  try {
    window.localStorage.setItem(key, String(Math.round(width)))
  } catch {}
}

function describe(state: ResizeState, width: number) {
  const handle = state.handle.current
  if (!handle) return
  handle.setAttribute('aria-valuemin', String(Math.round(state.min)))
  handle.setAttribute('aria-valuemax', String(Math.round(state.min * MAX_RATIO)))
  handle.setAttribute('aria-valuenow', String(Math.round(width)))
}

/** Sets the panel's width, held between its default width and half again as wide. */
function applyWidth(state: ResizeState, width: number) {
  const element = state.panel()
  if (!element) return
  if (!state.min) state.min = element.getBoundingClientRect().width
  if (!state.min) return
  const next = Math.min(state.min * MAX_RATIO, Math.max(state.min, width))
  if (state.layout) state.layout.apply(next)
  else element.style.setProperty('inline-size', `${next}px`)
  describe(state, next)
  return next
}

function resetWidth(state: ResizeState, element: HTMLElement) {
  if (state.layout) state.layout.reset()
  else element.style.removeProperty('inline-size')
  state.min = 0
}

/**
 * A panel's resize edge (docs/platform-brief.md L645–647): the pointer becomes a resize cursor and
 * the edge line fades to Sim blue while pointed at or dragged. The default width is the minimum;
 * the panel grows to half again as wide, the arrow keys move the edge too, and the width is
 * remembered per browser. The caller places the edge over its panel's boundary.
 */
export function PanelResizer({ label, storageKey, panel, side, layout }: PanelResizerProps) {
  const handle = useRef<HTMLDivElement>(null)
  const state = useRef<ResizeState>({ panel, layout, handle, min: 0 })
  state.current.panel = panel
  state.current.layout = layout

  useEffect(() => {
    const current = state.current
    const element = current.panel()
    if (!element) return
    current.min = element.getBoundingClientRect().width
    describe(current, current.min)
    const stored = readStored(storageKey)
    if (stored) applyWidth(current, stored)
    return () => resetWidth(current, element)
  }, [storageKey])

  return (
    <div
      ref={handle}
      role='separator'
      aria-orientation='vertical'
      aria-label={label}
      tabIndex={0}
      className={styles.handle}
      onPointerDown={(event) => {
        const element = state.current.panel()
        if (!element || event.button !== 0) return
        event.preventDefault()
        const bounds = element.getBoundingClientRect()
        const widthAt = (clientX: number) =>
          side === 'end' ? clientX - bounds.left : bounds.right - clientX
        const target = event.currentTarget
        target.setPointerCapture(event.pointerId)
        target.dataset.dragging = ''
        const move = (moveEvent: PointerEvent) =>
          applyWidth(state.current, widthAt(moveEvent.clientX))
        const end = (endEvent: PointerEvent) => {
          const width = applyWidth(state.current, widthAt(endEvent.clientX))
          if (width) store(storageKey, width)
          delete target.dataset.dragging
          target.removeEventListener('pointermove', move)
          target.removeEventListener('pointerup', end)
          target.removeEventListener('pointercancel', end)
        }
        target.addEventListener('pointermove', move)
        target.addEventListener('pointerup', end)
        target.addEventListener('pointercancel', end)
      }}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        const width = state.current.panel()?.getBoundingClientRect().width
        if (!width) return
        event.preventDefault()
        const outward = (event.key === 'ArrowRight') === (side === 'end')
        const next = applyWidth(state.current, width + (outward ? KEY_STEP : -KEY_STEP))
        if (next) store(storageKey, next)
      }}
    />
  )
}
