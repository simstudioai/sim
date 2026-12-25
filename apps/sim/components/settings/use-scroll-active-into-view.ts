import { type RefObject, useEffect } from 'react'

/**
 * Scrolls a settings nav's current item (`aria-current="page"`) into view whenever `activeKey`
 * changes: a short window scrolls the nav, and the open section must never sit under its fade.
 */
export function useScrollActiveIntoView(
  containerRef: RefObject<HTMLElement | null>,
  activeKey: string
) {
  useEffect(() => {
    containerRef.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [containerRef, activeKey])
}
