import { useLayoutEffect, useRef } from 'react'
import { useSidebarSectionsStore } from '@/stores/sidebar-sections/store'

/** The open item and the title of the section that holds it. */
interface RevealTarget {
  id: string
  title: string
}

/**
 * Builds each sidebar `Section`'s `collapse` prop, with its open state saved per title on the
 * device so a closed section stays closed across pages and reloads. `locked` holds every section
 * open on the collapsed rail. A Settings sidebar passes the `settings`
 * namespace, so its "Workspace" group and the app sidebar's "Workspace" section open and close
 * apart.
 *
 * `reveal` opens the section holding the open item once per item, so a deep link into a closed
 * section still shows its selection; closing that section again afterwards sticks.
 */
export function useSidebarSectionCollapse(
  locked: boolean,
  namespace?: 'settings',
  reveal?: RevealTarget | null
) {
  const collapsed = useSidebarSectionsStore((state) => state.collapsed)
  const setCollapsed = useSidebarSectionsStore((state) => state.setCollapsed)
  const revealedIdRef = useRef<string | null>(null)

  const keyFor = (title: string) => (namespace ? `${namespace}:${title}` : title)
  const revealKey = reveal ? keyFor(reveal.title) : null
  const revealId = reveal?.id ?? null

  useLayoutEffect(() => {
    if (!useSidebarSectionsStore.persist.hasHydrated()) {
      void useSidebarSectionsStore.persist.rehydrate()
    }
  }, [])

  useLayoutEffect(() => {
    if (!revealKey || !revealId || revealedIdRef.current === revealId) return
    if (!useSidebarSectionsStore.persist.hasHydrated()) return
    revealedIdRef.current = revealId
    if (collapsed.includes(revealKey)) setCollapsed(revealKey, false)
  }, [revealKey, revealId, collapsed, setCollapsed])

  return (title: string) => {
    const key = keyFor(title)
    return {
      open: !collapsed.includes(key),
      onOpenChange: (open: boolean) => setCollapsed(key, !open),
      locked,
    }
  }
}
