import { type PanelResizerKey, stepPanelSize } from '@sim/emcn'
import { useDragResize } from '@/hooks/use-drag-resize'
import { useHydrated } from '@/hooks/use-hydrated'
import { CONTENT_WINDOW_GAP, PANEL_WIDTH } from '@/stores/constants'
import { usePanelStore } from '@/stores/panel'

/**
 * Computes the clamped panel width for a pointer position. The maximum is
 * floored at the minimum so a narrow viewport can never invert the clamp
 * and force the panel below {@link PANEL_WIDTH.MIN}.
 */
function computePanelWidth(ev: PointerEvent): number | null {
  if (isPanelOverlaid()) return null
  const newWidth = window.innerWidth - CONTENT_WINDOW_GAP - ev.clientX
  return Math.min(Math.max(newWidth, PANEL_WIDTH.MIN), getMaxPanelWidth())
}

function getMaxPanelWidth(): number {
  return Math.max(PANEL_WIDTH.MIN, window.innerWidth * PANEL_WIDTH.MAX_PERCENTAGE)
}

/** On narrow layouts the panel overlays the canvas and keeps a fixed width. */
function isPanelOverlaid(): boolean {
  const panel = getPanelContainer()
  return Boolean(panel && getComputedStyle(panel).position === 'absolute')
}

/** The `.panel-container` element sizes itself from `--panel-width`. */
function getPanelContainer(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.panel-container')
}

/**
 * Handles panel drag-resize with zero React renders during the drag. The
 * `--panel-width` variable is written to `.panel-container` (a scoped style
 * recalc) rather than `:root` (a whole-document recalc), and the final width
 * is committed to the store (one re-render + one localStorage write) when the
 * drag ends.
 *
 * @returns The handle's pointer-down and arrow-key handlers, its value and bounds
 */
export function usePanelResize() {
  const panelWidth = usePanelStore((s) => s.panelWidth)
  const setPanelWidth = usePanelStore((s) => s.setPanelWidth)

  const { handlePointerDown } = useDragResize({
    cursor: 'ew-resize',
    cssVar: '--panel-width',
    getTarget: getPanelContainer,
    compute: computePanelWidth,
    commit: (width) => {
      if (!isPanelOverlaid()) setPanelWidth(width)
    },
    onStart: () => getPanelContainer() !== null && !isPanelOverlaid(),
  })

  /** The handle sits on the panel's left edge, so moving it left widens the panel. */
  const handleStep = (key: PanelResizerKey) => {
    if (isPanelOverlaid()) return
    const current = usePanelStore.getState().panelWidth
    setPanelWidth(
      stepPanelSize(key, current, { min: PANEL_WIDTH.MIN, max: getMaxPanelWidth(), grows: 'left' })
    )
  }

  /** Defaults until hydrated: the server has neither the persisted width nor the viewport. */
  const hydrated = useHydrated()

  return {
    handlePointerDown,
    handleStep,
    width: hydrated ? panelWidth : PANEL_WIDTH.DEFAULT,
    minWidth: PANEL_WIDTH.MIN,
    maxWidth: hydrated ? getMaxPanelWidth() : PANEL_WIDTH.DEFAULT,
  }
}
