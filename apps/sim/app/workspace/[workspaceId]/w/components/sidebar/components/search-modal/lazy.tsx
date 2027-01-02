'use client'

import dynamic from 'next/dynamic'

const loadSearchModal = () =>
  import('@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/sidebar-search-modal')

/**
 * The workspace command palette, loaded on demand. It carries cmdk and the integration catalog
 * (with every integration's icon), none of which the sidebar shows until the palette opens, so
 * they stay out of every workspace page's first load.
 */
export const SearchModal = dynamic(() => loadSearchModal().then((m) => m.SidebarSearchModal), {
  ssr: false,
})

/**
 * Starts the palette's download once the browser is idle, so it never competes with the page's
 * first data fetches. The sidebar calls it once it mounts; the returned cancel is its cleanup.
 */
export function prefetchSearchModal() {
  const load = () => {
    loadSearchModal().catch(() => {})
  }
  if (typeof window.requestIdleCallback === 'function') {
    const handle = window.requestIdleCallback(load, { timeout: 5000 })
    return () => window.cancelIdleCallback(handle)
  }
  const handle = window.setTimeout(load, 2000)
  return () => window.clearTimeout(handle)
}
