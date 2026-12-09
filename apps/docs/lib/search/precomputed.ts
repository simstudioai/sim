import 'server-only'
import { readGeneratedContent } from '@/lib/content/generated'
import type { SearchIndex, SearchPage } from '@/lib/search/types'
import { searchCatalogHash } from '@/lib/search/utils'
import generatedCatalog from '@/.content/search-catalog.json'

const pages = generatedCatalog as SearchPage[]
const pagesByUrl = new Map(pages.map((page) => [page.url, page]))
let index: SearchIndex | undefined

/** An immutable server-only index, generated and published with the canonical catalog. */
export function getSearchIndex() {
  if (!index) {
    const loaded = readGeneratedContent<SearchIndex>('search.json')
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
