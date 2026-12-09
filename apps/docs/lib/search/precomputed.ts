import 'server-only'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { SearchIndex, SearchPage } from '@/lib/search/types'
import { searchCatalogHash } from '@/lib/search/utils'
import generatedCatalog from '@/.content/search-catalog.json'

/**
 * Read on first use, never imported: bundled as a module, the ~55 MB index becomes `JSON.parse` of
 * one giant string literal that peaks above 5 GB and stalls a serverless cold start. Keep the path
 * a literal so file tracing ships only this file.
 */
const SEARCH_INDEX_PATH = path.join(process.cwd(), '.content', 'search.json')

const pages = generatedCatalog as SearchPage[]
const pagesByUrl = new Map(pages.map((page) => [page.url, page]))
let index: SearchIndex | undefined

/** An immutable server-only index, generated and published with the canonical catalog. */
export function getSearchIndex() {
  if (!index) {
    const loaded = JSON.parse(readFileSync(SEARCH_INDEX_PATH, 'utf8')) as SearchIndex
    if (loaded.version !== 1 || loaded.catalogHash !== searchCatalogHash(pages))
      throw new Error(
        'Search index does not match the documentation catalog. Run content:generate.'
      )
    index = loaded
  }
  return index.entries
}

export function getSearchPage(path: string) {
  return pagesByUrl.get(path)
}
