'use client'

import { useEffect } from 'react'
import { parseAsString, useQueryStates } from 'nuqs'

const legacySearchParsers = { q: parseAsString, search: parseAsString } as const

interface LegacySearchParamOptions {
  /** False on a surface embedded in another page, whose `q` belongs to that page. */
  enabled?: boolean
}

/**
 * Org integrations, knowledge-base documents, and Admin once kept their search in `?q=`; like
 * every other list surface they now use `?search=`. Called by those surfaces so an old link
 * still opens its search: the URL is rewritten once on load, replacing the entry so Back skips
 * it, and a `search` already in the URL wins.
 */
export function useLegacySearchParam({ enabled = true }: LegacySearchParamOptions = {}): void {
  const [{ q, search }, setParams] = useQueryStates(legacySearchParsers, { history: 'replace' })
  useEffect(() => {
    if (!enabled || q === null) return
    void setParams({ q: null, search: search ?? (q || null) })
  }, [enabled, q, search, setParams])
}
