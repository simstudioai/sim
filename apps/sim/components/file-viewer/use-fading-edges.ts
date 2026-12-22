import { useEffect } from 'react'
import { useScrollEdges } from '@sim/emcn/scroll-area/use-scroll-edges'

/**
 * Fades a viewer's scroller at its top and bottom while more of the file hides there, for one its
 * viewer already holds as an element. A scroller held by a ref takes `useScrollEdges` as its own.
 */
export function useFadingEdges(scroller: HTMLElement | null) {
  const edges = useScrollEdges<HTMLElement>()
  useEffect(() => edges(scroller), [edges, scroller])
}
