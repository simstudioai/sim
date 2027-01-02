'use client'

import dynamic from 'next/dynamic'

const loadSearchModal = () =>
  import(
    '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/sidebar-search-modal'
  )

/**
 * The workspace command palette, loaded on demand. It carries cmdk and the integration catalog
 * (with every integration's icon), none of which the sidebar shows until the palette opens, so
 * they stay out of every workspace page's first load.
 */
export const SearchModal = dynamic(() => loadSearchModal().then((m) => m.SidebarSearchModal), {
  ssr: false,
})

/** Starts the palette's download; the sidebar calls it once it mounts. */
export function prefetchSearchModal() {
  loadSearchModal().catch(() => {})
}
