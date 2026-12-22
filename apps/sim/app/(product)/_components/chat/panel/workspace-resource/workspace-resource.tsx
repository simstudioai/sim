'use client'

import { type MouseEvent, type ReactNode, useMemo } from 'react'
import dynamic from 'next/dynamic'
import {
  TabUrlState,
  useTabSearch,
} from '@/app/(product)/_components/chat/panel/workspace-resource/tab-url-state'
import styles from '@/app/(product)/_components/chat/panel/workspace-resource/workspace-resource.module.css'
import { AccessBoundary } from '@/app/(product)/_components/workspace/access-required/access-boundary'
import { EmbeddedWorkspacePages } from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import { WorkspaceSession } from '@/app/(product)/_components/workspace/workspace-session/workspace-session'
import type { PlatformResource } from '@/app/(product)/_lib/data/models/chat'

/** The workspace's realtime socket, only for the pages that show presence or edit together. */
export const WorkspaceRealtime = dynamic(
  () => import('@/app/(product)/_lib/data/realtime').then((module) => module.WorkspaceRealtime),
  { ssr: false }
)

const FileView = dynamic(
  () =>
    import('@/app/(product)/_components/workspace/files/file-view/file-view').then(
      (module) => module.FileView
    ),
  { ssr: false }
)

const TableRoute = dynamic(
  () =>
    import('@/app/(product)/_components/workspace/tables/table-route/table-route').then(
      (module) => module.TableRoute
    ),
  { ssr: false }
)

const KnowledgeBase = dynamic(
  () =>
    import('@/app/(product)/_components/workspace/knowledge/knowledge-base/knowledge-base').then(
      (module) => module.KnowledgeBase
    ),
  { ssr: false }
)

const WorkflowResource = dynamic(
  () =>
    import('@/app/(product)/_components/chat/panel/workspace-resource/workflow-resource').then(
      (module) => module.WorkflowResource
    ),
  { ssr: false }
)

const LogResource = dynamic(
  () =>
    import('@/app/(product)/_components/chat/panel/workspace-resource/log-resource').then(
      (module) => module.LogResource
    ),
  { ssr: false }
)

const FolderResource = dynamic(
  () =>
    import('@/app/(product)/_components/chat/panel/workspace-resource/folder-resource').then(
      (module) => module.FolderResource
    ),
  { ssr: false }
)

interface WorkspaceResourceProps {
  resource: PlatformResource
  workspaceId: string
}

/** One record's view, as its workspace page shows it. */
export function ResourceView({ resource, workspaceId }: WorkspaceResourceProps) {
  switch (resource.type) {
    case 'file':
      return (
        <AccessBoundary
          workspaceId={workspaceId}
          configKey='hideFilesTab'
          current='files'
          layout='canvas'
        >
          <WorkspaceRealtime>
            <FileView
              key={resource.id}
              workspaceId={workspaceId}
              fileId={resource.id}
              stream={resource.stream}
            />
          </WorkspaceRealtime>
        </AccessBoundary>
      )
    case 'table':
      return (
        <AccessBoundary
          workspaceId={workspaceId}
          configKey='hideTablesTab'
          current='tables'
          layout='canvas'
        >
          <WorkspaceRealtime>
            <TableRoute key={resource.id} workspaceId={workspaceId} tableId={resource.id} />
          </WorkspaceRealtime>
        </AccessBoundary>
      )
    case 'knowledgebase':
      return (
        <AccessBoundary
          workspaceId={workspaceId}
          configKey='hideKnowledgeBaseTab'
          current='knowledge'
          layout='fill'
        >
          <KnowledgeBase
            key={resource.id}
            workspaceId={workspaceId}
            knowledgeBaseId={resource.id}
          />
        </AccessBoundary>
      )
    case 'workflow':
      return (
        <WorkflowResource key={resource.id} workspaceId={workspaceId} workflowId={resource.id} />
      )
    case 'log':
      return (
        <LogResource
          key={resource.id}
          workspaceId={workspaceId}
          logId={resource.id}
          executionId={resource.executionId}
        />
      )
    case 'folder':
      return <FolderResource key={resource.id} workspaceId={workspaceId} folderId={resource.id} />
    default:
      return null
  }
}

/**
 * A plain click on a link to one of this app's pages, handed to `onNavigate` instead of the window.
 * A modified click, a download, a link to another window, another origin or an API route, and a
 * link within the page keep the browser's behavior.
 */
function keepLinkInTab(event: MouseEvent<HTMLElement>, onNavigate: (href: string) => void) {
  if (event.defaultPrevented || event.button !== 0) return
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null
  if (!(link instanceof HTMLAnchorElement) || link.hasAttribute('download')) return
  if ((link.target && link.target !== '_self') || link.getAttribute('href')?.startsWith('#')) return
  const url = new URL(link.href)
  if (url.origin !== window.location.origin || url.pathname.startsWith('/api/')) return
  event.preventDefault()
  onNavigate(`${url.pathname}${url.search}`)
}

/** The tab's navigation for the pages inside it: their pushes, and the tab's query string. */
function TabNavigation({
  onNavigate,
  children,
}: {
  onNavigate: (href: string) => void
  children: ReactNode
}) {
  const search = useTabSearch()
  const navigation = useMemo(() => ({ push: onNavigate, search }), [onNavigate, search])
  return <EmbeddedWorkspacePages navigation={navigation}>{children}</EmbeddedWorkspacePages>
}

interface WorkspaceTabProps {
  /**
   * Where the tab shows a page or record the pages inside it open, by link or by command. Without it
   * those leave the chat, as a record's own tab has always done.
   */
  onNavigate?: (href: string) => void
  /** The query string the tab opens on. */
  search?: string
  children: ReactNode
}

/**
 * Workspace pages inside a chat panel tab: the same views their workspace pages show, without the
 * workspace's heading and tabs, with URL state of their own.
 */
export function WorkspaceTab({ onNavigate, search, children }: WorkspaceTabProps) {
  return (
    <div
      className={styles.resource}
      onClickCapture={onNavigate && ((event) => keepLinkInTab(event, onNavigate))}
    >
      <WorkspaceSession mode='live'>
        <TabUrlState initial={search}>
          {onNavigate ? (
            <TabNavigation onNavigate={onNavigate}>{children}</TabNavigation>
          ) : (
            <EmbeddedWorkspacePages>{children}</EmbeddedWorkspacePages>
          )}
        </TabUrlState>
      </WorkspaceSession>
    </div>
  )
}

/**
 * A workspace resource inside a chat panel tab. Loaded per tab, so a chat that never opens one
 * never downloads these views.
 */
export function WorkspaceResource({ resource, workspaceId }: WorkspaceResourceProps) {
  return (
    <WorkspaceTab>
      <ResourceView resource={resource} workspaceId={workspaceId} />
    </WorkspaceTab>
  )
}
