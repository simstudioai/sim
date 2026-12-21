import { workspacePath } from '@/lib/navigation/paths'
import type { PlatformMode } from '@/app/(product)/_lib/data/mode'
import { platformHref } from '@/app/(product)/_lib/navigation'

/**
 * The workspace's pages, in tab order (docs/platform-brief.md L563–571, L625): Workflows, Tables,
 * Files, Knowledge bases, Logs, Teammates and Settings, with the data modes Platform serves each
 * from. A page with no live adapter yet is fixture-only; a page built on live data alone has no
 * fixtures.
 */
export const WORKSPACE_TABS = [
  { section: 'workflows', label: 'Workflows', modes: ['live'] },
  { section: 'tables', label: 'Tables', modes: ['live'] },
  { section: 'files', label: 'Files', modes: ['live'] },
  { section: 'knowledge', label: 'Knowledge bases', modes: ['live'] },
  { section: 'logs', label: 'Logs', modes: ['fixture', 'live'] },
  { section: 'teammates', label: 'Teammates', modes: ['live'] },
  { section: 'settings', label: 'Settings', modes: ['fixture', 'live'] },
] as const satisfies readonly {
  section: string
  label: string
  modes: readonly PlatformMode[]
}[]

export type WorkspaceTab = (typeof WORKSPACE_TABS)[number]['section']

/** The tabs a server in `mode` serves, in order. */
export function workspaceTabs(mode: PlatformMode) {
  return WORKSPACE_TABS.filter((tab) => (tab.modes as readonly PlatformMode[]).includes(mode))
}

/**
 * The page a workspace opens on: the first tab the server's data serves, Workflows on live data as
 * legacy does and Logs on example data.
 */
function workspaceHome(mode: PlatformMode): WorkspaceTab {
  return workspaceTabs(mode)[0].section
}

/** The page a workspace opens on for a server's data, linked directly so no redirect sits in between. */
export function workspaceHomePath(workspaceId: string, mode: PlatformMode) {
  return workspacePath(workspaceId, workspaceHome(mode))
}

/**
 * Where a workspace's bare URL redirects: its home page, keeping the query it was opened with on
 * live data and the scenario query on example data.
 */
export function workspaceRootHref(workspaceId: string, mode: PlatformMode, query: URLSearchParams) {
  const home = workspaceHomePath(workspaceId, mode)
  if (mode === 'fixture') return platformHref(home, query)
  return query.size ? `${home}?${query}` : home
}

/** The workspace a path is under, and the record it shows, if any. */
export function workspaceLocation(pathname: string) {
  const [, root, id, , detail] = pathname.split('/')
  if (root !== 'workspace' || !id) return null
  try {
    return { id: decodeURIComponent(id), detail }
  } catch {
    return null
  }
}
