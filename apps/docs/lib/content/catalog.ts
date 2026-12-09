import { readFileSync } from 'node:fs'
import path from 'node:path'
import { flattenNavigation } from '@/lib/content/navigation'
import type { ContentCatalog, DocsPage, DocsSection } from '@/lib/content/types'

/**
 * Read on first use, never imported: bundled as a module, the ~48 MB catalog becomes `JSON.parse`
 * of one giant string literal that peaks around 4 GB and stalls a serverless cold start. Keep the
 * path a literal so file tracing ships only this file.
 */
const CATALOG_PATH = path.join(process.cwd(), '.content', 'catalog.json')

let loaded: { catalog: ContentCatalog; pagesByUrl: Map<string, DocsPage> } | undefined

function load() {
  if (!loaded) {
    const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf8')) as ContentCatalog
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
