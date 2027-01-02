/**
 * The one route table for workspace resources: every in-app path that names a resource is built
 * and parsed here, so the chat panel, the full pages and the API's `webUrl`s can never disagree
 * about where a resource lives. Types use the chat's resource vocabulary (`knowledgebase`,
 * `filefolder`), plus `skill`, which has a page but no panel tab.
 */

interface ResourceRoute {
  /** The path below `/workspace/{id}/` for a resource id, with its query when it carries one. */
  build: (id: string) => { segments: string[]; query?: Record<string, string> }
  /**
   * The resource id a path below `/workspace/{id}/` names, and how many of its leading segments
   * are the route (the rest are the location inside the resource), or null when it names none.
   */
  parse: (segments: string[], search: URLSearchParams) => { id: string; depth: number } | null
}

/**
 * `/{section}/{id}`: the resource's page is its own route segment. `reserved` are the section's
 * static pages (`knowledge/review`, `skills/new`), which name no resource.
 */
function segmentRoute(section: string, reserved: readonly string[] = []): ResourceRoute {
  return {
    build: (id) => ({ segments: [section, id] }),
    parse: ([head, id]) =>
      head === section && id && !reserved.includes(id) ? { id, depth: 2 } : null,
  }
}

/** `/{section}?{key}={id}`: the resource is a list page opened at it. */
function queryRoute(section: string, key: string): ResourceRoute {
  return {
    build: (id) => ({ segments: [section], query: id ? { [key]: id } : undefined }),
    parse: ([head], search) => {
      const id = search.get(key)
      return head === section && id ? { id, depth: 1 } : null
    },
  }
}

/**
 * `/{section}`: a workspace has one of the resource (its dashboard), so the page names no id and
 * no path parses back to one.
 */
function singletonRoute(section: string): ResourceRoute {
  return { build: () => ({ segments: [section] }), parse: () => null }
}

/**
 * Parsed in declaration order, so `file` (`files/{id}`) is tried before `filefolder`
 * (`files?folderId=`) and a file's page carrying a stray `folderId` still reads as the file.
 */
const RESOURCE_ROUTES = {
  workflow: segmentRoute('w'),
  table: segmentRoute('tables'),
  knowledgebase: segmentRoute('knowledge', ['review']),
  file: segmentRoute('files'),
  filefolder: queryRoute('files', 'folderId'),
  log: queryRoute('logs', 'executionId'),
  test: segmentRoute('tests'),
  integration: segmentRoute('integrations', ['connected']),
  task: segmentRoute('chat'),
  skill: segmentRoute('skills', ['new']),
  dashboard: singletonRoute('dashboards'),
} as const satisfies Record<string, ResourceRoute>

export type WorkspaceResourceType = keyof typeof RESOURCE_ROUTES

const ROUTE_TYPES = Object.keys(RESOURCE_ROUTES) as WorkspaceResourceType[]

/** A place in the workspace UI: a resource, and optionally somewhere inside it. */
export interface WorkspaceResourceLocation {
  workspaceId: string
  type: WorkspaceResourceType
  id: string
  /** Path segments below the resource's page, such as a knowledge base's document id. */
  subpath?: readonly string[]
  /** The location's own query string, without `?` (a document's chunk search, a table's sort). */
  query?: string
}

/** Whether a kind has a page in the workspace UI. */
export function isWorkspaceResourceType(kind: string): kind is WorkspaceResourceType {
  return Object.hasOwn(RESOURCE_ROUTES, kind)
}

/** Builds the in-app path for a workspace resource location. */
export function workspaceResourcePath(location: WorkspaceResourceLocation): string {
  const { segments, query } = RESOURCE_ROUTES[location.type].build(location.id)
  const path = ['workspace', location.workspaceId, ...segments, ...(location.subpath ?? [])]
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/')
  const search = new URLSearchParams(query)
  for (const [key, value] of new URLSearchParams(location.query)) search.append(key, value)
  const queryString = search.toString()
  return `/${path}${queryString ? `?${queryString}` : ''}`
}

/** Builds the absolute browser URL for a workspace resource location. */
export function workspaceResourceWebUrl(
  baseUrl: string,
  location: WorkspaceResourceLocation
): string {
  return new URL(workspaceResourcePath(location), baseUrl).toString()
}

/**
 * Parses an in-app href (absolute, or a path from `/`) back into the resource location it names,
 * or null when it names no resource (a list page, settings, anything outside a workspace). The
 * route's own query key (`folderId`, `executionId`) is consumed; the rest is the location's query.
 */
export function matchWorkspaceResourcePath(href: string): WorkspaceResourceLocation | null {
  const trimmed = href.trim()
  if (!trimmed.startsWith('/') && !/^https?:\/\//i.test(trimmed)) return null
  let url: URL
  let segments: string[]
  try {
    url = new URL(trimmed, 'http://in-app.invalid')
    segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  } catch {
    return null
  }
  const [root, workspaceId, ...rest] = segments
  if (root !== 'workspace' || !workspaceId) return null
  for (const type of ROUTE_TYPES) {
    const route = RESOURCE_ROUTES[type]
    const search = new URLSearchParams(url.search)
    const match = route.parse(rest, search)
    if (!match) continue
    for (const key of Object.keys(route.build(match.id).query ?? {})) search.delete(key)
    const subpath = rest.slice(match.depth)
    const query = search.toString()
    return {
      workspaceId,
      type,
      id: match.id,
      ...(subpath.length > 0 ? { subpath } : {}),
      ...(query ? { query } : {}),
    }
  }
  return null
}
