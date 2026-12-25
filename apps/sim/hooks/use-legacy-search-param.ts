'use client'

import { useEffect } from 'react'
import { parseAsString, useQueryStates } from 'nuqs'

const legacySearchParsers = { q: parseAsString, search: parseAsString } as const

/**
 * Org integrations, knowledge-base documents, and Admin once kept their search in `?q=`; like
 * every other list surface they now use `?search=`. Called by those surfaces so an old link
 * still opens its search: the URL is rewritten once on load, replacing the entry so Back skips
 * it, and a `search` already in the URL wins.
 */
export function useLegacySearchParam(): void {
  const [{ q, search }, setParams] = useQueryStates(legacySearchParsers, { history: 'replace' })
  useEffect(() => {
    if (q === null) return
    void setParams({ q: null, search: search ?? (q || null) })
  }, [q, search, setParams])
}
