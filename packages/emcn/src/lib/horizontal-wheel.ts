/**
 * Final horizontal position for a wheel gesture over a row that scrolls only sideways, or null
 * when it cannot move the row. The larger of the two deltas drives it, so a mouse wheel that
 * reports only `deltaY` scrolls the row too.
 */
export function horizontalWheelPosition(
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
  deltaX: number,
  deltaY: number
): number | null {
  const maxScrollLeft = Math.max(0, scrollWidth - clientWidth)
  if (maxScrollLeft === 0) return null
  const delta = Math.abs(deltaX) >= Math.abs(deltaY) ? deltaX : deltaY
  if (delta === 0) return null
  const next = Math.max(0, Math.min(maxScrollLeft, scrollLeft + delta))
  return next === scrollLeft ? null : next
}

/**
 * Scrolls a sideways-only row (a row of chips) with any wheel, as the tab strip does. A gesture
 * that cannot move the row, at its edge or with nothing to reveal, still scrolls the page.
 */
export function bindHorizontalWheelScroll(container: HTMLElement): () => void {
  const onWheel = (event: WheelEvent) => {
    const next = horizontalWheelPosition(
      container.scrollLeft,
      container.scrollWidth,
      container.clientWidth,
      event.deltaX,
      event.deltaY
    )
    if (next === null) return
    container.scrollLeft = next
    event.preventDefault()
  }
  container.addEventListener('wheel', onWheel, { passive: false })
  return () => container.removeEventListener('wheel', onWheel)
}
