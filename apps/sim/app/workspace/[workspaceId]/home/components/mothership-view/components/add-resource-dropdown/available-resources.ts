import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { formatRelativeTime } from '@sim/utils/formatting'
import { noop } from '@sim/utils/helpers'
import { isBrowserAgentAvailable } from '@/lib/browser-agent/transport'
import { formatDayTime } from '@/lib/core/utils/date-display'
import { subscribeDesktopPreferences } from '@/lib/desktop'
import { isIntegrationUsable } from '@/lib/integrations/access'
import { isTerminalAvailable } from '@/lib/terminal/transport'
import type { AvailableItem } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/add-resource-dropdown/resource-folder-tree'
import {
  byResourceMenuOrder,
  getResourceConfig,
} from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-registry'
import type { MothershipResourceType } from '@/app/workspace/[workspaceId]/home/types'
import { useFeatureFlag } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'
import { listIntegrationsByPopularity } from '@/blocks/integration-matcher'
import { useWorkspaceDashboard } from '@/hooks/queries/dashboards'
import { useFolders } from '@/hooks/queries/folders'
import { useKnowledgeBasesQuery } from '@/hooks/queries/kb/knowledge'
import { useLogsList } from '@/hooks/queries/logs'
import { useMothershipChats } from '@/hooks/queries/mothership-chats'
import { useTablesList } from '@/hooks/queries/tables'
import { useWorkflowTests } from '@/hooks/queries/workflow-tests'
import { useWorkflows } from '@/hooks/queries/workflows'
import { useWorkspaceFileFolders } from '@/hooks/queries/workspace-file-folders'
import { useWorkspaceFilePickerOptions } from '@/hooks/queries/workspace-files'
import { useIntegrationAccess } from '@/hooks/use-integration-access'

/**
 * Placeholder id for the Browser launcher row. It never names a resource: the
 * page the desktop app creates becomes the browser tab, keyed by its own id.
 */
export const BROWSER_LAUNCHER_ID = 'browser'

/** Placeholder id for the Terminal launcher row; the shell the desktop app opens becomes the tab. */
export const TERMINAL_LAUNCHER_ID = 'terminal'

/**
 * Families the chat composer cannot attach: they open as resource tabs but have no chat
 * context. Sim reads a test through its file, `tests/<name>.test.js`.
 */
export const COMPOSER_EXCLUDED_TYPES: readonly MothershipResourceType[] = ['test']

export interface AvailableItemsByType {
  type: MothershipResourceType
  items: AvailableItem[]
}

/**
 * Table and knowledge-base folder hierarchies. Chat also offers these as folder
 * mentions, while the resource tab picker uses them only for navigation.
 */
export interface StructureFolders {
  table: AvailableItem[]
  knowledgebase: AvailableItem[]
}

export interface AvailableResources {
  groups: AvailableItemsByType[]
  structureFolders: StructureFolders
  /**
   * True while enabled and at least one list has yet to produce data. Callers
   * that act on "no candidates" must check this first — an empty result during
   * hydration means "not known yet", not "no match".
   */
  isHydrating: boolean
}

/** One workspace's lists, which can fail one by one. */
interface WorkspaceResources extends AvailableResources {
  /** True while enabled and at least one list failed to load. */
  isError: boolean
  /** Re-reads the lists that failed. */
  retry: () => void
}

interface UseAvailableResourcesOptions {
  /** Chat can attach every folder family, so these lists also gate mention hydration. */
  includeFolderMentions?: boolean
  /**
   * Skips the underlying list queries and the group construction they feed
   * while `false`, returning a stable empty result. Menus pass their own open
   * state so a closed one costs nothing; the lists fetch on first open.
   *
   * Note this only defers the lists nothing else on the surface already needs —
   * the mothership tab bar independently resolves tab names from the workflow,
   * table, knowledge-base, and folder lists, so those stay warm there.
   */
  enabled?: boolean
  /**
   * Resource types to omit from the result. Must be referentially stable
   * (a module constant) — it keys the group memo.
   */
  excludeTypes?: readonly MothershipResourceType[]
  /**
   * The text the menu is filtering by, as typed. Files are not listed whole — a workspace can
   * hold far more than a menu can show — so without a query the file family holds the most
   * recently updated files, and once the typing settles, the server's ranked matches for it
   * anywhere in the workspace (by name, word, fuzzy match, or folder path). Those carry the
   * query as `matchedQuery`, and a caller keeps them as they are (`isServerMatchFor`) while it
   * filters the other families — and files still answering an older query — by substring.
   */
  fileSearch?: string
}

/** Stable identity for the disabled result, so downstream memos never bust. */
const NO_RESOURCE_GROUPS: AvailableItemsByType[] = []

const LOG_DROPDOWN_LIMIT = 50

/** How many of the most recently updated files a menu offers before anything is typed. */
const RECENT_FILE_LIMIT = 100

const LOG_DROPDOWN_FILTERS = {
  timeRange: 'All time' as const,
  level: 'all',
  workflowIds: [] as string[],
  folderIds: [] as string[],
  triggers: [] as string[],
  searchQuery: '',
  limit: LOG_DROPDOWN_LIMIT,
  sortBy: 'date' as const,
  sortOrder: 'desc' as const,
}

export function useAvailableResources(
  workspaceId: string,
  options?: UseAvailableResourcesOptions
): WorkspaceResources {
  const dashboardsEnabled = useFeatureFlag('dashboards')
  const testsEnabled = useFeatureFlag('workflow-tests')
  const enabled = options?.enabled ?? true
  const excludeTypes = options?.excludeTypes
  const browserAvailable = useSyncExternalStore(
    subscribeDesktopPreferences,
    isBrowserAgentAvailable,
    () => false
  )
  const terminalAvailable = useSyncExternalStore(
    subscribeDesktopPreferences,
    isTerminalAvailable,
    () => false
  )
  // Destructured without `= []` defaults on purpose: a literal default allocates a
  // fresh array every render while `data` is undefined (exactly the disabled state),
  // which would bust the group memo below on every render. Undefined is stable.
  const workflowsQuery = useWorkflows(workspaceId, {
    enabled: enabled && Boolean(workspaceId),
  })
  const tablesQuery = useTablesList(workspaceId, 'active', {
    enabled: enabled && Boolean(workspaceId),
  })
  const dashboardQuery = useWorkspaceDashboard(workspaceId, {
    enabled: enabled && dashboardsEnabled && !excludeTypes?.includes('dashboard'),
  })
  const testsQuery = useWorkflowTests(workspaceId, {
    enabled: enabled && testsEnabled && !excludeTypes?.includes('test'),
  })
  const {
    files,
    matchedQuery: fileMatchedQuery,
    isPending: filesPending,
  } = useWorkspaceFilePickerOptions(workspaceId, options?.fileSearch ?? '', {
    limit: RECENT_FILE_LIMIT,
    enabled,
  })
  const knowledgeBasesQuery = useKnowledgeBasesQuery(workspaceId, {
    enabled: enabled && Boolean(workspaceId),
  })
  const foldersQuery = useFolders(workspaceId, {
    enabled: enabled && Boolean(workspaceId),
  })
  const tableFoldersQuery = useFolders(workspaceId, {
    enabled: enabled && Boolean(workspaceId) && !excludeTypes?.includes('table'),
    resourceType: 'table',
  })
  const knowledgeBaseFoldersQuery = useFolders(workspaceId, {
    enabled: enabled && Boolean(workspaceId) && !excludeTypes?.includes('knowledgebase'),
    resourceType: 'knowledge_base',
  })
  const fileFoldersQuery = useWorkspaceFileFolders(workspaceId, 'active', {
    enabled: enabled && Boolean(workspaceId),
  })
  const tasksQuery = useMothershipChats(workspaceId, {
    enabled: enabled && Boolean(workspaceId),
  })
  const integrationsIncluded = !excludeTypes?.includes('integration')
  const integrationAccess = useIntegrationAccess(workspaceId, {
    enabled: enabled && integrationsIncluded,
  })
  const { getAccess: getIntegrationAccess } = integrationAccess

  /**
   * Only integrations the workspace can use now: the server drops a mention of
   * one its policy restricts or whose OAuth this deployment has not configured.
   */
  const usableIntegrations = useMemo(
    () =>
      listIntegrationsByPopularity().filter((integration) =>
        isIntegrationUsable(getIntegrationAccess(integration.blockType))
      ),
    [getIntegrationAccess]
  )
  const logsQuery = useLogsList(workspaceId, LOG_DROPDOWN_FILTERS, {
    enabled: enabled && Boolean(workspaceId),
  })
  const { data: workflows, isPending: workflowsPending } = workflowsQuery
  const { data: tables, isPending: tablesPending } = tablesQuery
  const { data: dashboardData, isPending: dashboardsPending } = dashboardQuery
  const { data: tests, isPending: testsPending } = testsQuery
  const { data: knowledgeBases, isPending: knowledgeBasesPending } = knowledgeBasesQuery
  const { data: folders, isPending: foldersPending } = foldersQuery
  const { data: tableFolders, isPending: tableFoldersPending } = tableFoldersQuery
  const { data: knowledgeBaseFolders, isPending: knowledgeBaseFoldersPending } =
    knowledgeBaseFoldersQuery
  const { data: fileFolders, isPending: fileFoldersPending } = fileFoldersQuery
  const { data: tasks, isPending: tasksPending } = tasksQuery
  const { data: logsData, isPending: logsPending } = logsQuery
  const logs = useMemo(() => (logsData?.pages ?? []).flatMap((page) => page.logs), [logsData])

  /**
   * Keyed off `isPending` rather than `data === undefined` so a failed list
   * settles to "not hydrating" — an errored query must not block the caller
   * forever.
   *
   * Chat includes table and knowledge-base folders as candidates. Its Enter
   * handling must wait for those lists too, or an unresolved mention can submit.
   */
  const isHydrating =
    enabled &&
    Boolean(workspaceId) &&
    (workflowsPending ||
      tablesPending ||
      filesPending ||
      (dashboardsEnabled && !excludeTypes?.includes('dashboard') && dashboardsPending) ||
      (testsEnabled && !excludeTypes?.includes('test') && testsPending) ||
      knowledgeBasesPending ||
      foldersPending ||
      (options?.includeFolderMentions &&
        ((!excludeTypes?.includes('table') && tableFoldersPending) ||
          (!excludeTypes?.includes('knowledgebase') && knowledgeBaseFoldersPending))) ||
      fileFoldersPending ||
      tasksPending ||
      logsPending ||
      (integrationsIncluded && integrationAccess.isPending))

  const listQueries = [
    workflowsQuery,
    tablesQuery,
    dashboardQuery,
    testsQuery,
    knowledgeBasesQuery,
    foldersQuery,
    tableFoldersQuery,
    knowledgeBaseFoldersQuery,
    fileFoldersQuery,
    tasksQuery,
    logsQuery,
  ]
  /** A failed list makes the menu say why over a `Try again` row, never read as empty. */
  const isError =
    enabled &&
    Boolean(workspaceId) &&
    (listQueries.some((query) => query.isError) ||
      (integrationsIncluded && Boolean(integrationAccess.availabilityError)))
  const { availabilityError, refetchAvailability } = integrationAccess
  const retryRef = useRef(noop)
  useEffect(() => {
    retryRef.current = () => {
      for (const query of listQueries) if (query.isError) void query.refetch()
      if (availabilityError) refetchAvailability()
    }
  }, [listQueries, availabilityError, refetchAvailability])
  /** Re-reads only the lists that failed; stable, so the result memo below holds. */
  const retry = useCallback(() => retryRef.current(), [])

  const groups = useMemo(() => {
    if (!enabled) return NO_RESOURCE_GROUPS
    const excluded = new Set<MothershipResourceType>(excludeTypes ?? [])
    if (!dashboardsEnabled) excluded.add('dashboard')
    if (!testsEnabled) excluded.add('test')
    const groups: AvailableItemsByType[] = [
      {
        type: 'workflow' as const,
        items: (workflows ?? []).map((w) => ({
          id: w.id,
          name: w.name,
          folderId: w.folderId ?? null,
          sortOrder: w.sortOrder,
        })),
      },
      {
        type: 'folder' as const,
        items: (folders ?? []).map((f) => ({
          id: f.id,
          name: f.name,
          parentId: f.parentId ?? null,
          sortOrder: f.sortOrder,
        })),
      },
      {
        type: 'table' as const,
        items: (tables ?? []).map((t) => ({
          id: t.id,
          name: t.name,
          folderId: t.folderId ?? null,
        })),
      },
      {
        type: 'dashboard' as const,
        items: dashboardData?.dashboard
          ? [{ id: dashboardData.dashboard.id, name: dashboardData.dashboard.name, folderId: null }]
          : [],
      },
      {
        type: 'test' as const,
        items: (tests ?? []).map((test) => ({ id: test.name, name: test.title, folderId: null })),
      },
      {
        type: 'file' as const,
        items: (files ?? []).map((f) => ({
          id: f.id,
          name: f.name,
          folderId: f.folderId ?? null,
          ...(fileMatchedQuery ? { matchedQuery: fileMatchedQuery } : {}),
        })),
      },
      {
        type: 'filefolder' as const,
        items: (fileFolders ?? []).map((f) => ({
          id: f.id,
          name: f.name,
          parentId: f.parentId ?? null,
        })),
      },
      {
        type: 'knowledgebase' as const,
        items: (knowledgeBases ?? []).map((kb) => ({
          id: kb.id,
          name: kb.name,
          folderId: kb.folderId ?? null,
        })),
      },
      {
        type: 'integration' as const,
        items: usableIntegrations.map((integration) => ({
          id: integration.blockType,
          name: integration.name,
          iconComponent: integration.icon,
          bgColor: integration.bgColor,
        })),
      },
      {
        type: 'task' as const,
        items: (tasks ?? []).map((t) => ({ id: t.id, name: t.name })),
      },
      /**
       * The chip's `name` keeps the absolute timestamp because it is persisted
       * with the chat, where "2m ago" would age into a lie; the row renders the
       * relative form, which is what reads at a glance. `mentionFamily` is what
       * lets `@logs` reach rows named after their workflow.
       */
      {
        type: 'log' as const,
        items: logs.map((log) => {
          const workflowName = log.workflow?.name ?? log.workflowId ?? 'Unknown'
          return {
            id: log.id,
            name: `${workflowName} · ${formatDayTime(log.createdAt)}`,
            mentionFamily: getResourceConfig('log').label,
            executionId: log.executionId ?? undefined,
            workflowName,
            time: formatRelativeTime(log.createdAt),
            status: log.status,
          }
        }),
      },
    ]
    // A new browser tab — desktop app only (needs the agent-browser bridge).
    // Every launch opens another page; the strip lists each as its own tab.
    if (browserAvailable) {
      groups.push({
        type: 'browser' as const,
        items: [
          {
            id: BROWSER_LAUNCHER_ID,
            name: 'Browser',
          },
        ],
      })
    }
    // The live terminal — desktop app only (needs the PTY bridge), and a
    // single top-level panel like the browser.
    if (terminalAvailable) {
      groups.push({
        type: 'terminal' as const,
        items: [
          {
            id: TERMINAL_LAUNCHER_ID,
            name: 'Terminal',
          },
        ],
      })
    }
    return groups.filter((g) => !excluded.has(g.type)).sort(byResourceMenuOrder)
  }, [
    enabled,
    browserAvailable,
    terminalAvailable,
    workflows,
    folders,
    fileFolders,
    tables,
    files,
    fileMatchedQuery,
    dashboardData,
    tests,
    knowledgeBases,
    tasks,
    logs,
    usableIntegrations,
    excludeTypes,
    dashboardsEnabled,
    testsEnabled,
  ])

  /**
   * Left in source order: `buildResourceFolderTree` orders each level by name,
   * interleaved with the items, matching the Tables and Knowledge pages. These
   * folders carry no user-defined ordering the way workflow folders do.
   */
  const structureFolders = useMemo<StructureFolders>(() => {
    const toFolderItems = (source: typeof tableFolders): AvailableItem[] =>
      (source ?? []).map((f) => ({ id: f.id, name: f.name, parentId: f.parentId ?? null }))
    return {
      table: toFolderItems(tableFolders),
      knowledgebase: toFolderItems(knowledgeBaseFolders),
    }
  }, [tableFolders, knowledgeBaseFolders])

  // `groups` and `structureFolders` keep their own stable identities so the
  // consumers' downstream memos still key on them; only this wrapper changes
  // when hydration settles.
  return useMemo(
    () => ({ groups, structureFolders, isHydrating, isError, retry }),
    [groups, structureFolders, isHydrating, isError, retry]
  )
}
