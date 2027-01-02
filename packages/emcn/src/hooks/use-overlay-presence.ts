import { useLayoutEffect } from 'react'

let openOverlays = 0

/**
 * Counts the calling component as an open overlay (a dialog, menu, popover or the command
 * palette) while it is mounted. Mount it inside the overlay's content, which unmounts when the
 * overlay closes.
 */
export function useOverlayPresence() {
  // A layout effect, so the overlay counts as open before any passive effect (a composer's
  // autofocus) in the same commit can read it.
  useLayoutEffect(() => {
    openOverlays += 1
    return () => {
      openOverlays -= 1
    }
  }, [])
}

/** Renders nothing; marks the overlay content it sits in as open. */
export function OverlayPresence() {
  useOverlayPresence()
  return null
}

/**
 * Whether a dialog, menu, popover or the command palette is open over the page. Content that
 * takes focus on its own, such as a chat composer, leaves focus where the overlay put it.
 */
export function isOverlayOpen(): boolean {
  return openOverlays > 0
}
