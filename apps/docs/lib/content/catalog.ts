import { readGeneratedContent } from '@/lib/content/generated'
import { flattenNavigation } from '@/lib/content/navigation'
import type { ContentCatalog, DocsPage, DocsSection } from '@/lib/content/types'

let loaded: { catalog: ContentCatalog; pagesByUrl: Map<string, DocsPage> } | undefined

function load() {
  if (!loaded) {
    const catalog = readGeneratedContent<ContentCatalog>('catalog.json')
    loaded = { catalog, pagesByUrl: new Map(catalog.pages.map((page) => [page.url, page])) }
  }
  return loaded
}

export function getPages(): DocsPage[] {
  return load().catalog.pages
}

/** Resolves only canonical catalog paths, never a remote URL or filesystem path. */
export function getPage(path: string | string[] | undefined): DocsPage | undefined {
  const url = Array.isArray(path) ? `/${path.join('/')}` : (path ?? '/')
  return load().pagesByUrl.get(url.startsWith('/') ? url : `/${url}`)
}

export function getNavigation(section: DocsSection) {
  return load().catalog.navigation[section]
}

export function getNeighbours(page: DocsPage) {
  const ordered = flattenNavigation(getNavigation(page.section))
  const index = ordered.findIndex((node) => node.url === page.url)
  return {
    previous: index > 0 ? ordered[index - 1] : undefined,
    next: index >= 0 ? ordered[index + 1] : undefined,
  }
}
