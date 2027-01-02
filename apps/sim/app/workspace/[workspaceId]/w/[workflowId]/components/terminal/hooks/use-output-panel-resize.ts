import { useCallback, useRef } from 'react'
import { type PanelResizerKey, stepPanelSize } from '@sim/emcn'
import { useDragResize } from '@/hooks/use-drag-resize'
import { OUTPUT_PANEL_WIDTH, TERMINAL_BLOCK_COLUMN_WIDTH } from '@/stores/constants'
import { useTerminalStore } from '@/stores/terminal'

/** Widest the output panel may be: the terminal less the logs column it overlays. */
function getMaxOutputPanelWidth(terminalWidth: number): number {
  return Math.max(OUTPUT_PANEL_WIDTH.MIN, terminalWidth - TERMINAL_BLOCK_COLUMN_WIDTH)
}

/**
 * Handles the terminal output panel drag-resize with zero React renders
 * during the drag. `--output-panel-width` is written to `.terminal-container`
 * (which both the output panel and its sibling logs column inherit from) — a
 * scoped style recalc rather than a whole-document one on `:root`. The
 * terminal rect is re-read per frame (rAF-aligned, before the write), so the
 * clamp stays correct even if the terminal resizes mid-drag. The final width
 * is committed to the store (one re-render + one localStorage write) when the
 * drag ends.
 *
 * @returns The handle's pointer-down and arrow-key handlers and its width
 */
export function useOutputPanelResize() {
  const outputPanelWidth = useTerminalStore((s) => s.outputPanelWidth)
  const setOutputPanelWidth = useTerminalStore((s) => s.setOutputPanelWidth)
  const terminalElRef = useRef<HTMLElement | null>(null)

  const getTerminalElement = useCallback(() => {
    terminalElRef.current = document.querySelector<HTMLElement>('.terminal-container')
    return terminalElRef.current
  }, [])

  const computeOutputPanelWidth = useCallback((ev: PointerEvent) => {
    const terminalEl = terminalElRef.current
    if (!terminalEl) return null
    const terminalRect = terminalEl.getBoundingClientRect()
    const newWidth = terminalRect.right - ev.clientX
    const maxWidth = terminalRect.width - TERMINAL_BLOCK_COLUMN_WIDTH
    return Math.max(OUTPUT_PANEL_WIDTH.MIN, Math.min(newWidth, maxWidth))
  }, [])

  /** Null before the terminal mounts. */
  const getMaxWidth = (): number | null => {
    const terminalEl = getTerminalElement()
    return terminalEl ? getMaxOutputPanelWidth(terminalEl.getBoundingClientRect().width) : null
  }

  const { handlePointerDown } = useDragResize({
    cursor: 'ew-resize',
    cssVar: '--output-panel-width',
    getTarget: getTerminalElement,
    compute: computeOutputPanelWidth,
    commit: setOutputPanelWidth,
  })

  /** The handle sits on the panel's left edge, so moving it left widens the panel. */
  const handleStep = (key: PanelResizerKey) => {
    const max = getMaxWidth()
    if (max === null) return
    const current = useTerminalStore.getState().outputPanelWidth
    setOutputPanelWidth(
      stepPanelSize(key, current, { min: OUTPUT_PANEL_WIDTH.MIN, max, grows: 'left' })
    )
  }

  return {
    handlePointerDown,
    handleStep,
    width: outputPanelWidth,
    minWidth: OUTPUT_PANEL_WIDTH.MIN,
    getMaxWidth,
  }
}
