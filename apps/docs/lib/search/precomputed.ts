import 'server-only'
import { join } from 'node:path'
import { generatedJsonReader } from '@/lib/content/generated'
import type { SearchIndex, SearchPage } from '@/lib/search/types'
import { searchCatalogHash } from '@/lib/search/utils'
import generatedCatalog from '@/.content/search-catalog.json'

const pages = generatedCatalog as SearchPage[]
const pagesByUrl = new Map(pages.map((page) => [page.url, page]))
const loadIndex = generatedJsonReader(join(process.cwd(), '.content', 'search.json'), (data) => {
  const index = data as SearchIndex
  if (index.version !== 1 || index.catalogHash !== searchCatalogHash(pages))
    throw new Error('Search index does not match the documentation catalog. Run content:generate.')
  return index.entries
})

/** An immutable server-only index, generated and published with the canonical catalog. */
export function getSearchIndex() {
  return loadIndex()
}

export function getSearchPage(path: string) {
  return pagesByUrl.get(path)
}
