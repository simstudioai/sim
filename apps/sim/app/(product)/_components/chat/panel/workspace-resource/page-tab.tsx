'use client'

import { useCallback } from 'react'
import dynamic from 'next/dynamic'
import { workspacePath } from '@/lib/navigation/paths'
import {
  ResourceView,
  WorkspaceRealtime,
  WorkspaceTab,
} from '@/app/(product)/_components/chat/panel/workspace-resource/workspace-resource'
import {
  isWorkspaceSettingsKey,
  type WorkspaceSettingsKey,
} from '@/app/(product)/_lib/data/workspace-settings'
import { withRunListView } from '@/app/(product)/_lib/workspace-views'

/** The Workflows list reads the viewer's permissions, which its route's layout provides. */
const WorkspacePermissions = dynamic(
  () =>
    import('@/app/(product)/_lib/data/workflows').then(
      (module) => module.WorkspacePermissionsProvider
    ),
  { ssr: false }
)

const WorkflowsRoute = dynamic(
  () =>
    import('@/app/(product)/_components/workspace/workflows/workflows-route/workflows-route').then(
      (module) => module.WorkflowsRoute
    ),
  { ssr: false }
)

const TableList = dynamic(
  () =>
    import('@/app/(product)/_components/workspace/tables/table-list/table-list').then(
      (module) => module.TableList
    ),
  { ssr: false }
)

const FileBrowser = dynamic(
  () =>
    import('@/app/(product)/_components/workspace/files/file-browser/file-browser').then(
      (module) => module.FileBrowser
    ),
  { ssr: false }
)

const LiveRuns = dynamic(
  () =>
    import('@/app/(product)/_components/workspace/logs/live-runs/live-runs').then(
      (module) => module.LiveRuns
    ),
  { ssr: false }
)

const LiveRun = dynamic(
  () =>
    import('@/app/(product)/_components/workspace/logs/live-run/live-run').then(
      (module) => module.LiveRun
    ),
  { ssr: false }
)

const LiveWorkspaceSettingsIndex = dynamic(
  () =>
    import(
      '@/app/(product)/_components/workspace/settings/workspace-settings/workspace-settings'
    ).then((module) => module.LiveWorkspaceSettingsIndex),
  { ssr: false }
)

const LiveWorkspaceSettings = dynamic(
  () =>
    import(
      '@/app/(product)/_components/workspace/settings/workspace-settings/workspace-settings'
    ).then((module) => module.LiveWorkspaceSettings),
  { ssr: false }
)

const WorkspaceSettingsSection = dynamic(
  () =>
    import(
      '@/app/(product)/_components/workspace/settings/workspace-settings-section/workspace-settings-section'
    ).then((module) => module.WorkspaceSettingsSection),
  { ssr: false }
)

/**
 * The Logs Trigger filter's integrations are read from the trigger registry on the Logs page's
 * server, which a tab has no part in; the tab's filter offers the core triggers.
 */
const NO_INTEGRATION_TRIGGERS: readonly [] = []
const NO_SUBPATH: readonly string[] = []

/** The resource kind a record on each page opens as, in the view a chat's own tab gives it. */
const RECORD_KINDS = { workflows: 'workflow', tables: 'table', files: 'file', logs: 'log' } as const
type RecordPage = keyof typeof RECORD_KINDS

function isRecordPage(segment: string | undefined): segment is RecordPage {
  return segment !== undefined && Object.hasOwn(RECORD_KINDS, segment)
}

/** A workspace page, or one record or Settings section in it, that a tab shows. */
type PageLocation =
  | { page: RecordPage; record?: string; search: string }
  | { page: 'settings'; section?: WorkspaceSettingsKey; search: string }

/** The segments of a workspace path, or null when one is not a valid escape. */
function pathSegments(path: string) {
  try {
    return path
      .split('/')
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment))
  } catch {
    return null
  }
}

/**
 * Which of this workspace's pages an address opens, or null for one a tab does not show: another
 * workspace, a page past a record (such as a run's snapshot) or a page outside the workspace.
 */
function locate(workspaceId: string, href: string): PageLocation | null {
  const url = new URL(href, window.location.origin)
  const base = workspacePath(workspaceId, '')
  if (url.origin !== window.location.origin || !url.pathname.startsWith(base)) return null
  const segments = pathSegments(url.pathname.slice(base.length))
  if (!segments || segments.length > 2) return null
  const [page, id] = segments
  if (page === 'settings') {
    if (!id) return { page, search: url.search }
    return isWorkspaceSettingsKey(id) ? { page, section: id, search: url.search } : null
  }
  return isRecordPage(page) ? { page, record: id, search: url.search } : null
}

/** The view a location shows, as its workspace route renders it. */
function PageView({ workspaceId, location }: { workspaceId: string; location: PageLocation }) {
  if (location.page === 'settings')
    return location.section ? (
      <LiveWorkspaceSettings workspaceId={workspaceId} section={location.section}>
        <WorkspaceSettingsSection
          section={location.section}
          workspaceId={workspaceId}
          subpath={NO_SUBPATH}
        />
      </LiveWorkspaceSettings>
    ) : (
      <LiveWorkspaceSettingsIndex workspaceId={workspaceId} />
    )
  const { page, record } = location
  if (page === 'logs')
    return record ? (
      <LiveRun
        workspaceId={workspaceId}
        executionId={record}
        back={{
          href: withRunListView(
            workspacePath(workspaceId, 'logs'),
            Object.fromEntries(new URLSearchParams(location.search))
          ),
          label: 'Logs',
        }}
      />
    ) : (
      <LiveRuns workspaceId={workspaceId} integrationTriggers={NO_INTEGRATION_TRIGGERS} />
    )
  if (record)
    return (
      <ResourceView
        resource={{ id: record, type: RECORD_KINDS[page], title: '' }}
        workspaceId={workspaceId}
      />
    )
  return (
    <WorkspaceRealtime>
      {page === 'workflows' ? (
        <WorkspacePermissions workspaceId={workspaceId}>
          <WorkflowsRoute workspaceId={workspaceId} />
        </WorkspacePermissions>
      ) : page === 'tables' ? (
        <TableList workspaceId={workspaceId} />
      ) : (
        <FileBrowser workspaceId={workspaceId} />
      )}
    </WorkspaceRealtime>
  )
}

interface WorkspacePageTabProps {
  workspaceId: string
  /** What the tab shows, as its workspace URL: a page, or a record or section in it. */
  href: string
  /** Shows another of the workspace's pages or records in the tab. */
  onNavigate: (href: string) => void
}

/**
 * One of a workspace's pages inside a chat panel tab, filling the tab as its route fills the
 * workspace (docs/platform-brief.md L555). A record, folder or section the page opens shows in the
 * same tab; an address the tab cannot show opens in a new window, so the chat stays where it is.
 * Loaded once a page is chosen, so a chat that never opens one never downloads these views.
 */
export function WorkspacePageTab({ workspaceId, href, onNavigate }: WorkspacePageTabProps) {
  const open = useCallback(
    (next: string) => {
      if (locate(workspaceId, next)) onNavigate(next)
      else window.open(next, '_blank', 'noopener,noreferrer')
    },
    [workspaceId, onNavigate]
  )
  const location = locate(workspaceId, href)
  if (!location) return null
  return (
    <WorkspaceTab key={href} onNavigate={open} search={location.search}>
      <PageView workspaceId={workspaceId} location={location} />
    </WorkspaceTab>
  )
}
