'use client'

import { useCallback, useMemo } from 'react'
import { usePathname } from 'next/navigation'
import { formatDayTime } from '@/lib/core/utils/date-display'
import { getFolderPathNames } from '@/lib/folders/tree'
import { isIntegrationUsable } from '@/lib/integrations/access'
import { CONNECT_MODE } from '@/app/workspace/[workspaceId]/integrations/connect-route'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import { formatCommandShortcut } from '@/app/workspace/[workspaceId]/utils/commands'
import {
  buildConnectedAccountSearchItems,
  buildIntegrationSearchItems,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/integration-search-items'
import { SearchModal } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/search-modal'
import type {
  LogItem,
  PageActionContext,
  PageItem,
  TaskItem,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/utils'
import type { SidebarNavItemData } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/sidebar-nav-chip'
import { useWorkspaceCredentials } from '@/hooks/queries/credentials'
import { type LogFilters, useLogsList } from '@/hooks/queries/logs'
import type { WorkspaceSummary } from '@/hooks/queries/workspace'
import { useIntegrationAccess } from '@/hooks/use-integration-access'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import type { WorkflowFolder } from '@/stores/folders/types'
import { useSearchModalStore } from '@/stores/modals/search/store'
import type { WorkflowMetadata } from '@/stores/workflows/registry/types'

/** Recent runs shown in the palette's Logs section on the logs pages. */
const SEARCH_MODAL_LOG_FILTERS: LogFilters = {
  timeRange: 'All time',
  level: 'all',
  workflowIds: [],
  folderIds: [],
  triggers: [],
  searchQuery: '',
  limit: 50,
  sortBy: 'date',
  sortOrder: 'desc',
}

interface SidebarSearchModalProps {
  workspaceId: string
  workflowId: string | undefined
  workflows: readonly WorkflowMetadata[]
  folderMap: Record<string, WorkflowFolder>
  workspaces: readonly WorkspaceSummary[]
  chats: TaskItem[]
  /** The sidebar's navigation, Home first; the items with an `href` open the palette's list. */
  topNavItems: readonly SidebarNavItemData[]
  workspaceNavItems: readonly SidebarNavItemData[]
  onCreateWorkflow: () => void
  onCreateFolder: () => void
  onImportWorkflow: () => void
  /** Switches workspace the way the workspace switcher does, asking first about unsaved edits. */
  onSwitchWorkspace: (workspace: WorkspaceSummary) => void
}

/**
 * The workspace sidebar's command palette: turns the sidebar's own state into the palette's rows,
 * and queries what only the palette shows. Mounted only while the palette is open.
 */
export function SidebarSearchModal({
  workspaceId,
  workflowId,
  workflows,
  folderMap,
  workspaces,
  chats,
  topNavItems,
  workspaceNavItems,
  onCreateWorkflow,
  onCreateFolder,
  onImportWorkflow,
  onSwitchWorkspace,
}: SidebarSearchModalProps) {
  const pathname = usePathname()
  const setOpen = useSearchModalStore((state) => state.setOpen)
  const { hasEditRole, hasAdminRole } = useUserPermissionsContext()
  const { config: permissionConfig, integrationAvailability } = usePermissionConfig()
  const { getAccess: getIntegrationAccess } = useIntegrationAccess(workspaceId)

  const searchWorkflows = useMemo(
    () =>
      workflows.map((workflow) => ({
        id: workflow.id,
        name: workflow.name,
        href: `/workspace/${workspaceId}/w/${workflow.id}`,
        folderPath: getFolderPathNames(folderMap, workflow.folderId),
        isCurrent: workflow.id === workflowId,
      })),
    [workflows, folderMap, workspaceId, workflowId]
  )

  const searchWorkspaces = useMemo(
    () =>
      workspaces.map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        href: `/workspace/${workspace.id}/w`,
        isCurrent: workspace.id === workspaceId,
        logoUrl: workspace.logoUrl,
      })),
    [workspaces, workspaceId]
  )

  /** The palette opens on the sidebar's own destinations, Home first; a button-only entry is left out. */
  const destinations = useMemo(
    (): PageItem[] =>
      [...topNavItems, ...workspaceNavItems].flatMap((item) =>
        item.href
          ? [
              {
                id: item.id,
                name: item.label,
                icon: item.icon,
                href: item.href,
                shortcut: item.id === 'logs' ? formatCommandShortcut('goto-logs') : undefined,
              },
            ]
          : []
      ),
    [topNavItems, workspaceNavItems]
  )

  /**
   * Page whose registered palette commands are currently invocable. Matches
   * only routes that mount the registering component: list pages exactly, and
   * detail roots as a single path segment (deeper routes don't mount them).
   */
  const pageContext = useMemo((): PageActionContext | null => {
    if (!pathname) return null
    if (workflowId) return 'workflow'
    const base = `/workspace/${workspaceId}`
    const detailSegment = (prefix: string): string | null => {
      if (!pathname.startsWith(prefix)) return null
      const rest = pathname.slice(prefix.length)
      return rest && !rest.includes('/') ? rest : null
    }
    if (pathname === `${base}/tables`) return 'tables'
    if (detailSegment(`${base}/tables/`)) return 'tableDetail'
    if (pathname === `${base}/files`) return 'files'
    if (detailSegment(`${base}/files/`)) return 'fileDetail'
    if (pathname === `${base}/knowledge`) return 'knowledge'
    if (detailSegment(`${base}/knowledge/`)) return 'knowledgeBase'
    if (pathname === `${base}/logs`) return 'logs'
    return null
  }, [pathname, workspaceId, workflowId])

  const { data: fetchedCredentials = [] } = useWorkspaceCredentials({
    workspaceId,
    enabled: !permissionConfig.hideIntegrationsTab && pageContext !== 'workflow',
  })

  const logsPages = useLogsList(workspaceId, SEARCH_MODAL_LOG_FILTERS, {
    enabled: pageContext === 'logs',
  })
  const logs = useMemo((): LogItem[] => {
    // A disabled query still returns the pages cached on an earlier visit.
    if (pageContext !== 'logs') return []
    const rows = logsPages.data?.pages[0]?.logs ?? []
    return rows.map((log) => ({
      id: log.id,
      name: log.workflow?.name || log.jobTitle || 'Unknown workflow',
      href: log.executionId
        ? `/workspace/${workspaceId}/logs?executionId=${log.executionId}`
        : `/workspace/${workspaceId}/logs`,
      date: formatDayTime(log.createdAt),
    }))
  }, [logsPages.data, workspaceId, pageContext])

  const integrations = useMemo(
    () =>
      permissionConfig.hideIntegrationsTab
        ? []
        : buildIntegrationSearchItems(
            workspaceId,
            (blockType) => isIntegrationUsable(getIntegrationAccess(blockType)),
            (blockType) => {
              const availability = integrationAvailability.get(blockType.toLowerCase())
              if (!availability || availability.oauthAvailable) return CONNECT_MODE.oauth
              if (availability.state === 'limited') return CONNECT_MODE.serviceAccount
              return null
            }
          ),
    [
      workspaceId,
      permissionConfig.hideIntegrationsTab,
      getIntegrationAccess,
      integrationAvailability,
    ]
  )

  const connectedAccounts = useMemo(
    () =>
      permissionConfig.hideIntegrationsTab
        ? []
        : buildConnectedAccountSearchItems(fetchedCredentials, workspaceId),
    [fetchedCredentials, workspaceId, permissionConfig.hideIntegrationsTab]
  )

  const switchWorkspace = useCallback(
    (targetWorkspaceId: string) => {
      const workspace = workspaces.find((candidate) => candidate.id === targetWorkspaceId)
      if (workspace) onSwitchWorkspace(workspace)
    },
    [workspaces, onSwitchWorkspace]
  )

  return (
    <SearchModal
      onOpenChange={setOpen}
      workflows={searchWorkflows}
      workspaces={searchWorkspaces}
      chats={chats}
      logs={logs}
      integrations={integrations}
      connectedAccounts={connectedAccounts}
      destinations={destinations}
      pageContext={pageContext}
      hasEditRole={hasEditRole}
      hasAdminRole={hasAdminRole}
      onCreateWorkflow={onCreateWorkflow}
      onCreateFolder={onCreateFolder}
      onImportWorkflow={onImportWorkflow}
      onSwitchWorkspace={switchWorkspace}
    />
  )
}
